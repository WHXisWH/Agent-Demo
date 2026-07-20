import type { RuntimeEvent } from '@er-agent/protocol'
import { RuntimeInvariantError } from './errors.js'
import type {
  ArtifactState,
  GateState,
  RuntimeState,
  TaskState,
} from './state.js'
import {
  coreIndex,
  coreId,
  initialWorkflowStages,
  stageFor,
  workflowCoreDefinitions,
  workflowStatePayloadSchema,
  type WorkflowStage,
} from '@er-agent/protocol'

function requireRun(state: RuntimeState, runId: string): void {
  if (!state.runs[runId]) {
    throw new RuntimeInvariantError(`Run does not exist: ${runId}`)
  }
}

function requireTask(state: RuntimeState, taskId: string): TaskState {
  const task = state.tasks[taskId]
  if (!task) {
    throw new RuntimeInvariantError(`Task does not exist: ${taskId}`)
  }
  return task
}

function requireGate(state: RuntimeState, gateId: string): GateState {
  const gate = state.gates[gateId]
  if (!gate) {
    throw new RuntimeInvariantError(`Gate does not exist: ${gateId}`)
  }
  return gate
}

function requireArtifact(
  state: RuntimeState,
  artifactId: string,
): ArtifactState {
  const artifact = state.artifacts[artifactId]
  if (!artifact) {
    throw new RuntimeInvariantError(`Artifact does not exist: ${artifactId}`)
  }
  return artifact
}

function requireWorkflow(
  state: RuntimeState,
  workflowId: string,
) {
  const workflow = state.workflows[workflowId]
  if (!workflow) {
    throw new RuntimeInvariantError(`Workflow does not exist: ${workflowId}`)
  }
  return workflow
}

function requireOwnedByRun(
  aggregate: { run_id: string },
  runId: string,
  label: string,
): void {
  if (aggregate.run_id !== runId) {
    throw new RuntimeInvariantError(`${label} belongs to another run`)
  }
}

function portablePathKey(path: string): string {
  return path.normalize('NFC').toLowerCase()
}

function withoutMaterializationOutcome(artifact: ArtifactState): ArtifactState {
  const next = { ...artifact }
  delete next.materialization_error_code
  delete next.materialization_error_summary
  delete next.materialization_completion_kind
  delete next.materialized_content_hash
  delete next.materialized_size_bytes
  return next
}

function requirePendingMaterialization(
  artifact: ArtifactState,
  event: RuntimeEvent,
  materializationId: string,
): void {
  if (
    artifact.materialization_status !== 'pending' ||
    artifact.materialization_id !== materializationId
  ) {
    throw new RuntimeInvariantError(
      `Materialization is not pending: ${materializationId}`,
    )
  }
  if (artifact.materialization_request_event_id !== event.causation_id) {
    throw new RuntimeInvariantError(
      `Materialization outcome has the wrong causation: ${materializationId}`,
    )
  }
  if (
    artifact.materialization_project_id !== event.project_id ||
    artifact.materialization_conversation_id !== event.conversation_id ||
    artifact.materialization_correlation_id !== event.correlation_id ||
    artifact.materialization_visibility !== event.visibility
  ) {
    throw new RuntimeInvariantError(
      `Materialization outcome has the wrong event context: ${materializationId}`,
    )
  }
}

function withCursor(state: RuntimeState, event: RuntimeEvent): RuntimeState {
  return {
    ...state,
    last_applied_position: event.stream_position,
    last_applied_event_id: event.event_id,
  }
}

export function reduceRuntimeEvent(
  state: RuntimeState,
  event: RuntimeEvent,
): RuntimeState {
  const expectedPosition = state.last_applied_position + 1
  if (event.stream_position !== expectedPosition) {
    throw new RuntimeInvariantError(
      `Expected stream position ${expectedPosition}, received ${event.stream_position}`,
    )
  }

  switch (event.event_type) {
    case 'run.created': {
      if (state.runs[event.run_id]) {
        throw new RuntimeInvariantError(`Run already exists: ${event.run_id}`)
      }
      return withCursor(
        {
          ...state,
          runs: {
            ...state.runs,
            [event.run_id]: {
              run_id: event.run_id,
              objective: event.payload.objective,
              mode: event.payload.mode,
              status: 'active',
              ...(event.payload.parent_run_id
                ? { parent_run_id: event.payload.parent_run_id }
                : {}),
              ...(event.payload.branch_id
                ? { branch_id: event.payload.branch_id }
                : {}),
              ...(event.payload.branch_id
                ? { branch_status: 'exploratory' as const }
                : {}),
            },
          },
        },
        event,
      )
    }

    case 'task.created': {
      requireRun(state, event.run_id)
      const taskId = event.task_id
      if (state.tasks[taskId]) {
        throw new RuntimeInvariantError(`Task already exists: ${taskId}`)
      }
      for (const dependencyId of event.payload.dependency_task_ids) {
        const dependency = requireTask(state, dependencyId)
        if (dependency.run_id !== event.run_id) {
          throw new RuntimeInvariantError(
            `Dependency ${dependencyId} belongs to another run`,
          )
        }
      }
      if (event.payload.parent_task_id) {
        const parent = requireTask(state, event.payload.parent_task_id)
        requireOwnedByRun(
          parent,
          event.run_id,
          `Parent task ${event.payload.parent_task_id}`,
        )
      }
      const packet = event.payload.task_packet
      if (
        packet &&
        (
          packet.task_id !== taskId ||
          packet.objective !== event.payload.objective ||
          packet.role !== event.payload.role ||
          packet.parent_task_id !== event.payload.parent_task_id ||
          packet.dependency_task_ids.length !==
            event.payload.dependency_task_ids.length ||
          packet.dependency_task_ids.some(
            (dependencyId, index) =>
              dependencyId !== event.payload.dependency_task_ids[index],
          )
        )
      ) {
        throw new RuntimeInvariantError(
          `Task packet does not match durable task: ${taskId}`,
        )
      }
      return withCursor(
        {
          ...state,
          tasks: {
            ...state.tasks,
            [taskId]: {
              task_id: taskId,
              run_id: event.run_id,
              objective: event.payload.objective,
              role: event.payload.role,
              dependency_task_ids: [...event.payload.dependency_task_ids],
              ...(event.payload.parent_task_id
                ? { parent_task_id: event.payload.parent_task_id }
                : {}),
              ...(packet ? { task_packet: structuredClone(packet) } : {}),
              status: 'pending',
              artifact_ids: [],
            },
          },
        },
        event,
      )
    }

    case 'task.started': {
      const taskId = event.task_id
      const task = requireTask(state, taskId)
      requireOwnedByRun(task, event.run_id, `Task ${taskId}`)
      if (task.status !== 'pending') {
        throw new RuntimeInvariantError(
          `Task ${taskId} cannot transition from ${task.status} to running`,
        )
      }
      for (const dependencyId of task.dependency_task_ids) {
        const dependency = requireTask(state, dependencyId)
        if (dependency.status !== 'completed') {
          throw new RuntimeInvariantError(
            `Task dependency is not completed: ${dependencyId}`,
          )
        }
      }
      const blockingGate = Object.values(state.gates).find(
        gate =>
          gate.run_id === event.run_id &&
          gate.blocking &&
          gate.status === 'pending',
      )
      if (blockingGate) {
        throw new RuntimeInvariantError(
          `Task cannot start while a blocking gate is pending: ${blockingGate.gate_id}`,
        )
      }
      return withCursor(
        {
          ...state,
          tasks: {
            ...state.tasks,
            [taskId]: {
              ...task,
              status: 'running',
              active_attempt_id: event.payload.attempt_id,
              active_agent_id: event.agent_id,
            },
          },
        },
        event,
      )
    }

    case 'task.completed': {
      const taskId = event.task_id
      const task = requireTask(state, taskId)
      requireOwnedByRun(task, event.run_id, `Task ${taskId}`)
      if (task.status !== 'running') {
        throw new RuntimeInvariantError(
          `Task ${taskId} cannot transition from ${task.status} to completed`,
        )
      }
      if (task.active_agent_id !== event.agent_id) {
        throw new RuntimeInvariantError(
          `Agent ${event.agent_id} does not own its active attempt for task ${taskId}`,
        )
      }
      if (task.active_attempt_id !== event.payload.attempt_id) {
        throw new RuntimeInvariantError(
          `Task ${taskId} completion does not match its active attempt`,
        )
      }
      for (const artifactId of event.payload.artifact_ids) {
        const artifact = requireArtifact(state, artifactId)
        requireOwnedByRun(artifact, event.run_id, `Artifact ${artifactId}`)
        if (artifact.producer_task_id !== taskId) {
          throw new RuntimeInvariantError(
            `Artifact ${artifactId} was produced by another task`,
          )
        }
      }
      return withCursor(
        {
          ...state,
          tasks: {
            ...state.tasks,
            [taskId]: {
              ...task,
              status: 'completed',
              artifact_ids: [...event.payload.artifact_ids],
              ...(event.payload.summary
                ? { summary: event.payload.summary }
                : {}),
            },
          },
        },
        event,
      )
    }

    case 'task.cancelled': {
      const taskId = event.task_id
      const task = requireTask(state, taskId)
      requireOwnedByRun(task, event.run_id, `Task ${taskId}`)
      if (task.status !== 'pending' && task.status !== 'running') {
        throw new RuntimeInvariantError(
          `Task ${taskId} cannot transition from ${task.status} to cancelled`,
        )
      }
      if (
        task.status === 'running' &&
        (
          task.active_agent_id !== event.agent_id ||
          task.active_attempt_id !== event.payload.attempt_id
        )
      ) {
        throw new RuntimeInvariantError(
          `Task ${taskId} cancellation does not match its active attempt`,
        )
      }
      return withCursor(
        {
          ...state,
          tasks: {
            ...state.tasks,
            [taskId]: { ...task, status: 'cancelled' },
          },
        },
        event,
      )
    }

    case 'gate.requested': {
      requireRun(state, event.run_id)
      const gateId = event.payload.gate_id
      if (state.gates[gateId]) {
        throw new RuntimeInvariantError(`Gate already exists: ${gateId}`)
      }
      return withCursor(
        {
          ...state,
          gates: {
            ...state.gates,
            [gateId]: {
              gate_id: gateId,
              run_id: event.run_id,
              ...(event.payload.workflow_id
                ? { workflow_id: event.payload.workflow_id }
                : {}),
              gate_code: event.payload.gate_code,
              prompt: event.payload.prompt,
              blocking: event.payload.blocking,
              status: 'pending',
              ...(event.payload.options
                ? { options: structuredClone(event.payload.options) }
                : {}),
            },
          },
        },
        event,
      )
    }

    case 'gate.resolved': {
      requireRun(state, event.run_id)
      const gateId = event.payload.gate_id
      const gate = requireGate(state, gateId)
      requireOwnedByRun(gate, event.run_id, `Gate ${gateId}`)
      if (gate.status !== 'pending') {
        throw new RuntimeInvariantError(`Gate is already resolved: ${gateId}`)
      }
      if (event.payload.selected_option_id) {
        const option = gate.options?.find(candidate =>
          candidate.option_id === event.payload.selected_option_id)
        if (!option) {
          throw new RuntimeInvariantError(
            `Gate option does not exist: ${event.payload.selected_option_id}`,
          )
        }
        if (option.decision !== event.payload.decision) {
          throw new RuntimeInvariantError(
            `Gate decision does not match selected option: ${event.payload.selected_option_id}`,
          )
        }
      }
      return withCursor(
        {
          ...state,
          gates: {
            ...state.gates,
            [gateId]: {
              ...gate,
              status: 'resolved',
              ...(event.payload.selected_option_id
                ? { selected_option_id: event.payload.selected_option_id }
                : {}),
              decision: event.payload.decision,
              rationale: event.payload.rationale,
              decided_by: event.payload.decided_by,
            },
          },
        },
        event,
      )
    }

    case 'branch.merged': {
      const run = state.runs[event.run_id]
      requireRun(state, event.run_id)
      if (run?.branch_id !== event.payload.branch_id ||
        run.parent_run_id !== event.payload.parent_run_id) {
        throw new RuntimeInvariantError(
          `Branch merge does not match run lineage: ${event.payload.branch_id}`,
        )
      }
      if (run.branch_status && run.branch_status !== 'exploratory') {
        throw new RuntimeInvariantError(
          `Branch is already closed: ${event.payload.branch_id}`,
        )
      }
      return withCursor(
        {
          ...state,
          runs: {
            ...state.runs,
            [event.run_id]: {
              ...run,
              branch_status: event.payload.status,
            },
          },
        },
        event,
      )
    }

    case 'artifact.registered': {
      requireRun(state, event.run_id)
      const artifactId = event.payload.artifact_id
      if (state.artifacts[artifactId]) {
        throw new RuntimeInvariantError(
          `Artifact already exists: ${artifactId}`,
        )
      }
      const producerTask = requireTask(state, event.payload.producer_task_id)
      requireOwnedByRun(
        producerTask,
        event.run_id,
        `Producer task ${event.payload.producer_task_id}`,
      )
      if (producerTask.status !== 'running') {
        throw new RuntimeInvariantError(
          `Producer task ${event.payload.producer_task_id} is not running`,
        )
      }
      const pathOwner = Object.values(state.artifacts).find(
        artifact =>
          artifact.storage_root === event.payload.storage_root &&
          portablePathKey(artifact.relative_path) ===
            portablePathKey(event.payload.relative_path) &&
          (event.payload.storage_root === 'run_intermediate' ||
            artifact.producer_task_id === event.payload.producer_task_id),
      )
      if (pathOwner) {
        throw new RuntimeInvariantError(
          `Artifact staging path is already registered: ${event.payload.relative_path}`,
        )
      }
      for (const sourceId of event.payload.source_artifact_ids) {
        const source = requireArtifact(state, sourceId)
        requireOwnedByRun(source, event.run_id, `Source artifact ${sourceId}`)
      }
      return withCursor(
        {
          ...state,
          artifacts: {
            ...state.artifacts,
            [artifactId]: {
              artifact_id: artifactId,
              run_id: event.run_id,
              storage_root: event.payload.storage_root,
              relative_path: event.payload.relative_path,
              media_type: event.payload.media_type,
              content_hash: event.payload.content_hash,
              size_bytes: event.payload.size_bytes,
              producer_task_id: event.payload.producer_task_id,
              source_artifact_ids: [...event.payload.source_artifact_ids],
              ...(event.payload.schema_ref
                ? { schema_ref: event.payload.schema_ref }
                : {}),
              validation_requirement: event.payload.validation_requirement,
              validation_status:
                event.payload.validation_requirement === 'required'
                  ? 'pending'
                  : 'not_required',
              validation_records: [],
              lifecycle_state: 'staged',
              materialization_status: 'not_requested',
              materialization_ids: [],
            },
          },
        },
        event,
      )
    }

    case 'artifact.validation_recorded': {
      const artifactId = event.payload.artifact_id
      const artifact = requireArtifact(state, artifactId)
      requireOwnedByRun(artifact, event.run_id, `Artifact ${artifactId}`)
      if (artifact.lifecycle_state !== 'staged') {
        throw new RuntimeInvariantError(
          `Artifact ${artifactId} is already promoted`,
        )
      }
      if (artifact.validation_requirement !== 'required') {
        throw new RuntimeInvariantError(
          `Artifact ${artifactId} does not require validation`,
        )
      }
      const validationExists = Object.values(state.artifacts).some(candidate =>
        candidate.validation_records.some(
          record => record.validation_id === event.payload.validation_id,
        ),
      )
      if (validationExists) {
        throw new RuntimeInvariantError(
          `Validation already exists: ${event.payload.validation_id}`,
        )
      }
      for (const evidenceId of event.payload.evidence_artifact_ids) {
        const evidence = requireArtifact(state, evidenceId)
        requireOwnedByRun(
          evidence,
          event.run_id,
          `Evidence artifact ${evidenceId}`,
        )
      }
      const { artifact_id: ignoredArtifactId, ...record } = event.payload
      void ignoredArtifactId
      return withCursor(
        {
          ...state,
          artifacts: {
            ...state.artifacts,
            [artifactId]: {
              ...artifact,
              validation_status: event.payload.outcome,
              validation_records: [
                ...artifact.validation_records,
                record,
              ],
            },
          },
        },
        event,
      )
    }

    case 'artifact.promoted': {
      const artifactId = event.payload.artifact_id
      const artifact = requireArtifact(state, artifactId)
      requireOwnedByRun(artifact, event.run_id, `Artifact ${artifactId}`)
      if (artifact.lifecycle_state !== 'staged') {
        throw new RuntimeInvariantError(
          `Artifact is already promoted: ${artifactId}`,
        )
      }
      if (
        artifact.validation_status !== 'passed' &&
        artifact.validation_status !== 'not_required'
      ) {
        throw new RuntimeInvariantError(
          `Artifact ${artifactId} validation has not passed`,
        )
      }
      const canonicalPathOwner = Object.values(state.artifacts).find(
        candidate =>
          candidate.canonical_path !== undefined &&
          portablePathKey(candidate.canonical_path) ===
            portablePathKey(event.payload.canonical_path),
      )
      if (canonicalPathOwner) {
        throw new RuntimeInvariantError(
          `Canonical artifact path is already occupied: ${event.payload.canonical_path}`,
        )
      }
      return withCursor(
        {
          ...state,
          artifacts: {
            ...state.artifacts,
            [artifactId]: {
              ...artifact,
              lifecycle_state: 'promoted',
              canonical_path: event.payload.canonical_path,
              promoted_by: event.payload.promoted_by,
              promotion_rationale: event.payload.rationale,
            },
          },
        },
        event,
      )
    }

    case 'artifact.materialization_requested': {
      const artifactId = event.payload.artifact_id
      const artifact = requireArtifact(state, artifactId)
      requireOwnedByRun(artifact, event.run_id, `Artifact ${artifactId}`)
      if (artifact.lifecycle_state !== 'promoted' || !artifact.canonical_path) {
        throw new RuntimeInvariantError(
          `Artifact is not promoted: ${artifactId}`,
        )
      }
      if (
        artifact.materialization_status === 'pending' ||
        artifact.materialization_status === 'succeeded'
      ) {
        throw new RuntimeInvariantError(
          `Artifact cannot start another materialization: ${artifactId}`,
        )
      }
      const materializationId = event.payload.materialization_id
      const materializationExists = Object.values(state.artifacts).some(
        candidate => candidate.materialization_ids.includes(materializationId),
      )
      if (materializationExists) {
        throw new RuntimeInvariantError(
          `Materialization already exists: ${materializationId}`,
        )
      }
      if (
        event.payload.storage_root !== artifact.storage_root ||
        event.payload.source_relative_path !== artifact.relative_path ||
        event.payload.canonical_path !== artifact.canonical_path ||
        event.payload.expected_content_hash !== artifact.content_hash ||
        event.payload.expected_size_bytes !== artifact.size_bytes
      ) {
        throw new RuntimeInvariantError(
          `Materialization intent differs from artifact state: ${artifactId}`,
        )
      }
      if (!event.correlation_id) {
        throw new RuntimeInvariantError(
          `Materialization request requires a correlation identifier`,
        )
      }
      const cleared = withoutMaterializationOutcome(artifact)
      return withCursor(
        {
          ...state,
          artifacts: {
            ...state.artifacts,
            [artifactId]: {
              ...cleared,
              materialization_status: 'pending',
              materialization_ids: [
                ...artifact.materialization_ids,
                materializationId,
              ],
              materialization_id: materializationId,
              materialization_request_event_id: event.event_id,
              materialization_project_id: event.project_id,
              materialization_conversation_id: event.conversation_id,
              materialization_correlation_id: event.correlation_id,
              materialization_visibility: event.visibility,
            },
          },
        },
        event,
      )
    }

    case 'artifact.materialization_succeeded': {
      const artifactId = event.payload.artifact_id
      const artifact = requireArtifact(state, artifactId)
      requireOwnedByRun(artifact, event.run_id, `Artifact ${artifactId}`)
      requirePendingMaterialization(
        artifact,
        event,
        event.payload.materialization_id,
      )
      if (
        artifact.canonical_path !== event.payload.canonical_path ||
        artifact.content_hash !== event.payload.observed_content_hash ||
        artifact.size_bytes !== event.payload.observed_size_bytes
      ) {
        throw new RuntimeInvariantError(
          `Materialization result differs from artifact identity: ${artifactId}`,
        )
      }
      return withCursor(
        {
          ...state,
          artifacts: {
            ...state.artifacts,
            [artifactId]: {
              ...artifact,
              materialization_status: 'succeeded',
              materialization_completion_kind: event.payload.completion_kind,
              materialized_content_hash: event.payload.observed_content_hash,
              materialized_size_bytes: event.payload.observed_size_bytes,
            },
          },
        },
        event,
      )
    }

    case 'artifact.materialization_failed': {
      const artifactId = event.payload.artifact_id
      const artifact = requireArtifact(state, artifactId)
      requireOwnedByRun(artifact, event.run_id, `Artifact ${artifactId}`)
      requirePendingMaterialization(
        artifact,
        event,
        event.payload.materialization_id,
      )
      return withCursor(
        {
          ...state,
          artifacts: {
            ...state.artifacts,
            [artifactId]: {
              ...artifact,
              materialization_status: 'failed',
              materialization_error_code: event.payload.error_code,
              materialization_error_summary: event.payload.summary,
            },
          },
        },
        event,
      )
    }

    case 'context.recorded': {
      requireRun(state, event.run_id)
      const contextId = event.payload.context_id
      if (state.context_entries[contextId]) {
        throw new RuntimeInvariantError(`Context entry already exists: ${contextId}`)
      }
      if (event.payload.task_id) {
        const task = requireTask(state, event.payload.task_id)
        requireOwnedByRun(task, event.run_id, `Context task ${event.payload.task_id}`)
      }
      for (const artifactId of event.payload.artifact_ids) {
        const artifact = requireArtifact(state, artifactId)
        requireOwnedByRun(artifact, event.run_id, `Context artifact ${artifactId}`)
      }
      for (const gateId of event.payload.gate_ids) {
        const gate = requireGate(state, gateId)
        requireOwnedByRun(gate, event.run_id, `Context gate ${gateId}`)
      }
      return withCursor(
        {
          ...state,
          context_entries: {
            ...state.context_entries,
            [contextId]: {
              ...structuredClone(event.payload),
              run_id: event.run_id,
              conversation_id: event.conversation_id,
              recorded_event_id: event.event_id,
              recorded_at: event.timestamp,
            },
          },
        },
        event,
      )
    }

    case 'context.compacted': {
      requireRun(state, event.run_id)
      const summaryId = event.payload.summary_id
      if (state.context_summaries[summaryId]) {
        throw new RuntimeInvariantError(`Context summary already exists: ${summaryId}`)
      }
      for (const contextId of event.payload.source_context_ids) {
        const context = state.context_entries[contextId]
        if (!context) {
          throw new RuntimeInvariantError(
            `Context summary references an unknown entry: ${contextId}`,
          )
        }
        requireOwnedByRun(context, event.run_id, `Context entry ${contextId}`)
      }
      for (const artifactId of event.payload.artifact_ids) {
        const artifact = requireArtifact(state, artifactId)
        requireOwnedByRun(artifact, event.run_id, `Context summary artifact ${artifactId}`)
      }
      for (const gateId of event.payload.gate_ids) {
        const gate = requireGate(state, gateId)
        requireOwnedByRun(gate, event.run_id, `Context summary gate ${gateId}`)
      }
      if (event.payload.task_id) {
        const task = requireTask(state, event.payload.task_id)
        requireOwnedByRun(task, event.run_id, `Context summary task ${event.payload.task_id}`)
      }
      return withCursor(
        {
          ...state,
          context_summaries: {
            ...state.context_summaries,
            [summaryId]: {
              ...structuredClone(event.payload),
              run_id: event.run_id,
              conversation_id: event.conversation_id,
              recorded_event_id: event.event_id,
              recorded_at: event.timestamp,
            },
          },
        },
        event,
      )
    }

    case 'workflow.created': {
      requireRun(state, event.run_id)
      if (event.workflow_id !== event.payload.workflow_id) {
        throw new RuntimeInvariantError('Workflow event identity does not match payload')
      }
      if (state.workflows[event.workflow_id]) {
        throw new RuntimeInvariantError(`Workflow already exists: ${event.workflow_id}`)
      }
      const payload = workflowStatePayloadSchema.parse(event.payload)
      const run = state.runs[event.run_id]!
      if (payload.mode !== run.mode) {
        throw new RuntimeInvariantError('Workflow mode does not match run mode')
      }
      const expectedStages = initialWorkflowStages()
      if (JSON.stringify(payload.stages.map(stage => stage.core_id)) !==
        JSON.stringify(expectedStages.map(stage => stage.core_id))) {
        throw new RuntimeInvariantError('Workflow stages must be the ordered Core 1-6 spine')
      }
      if (payload.stages[0]?.status !== 'ready' ||
        payload.stages.slice(1).some(stage => stage.status !== 'pending')) {
        throw new RuntimeInvariantError('Workflow must release only Core 1 initially')
      }
      return withCursor({
        ...state,
        workflows: {
          ...state.workflows,
          [event.workflow_id]: { ...structuredClone(payload), run_id: event.run_id },
        },
      }, event)
    }

    case 'workflow.stage_started': {
      const workflow = requireWorkflow(state, event.payload.workflow_id)
      requireOwnedByRun(workflow, event.run_id, `Workflow ${workflow.workflow_id}`)
      if (workflow.status !== 'active') {
        throw new RuntimeInvariantError(`Workflow cannot start a stage while ${workflow.status}`)
      }
      const stage = stageFor(workflow.stages, event.payload.core_id)
      if (stage.status !== 'ready' && stage.status !== 'evaluation_only') {
        throw new RuntimeInvariantError(`Workflow stage is not ready: ${stage.core_id}`)
      }
      const task = requireTask(state, event.payload.task_id)
      requireOwnedByRun(task, event.run_id, `Workflow task ${task.task_id}`)
      if (task.status !== 'running') {
        throw new RuntimeInvariantError(`Workflow task is not running: ${task.task_id}`)
      }
      const previous = coreIndex(stage.core_id) > 1
        ? stageFor(workflow.stages, coreId(coreIndex(stage.core_id) - 1))
        : undefined
      if (previous && previous.status !== 'completed' && previous.status !== 'evaluation_only' && previous.status !== 'blocked') {
        throw new RuntimeInvariantError(`Workflow dependency is not complete: ${previous.core_id}`)
      }
      const stages = workflow.stages.map(candidate => candidate.core_id === stage.core_id
        ? {
            ...candidate,
            status: 'running' as const,
            attempt: candidate.attempt + 1,
            task_id: event.payload.task_id,
            attempt_id: event.payload.attempt_id,
            started_at: event.timestamp,
            completed_at: undefined,
          }
        : candidate)
      return withCursor({
        ...state,
        workflows: {
          ...state.workflows,
          [workflow.workflow_id]: {
            ...workflow,
            status: 'active',
            current_core: stage.core_id,
            blocking_reason: undefined,
            stages,
          },
        },
      }, event)
    }

    case 'workflow.stage_observed': {
      const workflow = requireWorkflow(state, event.payload.workflow_id)
      requireOwnedByRun(workflow, event.run_id, `Workflow ${workflow.workflow_id}`)
      const stage = stageFor(workflow.stages, event.payload.core_id)
      if (stage.status !== 'running' || stage.task_id !== event.payload.task_id ||
        stage.attempt_id !== event.payload.attempt_id) {
        throw new RuntimeInvariantError(`Workflow stage observation does not match active attempt: ${stage.core_id}`)
      }
      const blocked = event.payload.auditor_status === 'blocked' ||
        event.payload.execution_status === 'blocked_by_auditor' ||
        event.payload.execution_status === 'blocked_by_missing_source' ||
        event.payload.execution_status === 'needs_review'
      const failed = event.payload.execution_status === 'failed'
      const evaluationOnly = event.payload.execution_status === 'ran_after_block_for_scaffold_eval'
      const stageStatus = failed ? 'failed' as const
        : evaluationOnly ? 'evaluation_only' as const
          : blocked ? 'blocked' as const
            : 'completed' as const
      let stages: WorkflowStage[] = workflow.stages.map(candidate => candidate.core_id === stage.core_id
        ? {
            ...candidate,
            status: stageStatus,
            execution_status: event.payload.execution_status,
            auditor_status: event.payload.auditor_status,
            validator_status: event.payload.validator_status,
            formal_release: event.payload.formal_release,
            artifact_ids: [...event.payload.artifact_ids],
            artifact_names: [...event.payload.artifact_names],
            ...(event.payload.reason ? { reason: event.payload.reason } : {}),
            completed_at: event.timestamp,
          }
        : { ...candidate })
      const nextCore = coreIndex(stage.core_id) + 1
      if (blocked || failed || evaluationOnly) {
        stages = stages.map(candidate =>
          coreIndex(candidate.core_id) > coreIndex(stage.core_id) &&
            (candidate.status === 'pending' || candidate.status === 'ready') &&
            workflow.mode === 'evaluation'
            ? { ...candidate, status: 'ready' as const, formal_release: 'evaluation_only' as const }
            : candidate)
      } else if (nextCore <= workflow.target_core) {
        stages = stages.map(candidate => candidate.core_id === coreId(nextCore)
          ? { ...candidate, status: 'ready' as const }
          : candidate)
      }
      const targetStage = stageFor(stages, coreId(workflow.target_core))
      const targetReached = targetStage.status === 'completed' ||
        (targetStage.status === 'evaluation_only' && targetStage.execution_status !== 'pending')
      const formalHold = workflow.mode === 'formal' && (blocked || evaluationOnly)
      const terminalAuditBlock = blocked && !evaluationOnly &&
        coreIndex(stage.core_id) >= workflow.target_core
      const nextStatus = failed ? 'failed' as const
        : formalHold || terminalAuditBlock ? 'blocked' as const
          : targetReached ? 'completed' as const
            : 'active' as const
      return withCursor({
        ...state,
        workflows: {
          ...state.workflows,
          [workflow.workflow_id]: {
            ...workflow,
            status: nextStatus,
            current_core: targetReached ? undefined : coreId(nextCore <= workflow.target_core ? nextCore : coreIndex(stage.core_id)),
            stages,
            ...(blocked || failed || formalHold || terminalAuditBlock
              ? { blocking_reason: event.payload.reason || `Core ${stage.core_id} is not formally releasable.` }
              : {}),
          },
        },
      }, event)
    }

    case 'workflow.paused': {
      const workflow = requireWorkflow(state, event.payload.workflow_id)
      requireOwnedByRun(workflow, event.run_id, `Workflow ${workflow.workflow_id}`)
      if (workflow.status !== 'active') throw new RuntimeInvariantError(`Workflow cannot pause while ${workflow.status}`)
      return withCursor({
        ...state,
        workflows: {
          ...state.workflows,
          [workflow.workflow_id]: {
            ...workflow,
            status: 'paused',
            blocking_reason: event.payload.reason,
            stages: workflow.stages.map(stage => stage.status === 'running'
              ? { ...stage, status: 'paused' as const }
              : stage),
          },
        },
      }, event)
    }

    case 'workflow.resumed': {
      const workflow = requireWorkflow(state, event.payload.workflow_id)
      requireOwnedByRun(workflow, event.run_id, `Workflow ${workflow.workflow_id}`)
      if (workflow.status !== 'paused') throw new RuntimeInvariantError(`Workflow cannot resume while ${workflow.status}`)
      return withCursor({
        ...state,
        workflows: {
          ...state.workflows,
          [workflow.workflow_id]: {
            ...workflow,
            status: 'active',
            blocking_reason: undefined,
            stages: workflow.stages.map(stage => stage.status === 'paused'
              ? { ...stage, status: 'ready' as const, attempt_id: undefined, task_id: undefined }
              : stage),
          },
        },
      }, event)
    }

    case 'workflow.cancelled': {
      const workflow = requireWorkflow(state, event.payload.workflow_id)
      requireOwnedByRun(workflow, event.run_id, `Workflow ${workflow.workflow_id}`)
      if (workflow.status === 'completed' || workflow.status === 'cancelled') {
        throw new RuntimeInvariantError(`Workflow cannot cancel while ${workflow.status}`)
      }
      return withCursor({
        ...state,
        workflows: {
          ...state.workflows,
          [workflow.workflow_id]: {
            ...workflow,
            status: 'cancelled',
            blocking_reason: event.payload.reason,
            stages: workflow.stages.map(stage => stage.status === 'completed' || stage.status === 'evaluation_only'
              ? stage
              : { ...stage, status: 'cancelled' as const }),
          },
        },
      }, event)
    }

    case 'workflow.retry_requested': {
      const workflow = requireWorkflow(state, event.payload.workflow_id)
      requireOwnedByRun(workflow, event.run_id, `Workflow ${workflow.workflow_id}`)
      const stage = stageFor(workflow.stages, event.payload.core_id)
      if (stage.status !== 'blocked' && stage.status !== 'failed' && stage.status !== 'cancelled') {
        throw new RuntimeInvariantError(`Only blocked, failed, or cancelled stages can be retried: ${stage.core_id}`)
      }
      const stages = workflow.stages.map(candidate => {
        if (candidate.core_id === stage.core_id) {
          return {
            ...candidate,
            status: 'ready' as const,
            execution_status: 'pending' as const,
            auditor_status: 'pending' as const,
            validator_status: 'pending' as const,
            formal_release: 'pending' as const,
            task_id: undefined,
            attempt_id: undefined,
            artifact_ids: [],
            artifact_names: [],
            reason: event.payload.rationale,
            completed_at: undefined,
          }
        }
        return coreIndex(candidate.core_id) > coreIndex(stage.core_id) && candidate.status === 'evaluation_only'
          ? { ...candidate, status: 'pending' as const }
          : candidate
      })
      return withCursor({
        ...state,
        workflows: {
          ...state.workflows,
          [workflow.workflow_id]: {
            ...workflow,
            status: 'active',
            current_core: stage.core_id,
            blocking_reason: undefined,
            stages,
          },
        },
      }, event)
    }

    case 'model.request_audited':
    case 'model.turn_recorded':
    case 'process.execution_started':
    case 'process.execution_terminal':
      return withCursor(state, event)
  }
}
