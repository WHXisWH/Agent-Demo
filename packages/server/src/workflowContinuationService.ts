import { createHash } from 'node:crypto'
import {
  FileEventStore,
  RuntimeContextManager,
  RuntimeInvariantError,
  createInitialRuntimeState,
  reduceRuntimeEvent,
  type GateState,
  type RuntimeState,
  type WorkflowCoordinatorIdentity,
  type WorkflowState,
} from '@er-agent/runtime'
import type { RuntimeEvent, WorkflowStage } from '@er-agent/protocol'
import { azCore1GateRegistry } from '@er-agent/az-compat'
import type { ConversationStreamHub } from './conversationStreamHub.js'
import type { AzWorkflowService } from './workflowService.js'

const REQUIRED_CORE1_GATE_CODES = azCore1GateRegistry
  .map(gate => gate.gate_id)
  .sort((left, right) => left.localeCompare(right))
const REQUIRED_CORE1_GATE_COUNT = REQUIRED_CORE1_GATE_CODES.length

export type WorkflowContinuationInput = {
  event_store: FileEventStore
  identity: WorkflowCoordinatorIdentity
  workflow_id: string
  gate_id: string
  gate_code: string
  decision: 'approved' | 'rejected' | 'superseded'
  resolution_event_id: string
  idempotency_key: string
}

export type WorkflowContinuationResult = {
  workflow_id: string
  status:
    | 'advanced'
    | 'already_completed'
    | 'blocked'
    | 'in_progress'
  context_recorded: boolean
}

type ContinuationWorkflowService = Pick<AzWorkflowService, 'advance' | 'pause'>

export type WorkflowContinuationServiceOptions = {
  workflow_service: ContinuationWorkflowService
  stream_hub?: ConversationStreamHub
  clock?: () => string
}

/**
 * Owns the only automatic transition from reviewed Core 1 evidence to Core 2.
 *
 * Browser input is treated only as a wake-up signal. Durable workflow, Gate,
 * stage, and authority events are re-read before any downstream execution.
 */
export class WorkflowContinuationService {
  private readonly clock: () => string
  private readonly inFlight = new Map<string, Promise<WorkflowContinuationResult>>()

  constructor(private readonly options: WorkflowContinuationServiceOptions) {
    this.clock = options.clock ?? (() => new Date().toISOString())
  }

  continueAfterGate(
    input: WorkflowContinuationInput,
  ): Promise<WorkflowContinuationResult> {
    const key = `${input.event_store.rootDirectory}:${input.workflow_id}`
    const existing = this.inFlight.get(key)
    if (existing) return existing
    const operation = this.perform(input).catch(error => {
      this.publishFailure(
        input,
        'Core 2 could not start',
        error instanceof Error ? error.message : 'The continuation failed.',
      )
      throw error
    })
    this.inFlight.set(key, operation)
    void operation.finally(() => {
      if (this.inFlight.get(key) === operation) this.inFlight.delete(key)
    }).catch(() => undefined)
    return operation
  }

  async recoverEligible(
    eventStore: FileEventStore,
    identity: WorkflowCoordinatorIdentity,
  ): Promise<WorkflowContinuationResult[]> {
    const events = await eventStore.read()
    const state = recover(events)
    const eligible = Object.values(state.workflows)
      .filter(workflow =>
        workflow.run_id === identity.run_id &&
        workflow.target_core >= 2 &&
        coreStage(workflow, 'core1').attempt > 0)
      .filter(workflow => {
        const gates = workflowBlockingGates(state, workflow.workflow_id)
        return hasExactCore1GateContract(gates) &&
          gates.every(gate =>
            gate.status === 'resolved' && gate.decision === 'approved')
      })
      .filter(workflow => {
        const core2 = coreStage(workflow, 'core2')
        const needsExecution = workflow.status === 'active' && core2.attempt === 0
        const needsContext = isObserved(core2) &&
          !state.context_entries[contextEntryId(workflow.workflow_id)]
        return needsExecution || needsContext
      })
      .sort((left, right) => left.workflow_id.localeCompare(right.workflow_id))

    const results: WorkflowContinuationResult[] = []
    for (const workflow of eligible) {
      const resolution = lastGateResolution(events, workflow.workflow_id, state)
      if (!resolution) continue
      const gate = state.gates[resolution.payload.gate_id]
      if (!gate?.workflow_id) continue
      results.push(await this.continueAfterGate({
        event_store: eventStore,
        identity,
        workflow_id: workflow.workflow_id,
        gate_id: gate.gate_id,
        gate_code: gate.gate_code,
        decision: resolution.payload.decision,
        resolution_event_id: resolution.event_id,
        idempotency_key: resolution.command?.idempotency_key ??
          `workflow-recovery-${shortHash(resolution.event_id)}`,
      }))
    }
    return results
  }

  private async perform(
    input: WorkflowContinuationInput,
  ): Promise<WorkflowContinuationResult> {
    let events = await input.event_store.read()
    let state = recover(events)
    const workflow = requireWorkflow(state, input)
    validateTrigger(events, state, input)
    const gates = workflowBlockingGates(state, workflow.workflow_id)
    const pending = gates.filter(gate => gate.status === 'pending')
    if (pending.length > 0) {
      const reason = `Core 2 remains stopped because ${pending.length} of ${REQUIRED_CORE1_GATE_COUNT} blocking Core 1 Gates are not approved.`
      if (workflow.status === 'active') {
        await this.options.workflow_service.pause(
          input.event_store,
          input.identity,
          input.workflow_id,
          reason,
        )
      }
      this.publishFailure(input, 'Core 2 is blocked', reason)
      return {
        workflow_id: input.workflow_id,
        status: 'blocked',
        context_recorded: false,
      }
    }
    const invalidGateContract = !hasExactCore1GateContract(gates)
    const refused = gates.find(gate => gate.decision !== 'approved')
    if (invalidGateContract || refused) {
      const reason = invalidGateContract
        ? `Core 2 remains stopped because the durable blocking Gate set does not exactly match ${REQUIRED_CORE1_GATE_CODES.join(', ')}.`
        : `Core 2 remains stopped because Gate ${refused!.gate_code} was ${refused!.decision ?? 'not approved'}.`
      if (workflow.status === 'active') {
        await this.options.workflow_service.pause(
          input.event_store,
          input.identity,
          input.workflow_id,
          reason,
        )
      }
      this.publishFailure(input, 'Core 2 is blocked', reason)
      return {
        workflow_id: input.workflow_id,
        status: 'blocked',
        context_recorded: false,
      }
    }

    const beforeCore2 = coreStage(workflow, 'core2')
    if (isObserved(beforeCore2)) {
      const contextRecorded = await this.recordCore2Context(input, events, state)
      this.publishObservedOutcome(input, beforeCore2, true)
      return {
        workflow_id: input.workflow_id,
        status: 'already_completed',
        context_recorded: contextRecorded,
      }
    }
    if (beforeCore2.attempt > 0 || beforeCore2.status === 'running' ||
      beforeCore2.status === 'paused') {
      this.options.stream_hub?.publishStatus({
        run_id: input.identity.run_id,
        stream_id: streamId(input.workflow_id),
        timestamp: this.clock(),
        status: 'running_tool',
        label: 'Core 2 is already in progress',
        detail: 'The existing durable Core 2 attempt remains authoritative.',
        ...(beforeCore2.task_id ? { task_id: beforeCore2.task_id } : {}),
      })
      return {
        workflow_id: input.workflow_id,
        status: 'in_progress',
        context_recorded: false,
      }
    }
    if (workflow.status !== 'active') {
      throw new RuntimeInvariantError(
        `Workflow is not active after approved Gates: ${workflow.status}`,
      )
    }

    this.options.stream_hub?.publishStatus({
      run_id: input.identity.run_id,
      stream_id: streamId(input.workflow_id),
      timestamp: this.clock(),
      status: 'running_tool',
      label: 'Core 2 analysis is running',
      detail: 'All four Core 1 review decisions are approved. The governed AZ/R Core 2 step is now running.',
    })
    const advance = await this.options.workflow_service.advance(
      input.event_store,
      input.identity,
      input.workflow_id,
    )
    if (advance.status === 'running') {
      return {
        workflow_id: input.workflow_id,
        status: 'in_progress',
        context_recorded: false,
      }
    }
    if (advance.status !== 'advanced' || advance.core_id !== 'core2') {
      events = await input.event_store.read()
      state = recover(events)
      const concurrentWorkflow = requireWorkflow(state, input)
      const concurrentCore2 = coreStage(concurrentWorkflow, 'core2')
      if (isObserved(concurrentCore2)) {
        const contextRecorded = await this.recordCore2Context(input, events, state)
        this.publishObservedOutcome(input, concurrentCore2, true)
        return {
          workflow_id: input.workflow_id,
          status: 'already_completed',
          context_recorded: contextRecorded,
        }
      }
      throw new RuntimeInvariantError(
        `Core 2 continuation returned ${advance.status} instead of advancing Core 2.`,
      )
    }

    events = await input.event_store.read()
    state = recover(events)
    const observedWorkflow = requireWorkflow(state, input)
    const core2 = coreStage(observedWorkflow, 'core2')
    if (!isObserved(core2)) {
      throw new RuntimeInvariantError(
        'Core 2 returned without a durable stage observation.',
      )
    }
    const contextRecorded = await this.recordCore2Context(input, events, state)
    this.publishObservedOutcome(input, core2, false)
    return {
      workflow_id: input.workflow_id,
      status: 'advanced',
      context_recorded: contextRecorded,
    }
  }

  private async recordCore2Context(
    input: WorkflowContinuationInput,
    events: readonly RuntimeEvent[],
    state: RuntimeState,
  ): Promise<boolean> {
    const contextId = contextEntryId(input.workflow_id)
    if (state.context_entries[contextId]) return false
    const workflow = requireWorkflow(state, input)
    const core2 = coreStage(workflow, 'core2')
    const gates = workflowBlockingGates(state, workflow.workflow_id)
    const sourceEventIds = authorityEventIds(
      events,
      workflow.workflow_id,
      core2,
      new Set(gates.map(gate => gate.gate_id)),
    )
    if (sourceEventIds.length === 0) {
      throw new RuntimeInvariantError(
        'Core 2 context cannot be recorded without durable authority events.',
      )
    }
    const content = [
      `Core 2 Builder execution: ${core2.execution_status}.`,
      `Builder-owned Validator: ${core2.validator_status}.`,
      `Data Auditor: ${core2.auditor_status}.`,
      `Formal release: ${core2.formal_release}.`,
      `Registered Core 2 artifacts: ${core2.artifact_ids.length}.`,
      `Approved Core 1 Gates: ${gates.filter(gate => gate.decision === 'approved').length} of ${gates.length}.`,
      `Gate decisions: ${gates.map(gate => `${gate.gate_code}=${gate.decision ?? 'missing'}`).join('; ')}.`,
      ...(core2.reason ? [`Authority reason: ${core2.reason}`] : []),
    ].join(' ')
    const manager = new RuntimeContextManager(input.event_store, {
      clock: this.clock,
    })
    await manager.record({
      ...input.identity,
      timestamp: this.clock(),
      visibility: 'conversation',
    }, {
      context_id: contextId,
      scope: 'run',
      kind: 'task_summary',
      title: 'Core 2 governed authority summary',
      content,
      source: 'deterministic_tool_result',
      visible_to_roles: ['orchestrator', 'worker', 'reviewer', 'data_auditor'],
      source_event_ids: sourceEventIds,
      artifact_ids: core2.artifact_ids.slice(0, 64),
      gate_ids: gates.map(gate => gate.gate_id),
      tags: ['workflow', 'core2', 'post_gate', 'authority_summary'],
      ...(core2.task_id ? { task_id: core2.task_id } : {}),
    })
    return true
  }

  private publishCompletion(
    input: WorkflowContinuationInput,
    core2: WorkflowStage,
    recovered: boolean,
  ): void {
    const release = core2.formal_release === 'released'
      ? 'Formal release is available.'
      : `Formal release remains ${core2.formal_release}.`
    const text = `Core 2 evidence is recorded. Builder: ${core2.execution_status}; Validator: ${core2.validator_status}; Data Auditor: ${core2.auditor_status}. ${release}`
    this.options.stream_hub?.publishStatus({
      run_id: input.identity.run_id,
      stream_id: streamId(input.workflow_id),
      timestamp: this.clock(),
      status: 'completed',
      label: recovered ? 'Core 2 evidence restored' : 'Core 2 evidence is ready',
      detail: release,
      ...(core2.task_id ? { task_id: core2.task_id } : {}),
    })
    this.options.stream_hub?.publishCompleted({
      run_id: input.identity.run_id,
      stream_id: streamId(input.workflow_id),
      timestamp: this.clock(),
      text,
    })
  }

  private publishObservedOutcome(
    input: WorkflowContinuationInput,
    core2: WorkflowStage,
    recovered: boolean,
  ): void {
    if (core2.execution_status === 'failed' || core2.status === 'failed') {
      this.publishFailure(
        input,
        'Core 2 stopped with an error',
        core2.reason ?? 'Core 2 failed before producing governed evidence.',
      )
      return
    }
    this.publishCompletion(input, core2, recovered)
  }

  private publishFailure(
    input: WorkflowContinuationInput,
    label: string,
    message: string,
  ): void {
    this.options.stream_hub?.publishStatus({
      run_id: input.identity.run_id,
      stream_id: streamId(input.workflow_id),
      timestamp: this.clock(),
      status: 'failed',
      label,
      detail: message,
    })
    this.options.stream_hub?.publishFailed({
      run_id: input.identity.run_id,
      stream_id: streamId(input.workflow_id),
      timestamp: this.clock(),
      message,
    })
  }
}

function recover(events: readonly RuntimeEvent[]): RuntimeState {
  return events.reduce(reduceRuntimeEvent, createInitialRuntimeState())
}

function requireWorkflow(
  state: RuntimeState,
  input: WorkflowContinuationInput,
): WorkflowState {
  const workflow = state.workflows[input.workflow_id]
  if (!workflow || workflow.run_id !== input.identity.run_id) {
    throw new RuntimeInvariantError(
      `Workflow does not belong to the continuation run: ${input.workflow_id}`,
    )
  }
  return workflow
}

function validateTrigger(
  events: readonly RuntimeEvent[],
  state: RuntimeState,
  input: WorkflowContinuationInput,
): void {
  const gate = state.gates[input.gate_id]
  const resolution = events.find(event => event.event_id === input.resolution_event_id)
  if (
    !gate ||
    gate.workflow_id !== input.workflow_id ||
    gate.gate_code !== input.gate_code ||
    gate.decision !== input.decision ||
    !resolution ||
    resolution.event_type !== 'gate.resolved' ||
    resolution.run_id !== input.identity.run_id ||
    resolution.payload.gate_id !== input.gate_id ||
    resolution.payload.decision !== input.decision
  ) {
    throw new RuntimeInvariantError(
      'Post-Gate continuation trigger does not match durable Gate evidence.',
    )
  }
}

function workflowBlockingGates(
  state: RuntimeState,
  workflowId: string,
): GateState[] {
  return Object.values(state.gates)
    .filter(gate => gate.workflow_id === workflowId && gate.blocking)
    .sort((left, right) => left.gate_code.localeCompare(right.gate_code))
}

export function hasExactCore1GateContract(
  gates: readonly Pick<GateState, 'gate_code'>[],
): boolean {
  if (gates.length !== REQUIRED_CORE1_GATE_COUNT) return false
  const actual = gates
    .map(gate => gate.gate_code)
    .sort((left, right) => left.localeCompare(right))
  return actual.every((gateCode, index) =>
    gateCode === REQUIRED_CORE1_GATE_CODES[index])
}

function coreStage(
  workflow: WorkflowState,
  coreId: 'core1' | 'core2',
): WorkflowStage {
  const stage = workflow.stages.find(candidate => candidate.core_id === coreId)
  if (!stage) throw new RuntimeInvariantError(`Workflow stage is missing: ${coreId}`)
  return stage
}

function isObserved(stage: WorkflowStage): boolean {
  return stage.attempt > 0 &&
    Boolean(stage.completed_at) &&
    stage.execution_status !== 'pending'
}

function authorityEventIds(
  events: readonly RuntimeEvent[],
  workflowId: string,
  core2: WorkflowStage,
  gateIds: ReadonlySet<string>,
): string[] {
  const taskIds = new Set<string>()
  if (core2.task_id) taskIds.add(core2.task_id)
  const attempt = core2.attempt
  taskIds.add(`tsk_wfl_${workflowId.slice(4)}_core2_validator_${attempt}`)
  taskIds.add(`tsk_wfl_${workflowId.slice(4)}_core2_auditor_${attempt}`)
  return events.filter(event =>
    (event.event_type === 'workflow.stage_observed' &&
      event.payload.workflow_id === workflowId &&
      event.payload.core_id === 'core2') ||
    (event.event_type === 'task.completed' && taskIds.has(event.task_id)) ||
    (event.event_type === 'gate.resolved' && gateIds.has(event.payload.gate_id)))
    .map(event => event.event_id)
    .slice(-32)
}

function lastGateResolution(
  events: readonly RuntimeEvent[],
  workflowId: string,
  state: RuntimeState,
): Extract<RuntimeEvent, { event_type: 'gate.resolved' }> | undefined {
  for (let index = events.length - 1; index >= 0; index -= 1) {
    const event = events[index]
    if (event?.event_type !== 'gate.resolved') continue
    if (state.gates[event.payload.gate_id]?.workflow_id === workflowId) return event
  }
  return undefined
}

function contextEntryId(workflowId: string): string {
  return `ctx_workflow_core2_${shortHash(workflowId)}`
}

function streamId(workflowId: string): string {
  return `cstream_workflow_${shortHash(workflowId)}`
}

function shortHash(value: string): string {
  return createHash('sha256').update(value).digest('hex').slice(0, 24)
}
