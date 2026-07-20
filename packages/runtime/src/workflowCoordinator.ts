import { createHash } from 'node:crypto'
import {
  d1TaskPacketSchema,
  initialWorkflowStages,
  stageFor,
  type RuntimeCommand,
  type GateOption,
  type WorkflowCoreId,
  type WorkflowStatePayload,
} from '@er-agent/protocol'
import { RuntimeInvariantError } from './errors.js'
import type { CommandCommitResult, EventStore } from './fileEventStore.js'
import { reduceRuntimeEvent } from './reducer.js'
import { createInitialRuntimeState, type RuntimeState, type WorkflowState } from './state.js'
import { RuntimeCommandProcessor } from './commandProcessor.js'

export type WorkflowArtifactInput = {
  artifact_id: string
  storage_root: 'run_intermediate' | 'task_staging'
  relative_path: string
  media_type: string
  content_hash: string
  size_bytes: number
  validation_requirement: 'required' | 'not_required'
  source_artifact_ids?: string[]
}

export type WorkflowStageExecution = {
  execution_status:
    | 'ran'
    | 'ran_after_block_for_scaffold_eval'
    | 'needs_review'
    | 'blocked_by_missing_source'
    | 'blocked_by_auditor'
    | 'failed'
    | 'unknown'
  validator_status: 'passed' | 'failed' | 'needs_review' | 'unknown'
  auditor_status: 'passed' | 'blocked' | 'needs_review' | 'unknown'
  formal_release: 'released' | 'evaluation_only' | 'blocked' | 'not_applicable'
  reason?: string
  artifacts: WorkflowArtifactInput[]
  gates?: Array<{
    gate_code: string
    prompt: string
    blocking: boolean
    options?: readonly GateOption[]
  }>
}

export type WorkflowStageRunner = (input: {
  run_id: string
  workflow_id: string
  core_id: WorkflowCoreId
  attempt: number
  task_id: string
  attempt_id: string
  mode: 'formal' | 'evaluation'
  fixture: WorkflowStatePayload['fixture']
  signal: AbortSignal
}) => Promise<WorkflowStageExecution>

export type WorkflowCoordinatorIdentity = {
  project_id: string
  run_id: string
  conversation_id: string
  correlation_id: string
}

export type WorkflowAdvanceResult =
  | { status: 'advanced'; core_id: WorkflowCoreId; execution: WorkflowStageExecution }
  | { status: 'waiting_gate'; core_id: WorkflowCoreId; gate_id: string }
  | { status: 'running'; core_id: WorkflowCoreId }
  | { status: 'blocked' | 'completed' | 'paused' | 'cancelled' | 'failed' }

export type WorkflowCoordinatorOptions = {
  event_store: EventStore
  identity: WorkflowCoordinatorIdentity
  runner: WorkflowStageRunner
  required_core1_gate_codes?: readonly string[]
  clock?: () => string
  id_factory?: (prefix: 'task' | 'attempt' | 'command') => string
}

/**
 * Durable coordinator for the AZ Core 1-6 dependency spine.
 *
 * The coordinator owns release ordering and lifecycle only. AZ/R remains the
 * authority for execution, validators, Data Auditor findings, and artifacts;
 * the runner callback must return those observations without reinterpretation.
 */
export class WorkflowCoordinator {
  private readonly processor: RuntimeCommandProcessor
  private readonly clock: () => string
  private readonly idFactory: (prefix: 'task' | 'attempt' | 'command') => string

  constructor(private readonly options: WorkflowCoordinatorOptions) {
    this.processor = new RuntimeCommandProcessor(options.event_store)
    this.clock = options.clock ?? (() => new Date().toISOString())
    this.idFactory = options.id_factory ?? (prefix => {
      const suffix = Math.random().toString(36).slice(2, 14)
      return prefix === 'task'
        ? `tsk_wfl_${suffix}`
        : prefix === 'attempt'
          ? `atm_wfl_${suffix}`
          : `cmd_wfl_${suffix}`
    })
  }

  async start(input: {
    workflow_id: string
    objective: string
    mode: 'formal' | 'evaluation'
    fixture: WorkflowStatePayload['fixture']
    target_core: number
    execution_policy: 'stepwise' | 'full_auto'
  }): Promise<WorkflowState> {
    const state = await this.recover()
    const existing = state.workflows[input.workflow_id]
    if (existing) {
      assertCompatibleWorkflowStart(existing, this.options.identity, input)
      return existing
    }
    await this.execute('workflow.start', {
      workflow_id: input.workflow_id,
      objective: input.objective,
      mode: input.mode,
      fixture: input.fixture,
      target_core: input.target_core,
      execution_policy: input.execution_policy,
    }, `start-${input.workflow_id}`)
    const next = await this.recover()
    return this.requireWorkflow(next, input.workflow_id)
  }

  async advance(
    workflowId: string,
    signal: AbortSignal = new AbortController().signal,
  ): Promise<WorkflowAdvanceResult> {
    let state = await this.recover()
    const workflow = this.requireWorkflow(state, workflowId)
    if (workflow.status !== 'active') return { status: workflow.status }
    const running = workflow.stages.find(stage => stage.status === 'running')
    if (running) return { status: 'running', core_id: running.core_id }
    const stage = workflow.stages.find(candidate =>
      candidate.status === 'ready' &&
      Number(candidate.core_id.slice(4)) <= workflow.target_core)
    if (!stage) {
      return { status: workflow.status === 'active' ? 'paused' : workflow.status }
    }
    const workflowGates = Object.values(state.gates).filter(gate =>
      gate.run_id === workflow.run_id &&
      gate.blocking &&
      gate.workflow_id === workflow.workflow_id)
    const refusedGate = workflowGates.find(gate =>
      gate.status === 'resolved' && gate.decision !== 'approved')
    if (refusedGate) {
      const reason = `Blocking Gate ${refusedGate.gate_code} was ${refusedGate.decision ?? 'not approved'}; downstream execution remains stopped.`
      await this.pause(workflowId, reason)
      return { status: 'paused' }
    }
    const blockingGate = workflowGates.find(gate => gate.status === 'pending')
    if (blockingGate) {
      return { status: 'waiting_gate', core_id: stage.core_id, gate_id: blockingGate.gate_id }
    }

    const attempt = stage.attempt + 1
    const taskId = this.taskId(workflowId, stage.core_id, attempt)
    const attemptId = this.attemptId(workflowId, stage.core_id, attempt)
    await this.createTask({
      schema_version: 1,
      task_id: taskId,
      role: 'worker',
      objective: `Execute AZ ${stage.core_id} through the declared builder-owned path.`,
      dependency_task_ids: this.previousTaskDependencies(state, workflow, stage.core_id),
      input_artifact_ids: this.previousStageArtifacts(state, workflow, stage.core_id),
      allowed_tools: [{ name: 'az_core_stage', version: '1' }],
      write_scopes: ['intermediate/', 'outputs/', 'analysis/', 'config/'],
      completion_criteria: [
        'Invoke the pinned AZ/R Core entrypoint for the declared Core.',
        'Return only registered artifacts and validator/Auditor observations.',
      ],
      context_budget: { max_facts: 64, max_characters: 65_536, max_artifact_refs: 64 },
    })
    await this.execute('task.start', {
      task_id: taskId,
      agent_id: this.agentId(workflowId, stage.core_id),
      attempt_id: attemptId,
    }, `${workflowId}-${stage.core_id}-${attempt}-task-start`)
    const stageClaim = await this.execute('workflow.stage.start', {
      workflow_id: workflowId,
      core_id: stage.core_id,
      task_id: taskId,
      attempt_id: attemptId,
    }, `${workflowId}-${stage.core_id}-${attempt}-stage-start`)
    if (stageClaim.deduplicated) {
      // The durable stage-start event is the exclusive runner claim. Another
      // coordinator already owns (or owned) this attempt, so this caller must
      // never invoke the external runner even if its initial read was stale.
      return { status: 'running', core_id: stage.core_id }
    }

    let execution: WorkflowStageExecution
    try {
      execution = await this.options.runner({
        run_id: workflow.run_id,
        workflow_id: workflow.workflow_id,
        core_id: stage.core_id,
        attempt,
        task_id: taskId,
        attempt_id: attemptId,
        mode: workflow.mode,
        fixture: workflow.fixture,
        signal,
      })
    } catch (error) {
      execution = {
        execution_status: 'failed',
        validator_status: 'unknown',
        auditor_status: 'unknown',
        formal_release: 'blocked',
        reason: error instanceof Error ? error.message : String(error),
        artifacts: [],
      }
    }

    const invalidRequiredGates = stage.core_id === 'core1' &&
      workflow.target_core > 1 &&
      !isCompleteCore1GateSet(
        execution.gates,
        this.options.required_core1_gate_codes,
      )
    const invalidObservation = execution.execution_status !== 'failed' && (
      execution.execution_status === 'unknown' ||
      execution.validator_status === 'unknown' ||
      execution.validator_status === 'failed' ||
      execution.auditor_status === 'unknown')
    if (invalidRequiredGates || invalidObservation) {
      execution = {
        ...execution,
        execution_status: 'failed',
        formal_release: 'blocked',
        reason: invalidRequiredGates
          ? 'Core 1 did not produce exactly four unique, blocking, typed review Gates; downstream execution is fail-closed.'
          : 'The builder, Validator, or Data Auditor returned an unknown or failed authority status; downstream execution is fail-closed.',
        gates: [],
      }
    }

    for (const artifact of execution.artifacts) {
      await this.execute('artifact.register', {
        artifact_id: artifact.artifact_id,
        storage_root: artifact.storage_root,
        relative_path: artifact.relative_path,
        media_type: artifact.media_type,
        content_hash: artifact.content_hash,
        size_bytes: artifact.size_bytes,
        producer_task_id: taskId,
        source_artifact_ids: artifact.source_artifact_ids ?? [],
        validation_requirement: artifact.validation_requirement,
      }, `${workflowId}-${stage.core_id}-${attempt}-artifact-${artifact.artifact_id}`)
    }
    await this.completeTask(taskId, this.agentId(workflowId, stage.core_id), attemptId,
      `Builder execution ${execution.execution_status}.`, execution.artifacts.map(artifact => artifact.artifact_id),
      `${workflowId}-${stage.core_id}-${attempt}-builder-complete`)
    const validatorTaskId = this.taskId(workflowId, `${stage.core_id}_validator`, attempt)
    await this.createTask({
      schema_version: 1,
      task_id: validatorTaskId,
      role: 'reviewer',
      objective: `Run builder-owned validators for ${stage.core_id}; do not infer correctness from model text.`,
      dependency_task_ids: [taskId],
      input_artifact_ids: execution.artifacts.map(artifact => artifact.artifact_id).slice(0, 64),
      allowed_tools: [{ name: 'az_core_stage_validator', version: '1' }],
      write_scopes: ['intermediate/', 'outputs/'],
      completion_criteria: ['Record the validator outcome and evidence references.'],
      context_budget: { max_facts: 32, max_characters: 32_768, max_artifact_refs: 64 },
    })
    const validatorAgent = this.agentId(workflowId, `${stage.core_id}_validator`)
    const validatorAttempt = this.attemptId(workflowId, `${stage.core_id}_validator`, attempt)
    await this.execute('task.start', { task_id: validatorTaskId, agent_id: validatorAgent, attempt_id: validatorAttempt }, `${workflowId}-${stage.core_id}-${attempt}-validator-start`)
    const validationOutcome = execution.validator_status === 'passed'
      ? 'passed' as const
      : 'failed' as const
    const validatorContentHash = `sha256:${createHash('sha256')
      .update(`az_core_stage_validator@1:${stage.core_id}`)
      .digest('hex')}`
    for (const artifact of execution.artifacts) {
      if (artifact.validation_requirement !== 'required') continue
      await this.execute('artifact.validation.record', {
        artifact_id: artifact.artifact_id,
        validation_id: `val_wfl_${hash(`${workflowId}:${stage.core_id}:${attempt}:${artifact.artifact_id}`)}`,
        validator: {
          name: 'az_core_stage_validator',
          version: '1',
          content_hash: validatorContentHash,
        },
        authority: 'builder_owned',
        outcome: validationOutcome,
        summary: `Builder-owned validator outcome for ${stage.core_id}: ${execution.validator_status}.`,
        evidence_artifact_ids: [],
      }, `${workflowId}-${stage.core_id}-${attempt}-validation-${artifact.artifact_id}`)
    }
    await this.completeTask(validatorTaskId, validatorAgent, validatorAttempt,
      `Validator outcome: ${execution.validator_status}.`, [], `${workflowId}-${stage.core_id}-${attempt}-validator-complete`)
    const auditorTaskId = this.taskId(workflowId, `${stage.core_id}_auditor`, attempt)
    await this.createTask({
      schema_version: 1,
      task_id: auditorTaskId,
      role: 'data_auditor',
      objective: `Audit the ${stage.core_id} handoff and decide whether downstream release is permitted.`,
      dependency_task_ids: [validatorTaskId],
      input_artifact_ids: execution.artifacts.map(artifact => artifact.artifact_id).slice(0, 64),
      allowed_tools: [{ name: 'az_data_auditor', version: '1' }],
      write_scopes: ['intermediate/audit/'],
      completion_criteria: ['Record aggregate audit status and blocking reason.'],
      context_budget: { max_facts: 32, max_characters: 32_768, max_artifact_refs: 64 },
    })
    const auditorAgent = this.agentId(workflowId, `${stage.core_id}_auditor`)
    const auditorAttempt = this.attemptId(workflowId, `${stage.core_id}_auditor`, attempt)
    await this.execute('task.start', { task_id: auditorTaskId, agent_id: auditorAgent, attempt_id: auditorAttempt }, `${workflowId}-${stage.core_id}-${attempt}-auditor-start`)
    await this.completeTask(auditorTaskId, auditorAgent, auditorAttempt,
      `Data Auditor outcome: ${execution.auditor_status}.`, [], `${workflowId}-${stage.core_id}-${attempt}-auditor-complete`)
    const preObservationState = await this.recover()
    for (const gate of execution.gates ?? []) {
      const gateId = this.gateId(workflowId, gate.gate_code)
      const existingGate = Object.values(preObservationState.gates).find(candidate =>
        candidate.gate_id === gateId)
      if (existingGate) continue
      await this.execute('gate.request', {
        gate_id: gateId,
        workflow_id: workflowId,
        gate_code: gate.gate_code,
        prompt: gate.prompt,
        blocking: gate.blocking,
        ...(gate.options ? { options: [...gate.options] } : {}),
      }, `${workflowId}-${stage.core_id}-${attempt}-gate-${gate.gate_code}`)
    }
    await this.execute('workflow.stage.observe', {
      workflow_id: workflowId,
      core_id: stage.core_id,
      task_id: taskId,
      attempt_id: attemptId,
      execution_status: execution.execution_status,
      validator_status: execution.validator_status,
      auditor_status: execution.auditor_status,
      formal_release: execution.formal_release,
      ...(execution.reason ? { reason: execution.reason } : {}),
      artifact_ids: execution.artifacts.map(artifact => artifact.artifact_id),
      artifact_names: execution.artifacts.map(artifact => artifact.relative_path),
    }, `${workflowId}-${stage.core_id}-${attempt}-stage-observe`)
    state = await this.recover()
    const nextWorkflow = this.requireWorkflow(state, workflowId)
    return {
      status: 'advanced',
      core_id: stage.core_id,
      execution,
    }
  }

  async runUntilPause(
    workflowId: string,
    signal: AbortSignal = new AbortController().signal,
  ): Promise<WorkflowState> {
    for (let count = 0; count < 6; count += 1) {
      if (signal.aborted) {
        await this.cancel(workflowId, 'caller_abort')
        break
      }
      const result = await this.advance(workflowId, signal)
      if (result.status !== 'advanced') break
    }
    const state = await this.recover()
    return this.requireWorkflow(state, workflowId)
  }

  async pause(workflowId: string, reason: string): Promise<void> {
    await this.execute('workflow.pause', { workflow_id: workflowId, reason }, `pause-${workflowId}-${hash(reason)}`)
  }

  async resume(workflowId: string): Promise<void> {
    await this.execute('workflow.resume', { workflow_id: workflowId }, `resume-${workflowId}`)
  }

  async cancel(workflowId: string, reason: string): Promise<void> {
    await this.execute('workflow.cancel', { workflow_id: workflowId, reason }, `cancel-${workflowId}-${hash(reason)}`)
  }

  async retry(workflowId: string, coreId: WorkflowCoreId, rationale: string): Promise<void> {
    await this.execute('workflow.retry', { workflow_id: workflowId, core_id: coreId, rationale }, `retry-${workflowId}-${coreId}-${hash(rationale)}`)
  }

  /** Mark a stage left running by a crashed coordinator as paused and resumable. */
  async recoverInterrupted(workflowId: string): Promise<void> {
    const state = await this.recover()
    const workflow = this.requireWorkflow(state, workflowId)
    if (workflow.status !== 'active' || !workflow.stages.some(stage => stage.status === 'running')) return
    await this.pause(workflowId, 'Coordinator restart recovered an interrupted stage; explicit resume is required.')
  }

  private async createTask(packetInput: Parameters<typeof d1TaskPacketSchema.parse>[0]): Promise<void> {
    const packet = d1TaskPacketSchema.parse(packetInput)
    await this.execute('task.create', {
      task_id: packet.task_id,
      objective: packet.objective,
      role: packet.role,
      dependency_task_ids: packet.dependency_task_ids,
      task_packet: packet,
      ...(packet.parent_task_id ? { parent_task_id: packet.parent_task_id } : {}),
    }, `task-create-${packet.task_id}`)
  }

  private async completeTask(taskId: string, agentId: string, attemptId: string, summary: string, artifactIds: string[], key: string): Promise<void> {
    await this.execute('task.complete', {
      task_id: taskId,
      agent_id: agentId,
      attempt_id: attemptId,
      summary,
      artifact_ids: artifactIds,
    }, key)
  }

  private async execute(
    commandType: RuntimeCommand['command_type'],
    payload: object,
    idempotencySuffix: string,
  ): Promise<CommandCommitResult> {
    return this.processor.execute({
      schema_version: 1,
      command_id: this.commandId(commandType),
      command_type: commandType,
      timestamp: this.clock(),
      ...this.options.identity,
      idempotency_key: `wfl-${idempotencySuffix}`,
      visibility: 'internal',
      payload,
    })
  }

  private async recover(): Promise<RuntimeState> {
    return (await this.options.event_store.read()).reduce(
      reduceRuntimeEvent,
      createInitialRuntimeState(),
    )
  }

  private requireWorkflow(state: RuntimeState, workflowId: string): WorkflowState {
    const workflow = state.workflows[workflowId]
    if (!workflow) throw new RuntimeInvariantError(`Workflow does not exist: ${workflowId}`)
    return workflow
  }

  private previousStageArtifacts(state: RuntimeState, workflow: WorkflowState, coreId: WorkflowCoreId): string[] {
    const index = Number(coreId.slice(4))
    if (index === 1) return []
    return stageFor(workflow.stages, `core${index - 1}` as WorkflowCoreId).artifact_ids
      .filter(artifactId => state.artifacts[artifactId]?.run_id === workflow.run_id)
      .slice(0, 64)
  }

  private previousTaskDependencies(state: RuntimeState, workflow: WorkflowState, coreId: WorkflowCoreId): string[] {
    const index = Number(coreId.slice(4))
    if (index === 1) return []
    const previous = stageFor(workflow.stages, `core${index - 1}` as WorkflowCoreId)
    return previous.task_id && state.tasks[previous.task_id]?.status === 'completed' ? [previous.task_id] : []
  }

  private taskId(workflowId: string, coreId: string, attempt: number): string {
    return `tsk_wfl_${workflowId.slice(4)}_${coreId}_${attempt}`
  }

  private attemptId(workflowId: string, coreId: string, attempt: number): string {
    return `atm_wfl_${workflowId.slice(4)}_${coreId}_${attempt}`
  }

  private agentId(workflowId: string, role: string): string {
    return `agt_wfl_${workflowId.slice(4)}_${role}`
  }

  private gateId(workflowId: string, gateCode: string): string {
    return `gat_wfl_${workflowId.slice(4)}_${gateCode.toLowerCase()}`
  }

  private commandId(commandType: string): string {
    const prefix = commandType.replaceAll('.', '_')
    return `cmd_wfl_${prefix}_${this.idFactory('command').slice(-12)}`
  }
}

function assertCompatibleWorkflowStart(
  workflow: WorkflowState,
  identity: WorkflowCoordinatorIdentity,
  input: {
    workflow_id: string
    objective: string
    mode: 'formal' | 'evaluation'
    fixture: WorkflowStatePayload['fixture']
    target_core: number
    execution_policy: 'stepwise' | 'full_auto'
  },
): void {
  if (
    workflow.run_id !== identity.run_id ||
    workflow.objective !== input.objective ||
    workflow.mode !== input.mode ||
    workflow.fixture !== input.fixture ||
    workflow.target_core !== input.target_core ||
    workflow.execution_policy !== input.execution_policy
  ) {
    throw new RuntimeInvariantError(
      `Workflow start conflicts with the durable definition: ${input.workflow_id}`,
    )
  }
}

function isCompleteCore1GateSet(
  gates: WorkflowStageExecution['gates'],
  requiredGateCodes?: readonly string[],
): boolean {
  const expectedCount = requiredGateCodes?.length ?? 4
  if (!gates || gates.length !== expectedCount) return false
  const required = requiredGateCodes ? new Set(requiredGateCodes) : undefined
  if (required && required.size !== expectedCount) return false
  const gateCodes = new Set<string>()
  for (const gate of gates) {
    if (!gate.blocking || gateCodes.has(gate.gate_code)) return false
    if (required && !required.has(gate.gate_code)) return false
    gateCodes.add(gate.gate_code)
    if (!gate.options || gate.options.length === 0) return false
    const optionIds = new Set(gate.options.map(option => option.option_id))
    if (optionIds.size !== gate.options.length) return false
  }
  return !required || gateCodes.size === required.size
}

function hash(value: string): string {
  return createHash('sha256').update(value).digest('hex').slice(0, 16)
}
