import {
  canonicalModelRequestSchema,
  modelAuditIdSchema,
  modelRequestIdSchema,
  type CanonicalModelRequest,
  type ModelAuditId,
  type ModelRequestId,
  type ModelToolCall,
  type ModelTurnResult,
} from '@er-agent/protocol'
import type {
  AuditedModelGateway,
  ModelRequestAuditContext,
} from '@er-agent/model-gateway'
import type {
  D1AgentExecutionRequest,
  D1AgentExecutionResult,
  D1AgentExecutor,
} from './d1AgentExecutor.js'
import { RuntimeInvariantError } from './errors.js'

export type D1ModelIdentity = {
  request_id: ModelRequestId
  audit_id: ModelAuditId
}

export type D1ModelAgentExecutorOptions = {
  gateway: Pick<AuditedModelGateway, 'execute'>
  turn_recorder: {
    recordTurn(result: ModelTurnResult): Promise<unknown>
  }
  provider_configuration_id: string
  model_profile_id: string
  audit_context: ModelRequestAuditContext
  next_identity: (request: D1AgentExecutionRequest) => D1ModelIdentity
  explicit_secrets?: readonly string[]
  tool_definitions?: readonly CanonicalModelRequest['tools'][number][]
  tool_choice_for_granted_tools?: 'auto' | 'required'
  system_instruction?: (request: D1AgentExecutionRequest) => string
}

const defaultToolDefinitions: CanonicalModelRequest['tools'] = [{
  name: 'echo_text',
  version: '1',
  description: 'Return the supplied bounded synthetic text.',
  input_schema: {
    type: 'object',
    properties: { text: { type: 'string' } },
    required: ['text'],
    additionalProperties: false,
  },
}]

export class D1ModelAgentExecutor implements D1AgentExecutor {
  constructor(private readonly options: D1ModelAgentExecutorOptions) {}

  async execute(
    input: D1AgentExecutionRequest,
    options: { signal: AbortSignal },
  ): Promise<D1AgentExecutionResult> {
    const identityInput = this.options.next_identity(structuredClone(input))
    const identity = {
      request_id: modelRequestIdSchema.parse(identityInput.request_id),
      audit_id: modelAuditIdSchema.parse(identityInput.audit_id),
    }
    const request = buildRequest(input, identity, this.options)
    const result = await this.options.gateway.execute({
      request,
      context: structuredClone(this.options.audit_context),
      ...(this.options.explicit_secrets
        ? { explicitSecrets: this.options.explicit_secrets }
        : {}),
      signal: options.signal,
    })
    await this.options.turn_recorder.recordTurn(structuredClone(result))
    return normalizeRoleResult(input, result)
  }
}

function buildRequest(
  input: D1AgentExecutionRequest,
  identity: D1ModelIdentity,
  options: D1ModelAgentExecutorOptions,
): CanonicalModelRequest {
  const role = input.task_packet.role
  const facts = input.context.facts.map(fact => fact.text)
  const userText = [
    `Objective: ${input.task_packet.objective}`,
    `Completion criteria: ${input.task_packet.completion_criteria.join(' ')}`,
    ...(facts.length > 0 ? [`Context facts: ${facts.join(' ')}`] : []),
  ].join('\n')
  const tools = resolveGrantedToolDefinitions(input, options)
  const instruction = resolveSystemInstruction(input, options)
  return canonicalModelRequestSchema.parse({
    schema_version: 1,
    ...identity,
    provider_configuration_id: options.provider_configuration_id,
    model_profile_id: options.model_profile_id,
    messages: [
      {
        role: 'system',
        content: [{ type: 'text', text: instruction }],
      },
      { role: 'user', content: [{ type: 'text', text: userText }] },
    ],
    tools,
    tool_choice: tools.length > 0
      ? options.tool_choice_for_granted_tools ?? 'auto'
      : 'none',
    max_output_tokens: 256,
  })
}

function resolveGrantedToolDefinitions(
  input: D1AgentExecutionRequest,
  options: D1ModelAgentExecutorOptions,
): CanonicalModelRequest['tools'] {
  const catalog = options.tool_definitions ?? defaultToolDefinitions
  return input.task_packet.allowed_tools.map(grant => {
    const definition = catalog.find(candidate =>
      candidate.name === grant.name && candidate.version === grant.version,
    )
    if (!definition) {
      throw new RuntimeInvariantError(
        `D1 task-granted tool is missing a definition: ${grant.name}@${grant.version}`,
      )
    }
    return structuredClone(definition)
  })
}

function resolveSystemInstruction(
  input: D1AgentExecutionRequest,
  options: D1ModelAgentExecutorOptions,
): string {
  if (options.system_instruction) {
    const instruction = options.system_instruction(structuredClone(input)).trim()
    if (instruction === '') {
      throw new RuntimeInvariantError('D1 model system instruction is empty')
    }
    return instruction
  }
  if (input.task_packet.allowed_tools.some(tool => tool.name !== 'echo_text')) {
    throw new RuntimeInvariantError(
      'D1 non-synthetic task requires an explicit system instruction',
    )
  }
  return systemInstruction(input.task_packet.role)
}

function systemInstruction(role: D1AgentExecutionRequest['task_packet']['role']) {
  switch (role) {
    case 'orchestrator':
      return 'Act only as the bounded synthetic coordinator. Return a concise completion summary.'
    case 'worker':
      return 'Act only as the bounded synthetic worker. Call echo_text exactly once with text synthetic alpha.'
    case 'data_auditor':
      return 'Act only as the synthetic Data Auditor. Return exactly: No synthetic provenance finding.'
    case 'reviewer':
      throw new RuntimeInvariantError('The D1 model fixture does not execute a reviewer')
  }
}

function normalizeRoleResult(
  input: D1AgentExecutionRequest,
  result: ModelTurnResult,
): D1AgentExecutionResult {
  if (result.outcome !== 'completed') {
    throw new RuntimeInvariantError('D1 model execution returned the wrong terminal shape')
  }
  switch (input.task_packet.role) {
    case 'orchestrator':
      if (result.finish_reason !== 'stop' || result.text.trim() === '') break
      return { role: 'orchestrator', summary: result.text.trim() }
    case 'worker': {
      if (result.finish_reason !== 'tool_call' || result.tool_calls.length !== 1) break
      const toolCall = authorizedToolCall(input, result.tool_calls[0]!)
      return {
        role: 'worker',
        summary: result.text.trim() || workerToolSummary(toolCall),
        tool_call: toolCall,
      }
    }
    case 'data_auditor': {
      if (result.finish_reason === 'tool_call' && result.tool_calls.length === 1) {
        return {
          role: 'data_auditor',
          summary: result.text.trim() || 'Requested the governed Data Auditor tool.',
          tool_call: authorizedToolCall(input, result.tool_calls[0]!),
        }
      }
      const finding = result.text.trim()
      if (result.finish_reason !== 'stop' || finding === '') break
      return { role: 'data_auditor', summary: finding, finding }
    }
    case 'reviewer':
      break
  }
  throw new RuntimeInvariantError('D1 model execution returned the wrong terminal shape')
}

function authorizedToolCall(
  input: D1AgentExecutionRequest,
  toolCall: ModelToolCall,
): ModelToolCall {
  const granted = input.task_packet.allowed_tools.some(grant =>
    grant.name === toolCall.tool_name && grant.version === toolCall.tool_version,
  )
  if (!granted) {
    throw new RuntimeInvariantError(
      `D1 model requested an ungranted tool: ${toolCall.tool_name}@${toolCall.tool_version}`,
    )
  }
  return structuredClone(toolCall)
}

function workerToolSummary(toolCall: ModelToolCall): string {
  return toolCall.tool_name === 'echo_text'
    ? 'Produced one bounded synthetic artifact.'
    : `Requested the governed ${toolCall.tool_name} tool.`
}
