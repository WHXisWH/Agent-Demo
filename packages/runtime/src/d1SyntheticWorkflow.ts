import { createHash } from 'node:crypto'
import type { D1TaskPacket, RuntimeCommand } from '@er-agent/protocol'
import {
  D0ToolRuntime,
  type ToolExecutionObservation,
} from '@er-agent/tool-runtime'
import { RuntimeCommandProcessor } from './commandProcessor.js'
import {
  D1ScriptedAgentExecutor,
  type D1AgentExecutionResult,
  type D1AgentExecutor,
} from './d1AgentExecutor.js'
import {
  assembleD1TaskContext,
  authorizeD1TaskCapability,
  selectNextD1Task,
} from './d1TaskRuntime.js'
import { RuntimeInvariantError } from './errors.js'
import type { EventStore } from './fileEventStore.js'
import { reduceRuntimeEvent } from './reducer.js'
import { createInitialRuntimeState } from './state.js'

const identity = {
  project_id: 'prj_d1_synthetic_001',
  run_id: 'run_d1_synthetic_001',
  conversation_id: 'con_d1_synthetic_001',
  correlation_id: 'cor_d1_synthetic_001',
} as const

const coordinatorPacket: D1TaskPacket = {
  schema_version: 1,
  task_id: 'tsk_d1_synthetic_coordinator_001',
  role: 'orchestrator',
  objective: 'Plan one bounded synthetic multi-agent workflow.',
  completion_criteria: ['Release the declared worker task packet.'],
  dependency_task_ids: [],
  input_artifact_ids: [],
  allowed_tools: [],
  write_scopes: [],
  context_budget: {
    max_facts: 2,
    max_characters: 256,
    max_artifact_refs: 0,
  },
}

const workerPacket: D1TaskPacket = {
  schema_version: 1,
  task_id: 'tsk_d1_synthetic_worker_001',
  parent_task_id: coordinatorPacket.task_id,
  role: 'worker',
  objective: 'Produce one bounded synthetic artifact.',
  completion_criteria: ['Return the declared artifact reference.'],
  dependency_task_ids: [coordinatorPacket.task_id],
  input_artifact_ids: [],
  allowed_tools: [{ name: 'echo_text', version: '1' }],
  write_scopes: ['tasks/tsk_d1_synthetic_worker_001/'],
  context_budget: {
    max_facts: 2,
    max_characters: 256,
    max_artifact_refs: 0,
  },
}

const auditorPacket: D1TaskPacket = {
  schema_version: 1,
  task_id: 'tsk_d1_synthetic_auditor_001',
  parent_task_id: coordinatorPacket.task_id,
  role: 'data_auditor',
  objective: 'Review the synthetic artifact without changing it.',
  completion_criteria: ['Emit one structured synthetic finding.'],
  dependency_task_ids: [workerPacket.task_id],
  input_artifact_ids: ['art_d1_synthetic_worker_001'],
  allowed_tools: [],
  write_scopes: [],
  context_budget: {
    max_facts: 2,
    max_characters: 256,
    max_artifact_refs: 1,
  },
}

const packets = [coordinatorPacket, workerPacket, auditorPacket] as const
const artifactId = 'art_d1_synthetic_worker_001' as const
const gateId = 'gat_d1_synthetic_review_001' as const
const finding = 'No synthetic provenance finding.' as const

type ToolRuntime = Pick<D0ToolRuntime, 'execute'>

export type D1SyntheticWorkflowOptions = {
  event_store: EventStore
  tool_runtime?: ToolRuntime
  agent_executor?: D1AgentExecutor
  clock?: () => string
}

export type D1SyntheticWorkflowResult =
  | { status: 'paused'; gate_id: typeof gateId }
  | { status: 'rejected'; gate_id: typeof gateId }
  | {
      status: 'cancelled'
      task_id: string
      reason: 'caller_abort'
    }
  | {
      status: 'completed'
      artifact_id: typeof artifactId
      finding: typeof finding
    }

export class D1SyntheticWorkflow {
  private readonly processor: RuntimeCommandProcessor
  private readonly toolRuntime: ToolRuntime
  private readonly agentExecutor: D1AgentExecutor
  private readonly clock: () => string

  constructor(private readonly options: D1SyntheticWorkflowOptions) {
    this.processor = new RuntimeCommandProcessor(options.event_store)
    this.toolRuntime = options.tool_runtime ?? new D0ToolRuntime()
    this.agentExecutor =
      options.agent_executor ?? new D1ScriptedAgentExecutor()
    this.clock = options.clock ?? (() => new Date().toISOString())
  }

  async runUntilPause(
    signal: AbortSignal = new AbortController().signal,
  ): Promise<D1SyntheticWorkflowResult> {
    await this.ensureInitialized()
    let state = await this.recoverState()

    while (true) {
      const next = selectNextD1Task(state, packets)
      if (!next) break
      try {
        switch (next.role) {
          case 'orchestrator':
            await this.completeCoordinator(signal)
            break
          case 'worker':
            await this.completeWorker(signal)
            break
          case 'data_auditor':
            await this.completeAuditor(signal)
            break
          case 'reviewer':
            throw new RuntimeInvariantError(
              'The D1 synthetic fixture does not declare a reviewer task',
            )
        }
      } catch (error) {
        if (!signal.aborted) throw error
        await this.cancelTask(next.task_id)
        return {
          status: 'cancelled',
          task_id: next.task_id,
          reason: 'caller_abort',
        }
      }
      state = await this.recoverState()
    }

    state = await this.recoverState()
    const cancelled = Object.values(state.tasks).find(
      task => task.status === 'cancelled',
    )
    if (cancelled) {
      return {
        status: 'cancelled',
        task_id: cancelled.task_id,
        reason: 'caller_abort',
      }
    }
    const gate = state.gates[gateId]
    if (!gate) {
      throw new RuntimeInvariantError('The D1 synthetic gate was not created')
    }
    if (gate.status === 'pending') return { status: 'paused', gate_id: gateId }
    if (gate.decision !== 'approved') {
      return { status: 'rejected', gate_id: gateId }
    }
    return { status: 'completed', artifact_id: artifactId, finding }
  }

  async resolveGate(input: {
    decision: 'approved' | 'rejected' | 'superseded'
    rationale: string
    decided_by: string
  }): Promise<void> {
    await this.processor.execute(this.command(
      'cmd_d1_gate_resolve_001',
      'gate.resolve',
      'idem-d1-gate-resolve-001',
      {
        gate_id: gateId,
        decision: input.decision,
        rationale: input.rationale,
        decided_by: input.decided_by,
      },
    ))
  }

  private async ensureInitialized(): Promise<void> {
    await this.processor.execute(this.command(
      'cmd_d1_run_create_001',
      'run.create',
      'idem-d1-run-create-001',
      {
        objective: 'Run one bounded synthetic multi-agent workflow.',
        mode: 'evaluation',
      },
    ))
    for (const [index, packet] of packets.entries()) {
      await this.processor.execute(this.command(
        `cmd_d1_task_create_${(index + 1).toString().padStart(3, '0')}`,
        'task.create',
        `idem-d1-task-create-${(index + 1).toString().padStart(3, '0')}`,
        {
          task_id: packet.task_id,
          objective: packet.objective,
          role: packet.role,
          dependency_task_ids: packet.dependency_task_ids,
          ...(packet.parent_task_id
            ? { parent_task_id: packet.parent_task_id }
            : {}),
          task_packet: packet,
        },
      ))
    }
  }

  private async completeCoordinator(signal: AbortSignal): Promise<void> {
    await this.startTask(
      coordinatorPacket.task_id,
      'agt_d1_synthetic_coordinator_001',
      'atm_d1_synthetic_coordinator_001',
      'coordinator',
    )
    const execution = await this.agentExecutor.execute(
      {
        agent_id: 'agt_d1_synthetic_coordinator_001',
        attempt_id: 'atm_d1_synthetic_coordinator_001',
        task_packet: coordinatorPacket,
        context: assembleD1TaskContext(coordinatorPacket, []),
      },
      { signal },
    )
    assertExecutionRole(execution, 'orchestrator')
    await this.completeTask(
      coordinatorPacket.task_id,
      'agt_d1_synthetic_coordinator_001',
      'atm_d1_synthetic_coordinator_001',
      'coordinator',
      execution.summary,
      [],
    )
  }

  private async completeWorker(signal: AbortSignal): Promise<void> {
    await this.startTask(
      workerPacket.task_id,
      'agt_d1_synthetic_worker_001',
      'atm_d1_synthetic_worker_001',
      'worker',
    )
    const execution = await this.agentExecutor.execute(
      {
        agent_id: 'agt_d1_synthetic_worker_001',
        attempt_id: 'atm_d1_synthetic_worker_001',
        task_packet: workerPacket,
        context: assembleD1TaskContext(workerPacket, []),
      },
      { signal },
    )
    assertExecutionRole(execution, 'worker')
    const relativePath = 'tasks/tsk_d1_synthetic_worker_001/result.txt'
    const capability = authorizeD1TaskCapability(workerPacket, {
      tool: {
        name: execution.tool_call.tool_name,
        version: execution.tool_call.tool_version,
      },
      write_path: relativePath,
    })
    if (!capability.allowed) {
      throw new RuntimeInvariantError(
        `D1 worker capability denied: ${capability.reason}`,
      )
    }
    const observation = await this.toolRuntime.execute(
      execution.tool_call,
      { signal },
    )
    assertSuccessfulObservation(observation)
    const bytes = new TextEncoder().encode(observation.content)
    await this.processor.execute(this.command(
      'cmd_d1_artifact_register_001',
      'artifact.register',
      'idem-d1-artifact-register-001',
      {
        artifact_id: artifactId,
        storage_root: 'task_staging',
        relative_path: relativePath,
        media_type: 'text/plain',
        content_hash: `sha256:${createHash('sha256')
          .update(bytes)
          .digest('hex')}`,
        size_bytes: bytes.byteLength,
        producer_task_id: workerPacket.task_id,
        source_artifact_ids: [],
        validation_requirement: 'not_required',
      },
    ))
    await this.completeTask(
      workerPacket.task_id,
      'agt_d1_synthetic_worker_001',
      'atm_d1_synthetic_worker_001',
      'worker',
      execution.summary,
      [artifactId],
    )
  }

  private async completeAuditor(signal: AbortSignal): Promise<void> {
    await this.startTask(
      auditorPacket.task_id,
      'agt_d1_synthetic_auditor_001',
      'atm_d1_synthetic_auditor_001',
      'auditor',
    )
    const context = assembleD1TaskContext(auditorPacket, [
      {
        fact_id: 'fact_d1_synthetic_artifact_001',
        text: 'The worker produced one deterministic synthetic artifact.',
        source: 'deterministic_tool_result',
        visible_to_roles: ['data_auditor'],
        artifact_ids: [artifactId],
      },
    ])
    const execution = await this.agentExecutor.execute(
      {
        agent_id: 'agt_d1_synthetic_auditor_001',
        attempt_id: 'atm_d1_synthetic_auditor_001',
        task_packet: auditorPacket,
        context,
      },
      { signal },
    )
    assertExecutionRole(execution, 'data_auditor')
    if (!('finding' in execution) || execution.finding !== finding) {
      throw new RuntimeInvariantError('The D1 synthetic finding changed')
    }
    await this.completeTask(
      auditorPacket.task_id,
      'agt_d1_synthetic_auditor_001',
      'atm_d1_synthetic_auditor_001',
      'auditor',
      execution.summary,
      [],
    )
    await this.processor.execute(this.command(
      'cmd_d1_gate_request_001',
      'gate.request',
      'idem-d1-gate-request-001',
      {
        gate_id: gateId,
        gate_code: 'D1_SYNTHETIC_REVIEW',
        prompt: 'Approve the bounded synthetic multi-agent result.',
        blocking: true,
      },
    ))
  }

  private async startTask(
    taskId: string,
    agentId: string,
    attemptId: string,
    key: string,
  ): Promise<void> {
    await this.processor.execute(this.command(
      `cmd_d1_${key}_start_001`,
      'task.start',
      `idem-d1-${key}-start-001`,
      { task_id: taskId, agent_id: agentId, attempt_id: attemptId },
    ))
  }

  private async completeTask(
    taskId: string,
    agentId: string,
    attemptId: string,
    key: string,
    summary: string,
    artifactIds: string[],
  ): Promise<void> {
    await this.processor.execute(this.command(
      `cmd_d1_${key}_complete_001`,
      'task.complete',
      `idem-d1-${key}-complete-001`,
      {
        task_id: taskId,
        agent_id: agentId,
        attempt_id: attemptId,
        summary,
        artifact_ids: artifactIds,
      },
    ))
  }

  private async cancelTask(taskId: string): Promise<void> {
    const key = taskId.replace(/^tsk_d1_synthetic_/, '').replace(/_001$/, '')
    await this.processor.execute(this.command(
      `cmd_d1_${key}_cancel_001`,
      'task.cancel',
      `idem-d1-${key}-cancel-001`,
      { task_id: taskId, reason: 'caller_abort' },
    ))
  }

  private command(
    commandId: string,
    commandType: RuntimeCommand['command_type'],
    idempotencyKey: string,
    payload: object,
  ): unknown {
    return {
      schema_version: 1,
      command_id: commandId,
      command_type: commandType,
      timestamp: this.clock(),
      ...identity,
      idempotency_key: idempotencyKey,
      visibility: 'internal',
      payload,
    }
  }

  private async recoverState() {
    return (await this.options.event_store.read()).reduce(
      reduceRuntimeEvent,
      createInitialRuntimeState(),
    )
  }
}

function assertSuccessfulObservation(
  observation: ToolExecutionObservation,
): asserts observation is ToolExecutionObservation & { is_error: false } {
  if (observation.is_error) {
    throw new RuntimeInvariantError('The D1 synthetic tool failed')
  }
}

function assertExecutionRole<Role extends D1AgentExecutionResult['role']>(
  execution: D1AgentExecutionResult,
  role: Role,
): asserts execution is Extract<D1AgentExecutionResult, { role: Role }> {
  if (execution.role !== role) {
    throw new RuntimeInvariantError(
      `D1 agent execution returned the wrong role: ${execution.role}`,
    )
  }
}
