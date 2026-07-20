import {
  browserGateSchema,
  browserBranchSchema,
  browserBranchMergeSchema,
  browserBranchMergeRequestSchema,
  browserConversationLaunchSchema,
  browserConversationMessageRequestSchema,
  browserConversationStudySchema,
  browserConversationStreamEventSchema,
  browserCore1PreflightSchema,
  browserEventSchema,
  browserProjectSchema,
  browserWorkbenchResponseSchema,
  createBrowserRunRequestSchema,
  gateDecisionRequestSchema,
  type BrowserWorkbench,
  type BrowserBranch,
  type BrowserBranchMerge,
  type BrowserBranchMergeRequest,
  type BrowserCore1Preflight,
  type BrowserEvent,
  type BrowserProject,
  type BrowserConversationLaunch,
  type BrowserConversationMessageRequest,
  type BrowserConversationStudy,
  type BrowserConversationStreamEvent,
  type GateDecisionRequest,
  type CreateBrowserRunRequest,
  type BrowserWorkflowControlRequest,
  type BrowserWorkflowStartRequest,
} from '@er-agent/protocol'
import type {
  ActivityView,
  AgentStatus,
  AgentView,
  ContextView,
  WorkbenchView,
} from './viewModel.js'

type FetchLike = (
  input: string | URL | Request,
  init?: RequestInit,
) => Promise<Response>

export class BrowserApiError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
  ) {
    super(message)
    this.name = 'BrowserApiError'
  }
}

export type BrowserClient = {
  loadProject(): Promise<BrowserProject>
  createRun(input: CreateBrowserRunRequest): Promise<BrowserProject>
  selectRun(runId: string): Promise<BrowserProject>
  createBranch?(runId: string, objective?: string): Promise<BrowserBranch>
  mergeBranch?(
    parentRunId: string,
    branchId: string,
    input: BrowserBranchMergeRequest,
  ): Promise<BrowserBranchMerge>
  loadCore1Preflight(): Promise<BrowserCore1Preflight>
  loadWorkbench(runId: string): Promise<BrowserWorkbench>
  startWorkflow?(runId: string, input: BrowserWorkflowStartRequest): Promise<BrowserWorkbench>
  advanceWorkflow?(runId: string, input: BrowserWorkflowControlRequest): Promise<BrowserWorkbench>
  listConversationStudies?(): Promise<BrowserConversationStudy[]>
  sendMessage?(
    runId: string,
    input: BrowserConversationMessageRequest,
  ): Promise<BrowserConversationLaunch>
  artifactUrl?(runId: string, artifactId: string): string
  loadArtifactText?(runId: string, artifactId: string): Promise<string>
  decideGate(
    runId: string,
    gateId: string,
    decision: GateDecisionRequest,
  ): Promise<unknown>
  subscribeEvents(
    runId: string,
    afterPosition: number,
    onEvent: (event: BrowserEvent) => void,
    onError?: (error: unknown) => void,
  ): BrowserEventSubscription
  subscribeConversationStream?(
    runId: string,
    afterSequence: number,
    onEvent: (event: BrowserConversationStreamEvent) => void,
    onError?: (error: unknown) => void,
  ): BrowserEventSubscription
}

export type BrowserEventSubscription = {
  close(): void
  closed: Promise<void>
}

export function createBrowserClient(options: {
  fetch?: FetchLike
  base_url?: string
  replay_delay?: () => Promise<void>
} = {}): BrowserClient {
  const fetchImpl = options.fetch ?? globalThis.fetch.bind(globalThis)
  const baseUrl = options.base_url ?? ''
  const replayDelay = options.replay_delay ?? (() => new Promise<void>(
    resolve => globalThis.setTimeout(resolve, 750),
  ))
  return {
    async loadProject() {
      const response = await fetchImpl(
        `${baseUrl}/api/v1/project`,
        { headers: { accept: 'application/json' } },
      )
      return parseProjectResponse(response)
    },
    async createRun(input) {
      const request = createBrowserRunRequestSchema.parse(input)
      const response = await fetchImpl(`${baseUrl}/api/v1/project/runs`, {
        method: 'POST',
        headers: {
          accept: 'application/json',
          'content-type': 'application/json',
        },
        body: JSON.stringify(request),
      })
      return parseProjectResponse(response)
    },
    async selectRun(runId) {
      const response = await fetchImpl(
        `${baseUrl}/api/v1/project/active-run`,
        {
          method: 'POST',
          headers: {
            accept: 'application/json',
            'content-type': 'application/json',
          },
          body: JSON.stringify({ run_id: runId }),
        },
      )
      return parseProjectResponse(response)
    },
    async createBranch(runId, objective) {
      const response = await fetchImpl(
        `${baseUrl}/api/v1/runs/${encodeURIComponent(runId)}/branches`,
        {
          method: 'POST',
          headers: {
            accept: 'application/json',
            'content-type': 'application/json',
          },
          body: JSON.stringify(objective ? { objective } : {}),
        },
      )
      if (!response.ok) throw await readApiError(response)
      const body: unknown = await response.json()
      return browserBranchSchema.parse(
        typeof body === 'object' && body !== null && 'data' in body
          ? body.data
          : undefined,
      )
    },
    async mergeBranch(parentRunId, branchId, input) {
      const request = browserBranchMergeRequestSchema.parse(input)
      const response = await fetchImpl(
        `${baseUrl}/api/v1/runs/${encodeURIComponent(parentRunId)}` +
          `/branches/${encodeURIComponent(branchId)}/merge`,
        {
          method: 'POST',
          headers: {
            accept: 'application/json',
            'content-type': 'application/json',
          },
          body: JSON.stringify(request),
        },
      )
      if (!response.ok) throw await readApiError(response)
      const body: unknown = await response.json()
      return browserBranchMergeSchema.parse(
        typeof body === 'object' && body !== null && 'data' in body
          ? body.data
          : undefined,
      )
    },
    async loadCore1Preflight() {
      const response = await fetchImpl(
        `${baseUrl}/api/v1/core1/preflight`,
        { headers: { accept: 'application/json' } },
      )
      if (!response.ok) throw await readApiError(response)
      const body: unknown = await response.json()
      const parsed = browserCore1PreflightSchema.safeParse(
        typeof body === 'object' && body !== null && 'data' in body
          ? body.data
          : undefined,
      )
      if (!parsed.success) {
        throw new BrowserApiError(
          502,
          'invalid_response',
          'The server returned an invalid Core 1 prerequisite response.',
        )
      }
      return parsed.data
    },
    async loadWorkbench(runId) {
      const response = await fetchImpl(
        `${baseUrl}/api/v1/runs/${encodeURIComponent(runId)}/workbench`,
        { headers: { accept: 'application/json' } },
      )
      if (!response.ok) throw await readApiError(response)
      const parsed = browserWorkbenchResponseSchema.safeParse(
        await response.json(),
      )
      if (!parsed.success) {
        throw new BrowserApiError(
          502,
          'invalid_response',
          'The server returned an invalid browser workbench response.',
        )
      }
      return parsed.data.data
    },
    async startWorkflow(runId, input) {
      const response = await fetchImpl(`${baseUrl}/api/v1/runs/${encodeURIComponent(runId)}/workflow/start`, {
        method: 'POST', headers: { accept: 'application/json', 'content-type': 'application/json' }, body: JSON.stringify(input),
      })
      if (!response.ok) throw await readApiError(response)
      const parsed = browserWorkbenchResponseSchema.safeParse(await response.json())
      if (!parsed.success) throw new BrowserApiError(502, 'invalid_response', 'The server returned an invalid workflow workbench response.')
      return parsed.data.data
    },
    async advanceWorkflow(runId, input) {
      const response = await fetchImpl(`${baseUrl}/api/v1/runs/${encodeURIComponent(runId)}/workflow/advance`, {
        method: 'POST', headers: { accept: 'application/json', 'content-type': 'application/json' }, body: JSON.stringify(input),
      })
      if (!response.ok) throw await readApiError(response)
      const parsed = browserWorkbenchResponseSchema.safeParse(await response.json())
      if (!parsed.success) throw new BrowserApiError(502, 'invalid_response', 'The server returned an invalid workflow workbench response.')
      return parsed.data.data
    },
    async listConversationStudies() {
      const response = await fetchImpl(
        `${baseUrl}/api/v1/conversation/studies`,
        { headers: { accept: 'application/json' } },
      )
      if (!response.ok) throw await readApiError(response)
      const body: unknown = await response.json()
      if (
        typeof body !== 'object' || body === null ||
        !('data' in body) || !Array.isArray(body.data)
      ) {
        throw new BrowserApiError(
          502,
          'invalid_response',
          'The server returned an invalid study catalog.',
        )
      }
      return body.data.map(study => browserConversationStudySchema.parse(study))
    },
    async sendMessage(runId, input) {
      const message = browserConversationMessageRequestSchema.parse(input)
      const response = await fetchImpl(
        `${baseUrl}/api/v1/runs/${encodeURIComponent(runId)}/messages`,
        {
          method: 'POST',
          headers: {
            accept: 'application/json',
            'content-type': 'application/json',
          },
          body: JSON.stringify(message),
        },
      )
      if (!response.ok) throw await readApiError(response)
      const body: unknown = await response.json()
      return browserConversationLaunchSchema.parse(
        typeof body === 'object' && body !== null && 'data' in body
          ? body.data
          : undefined,
      )
    },
    artifactUrl(runId, artifactId) {
      return `${baseUrl}/api/v1/runs/${encodeURIComponent(runId)}` +
        `/artifacts/${encodeURIComponent(artifactId)}/content`
    },
    async loadArtifactText(runId, artifactId) {
      const response = await fetchImpl(
        `${baseUrl}/api/v1/runs/${encodeURIComponent(runId)}` +
          `/artifacts/${encodeURIComponent(artifactId)}/content`,
        { headers: { accept: 'text/plain,text/csv,application/json' } },
      )
      if (!response.ok) throw await readApiError(response)
      return response.text()
    },
    async decideGate(runId, gateId, decisionInput) {
      const decision = gateDecisionRequestSchema.parse(decisionInput)
      const response = await fetchImpl(
        `${baseUrl}/api/v1/runs/${encodeURIComponent(runId)}` +
          `/gates/${encodeURIComponent(gateId)}/decisions`,
        {
          method: 'POST',
          headers: {
            accept: 'application/json',
            'content-type': 'application/json',
          },
          body: JSON.stringify(decision),
        },
      )
      if (!response.ok) throw await readApiError(response)
      const body: unknown = await response.json()
      if (
        typeof body !== 'object' || body === null ||
        !('data' in body)
      ) {
        throw new BrowserApiError(
          502,
          'invalid_response',
          'The server returned an invalid gate response.',
        )
      }
      return browserGateSchema.parse(body.data)
    },
    subscribeEvents(runId, afterPosition, onEvent, onError) {
      let position = afterPosition
      let stopped = false
      let resolveClosed!: () => void
      const closed = new Promise<void>(resolve => { resolveClosed = resolve })
      const controller = new AbortController()
      const close = () => {
        if (stopped) return
        stopped = true
        controller.abort()
        resolveClosed()
      }

      void (async () => {
        while (!stopped) {
          try {
            const response = await fetchImpl(
              `${baseUrl}/api/v1/runs/${encodeURIComponent(runId)}` +
                `/events?after=${position}`,
              {
                headers: { accept: 'text/event-stream' },
                signal: controller.signal,
              },
            )
            if (!response.ok) throw await readApiError(response)
            for (const event of parseBrowserEvents(await response.text())) {
              if (stopped) break
              if (event.cursor.stream_position <= position) continue
              position = event.cursor.stream_position
              onEvent(event)
            }
          } catch (error) {
            if (!stopped) onError?.(error)
          }
          if (!stopped) await replayDelay()
        }
      })()

      return { close, closed }
    },
    subscribeConversationStream(runId, afterSequence, onEvent, onError) {
      let sequence = afterSequence
      let stopped = false
      let resolveClosed!: () => void
      const closed = new Promise<void>(resolve => { resolveClosed = resolve })
      const controller = new AbortController()
      const close = () => {
        if (stopped) return
        stopped = true
        controller.abort()
        resolveClosed()
      }

      void (async () => {
        const decoder = new TextDecoder()
        while (!stopped) {
          try {
            const response = await fetchImpl(
              `${baseUrl}/api/v1/runs/${encodeURIComponent(runId)}` +
                `/conversation-stream?after=${sequence}`,
              {
                headers: { accept: 'text/event-stream' },
                signal: controller.signal,
              },
            )
            if (!response.ok) throw await readApiError(response)
            if (!response.body) {
              for (const event of parseConversationStreamEvents(await response.text())) {
                if (stopped || event.sequence <= sequence) continue
                sequence = event.sequence
                onEvent(event)
              }
            } else {
              const reader = response.body.getReader()
              let buffer = ''
              while (!stopped) {
                const chunk = await reader.read()
                if (chunk.done) break
                buffer += decoder.decode(chunk.value, { stream: true })
                const blocks = buffer.split(/\n\n+/)
                buffer = blocks.pop() ?? ''
                for (const event of parseConversationStreamEvents(blocks.join('\n\n'))) {
                  if (stopped || event.sequence <= sequence) continue
                  sequence = event.sequence
                  onEvent(event)
                }
              }
              buffer += decoder.decode()
              for (const event of parseConversationStreamEvents(buffer)) {
                if (stopped || event.sequence <= sequence) continue
                sequence = event.sequence
                onEvent(event)
              }
              reader.releaseLock()
            }
          } catch (error) {
            if (!stopped) onError?.(error)
          }
          if (!stopped) await replayDelay()
        }
      })()

      return { close, closed }
    },
  }
}

async function parseProjectResponse(
  response: Response,
): Promise<BrowserProject> {
  if (!response.ok) throw await readApiError(response)
  const body: unknown = await response.json()
  const parsed = browserProjectSchema.safeParse(
    typeof body === 'object' && body !== null && 'data' in body
      ? body.data
      : undefined,
  )
  if (!parsed.success) {
    throw new BrowserApiError(
      502,
      'invalid_response',
      'The server returned an invalid native project response.',
    )
  }
  return parsed.data
}

function parseBrowserEvents(body: string): BrowserEvent[] {
  const events: BrowserEvent[] = []
  for (const block of body.split(/\n\n+/)) {
    const data = block.split('\n')
      .filter(line => line.startsWith('data:'))
      .map(line => line.slice(5).trimStart())
      .join('\n')
    if (!data) continue
    const parsedJson: unknown = JSON.parse(data)
    events.push(browserEventSchema.parse(parsedJson))
  }
  return events
}

function parseConversationStreamEvents(body: string): BrowserConversationStreamEvent[] {
  const events: BrowserConversationStreamEvent[] = []
  for (const block of body.split(/\n\n+/)) {
    const data = block.split('\n')
      .filter(line => line.startsWith('data:'))
      .map(line => line.slice(5).trimStart())
      .join('\n')
    if (!data) continue
    const parsed = browserConversationStreamEventSchema.parse(JSON.parse(data))
    events.push(parsed)
  }
  return events
}

export function toWorkbenchView(input: BrowserWorkbench): WorkbenchView {
  const hasDurableConversationInput = (input.activities ?? [])
    .some(activity => activity.label === 'Conversation message')
  const agents: AgentView[] = input.tasks.map(task => ({
    id: task.task_id,
    name: roleName(task.role),
    role: roleLabel(task.role),
    objective: task.objective,
    status: agentStatus(task.status),
  }))
  const activities: ActivityView[] = [
    ...(hasDurableConversationInput
      ? []
      : input.tasks
        .filter(task => task.task_id.startsWith('tsk_core12_conversation_'))
        .map((task): ActivityView => ({
          id: `user-${task.task_id}`,
          kind: 'user',
          body: task.objective,
          timestamp: `#${input.cursor.stream_position}`,
        }))),
    ...input.tasks
      .filter(task => task.summary !== undefined)
      .map((task): ActivityView => ({
        id: `task-${task.task_id}`,
        kind: 'agent',
        agent: roleName(task.role),
        body: task.summary!,
        timestamp: `#${input.cursor.stream_position}`,
        tone: task.status === 'failed' || task.status === 'cancelled'
          ? 'blocked'
          : 'complete',
      })),
    ...input.artifacts.map((artifact): ActivityView => ({
      id: `artifact-${artifact.artifact_id}`,
      kind: 'artifact',
      artifactId: artifact.artifact_id,
      ...(artifact.display_name ? { displayName: artifact.display_name } : {}),
      body: `${artifact.display_name ?? artifact.artifact_id} · ${artifact.size_bytes} bytes · ${artifact.lifecycle_state}`,
      mediaType: artifact.media_type,
      producerTaskId: artifact.producer_task_id,
      validationStatus: artifact.validation_status,
      lifecycleState: artifact.lifecycle_state,
      timestamp: `#${input.cursor.stream_position}`,
    })),
    ...input.provider_issues.map((issue): ActivityView => ({
      id: `provider-${issue.request_id}`,
      kind: 'agent',
      agent: 'Provider gateway',
      body: `${issue.message} (${issue.code})`,
      timestamp: `#${input.cursor.stream_position}`,
      tone: 'blocked',
    })),
    ...dedupeAnswerActivities(input.activities ?? []).flatMap((activity): ActivityView[] => {
      if (activity.label === 'Conversation message' && activity.detail) {
        return [{
          id: `conversation-input-${activity.activity_id}`,
          kind: 'user',
          body: activity.detail,
          timestamp: activity.timestamp,
        }]
      }
      if (activity.label === 'AI answer generated' && activity.detail) {
        return [{
          id: `conversation-answer-${activity.activity_id}`,
          kind: 'agent',
          agent: 'Qwen assistant',
          body: activity.detail,
          timestamp: activity.timestamp,
          tone: 'complete',
        }]
      }
      if (activity.label === 'Bounded fallback response' && activity.detail) {
        return [{
          id: `conversation-fallback-${activity.activity_id}`,
          kind: 'agent',
          agent: 'ER Agent fallback',
          body: activity.detail,
          timestamp: activity.timestamp,
          tone: 'blocked',
        }]
      }
      return []
    }),
  ]
  return {
    project: {
      name: input.project_id,
      environment: 'Server-owned local workspace',
    },
    run: {
      id: input.run.run_id,
      title: input.run.objective,
      status: 'blocked',
      lastDurableEvent: input.cursor.event_id ?? 'No durable event',
      ...(input.run.branch_id ? { branchId: input.run.branch_id } : {}),
      ...(input.run.parent_run_id ? { parentRunId: input.run.parent_run_id } : {}),
      ...(input.run.branch_status ? { branchStatus: input.run.branch_status } : {}),
    },
    datasets: [{
      name: 'No study data attached',
      detail: input.run.mode === 'evaluation'
        ? 'Prepared-study sandbox'
        : 'Formal run boundary',
    }],
    agents,
    activities,
    timeline: (input.activities ?? []).map(activity => ({
      id: activity.activity_id,
      phase: activity.phase,
      status: activity.status,
      label: activity.label,
      ...(activity.detail ? { detail: activity.detail } : {}),
      timestamp: activity.timestamp,
    })),
    gates: input.gates,
    ...(input.workflow ? { workflow: input.workflow } : {}),
    ...(input.context ? { context: toContextView(input.context) } : {}),
  }
}

function dedupeAnswerActivities(
  activities: readonly NonNullable<BrowserWorkbench['activities']>[number][],
) {
  const answerPositions = new Map<string, number>()
  const retained: Array<typeof activities[number] | null> = [...activities]
  for (let index = 0; index < retained.length; index += 1) {
    const activity = retained[index]
    if (activity?.label !== 'AI answer generated' || !activity.detail) continue
    const previousIndex = answerPositions.get(activity.detail)
    if (previousIndex === undefined) {
      answerPositions.set(activity.detail, index)
      continue
    }
    const previous = retained[previousIndex]
    const distance = previous
      ? Math.abs(Date.parse(activity.timestamp) - Date.parse(previous.timestamp))
      : Number.POSITIVE_INFINITY
    if (distance <= 1_000) retained[previousIndex] = null
    else answerPositions.set(activity.detail, index)
  }
  return retained.filter((activity): activity is NonNullable<typeof activity> =>
    activity !== null)
}

function toContextView(
  input: NonNullable<BrowserWorkbench['context']>,
): ContextView {
  return {
    version: input.context_version,
    coveredThroughPosition: input.covered_through_position,
    ...(input.summary
      ? {
          summary: {
            id: input.summary.summary_id,
            content: input.summary.content,
            artifactIds: input.summary.artifact_ids,
            gateIds: input.summary.gate_ids,
          },
        }
      : {}),
    entries: input.entries.map(entry => ({
      id: entry.context_id,
      title: entry.title,
      kind: entry.kind,
      source: entry.source,
      content: entry.content,
      artifactIds: entry.artifact_ids,
      gateIds: entry.gate_ids,
    })),
  }
}

async function readApiError(response: Response): Promise<BrowserApiError> {
  try {
    const body: unknown = await response.json()
    if (
      typeof body === 'object' && body !== null &&
      'error' in body && typeof body.error === 'object' &&
      body.error !== null && 'code' in body.error && 'message' in body.error &&
      typeof body.error.code === 'string' &&
      typeof body.error.message === 'string'
    ) {
      return new BrowserApiError(
        response.status,
        body.error.code,
        body.error.message,
      )
    }
  } catch {
    // The stable fallback below intentionally hides malformed server details.
  }
  return new BrowserApiError(
    response.status,
    'request_failed',
    'The local ER Agent server request failed.',
  )
}

function roleName(role: BrowserWorkbench['tasks'][number]['role']): string {
  if (role === 'orchestrator') return 'Coordinator'
  if (role === 'data_auditor') return 'Data Auditor'
  if (role === 'reviewer') return 'Reviewer'
  return 'Worker'
}

function roleLabel(role: BrowserWorkbench['tasks'][number]['role']): string {
  if (role === 'orchestrator') return 'Orchestrator'
  if (role === 'data_auditor') return 'Read-only auditor'
  if (role === 'reviewer') return 'Review agent'
  return 'Bounded worker'
}

function agentStatus(
  status: BrowserWorkbench['tasks'][number]['status'],
): AgentStatus {
  if (status === 'completed') return 'completed'
  if (status === 'failed' || status === 'cancelled') return 'blocked'
  return 'waiting'
}
