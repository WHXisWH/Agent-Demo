import {
  azCore1GateRegistry,
  azCore1WorkflowStartV1Definition,
} from '@er-agent/az-compat'
import {
  modelToolResultMessageSchema,
  stageFor,
  type ModelToolCall,
  type RuntimeEvent,
} from '@er-agent/protocol'
import {
  createInitialRuntimeState,
  reduceRuntimeEvent,
  type FileEventStore,
  type GateState,
  type WorkflowCoordinatorIdentity,
  type WorkflowState,
} from '@er-agent/runtime'
import type {
  ToolExecutionObservation,
  ToolExecutionOptions,
} from '@er-agent/tool-runtime'
import type { PipelineStudy } from './pipelineRunService.js'
import type { AzWorkflowService } from './workflowService.js'

const TARGET_CORE = 2 as const
const EXECUTION_POLICY = 'stepwise' as const

export { azCore1WorkflowStartV1Definition }

type Core1WorkflowService = Pick<AzWorkflowService, 'start' | 'advance'>

export type AzCore1WorkflowStartToolRuntimeOptions = {
  event_store: FileEventStore
  identity: WorkflowCoordinatorIdentity
  workflow_service: Core1WorkflowService
  workflow_id: string
  study: Pick<PipelineStudy, 'study_key' | 'fixture'>
  objective: string
  mode: 'formal' | 'evaluation'
}

type Core1WorkflowObservation = {
  status: 'waiting_for_gate_decisions' | 'gate_decisions_recorded'
  workflow_id: string
  stage: 'core1'
  authority: {
    builder: {
      source: 'AZ/R pinned Builder'
      execution_status: string
      task_id: string
    }
    validator: {
      source: 'builder-owned Validator'
      status: string
    }
    data_auditor: {
      source: 'Data Auditor'
      status: string
      formal_release: string
    }
  }
  evidence: {
    artifact_count: number
    disposition: 'ready_for_gate_review'
  }
  gates: {
    durable: true
    required_count: number
    pending_count: number
    gate_codes: string[]
  }
  core2_not_started: true
  next_action: string
}

type ToolFailureCode =
  | 'tool_not_allowed'
  | 'invalid_tool_arguments'
  | 'tool_cancelled'
  | 'workflow_start_failed'
  | 'workflow_contract_mismatch'
  | 'core1_advance_failed'
  | 'core1_stage_not_observed'
  | 'core1_stage_failed'
  | 'core1_gate_contract_missing'
  | 'core2_already_started'

class Core1WorkflowToolFailure extends Error {
  constructor(
    readonly code: ToolFailureCode,
    readonly detail?: string,
  ) {
    super(code)
    this.name = 'Core1WorkflowToolFailure'
  }
}

/**
 * Model-facing boundary for the first durable workflow step.
 *
 * The injected workflow identifier is the idempotency boundary. Repeated tool
 * calls reuse the same durable workflow and never advance an already observed
 * Core 1 stage. Gate resolution and Core 2 execution remain outside this tool.
 */
export class AzCore1WorkflowStartToolRuntime {
  private inFlight: Promise<Core1WorkflowObservation> | undefined

  constructor(private readonly options: AzCore1WorkflowStartToolRuntimeOptions) {}

  async execute(
    call: ModelToolCall,
    executionOptions: ToolExecutionOptions,
  ): Promise<ToolExecutionObservation> {
    if (executionOptions.signal.aborted) {
      return errorObservation(call, 'tool_cancelled')
    }
    if (
      call.tool_name !== azCore1WorkflowStartV1Definition.name ||
      call.tool_version !== azCore1WorkflowStartV1Definition.version
    ) {
      return errorObservation(call, 'tool_not_allowed')
    }
    if (
      Object.keys(call.arguments).length !== 1 ||
      call.arguments.stage !== 'core1'
    ) {
      return errorObservation(call, 'invalid_tool_arguments')
    }

    const operation = this.inFlight ?? this.begin(executionOptions.signal)
    try {
      const result = await operation
      return observation(call, result, false)
    } catch (error) {
      const failure = error instanceof Core1WorkflowToolFailure
        ? error
        : new Core1WorkflowToolFailure('core1_advance_failed')
      return errorObservation(call, failure.code, failure.detail)
    }
  }

  private begin(signal: AbortSignal): Promise<Core1WorkflowObservation> {
    const operation = this.startOrReuseCore1(signal)
    this.inFlight = operation
    void operation.finally(() => {
      if (this.inFlight === operation) this.inFlight = undefined
    }).catch(() => undefined)
    return operation
  }

  private async startOrReuseCore1(
    signal: AbortSignal,
  ): Promise<Core1WorkflowObservation> {
    if (signal.aborted) throw new Core1WorkflowToolFailure('tool_cancelled')

    let workflow: WorkflowState
    try {
      workflow = await this.options.workflow_service.start(
        this.options.event_store,
        this.options.identity,
        {
          workflow_id: this.options.workflow_id,
          objective: this.options.objective,
          mode: this.options.mode,
          study_key: this.options.study.study_key,
          target_core: TARGET_CORE,
          execution_policy: EXECUTION_POLICY,
        },
      )
    } catch {
      throw new Core1WorkflowToolFailure('workflow_start_failed')
    }
    assertWorkflowContract(workflow, this.options)

    const initialCore1 = stageFor(workflow.stages, 'core1')
    assertCore2NotStarted(workflow, [])
    if (initialCore1.attempt === 0) {
      if (signal.aborted) throw new Core1WorkflowToolFailure('tool_cancelled')
      let result: Awaited<ReturnType<Core1WorkflowService['advance']>>
      try {
        // Exactly one coordinator advance is permitted here. For a new
        // workflow this is Core 1; subsequent tool calls skip this branch.
        result = await this.options.workflow_service.advance(
          this.options.event_store,
          this.options.identity,
          this.options.workflow_id,
        )
      } catch {
        throw new Core1WorkflowToolFailure('core1_advance_failed')
      }
      if (result.status !== 'advanced' || result.core_id !== 'core1') {
        throw new Core1WorkflowToolFailure(
          'core1_advance_failed',
          `Coordinator returned ${result.status} instead of advancing Core 1.`,
        )
      }
    }

    if (signal.aborted) throw new Core1WorkflowToolFailure('tool_cancelled')
    const events = await this.options.event_store.read()
    const state = events.reduce(reduceRuntimeEvent, createInitialRuntimeState())
    const observedWorkflow = state.workflows[this.options.workflow_id]
    if (!observedWorkflow) {
      throw new Core1WorkflowToolFailure('workflow_contract_mismatch')
    }
    assertWorkflowContract(observedWorkflow, this.options)
    assertCore2NotStarted(observedWorkflow, events)

    const core1 = stageFor(observedWorkflow.stages, 'core1')
    if (core1.attempt < 1 || !core1.task_id || !core1.completed_at) {
      throw new Core1WorkflowToolFailure('core1_stage_not_observed')
    }
    const gates = typedDurableCore1Gates(
      Object.values(state.gates),
      this.options.workflow_id,
    )
    if (core1.execution_status === 'failed' || core1.status === 'failed') {
      throw new Core1WorkflowToolFailure('core1_stage_failed')
    }
    const pendingCount = gates.filter(gate => gate.status === 'pending').length
    return {
      status: pendingCount > 0
        ? 'waiting_for_gate_decisions'
        : 'gate_decisions_recorded',
      workflow_id: this.options.workflow_id,
      stage: 'core1',
      authority: {
        builder: {
          source: 'AZ/R pinned Builder',
          execution_status: core1.execution_status,
          task_id: core1.task_id,
        },
        validator: {
          source: 'builder-owned Validator',
          status: core1.validator_status,
        },
        data_auditor: {
          source: 'Data Auditor',
          status: core1.auditor_status,
          formal_release: core1.formal_release,
        },
      },
      evidence: {
        artifact_count: core1.artifact_ids.length,
        disposition: 'ready_for_gate_review',
      },
      gates: {
        durable: true,
        required_count: azCore1GateRegistry.length,
        pending_count: pendingCount,
        gate_codes: gates.map(gate => gate.gate_code),
      },
      core2_not_started: true,
      next_action: pendingCount > 0
        ? 'Wait for the user to submit the typed Core 1 Gate decisions. Do not start Core 2.'
        : 'Gate decisions are recorded. The durable coordinator must independently re-check them before Core 2 can start.',
    }
  }
}

function assertWorkflowContract(
  workflow: WorkflowState,
  options: AzCore1WorkflowStartToolRuntimeOptions,
): void {
  if (
    workflow.workflow_id !== options.workflow_id ||
    workflow.run_id !== options.identity.run_id ||
    workflow.objective !== options.objective ||
    workflow.mode !== options.mode ||
    workflow.fixture !== options.study.fixture ||
    workflow.target_core !== TARGET_CORE ||
    workflow.execution_policy !== EXECUTION_POLICY
  ) {
    throw new Core1WorkflowToolFailure('workflow_contract_mismatch')
  }
}

function assertCore2NotStarted(
  workflow: WorkflowState,
  events: readonly RuntimeEvent[],
): void {
  const core2 = stageFor(workflow.stages, 'core2')
  const hasCore2StartEvent = events.some(event =>
    event.event_type === 'workflow.stage_started' &&
    event.payload.workflow_id === workflow.workflow_id &&
    event.payload.core_id === 'core2')
  if (core2.attempt > 0 || core2.started_at || hasCore2StartEvent) {
    throw new Core1WorkflowToolFailure('core2_already_started')
  }
}

function typedDurableCore1Gates(
  gates: readonly GateState[],
  workflowId: string,
): GateState[] {
  const workflowGates = gates.filter(gate => gate.workflow_id === workflowId)
  const validated: GateState[] = []
  const missing: string[] = []
  for (const definition of azCore1GateRegistry) {
    const gate = workflowGates.find(candidate =>
      candidate.gate_code === definition.gate_id)
    const optionsMatch = gate?.options?.length === definition.options.length &&
      definition.options.every(expected => gate.options?.some(candidate =>
        candidate.option_id === expected.option_id &&
        candidate.label === expected.label &&
        candidate.description === expected.description &&
        candidate.decision === expected.decision))
    if (
      !gate ||
      !gate.blocking ||
      gate.prompt !== definition.prompt ||
      !optionsMatch
    ) {
      missing.push(definition.gate_id)
      continue
    }
    validated.push(gate)
  }
  if (missing.length > 0 || workflowGates.length !== azCore1GateRegistry.length) {
    throw new Core1WorkflowToolFailure(
      'core1_gate_contract_missing',
      `Typed durable Core 1 Gates are missing or invalid: ${missing.join(', ') || 'unexpected Gate set'}.`,
    )
  }
  return validated
}

function errorObservation(
  call: ModelToolCall,
  code: ToolFailureCode,
  detail?: string,
): ToolExecutionObservation {
  return observation(call, {
    error: {
      code,
      ...(detail ? { detail } : {}),
    },
  }, true)
}

function observation(
  call: ModelToolCall,
  content: Core1WorkflowObservation | {
    error: { code: ToolFailureCode; detail?: string }
  },
  isError: boolean,
): ToolExecutionObservation {
  return modelToolResultMessageSchema.parse({
    role: 'tool',
    tool_call_id: call.tool_call_id,
    content: JSON.stringify(content),
    is_error: isError,
  })
}
