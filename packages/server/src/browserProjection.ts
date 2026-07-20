import {
  browserArtifactSchema,
  browserActivitySchema,
  browserContextEntrySchema,
  browserContextSchema,
  browserContextSummarySchema,
  browserEventSchema,
  browserGateSchema,
  browserProviderIssueSchema,
  browserTaskSchema,
  browserWorkbenchSchema,
  browserWorkflowSchema,
  type BrowserArtifact,
  type BrowserActivity,
  type BrowserEvent,
  type BrowserGate,
  type BrowserTask,
  type BrowserWorkbench,
  type RuntimeEvent,
} from '@er-agent/protocol'
import { azCore1GateRegistry, findAzCore1Gate } from '@er-agent/az-compat'
import {
  createInitialRuntimeState,
  reduceRuntimeEvent,
  type EventStore,
  type RuntimeState,
} from '@er-agent/runtime'

export class BrowserRunNotFoundError extends Error {}

export class BrowserProjectionService {
  constructor(private readonly eventStore: EventStore) {}

  async getWorkbench(runId: string): Promise<BrowserWorkbench> {
    const events = await this.eventStore.read()
    const runEvents = events.filter(event => event.run_id === runId)
    const identityEvent = runEvents[0]
    if (!identityEvent) throw new BrowserRunNotFoundError()
    const state = events.reduce(
      reduceRuntimeEvent,
      createInitialRuntimeState(),
    )
    const run = state.runs[runId]
    if (!run) throw new BrowserRunNotFoundError()
    const last = runEvents.at(-1)!
    return browserWorkbenchSchema.parse({
      schema_version: 1,
      cursor: {
        stream_position: last.stream_position,
        event_id: last.event_id,
      },
      project_id: identityEvent.project_id,
      conversation_id: identityEvent.conversation_id,
      run,
      tasks: Object.values(state.tasks)
        .filter(task => task.run_id === runId)
        .sort((left, right) => left.task_id.localeCompare(right.task_id))
        .map(toBrowserTask),
      gates: Object.values(state.gates)
        .filter(gate => gate.run_id === runId)
        .sort((left, right) => gateOrder(left.gate_code) - gateOrder(right.gate_code))
        .map(toBrowserGate),
      artifacts: Object.values(state.artifacts)
        .filter(artifact => artifact.run_id === runId)
        .sort((left, right) => left.artifact_id.localeCompare(right.artifact_id))
        .map(toBrowserArtifact),
      provider_issues: runEvents
        .filter(event =>
          event.event_type === 'model.turn_recorded' &&
          event.payload.outcome === 'failed',
        )
        .map(event => {
          if (
            event.event_type !== 'model.turn_recorded' ||
            event.payload.outcome !== 'failed'
          ) throw new Error('Unreachable provider issue event')
          return browserProviderIssueSchema.parse({
            request_id: event.payload.request_id,
            code: event.payload.error.code,
            message: event.payload.error.message,
            retryable: event.payload.error.retryable,
          })
        }),
      activities: runEvents
        .map(event => toBrowserActivity(event, state))
        .filter((activity): activity is BrowserActivity => activity !== null),
      context: toBrowserContext(state, runEvents, runId),
      ...(Object.values(state.workflows).find(workflow => workflow.run_id === runId)
        ? {
            workflow: toBrowserWorkflow(
              Object.values(state.workflows).find(workflow => workflow.run_id === runId)!,
              Object.values(state.gates).filter(gate => gate.run_id === runId),
            ),
          }
        : {}),
    })
  }

  async replay(runId: string, after: number): Promise<BrowserEvent[]> {
    const events = await this.eventStore.read()
    if (!events.some(event => event.run_id === runId)) {
      throw new BrowserRunNotFoundError()
    }
    let state = createInitialRuntimeState()
    const replay: BrowserEvent[] = []
    for (const event of events) {
      state = reduceRuntimeEvent(state, event)
      if (event.run_id !== runId || event.stream_position <= after) continue
      const browserEvent = toBrowserEvent(event, state)
      if (browserEvent) replay.push(browserEvent)
    }
    return replay
  }
}

function toBrowserWorkflow(
  workflow: RuntimeState['workflows'][string],
  gates: readonly RuntimeState['gates'][string][],
) {
  const pendingGate = gates.find(gate =>
    gate.blocking &&
    gate.status === 'pending' &&
    (gate.workflow_id === workflow.workflow_id ||
      (!gate.workflow_id && gate.gate_id.startsWith(
        `gat_wfl_${workflow.workflow_id.slice(4)}_`,
      )))
  )
  // A target stage can be durably observed before its review Gates are
  // appended. Once a blocking Gate exists, the browser must describe the
  // user-visible workflow as paused for review rather than complete or still
  // running. The durable runtime state remains unchanged.
  const status = pendingGate &&
    (workflow.status === 'active' || workflow.status === 'completed')
    ? 'paused' as const
    : workflow.status
  const blockingReason = pendingGate && status === 'paused'
    ? `Waiting for review decision: ${pendingGate.gate_code}.`
    : workflow.blocking_reason
  return browserWorkflowSchema.parse({
    workflow_id: workflow.workflow_id,
    objective: boundedDetail(workflow.objective),
    mode: workflow.mode,
    fixture: workflow.fixture,
    target_core: workflow.target_core,
    execution_policy: workflow.execution_policy,
    status,
    ...(workflow.current_core ? { current_core: workflow.current_core } : {}),
    ...(blockingReason
      ? { blocking_reason: boundedDetail(blockingReason) }
      : {}),
    stages: workflow.stages.map(stage => ({
      core_id: stage.core_id,
      label: stage.label,
      status: stage.status,
      execution_status: stage.execution_status,
      auditor_status: stage.auditor_status,
      validator_status: stage.validator_status,
      formal_release: stage.formal_release,
      attempt: stage.attempt,
      artifact_ids: stage.artifact_ids.slice(0, 64),
      artifact_names: stage.artifact_names.slice(0, 64),
      ...(stage.reason ? { reason: boundedDetail(stage.reason) } : {}),
    })),
  })
}

function gateOrder(gateCode: string): number {
  const index = azCore1GateRegistry.findIndex(gate => gate.gate_id === gateCode)
  return index < 0 ? azCore1GateRegistry.length : index
}

function toBrowserContext(
  state: RuntimeState,
  runEvents: readonly RuntimeEvent[],
  runId: string,
) {
  const entries = runEvents
    .filter(event => event.event_type === 'context.recorded')
    .map(event => {
      if (event.event_type !== 'context.recorded') {
        throw new Error('Unreachable context entry event')
      }
      const entry = state.context_entries[event.payload.context_id]
      if (!entry || entry.run_id !== runId) return null
      return browserContextEntrySchema.parse({
        context_id: entry.context_id,
        scope: entry.scope,
        kind: entry.kind,
        title: entry.title,
        content: boundedDetail(entry.content),
        source: entry.source,
        artifact_ids: entry.artifact_ids,
        gate_ids: entry.gate_ids,
        ...(entry.task_id ? { task_id: entry.task_id } : {}),
      })
    })
    .filter((entry): entry is ReturnType<typeof browserContextEntrySchema.parse> =>
      entry !== null)
    .slice(-128)
  const summaryEvent = runEvents
    .filter(event => event.event_type === 'context.compacted')
    .at(-1)
  const summary = summaryEvent?.event_type === 'context.compacted'
    ? state.context_summaries[summaryEvent.payload.summary_id]
    : undefined
  return browserContextSchema.parse({
    context_version: summary?.covered_through_position ?? 0,
    covered_through_position: summary?.covered_through_position ?? 0,
    ...(summary
      ? {
          summary: browserContextSummarySchema.parse({
            summary_id: summary.summary_id,
            scope: summary.scope,
            content: boundedDetail(summary.content),
            covered_through_position: summary.covered_through_position,
            artifact_ids: summary.artifact_ids,
            gate_ids: summary.gate_ids,
            strategy: summary.strategy,
          }),
        }
      : {}),
    entries,
  })
}

function toBrowserTask(task: RuntimeState['tasks'][string]): BrowserTask {
  return browserTaskSchema.parse({
    task_id: task.task_id,
    role: task.role,
    objective: boundedDetail(task.objective),
    status: task.status,
    // Keep the browser contract bounded even when replaying an older native
    // run that predated the 64-reference task projection limit.
    artifact_ids: task.artifact_ids.slice(0, 64),
    ...(task.summary ? { summary: boundedDetail(task.summary) } : {}),
  })
}

function toBrowserGate(gate: RuntimeState['gates'][string]): BrowserGate {
  const registry = findAzCore1Gate(gate.gate_code)
  return browserGateSchema.parse({
    gate_id: gate.gate_id,
    ...(gate.workflow_id ? { workflow_id: gate.workflow_id } : {}),
    gate_code: gate.gate_code,
    prompt: gate.prompt,
    blocking: gate.blocking,
    status: gate.status,
    ...(gate.options ? { options: gate.options } : {}),
    ...(gate.selected_option_id
      ? { selected_option_id: gate.selected_option_id }
      : {}),
    ...(registry
      ? {
          recommendation: registry.recommendation,
          why_it_matters: registry.why_it_matters,
          evidence: [...registry.evidence],
        }
      : {}),
    ...(gate.decision ? { decision: gate.decision } : {}),
    ...(gate.rationale ? { rationale: gate.rationale } : {}),
    ...(gate.decided_by ? { decided_by: gate.decided_by } : {}),
  })
}

function toBrowserArtifact(
  artifact: RuntimeState['artifacts'][string],
): BrowserArtifact {
  return browserArtifactSchema.parse({
    artifact_id: artifact.artifact_id,
    display_name: artifact.relative_path.split('/').at(-1),
    media_type: artifact.media_type,
    content_hash: artifact.content_hash,
    size_bytes: artifact.size_bytes,
    producer_task_id: artifact.producer_task_id,
    validation_status: artifact.validation_status,
    lifecycle_state: artifact.lifecycle_state,
  })
}

function toBrowserEvent(
  event: RuntimeEvent,
  state: RuntimeState,
): BrowserEvent | null {
  const envelope = {
    schema_version: 1,
    cursor: {
      stream_position: event.stream_position,
      event_id: event.event_id,
    },
    run_id: event.run_id,
    timestamp: event.timestamp,
  } as const
  if (
    event.event_type === 'task.started' ||
    event.event_type === 'task.completed' ||
    event.event_type === 'task.cancelled'
  ) {
    return browserEventSchema.parse({
      ...envelope,
      event_type: 'task.changed',
      data: toBrowserTask(state.tasks[event.task_id!]!),
    })
  }
  if (
    event.event_type === 'gate.requested' ||
    event.event_type === 'gate.resolved'
  ) {
    return browserEventSchema.parse({
      ...envelope,
      event_type: 'gate.changed',
      data: toBrowserGate(state.gates[event.payload.gate_id]!),
    })
  }
  if (event.event_type === 'artifact.registered') {
    return browserEventSchema.parse({
      ...envelope,
      event_type: 'artifact.changed',
      data: toBrowserArtifact(state.artifacts[event.payload.artifact_id]!),
    })
  }
  if (
    event.event_type === 'model.turn_recorded' &&
    event.payload.outcome === 'failed'
  ) {
    return browserEventSchema.parse({
      ...envelope,
      event_type: 'provider.issue',
      data: {
        request_id: event.payload.request_id,
        code: event.payload.error.code,
        message: event.payload.error.message,
        retryable: event.payload.error.retryable,
      },
    })
  }
  const activity = toBrowserActivity(event, state)
  if (activity) {
    return browserEventSchema.parse({
      ...envelope,
      event_type: 'activity.changed',
      data: activity,
    })
  }
  return null
}

function toBrowserActivity(
  event: RuntimeEvent,
  state: RuntimeState,
): BrowserActivity | null {
  const base = {
    activity_id: `activity.${event.event_id}`,
    timestamp: event.timestamp,
    ...(event.task_id ? { task_id: event.task_id } : {}),
  }
  if (event.event_type === 'task.created') {
    const task = state.tasks[event.task_id]
    const workflowTask = describeWorkflowTask(task)
    if (workflowTask?.kind === 'validator' || workflowTask?.kind === 'auditor') {
      return null
    }
    return browserActivitySchema.parse({
      ...base,
      phase: 'input',
      status: 'queued',
      label: workflowTask
        ? `${workflowTask.coreLabel} Builder queued`
        : 'Request received',
      detail: boundedDetail(event.payload.objective),
    })
  }
  if (event.event_type === 'task.started') {
    const workflowTask = describeWorkflowTask(state.tasks[event.task_id])
    return browserActivitySchema.parse({
      ...base,
      phase: workflowTask ? 'tool' : 'planning',
      status: 'running',
      label: workflowTask
        ? `${workflowTask.coreLabel} ${workflowTask.label} started`
        : 'Processing governed request',
      detail: workflowTask
        ? workflowTask.startedDetail
        : 'The bounded worker is preparing the declared tool call and local execution.',
    })
  }
  if (event.event_type === 'model.request_audited') {
    return browserActivitySchema.parse({
      ...base,
      phase: 'model',
      status: event.payload.decision === 'allowed' ? 'running' : 'blocked',
      label: event.payload.decision === 'allowed'
        ? 'Model request authorized'
        : 'Model request blocked by policy',
      detail: event.payload.reason_codes.join(', '),
    })
  }
  if (event.event_type === 'model.turn_recorded') {
    if (event.payload.outcome === 'failed') return null
    if (event.payload.outcome === 'cancelled') {
      return browserActivitySchema.parse({
        ...base,
        phase: 'model',
        status: 'blocked',
        label: 'Model response cancelled',
        detail: event.payload.reason,
      })
    }
    const isToolTurn = event.payload.finish_reason === 'tool_call'
    const toolDetail = isToolTurn
      ? event.payload.tool_calls.map(call =>
          `${call.tool_name}@${call.tool_version} ${JSON.stringify(call.arguments)}`,
        ).join(' · ')
      : undefined
    return browserActivitySchema.parse({
      ...base,
      phase: isToolTurn ? 'tool' : 'output',
      status: 'completed',
      label: isToolTurn ? 'Governed tool selected' : 'AI answer generated',
      ...(isToolTurn && toolDetail
        ? { detail: boundedDetail(toolDetail) }
        : event.payload.text
          ? { detail: boundedDetail(event.payload.text) }
        : {}),
    })
  }
  if (event.event_type === 'process.execution_started') {
    return browserActivitySchema.parse({
      ...base,
      phase: 'tool',
      status: 'running',
      label: 'Running pinned AZ/R tool',
      detail: `${event.payload.tool.name}@${event.payload.tool.version}`,
    })
  }
  if (event.event_type === 'process.execution_terminal') {
    const completed = event.payload.status === 'completed'
    const detail = event.payload.status === 'completed'
      ? `Exit code ${event.payload.exit_code}`
      : event.payload.status === 'cancelled'
        ? event.payload.reason
        : event.payload.code
    return browserActivitySchema.parse({
      ...base,
      phase: completed ? 'output' : 'tool',
      status: completed ? 'completed' : 'blocked',
      label: completed ? 'AZ/R execution completed' : 'AZ/R execution stopped',
      detail,
    })
  }
  if (event.event_type === 'task.completed') {
    const workflowTask = describeWorkflowTask(state.tasks[event.task_id])
    return browserActivitySchema.parse({
      ...base,
      phase: 'output',
      status: 'completed',
      label: workflowTask
        ? `${workflowTask.coreLabel} ${workflowTask.label} completed`
        : 'Processing completed',
      detail: boundedDetail(event.payload.summary ?? 'The governed task completed.'),
    })
  }
  if (event.event_type === 'task.cancelled') {
    return browserActivitySchema.parse({
      ...base,
      phase: 'output',
      status: 'blocked',
      label: 'Processing stopped',
      detail: event.payload.reason,
    })
  }
  if (event.event_type === 'artifact.registered') {
    return browserActivitySchema.parse({
      ...base,
      phase: 'output',
      status: 'completed',
      label: 'Output registered',
      detail: `${event.payload.media_type} · ${event.payload.relative_path}`,
    })
  }
  if (event.event_type === 'gate.requested') {
    return browserActivitySchema.parse({
      ...base,
      phase: 'gate',
      status: 'blocked',
      label: `Gate waiting: ${event.payload.gate_code}`,
      detail: boundedDetail(event.payload.prompt),
    })
  }
  if (event.event_type === 'gate.resolved') {
    const gate = state.gates[event.payload.gate_id]
    return browserActivitySchema.parse({
      ...base,
      phase: 'gate',
      status: 'completed',
      label: `Gate recorded: ${gate?.gate_code ?? event.payload.gate_id}`,
      detail: boundedDetail(
        `Decision: ${event.payload.decision}. ${event.payload.rationale}`,
      ),
    })
  }
  if (event.event_type === 'workflow.stage_observed') {
    const blocked = event.payload.execution_status === 'failed' ||
      event.payload.execution_status === 'blocked_by_auditor' ||
      event.payload.execution_status === 'blocked_by_missing_source' ||
      event.payload.execution_status === 'needs_review' ||
      event.payload.validator_status === 'failed' ||
      event.payload.auditor_status === 'blocked' ||
      event.payload.formal_release === 'blocked'
    const detail = [
      `Execution: ${readableStatus(event.payload.execution_status)}.`,
      `Validator: ${readableStatus(event.payload.validator_status)}.`,
      `Data Auditor: ${readableStatus(event.payload.auditor_status)}.`,
      `Formal release: ${readableStatus(event.payload.formal_release)}.`,
      event.payload.reason,
    ].filter((value): value is string => Boolean(value)).join(' ')
    return browserActivitySchema.parse({
      ...base,
      phase: 'output',
      status: blocked ? 'blocked' : 'completed',
      label: `${coreLabel(event.payload.core_id)} stage observed`,
      detail: boundedDetail(detail),
    })
  }
  if (event.event_type === 'workflow.paused') {
    return browserActivitySchema.parse({
      ...base,
      phase: 'planning',
      status: 'blocked',
      label: 'Workflow paused',
      detail: boundedDetail(event.payload.reason),
    })
  }
  if (event.event_type === 'workflow.resumed') {
    return browserActivitySchema.parse({
      ...base,
      phase: 'planning',
      status: 'running',
      label: 'Workflow resumed',
    })
  }
  if (event.event_type === 'workflow.cancelled') {
    return browserActivitySchema.parse({
      ...base,
      phase: 'planning',
      status: 'blocked',
      label: 'Workflow cancelled',
      detail: boundedDetail(event.payload.reason),
    })
  }
  if (event.event_type === 'workflow.retry_requested') {
    return browserActivitySchema.parse({
      ...base,
      phase: 'planning',
      status: 'queued',
      label: `${coreLabel(event.payload.core_id)} retry requested`,
      detail: boundedDetail(event.payload.rationale),
    })
  }
  if (event.event_type === 'context.recorded') {
    if (event.payload.kind === 'user_instruction') {
      return browserActivitySchema.parse({
        ...base,
        phase: 'input',
        status: 'completed',
        label: 'Conversation message',
        detail: boundedDetail(event.payload.content),
      })
    }
    if (event.payload.source === 'model_inference') {
      return browserActivitySchema.parse({
        ...base,
        phase: 'output',
        status: 'completed',
        label: 'AI answer generated',
        detail: boundedDetail(event.payload.content),
      })
    }
    if (event.payload.title === 'Bounded fallback response') {
      return browserActivitySchema.parse({
        ...base,
        phase: 'output',
        status: 'blocked',
        label: 'Bounded fallback response',
        detail: boundedDetail(event.payload.content),
      })
    }
    return browserActivitySchema.parse({
      ...base,
      phase: 'model',
      status: 'completed',
      label: 'Durable context updated',
      detail: event.payload.title,
    })
  }
  if (event.event_type === 'context.compacted') {
    return browserActivitySchema.parse({
      ...base,
      phase: 'model',
      status: 'completed',
      label: 'Context summary checkpointed',
      detail: `${event.payload.source_context_ids.length} entries covered`,
    })
  }
  return null
}

type WorkflowTaskDescription = {
  coreLabel: string
  kind: 'builder' | 'validator' | 'auditor'
  label: 'Builder' | 'Validator' | 'Data Auditor'
  startedDetail: string
}

function describeWorkflowTask(
  task: RuntimeState['tasks'][string] | undefined,
): WorkflowTaskDescription | null {
  if (!task) return null
  const match = task.task_id.match(
    /_core([1-6])(?:_(validator|auditor))?_\d+$/,
  )
  if (!match) return null
  const core = `Core ${match[1]}`
  if (task.role === 'reviewer' && match[2] === 'validator') {
    return {
      coreLabel: core,
      kind: 'validator',
      label: 'Validator',
      startedDetail: 'Builder-owned validation is running against the registered stage evidence.',
    }
  }
  if (task.role === 'data_auditor' && match[2] === 'auditor') {
    return {
      coreLabel: core,
      kind: 'auditor',
      label: 'Data Auditor',
      startedDetail: 'The Data Auditor is reviewing the aggregate handoff evidence.',
    }
  }
  if (task.role === 'worker' && !match[2]) {
    return {
      coreLabel: core,
      kind: 'builder',
      label: 'Builder',
      startedDetail: 'The pinned AZ/R Core entrypoint is running through the bounded builder path.',
    }
  }
  return null
}

function coreLabel(coreId: string): string {
  const match = /^core([1-6])$/.exec(coreId)
  return match ? `Core ${match[1]}` : coreId
}

function readableStatus(status: string): string {
  return status.replaceAll('_', ' ')
}

function boundedDetail(value: string): string {
  return value
    .trim()
    .replace(/(?:[A-Za-z]:[\\/]|\/)(?:[^\s"'<>]+[\\/])*[^\s"'<>]*/g, '[local path withheld]')
    .replace(/\s+/g, ' ')
    .slice(0, 4_096)
}
