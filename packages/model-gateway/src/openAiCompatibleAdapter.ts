import { createHash } from 'node:crypto'
import {
  canonicalModelRequestSchema,
  canonicalModelStreamEventSchema,
  jsonObjectSchema,
  modelCapabilitiesSchema,
  type CanonicalModelRequest,
  type CanonicalModelStreamEvent,
  type ModelCapabilities,
  type ModelProviderError,
} from '@er-agent/protocol'
import { z } from 'zod'
import {
  OpenAiSseLimitError,
  OpenAiSseProtocolError,
  parseOpenAiSse,
  type OpenAiSseLimits,
} from './openAiSse.js'
import type { ModelAdapter, ModelStreamOptions } from './modelAdapter.js'

export type FetchLike = (
  input: string,
  init: RequestInit,
) => Promise<Response>

type AdapterAuthentication =
  | {
      kind: 'bearer'
      resolveCredential: () => Promise<string>
    }
  | { kind: 'none' }

export type OpenAiCompatibleAdapterOptions = {
  endpoint: string
  model: string
  capabilities: ModelCapabilities
  authentication: AdapterAuthentication
  fetch?: FetchLike
  sseLimits: OpenAiSseLimits
}

export class ModelAdapterConfigError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'ModelAdapterConfigError'
  }
}

const providerUsageSchema = z
  .object({
    prompt_tokens: z.number().int().nonnegative(),
    completion_tokens: z.number().int().nonnegative(),
    total_tokens: z.number().int().nonnegative(),
  })
  .passthrough()

const providerToolCallSchema = z
  .object({
    index: z.number().int().nonnegative(),
    id: z.string().optional(),
    type: z.string().optional(),
    function: z
      .object({
        name: z.string().nullish(),
        arguments: z.string().nullish(),
      })
      .passthrough()
      .optional(),
  })
  .passthrough()

const providerChoiceSchema = z
  .object({
    index: z.number().int().nonnegative(),
    delta: z
      .object({
        content: z.string().nullish(),
        tool_calls: z.array(providerToolCallSchema).optional(),
      })
      .passthrough(),
    finish_reason: z.string().nullish(),
  })
  .passthrough()

const providerChunkSchema = z
  .object({
    choices: z.array(providerChoiceSchema),
    usage: providerUsageSchema.nullish(),
    error: z.unknown().optional(),
  })
  .passthrough()

type BufferedToolCall = {
  nameFragments: string[]
  argumentFragments: string[]
}

export class OpenAiCompatibleAdapter implements ModelAdapter {
  readonly capabilities: ModelCapabilities
  private readonly endpoint: string
  private readonly model: string
  private readonly authentication: AdapterAuthentication
  private readonly fetch: FetchLike
  private readonly sseLimits: OpenAiSseLimits

  constructor(options: OpenAiCompatibleAdapterOptions) {
    this.endpoint = validateEndpoint(options.endpoint)
    this.model = validateModel(options.model)
    this.capabilities = modelCapabilitiesSchema.parse(options.capabilities)
    this.authentication = options.authentication
    this.fetch = options.fetch ?? ((input, init) => globalThis.fetch(input, init))
    this.sseLimits = { ...options.sseLimits }
  }

  toJSON(): object {
    return {
      provider_kind: this.capabilities.provider_kind,
      provider_configuration_id:
        this.capabilities.provider_configuration_id,
      model_profile_id: this.capabilities.model_profile_id,
    }
  }

  async *stream(
    candidate: CanonicalModelRequest,
    options: ModelStreamOptions,
  ): AsyncGenerator<CanonicalModelStreamEvent> {
    const request = canonicalModelRequestSchema.parse(candidate)
    let sequence = 0
    yield canonicalEvent({
      schema_version: 1,
      request_id: request.request_id,
      sequence: sequence++,
      event_type: 'response.started',
    })

    if (options.signal.aborted) {
      yield cancelledEvent(request.request_id, sequence, 'caller_abort')
      return
    }
    if (!this.matchesConfiguration(request)) {
      yield failedEvent(request.request_id, sequence, {
        code: 'invalid_request',
        message: 'The model request does not match the configured adapter.',
        retryable: false,
      })
      return
    }

    let headers: Headers
    try {
      headers = await this.createHeaders()
    } catch {
      yield failedEvent(request.request_id, sequence, {
        code: 'authentication',
        message: 'The provider credential is unavailable or invalid.',
        retryable: false,
      })
      return
    }
    if (options.signal.aborted) {
      yield cancelledEvent(request.request_id, sequence, 'caller_abort')
      return
    }

    let response: Response
    try {
      response = await this.fetch(this.endpoint, {
        method: 'POST',
        headers,
        body: JSON.stringify(this.createProviderRequest(request)),
        redirect: 'error',
        signal: options.signal,
      })
    } catch (error) {
      if (options.signal.aborted || isAbortError(error)) {
        yield cancelledEvent(request.request_id, sequence, 'caller_abort')
      } else {
        yield failedEvent(request.request_id, sequence, {
          code: 'network',
          message: 'The provider network request failed.',
          retryable: true,
        })
      }
      return
    }

    if (!response.ok) {
      await response.body?.cancel().catch(() => undefined)
      yield failedEvent(
        request.request_id,
        sequence,
        classifyStatus(response.status),
      )
      return
    }
    if (!isEventStream(response.headers.get('content-type'))) {
      await response.body?.cancel().catch(() => undefined)
      yield failedEvent(request.request_id, sequence, {
        code: 'protocol',
        message: 'The provider response is not an event stream.',
        retryable: false,
      })
      return
    }

    const toolCall: BufferedToolCall = {
      nameFragments: [],
      argumentFragments: [],
    }
    let toolCallObserved = false
    let finishReason: string | undefined
    let usage:
      | {
          input_tokens: number
          output_tokens: number
          total_tokens: number
        }
      | undefined
    let done = false

    try {
      for await (const sseEvent of parseOpenAiSse(response, this.sseLimits)) {
        if (sseEvent.kind === 'done') {
          done = true
          break
        }
        const chunk = providerChunkSchema.parse(JSON.parse(sseEvent.data))
        if (chunk.error !== undefined) {
          throw new ProviderNormalizationError('protocol')
        }
        if (chunk.usage) {
          if (usage) throw new ProviderNormalizationError('protocol')
          usage = {
            input_tokens: chunk.usage.prompt_tokens,
            output_tokens: chunk.usage.completion_tokens,
            total_tokens: chunk.usage.total_tokens,
          }
        }
        if (chunk.choices.length === 0) continue
        if (chunk.choices.length !== 1 || chunk.choices[0]?.index !== 0) {
          throw new ProviderNormalizationError('protocol')
        }
        const choice = chunk.choices[0]
        const content = choice.delta.content
        if (content) {
          yield canonicalEvent({
            schema_version: 1,
            request_id: request.request_id,
            sequence: sequence++,
            event_type: 'text.delta',
            delta: content,
          })
        }
        const providerToolCalls = choice.delta.tool_calls ?? []
        if (providerToolCalls.length > 1) {
          throw new ProviderNormalizationError('protocol')
        }
        for (const fragment of providerToolCalls) {
          if (fragment.index !== 0) {
            throw new ProviderNormalizationError('protocol')
          }
          toolCallObserved = true
          if (fragment.function?.name) {
            toolCall.nameFragments.push(fragment.function.name)
          }
          if (fragment.function?.arguments) {
            toolCall.argumentFragments.push(fragment.function.arguments)
          }
        }
        if (choice.finish_reason) {
          if (finishReason && finishReason !== choice.finish_reason) {
            throw new ProviderNormalizationError('protocol')
          }
          finishReason = choice.finish_reason
        }
      }

      if (!done) throw new ProviderNormalizationError('protocol')
      if (toolCallObserved) {
        if (finishReason !== 'tool_calls') {
          throw new ProviderNormalizationError('protocol')
        }
        const name = toolCall.nameFragments.join('')
        const definition = request.tools.find(tool => tool.name === name)
        if (!definition || toolCall.argumentFragments.length === 0) {
          throw new ProviderNormalizationError('invalid_tool_arguments')
        }
        let argumentsObject: unknown
        try {
          argumentsObject = jsonObjectSchema.parse(
            JSON.parse(toolCall.argumentFragments.join('')),
          )
        } catch {
          throw new ProviderNormalizationError('invalid_tool_arguments')
        }
        const toolCallId = canonicalToolCallId(request.request_id, 0)
        yield canonicalEvent({
          schema_version: 1,
          request_id: request.request_id,
          sequence: sequence++,
          event_type: 'tool_call.started',
          tool_call_ordinal: 0,
          tool_call_id: toolCallId,
          tool_name: definition.name,
          tool_version: definition.version,
        })
        for (const argumentsDelta of toolCall.argumentFragments) {
          yield canonicalEvent({
            schema_version: 1,
            request_id: request.request_id,
            sequence: sequence++,
            event_type: 'tool_call.arguments_delta',
            tool_call_id: toolCallId,
            arguments_delta: argumentsDelta,
          })
        }
        yield canonicalEvent({
          schema_version: 1,
          request_id: request.request_id,
          sequence: sequence++,
          event_type: 'tool_call.completed',
          tool_call_ordinal: 0,
          tool_call_id: toolCallId,
          tool_name: definition.name,
          tool_version: definition.version,
          arguments: argumentsObject,
        })
      }

      if (usage) {
        yield canonicalEvent({
          schema_version: 1,
          request_id: request.request_id,
          sequence: sequence++,
          event_type: 'usage.reported',
          ...usage,
        })
      }
      yield canonicalEvent({
        schema_version: 1,
        request_id: request.request_id,
        sequence,
        event_type: 'response.completed',
        finish_reason: normalizeFinishReason(finishReason, toolCallObserved),
      })
    } catch (error) {
      if (options.signal.aborted || isAbortError(error)) {
        yield cancelledEvent(request.request_id, sequence, 'caller_abort')
        return
      }
      const code =
        error instanceof ProviderNormalizationError
          ? error.code
          : error instanceof OpenAiSseLimitError ||
              error instanceof OpenAiSseProtocolError
            ? 'protocol'
            : 'protocol'
      yield failedEvent(request.request_id, sequence, {
        code,
        message:
          code === 'invalid_tool_arguments'
            ? 'The provider returned invalid tool arguments.'
            : 'The provider stream could not be normalized.',
        retryable: false,
      })
    }
  }

  private matchesConfiguration(request: CanonicalModelRequest): boolean {
    return (
      request.provider_configuration_id ===
        this.capabilities.provider_configuration_id &&
      request.model_profile_id === this.capabilities.model_profile_id &&
      request.max_output_tokens <= this.capabilities.max_output_tokens &&
      this.capabilities.streaming &&
      this.capabilities.cancellation &&
      (request.tools.length === 0 || this.capabilities.tool_calls) &&
      !this.capabilities.parallel_tool_calls
    )
  }

  private async createHeaders(): Promise<Headers> {
    const headers = new Headers({
      accept: 'text/event-stream',
      'content-type': 'application/json',
    })
    if (this.authentication.kind === 'bearer') {
      const credential = await this.authentication.resolveCredential()
      if (
        credential.length === 0 ||
        credential.length > 8_192 ||
        /[\u0000-\u001f\u007f]/.test(credential)
      ) {
        throw new ModelAdapterConfigError('Credential is invalid')
      }
      headers.set('authorization', `Bearer ${credential}`)
    }
    return headers
  }

  private createProviderRequest(request: CanonicalModelRequest): object {
    return {
      model: this.model,
      messages: request.messages.map(message => mapMessage(message)),
      tools: request.tools.map(tool => ({
        type: 'function',
        function: {
          name: tool.name,
          description: tool.description,
          parameters: tool.input_schema,
        },
      })),
      tool_choice: request.tool_choice,
      max_tokens: request.max_output_tokens,
      stream: true,
      ...(this.capabilities.streaming_usage === 'reported'
        ? { stream_options: { include_usage: true } }
        : {}),
    }
  }
}

class ProviderNormalizationError extends Error {
  readonly code: 'protocol' | 'invalid_tool_arguments'

  constructor(code: 'protocol' | 'invalid_tool_arguments') {
    super(code)
    this.name = 'ProviderNormalizationError'
    this.code = code
  }
}

function canonicalEvent(event: unknown): CanonicalModelStreamEvent {
  return canonicalModelStreamEventSchema.parse(event)
}

function cancelledEvent(
  requestId: string,
  sequence: number,
  reason: 'caller_abort' | 'timeout' | 'shutdown',
): CanonicalModelStreamEvent {
  return canonicalEvent({
    schema_version: 1,
    request_id: requestId,
    sequence,
    event_type: 'response.cancelled',
    reason,
  })
}

function failedEvent(
  requestId: string,
  sequence: number,
  error: ModelProviderError,
): CanonicalModelStreamEvent {
  return canonicalEvent({
    schema_version: 1,
    request_id: requestId,
    sequence,
    event_type: 'response.failed',
    error,
  })
}

function validateEndpoint(endpoint: string): string {
  let parsed: URL
  try {
    parsed = new URL(endpoint)
  } catch {
    throw new ModelAdapterConfigError('Endpoint must be an absolute URL')
  }
  if (
    parsed.username !== '' ||
    parsed.password !== '' ||
    parsed.search !== '' ||
    parsed.hash !== ''
  ) {
    throw new ModelAdapterConfigError(
      'Endpoint must not contain credentials, query, or fragment data',
    )
  }
  const loopback =
    parsed.hostname === 'localhost' ||
    parsed.hostname === '127.0.0.1' ||
    parsed.hostname === '[::1]'
  if (parsed.protocol !== 'https:' && !(parsed.protocol === 'http:' && loopback)) {
    throw new ModelAdapterConfigError(
      'Endpoint must use HTTPS unless it is a loopback address',
    )
  }
  return parsed.toString()
}

function validateModel(model: string): string {
  if (
    model.length === 0 ||
    model.length > 256 ||
    /[\u0000-\u001f\u007f]/.test(model)
  ) {
    throw new ModelAdapterConfigError('Model name is invalid')
  }
  return model
}

function mapMessage(message: CanonicalModelRequest['messages'][number]): object {
  if (message.role === 'tool') {
    return {
      role: 'tool',
      tool_call_id: message.tool_call_id,
      content: message.content,
    }
  }
  const text = message.content
    .flatMap(block => (block.type === 'text' ? [block.text] : []))
    .join('\n')
  if (message.role !== 'assistant') {
    return { role: message.role, content: text }
  }
  const toolCalls = message.content.flatMap(block =>
    block.type === 'tool_call'
      ? [
          {
            id: block.tool_call_id,
            type: 'function',
            function: {
              name: block.tool_name,
              arguments: JSON.stringify(block.arguments),
            },
          },
        ]
      : [],
  )
  return {
    role: 'assistant',
    content: text === '' ? null : text,
    ...(toolCalls.length > 0 ? { tool_calls: toolCalls } : {}),
  }
}

function canonicalToolCallId(requestId: string, ordinal: number): string {
  const body = requestId.slice(4)
  const readable = `tcl_${body}_${ordinal.toString().padStart(3, '0')}`
  if (readable.length <= 128) return readable
  const digest = createHash('sha256').update(requestId).digest('hex').slice(0, 32)
  return `tcl_${digest}_${ordinal.toString().padStart(3, '0')}`
}

function normalizeFinishReason(
  providerReason: string | undefined,
  toolCallObserved: boolean,
): 'stop' | 'tool_call' | 'length' | 'content_filter' {
  if (toolCallObserved) return 'tool_call'
  if (providerReason === 'stop') return 'stop'
  if (providerReason === 'length') return 'length'
  if (providerReason === 'content_filter') return 'content_filter'
  throw new ProviderNormalizationError('protocol')
}

function classifyStatus(statusCode: number): ModelProviderError {
  const base = { status_code: statusCode }
  if (statusCode === 400) {
    return {
      ...base,
      code: 'invalid_request',
      message: 'The provider rejected the request.',
      retryable: false,
    }
  }
  if (statusCode === 401) {
    return {
      ...base,
      code: 'authentication',
      message: 'The provider rejected the credential.',
      retryable: false,
    }
  }
  if (statusCode === 403) {
    return {
      ...base,
      code: 'permission',
      message: 'The provider denied the request.',
      retryable: false,
    }
  }
  if (statusCode === 404) {
    return {
      ...base,
      code: 'model_not_found',
      message: 'The configured provider model is unavailable.',
      retryable: false,
    }
  }
  if (statusCode === 408 || statusCode === 504) {
    return {
      ...base,
      code: 'timeout',
      message: 'The provider request timed out.',
      retryable: true,
    }
  }
  if (statusCode === 429) {
    return {
      ...base,
      code: 'rate_limit',
      message: 'The provider rate limit rejected the request.',
      retryable: true,
    }
  }
  if (statusCode >= 500) {
    return {
      ...base,
      code: 'unavailable',
      message: 'The provider is unavailable.',
      retryable: true,
    }
  }
  return {
    ...base,
    code: 'unknown',
    message: 'The provider request failed.',
    retryable: false,
  }
}

function isEventStream(contentType: string | null): boolean {
  return contentType?.split(';', 1)[0]?.trim().toLowerCase() ===
    'text/event-stream'
}

function isAbortError(error: unknown): boolean {
  return (
    error instanceof DOMException && error.name === 'AbortError'
  ) || (
    error instanceof Error && error.name === 'AbortError'
  )
}
