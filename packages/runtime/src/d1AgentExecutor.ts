import type {
  AgentId,
  AttemptId,
  D1TaskPacket,
  ModelToolCall,
} from '@er-agent/protocol'
import type { D1TaskContext } from './d1TaskRuntime.js'
import { RuntimeInvariantError } from './errors.js'

export type D1AgentExecutionRequest = {
  agent_id: AgentId
  attempt_id: AttemptId
  task_packet: D1TaskPacket
  context: D1TaskContext
}

export type D1AgentExecutionResult =
  | {
      role: 'orchestrator'
      summary: string
    }
  | {
      role: 'worker'
      summary: string
      tool_call: ModelToolCall
    }
  | {
      role: 'data_auditor'
      summary: string
      finding: string
    }
  | {
      role: 'data_auditor'
      summary: string
      tool_call: ModelToolCall
    }

export interface D1AgentExecutor {
  execute(
    request: D1AgentExecutionRequest,
    options: { signal: AbortSignal },
  ): Promise<D1AgentExecutionResult>
}

export class D1ScriptedAgentExecutor implements D1AgentExecutor {
  async execute(
    request: D1AgentExecutionRequest,
    options: { signal: AbortSignal },
  ): Promise<D1AgentExecutionResult> {
    if (options.signal.aborted) {
      throw new RuntimeInvariantError('D1 agent execution was cancelled')
    }
    switch (request.task_packet.role) {
      case 'orchestrator':
        return {
          role: 'orchestrator',
          summary: 'Released one bounded worker task packet.',
        }
      case 'worker':
        return {
          role: 'worker',
          summary: 'Produced one bounded synthetic artifact.',
          tool_call: {
            tool_call_id: 'tcl_d1_synthetic_echo_001',
            tool_name: 'echo_text',
            tool_version: '1',
            arguments: { text: 'synthetic alpha' },
          },
        }
      case 'data_auditor':
        return {
          role: 'data_auditor',
          summary: 'No synthetic provenance finding.',
          finding: 'No synthetic provenance finding.',
        }
      case 'reviewer':
        throw new RuntimeInvariantError(
          'The D1 scripted fixture does not execute a reviewer',
        )
    }
  }
}
