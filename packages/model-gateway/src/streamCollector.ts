import {
  canonicalModelStreamEventSchema,
  jsonObjectSchema,
  modelTurnResultSchema,
  type CanonicalModelStreamEvent,
  type JsonValue,
  type ModelToolCall,
  type ModelTurnResult,
  type ModelUsageResult,
} from '@er-agent/protocol'

export type ModelStreamProtocolErrorCode =
  | 'sequence_discontinuity'
  | 'request_id_mismatch'
  | 'missing_start'
  | 'duplicate_start'
  | 'missing_terminal'
  | 'event_after_terminal'
  | 'tool_call_state_mismatch'
  | 'tool_call_limit_exceeded'
  | 'invalid_tool_arguments'
  | 'tool_arguments_mismatch'
  | 'finish_reason_mismatch'
  | 'duplicate_usage'
  | 'invalid_event'

export class ModelStreamProtocolError extends Error {
  readonly code: ModelStreamProtocolErrorCode

  constructor(code: ModelStreamProtocolErrorCode) {
    super(`Canonical model stream violated ${code}`)
    this.name = 'ModelStreamProtocolError'
    this.code = code
  }
}

type ToolCallState = {
  tool_call_ordinal: number
  tool_call_id: string
  tool_name: string
  tool_version: string
  argumentFragments: string[]
  completed: boolean
}

export async function collectModelStream(
  events:
    | Iterable<CanonicalModelStreamEvent>
    | AsyncIterable<CanonicalModelStreamEvent>,
  options: {
    auditId: string
    on_event?: (event: CanonicalModelStreamEvent) => void | Promise<void>
  },
): Promise<ModelTurnResult> {
  let expectedSequence = 0
  let requestId: string | undefined
  let started = false
  let terminal: CanonicalModelStreamEvent | undefined
  let usage: ModelUsageResult = { availability: 'unavailable' }
  let usageSeen = false
  let text = ''
  let toolState: ToolCallState | undefined
  const toolCalls: ModelToolCall[] = []

  for await (const candidate of asAsyncIterable(events)) {
    let event: CanonicalModelStreamEvent
    try {
      event = canonicalModelStreamEventSchema.parse(candidate)
    } catch {
      throw new ModelStreamProtocolError('invalid_event')
    }

    await options.on_event?.(event)

    if (terminal) {
      throw new ModelStreamProtocolError('event_after_terminal')
    }
    if (event.sequence !== expectedSequence) {
      throw new ModelStreamProtocolError('sequence_discontinuity')
    }
    expectedSequence += 1

    if (!started) {
      if (event.event_type !== 'response.started') {
        throw new ModelStreamProtocolError('missing_start')
      }
      started = true
      requestId = event.request_id
      continue
    }

    if (event.request_id !== requestId) {
      throw new ModelStreamProtocolError('request_id_mismatch')
    }

    switch (event.event_type) {
      case 'response.started':
        throw new ModelStreamProtocolError('duplicate_start')

      case 'text.delta':
        text += event.delta
        break

      case 'tool_call.started':
        if (toolState) {
          if (event.tool_call_id !== toolState.tool_call_id) {
            throw new ModelStreamProtocolError('tool_call_limit_exceeded')
          }
          throw new ModelStreamProtocolError('tool_call_state_mismatch')
        }
        if (toolCalls.length > 0) {
          throw new ModelStreamProtocolError('tool_call_limit_exceeded')
        }
        toolState = {
          tool_call_ordinal: event.tool_call_ordinal,
          tool_call_id: event.tool_call_id,
          tool_name: event.tool_name,
          tool_version: event.tool_version,
          argumentFragments: [],
          completed: false,
        }
        break

      case 'tool_call.arguments_delta':
        if (
          !toolState ||
          toolState.completed ||
          event.tool_call_id !== toolState.tool_call_id
        ) {
          throw new ModelStreamProtocolError('tool_call_state_mismatch')
        }
        toolState.argumentFragments.push(event.arguments_delta)
        break

      case 'tool_call.completed': {
        if (
          !toolState ||
          toolState.completed ||
          event.tool_call_id !== toolState.tool_call_id ||
          event.tool_call_ordinal !== toolState.tool_call_ordinal ||
          event.tool_name !== toolState.tool_name ||
          event.tool_version !== toolState.tool_version
        ) {
          throw new ModelStreamProtocolError('tool_call_state_mismatch')
        }
        let assembled: unknown
        try {
          assembled = JSON.parse(toolState.argumentFragments.join(''))
          assembled = jsonObjectSchema.parse(assembled)
        } catch {
          throw new ModelStreamProtocolError('invalid_tool_arguments')
        }
        if (!sameJson(assembled as JsonValue, event.arguments)) {
          throw new ModelStreamProtocolError('tool_arguments_mismatch')
        }
        toolState.completed = true
        toolCalls.push({
          tool_call_id: event.tool_call_id,
          tool_name: event.tool_name,
          tool_version: event.tool_version,
          arguments: event.arguments,
        })
        break
      }

      case 'usage.reported':
        if (usageSeen) {
          throw new ModelStreamProtocolError('duplicate_usage')
        }
        usageSeen = true
        usage = {
          availability: 'reported',
          input_tokens: event.input_tokens,
          output_tokens: event.output_tokens,
          total_tokens: event.total_tokens,
        }
        break

      case 'response.completed':
      case 'response.cancelled':
      case 'response.failed':
        if (toolState && !toolState.completed) {
          throw new ModelStreamProtocolError('tool_call_state_mismatch')
        }
        terminal = event
        break
    }
  }

  if (!started || !requestId) {
    throw new ModelStreamProtocolError('missing_start')
  }
  if (!terminal) {
    throw new ModelStreamProtocolError('missing_terminal')
  }

  if (terminal.event_type === 'response.completed') {
    const hasToolCall = toolCalls.length === 1
    if (
      (terminal.finish_reason === 'tool_call') !== hasToolCall ||
      toolCalls.length > 1
    ) {
      throw new ModelStreamProtocolError('finish_reason_mismatch')
    }
    return modelTurnResultSchema.parse({
      schema_version: 1,
      request_id: requestId,
      audit_id: options.auditId,
      terminal_sequence: terminal.sequence,
      outcome: 'completed',
      finish_reason: terminal.finish_reason,
      text,
      tool_calls: toolCalls,
      usage,
    })
  }

  if (terminal.event_type === 'response.cancelled') {
    return modelTurnResultSchema.parse({
      schema_version: 1,
      request_id: requestId,
      audit_id: options.auditId,
      terminal_sequence: terminal.sequence,
      outcome: 'cancelled',
      reason: terminal.reason,
      usage,
    })
  }

  if (terminal.event_type !== 'response.failed') {
    throw new ModelStreamProtocolError('invalid_event')
  }
  return modelTurnResultSchema.parse({
    schema_version: 1,
    request_id: requestId,
    audit_id: options.auditId,
    terminal_sequence: terminal.sequence,
    outcome: 'failed',
    error: terminal.error,
    usage,
  })
}

async function* asAsyncIterable<Value>(
  values: Iterable<Value> | AsyncIterable<Value>,
): AsyncGenerator<Value> {
  for await (const value of values) yield value
}

function sameJson(left: JsonValue, right: JsonValue): boolean {
  if (Object.is(left, right)) return true
  if (Array.isArray(left) || Array.isArray(right)) {
    if (!Array.isArray(left) || !Array.isArray(right)) return false
    return (
      left.length === right.length &&
      left.every((value, index) => sameJson(value, right[index]!))
    )
  }
  if (
    left === null ||
    right === null ||
    typeof left !== 'object' ||
    typeof right !== 'object'
  ) {
    return false
  }
  const leftKeys = Object.keys(left).sort()
  const rightKeys = Object.keys(right).sort()
  return (
    leftKeys.length === rightKeys.length &&
    leftKeys.every(
      (key, index) =>
        key === rightKeys[index] &&
        sameJson(left[key]!, right[key]!),
    )
  )
}
