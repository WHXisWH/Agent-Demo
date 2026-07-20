import {
  maxToolResultBytes,
  modelToolResultMessageSchema,
  type ModelToolCall,
} from '@er-agent/protocol'
import { z } from 'zod'
import {
  defaultEchoTextHandler,
  echoTextV1ArgumentsSchema,
  type EchoTextHandler,
} from './echoText.js'

const utf8Encoder = new TextEncoder()
const handlerObservationSchema = z.string()

export type ToolExecutionOptions = Readonly<{
  signal: AbortSignal
}>

export type ToolExecutionObservation = {
  role: 'tool'
  tool_call_id: ModelToolCall['tool_call_id']
  content: string
  is_error: boolean
}

export type D0ToolRuntimeOptions = Readonly<{
  echoTextHandler?: EchoTextHandler
}>

export type D0ToolErrorCode =
  | 'tool_not_allowed'
  | 'invalid_tool_arguments'
  | 'tool_cancelled'
  | 'invalid_tool_observation'
  | 'tool_observation_too_large'
  | 'tool_execution_failed'

const errorMessages: Readonly<Record<D0ToolErrorCode, string>> = {
  tool_not_allowed: 'Requested tool name and version are not allowlisted.',
  invalid_tool_arguments: 'Tool arguments do not match the allowlisted schema.',
  tool_cancelled: 'Tool execution was cancelled.',
  invalid_tool_observation: 'Tool returned an invalid observation.',
  tool_observation_too_large: 'Tool observation exceeds the UTF-8 byte limit.',
  tool_execution_failed: 'Tool execution failed.',
}

export class D0ToolRuntime {
  private readonly echoTextHandler: EchoTextHandler

  constructor(options: D0ToolRuntimeOptions = {}) {
    this.echoTextHandler = options.echoTextHandler ?? defaultEchoTextHandler
  }

  async execute(
    call: ModelToolCall,
    options: ToolExecutionOptions,
  ): Promise<ToolExecutionObservation> {
    if (options.signal.aborted) {
      return errorObservation(call, 'tool_cancelled')
    }
    if (call.tool_name !== 'echo_text' || call.tool_version !== '1') {
      return errorObservation(call, 'tool_not_allowed')
    }

    const parsedArguments = echoTextV1ArgumentsSchema.safeParse(call.arguments)
    if (!parsedArguments.success) {
      return errorObservation(call, 'invalid_tool_arguments')
    }
    if (options.signal.aborted) {
      return errorObservation(call, 'tool_cancelled')
    }

    let candidate: unknown
    try {
      candidate = await this.echoTextHandler(parsedArguments.data, {
        signal: options.signal,
      })
    } catch {
      return errorObservation(
        call,
        options.signal.aborted
          ? 'tool_cancelled'
          : 'tool_execution_failed',
      )
    }
    if (options.signal.aborted) {
      return errorObservation(call, 'tool_cancelled')
    }

    const parsedObservation = handlerObservationSchema.safeParse(candidate)
    if (!parsedObservation.success) {
      return errorObservation(call, 'invalid_tool_observation')
    }
    if (utf8ByteLength(parsedObservation.data) > maxToolResultBytes) {
      return errorObservation(call, 'tool_observation_too_large')
    }

    return observation(call, parsedObservation.data, false)
  }
}

function errorObservation(
  call: ModelToolCall,
  code: D0ToolErrorCode,
): ToolExecutionObservation {
  return observation(
    call,
    JSON.stringify({ error: { code, message: errorMessages[code] } }),
    true,
  )
}

function observation(
  call: ModelToolCall,
  content: string,
  isError: boolean,
): ToolExecutionObservation {
  return modelToolResultMessageSchema.parse({
    role: 'tool',
    tool_call_id: call.tool_call_id,
    content,
    is_error: isError,
  })
}

function utf8ByteLength(value: string): number {
  return utf8Encoder.encode(value).byteLength
}
