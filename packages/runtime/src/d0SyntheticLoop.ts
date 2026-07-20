import {
  canonicalModelRequestSchema,
  modelAuditIdSchema,
  modelRequestIdSchema,
  modelTurnResultSchema,
  type CanonicalModelRequest,
  type CanonicalModelStreamEvent,
  type ModelTurnResult,
} from '@er-agent/protocol'
import type {
  AuditedModelGateway,
  ModelRequestAuditContext,
} from '@er-agent/model-gateway'
import type {
  D0ToolRuntime,
  ToolExecutionObservation,
} from '@er-agent/tool-runtime'

export type D0TurnRecorder = {
  recordTurn(result: ModelTurnResult): Promise<unknown>
}

export type D0SyntheticLoopOptions = {
  gateway: Pick<AuditedModelGateway, 'execute'>
  toolRuntime: Pick<D0ToolRuntime, 'execute'>
  turnRecorder: D0TurnRecorder
}

export type D0SyntheticLoopInput = {
  initial_request: CanonicalModelRequest
  continuation_identity: {
    request_id: string
    audit_id: string
  }
  context: ModelRequestAuditContext
  explicit_secrets?: readonly string[]
  signal: AbortSignal
  on_model_event?: (
    turn: 'initial' | 'final',
    event: CanonicalModelStreamEvent,
  ) => void | Promise<void>
}

export type D0SyntheticLoopResult = {
  initial_turn: ModelTurnResult
  tool_result: ToolExecutionObservation
  final_turn: ModelTurnResult
}

export type D0SyntheticLoopErrorCode =
  | 'invalid_continuation_identity'
  | 'initial_turn_not_tool_call'
  | 'final_turn_not_completed'

export class D0SyntheticLoopError extends Error {
  readonly code: D0SyntheticLoopErrorCode

  constructor(code: D0SyntheticLoopErrorCode) {
    super(`D0 synthetic loop failed: ${code}`)
    this.name = 'D0SyntheticLoopError'
    this.code = code
  }
}

export class D0SyntheticLoop {
  private readonly gateway: Pick<AuditedModelGateway, 'execute'>
  private readonly toolRuntime: Pick<D0ToolRuntime, 'execute'>
  private readonly turnRecorder: D0TurnRecorder

  constructor(options: D0SyntheticLoopOptions) {
    this.gateway = options.gateway
    this.toolRuntime = options.toolRuntime
    this.turnRecorder = options.turnRecorder
  }

  async run(input: D0SyntheticLoopInput): Promise<D0SyntheticLoopResult> {
    const initialRequest = canonicalModelRequestSchema.parse(
      structuredClone(input.initial_request),
    )
    const continuationRequestId = modelRequestIdSchema.parse(
      input.continuation_identity.request_id,
    )
    const continuationAuditId = modelAuditIdSchema.parse(
      input.continuation_identity.audit_id,
    )
    if (
      continuationRequestId === initialRequest.request_id ||
      continuationAuditId === initialRequest.audit_id
    ) {
      throw new D0SyntheticLoopError('invalid_continuation_identity')
    }

    const secretOptions = input.explicit_secrets
      ? { explicitSecrets: input.explicit_secrets }
      : {}
    const initialTurn = modelTurnResultSchema.parse(
      await this.gateway.execute({
        request: initialRequest,
        context: input.context,
        ...secretOptions,
        signal: input.signal,
        on_event: event => input.on_model_event?.('initial', event),
      }),
    )
    await this.turnRecorder.recordTurn(structuredClone(initialTurn))
    if (
      initialTurn.outcome !== 'completed' ||
      initialTurn.finish_reason !== 'tool_call' ||
      initialTurn.tool_calls.length !== 1
    ) {
      throw new D0SyntheticLoopError('initial_turn_not_tool_call')
    }

    const toolCall = initialTurn.tool_calls[0]!
    const toolResult = await this.toolRuntime.execute(toolCall, {
      signal: input.signal,
    })
    const assistantContent: CanonicalModelRequest['messages'][number] = {
      role: 'assistant',
      content: [
        ...(initialTurn.text === ''
          ? []
          : [{ type: 'text' as const, text: initialTurn.text }]),
        { type: 'tool_call', ...toolCall },
      ],
    }
    const continuation = canonicalModelRequestSchema.parse({
      ...initialRequest,
      request_id: continuationRequestId,
      audit_id: continuationAuditId,
      messages: [
        ...initialRequest.messages,
        assistantContent,
        toolResult,
      ],
      tool_choice: 'none',
    })
    const finalTurn = modelTurnResultSchema.parse(
      await this.gateway.execute({
        request: continuation,
        context: input.context,
        ...secretOptions,
        signal: input.signal,
        on_event: event => input.on_model_event?.('final', event),
      }),
    )
    await this.turnRecorder.recordTurn(structuredClone(finalTurn))
    if (
      finalTurn.outcome !== 'completed' ||
      finalTurn.finish_reason !== 'stop'
    ) {
      throw new D0SyntheticLoopError('final_turn_not_completed')
    }

    return {
      initial_turn: initialTurn,
      tool_result: toolResult,
      final_turn: finalTurn,
    }
  }
}
