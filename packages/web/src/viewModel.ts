export type AgentStatus = 'completed' | 'blocked' | 'waiting'

export type AgentView = {
  id: string
  name: string
  role: string
  objective: string
  status: AgentStatus
}

export type ActivityView =
  | { id: string; kind: 'user'; body: string; timestamp: string }
  | {
      id: string
      kind: 'agent'
      agent: string
      body: string
      timestamp: string
      tone: 'complete' | 'blocked'
    }
  | {
      id: string
      kind: 'artifact'
      artifactId: string
      displayName?: string
      body: string
      mediaType: string
      producerTaskId?: string
      validationStatus?: 'pending' | 'not_required' | 'passed' | 'failed'
      lifecycleState?: 'staged' | 'promoted'
      timestamp: string
    }

export type WorkbenchView = {
  project: { name: string; environment: string }
  run: {
    id: string
    title: string
    status: 'blocked'
    lastDurableEvent: string
    branchId?: string
    parentRunId?: string
    branchStatus?: import('@er-agent/protocol').BranchStatus
  }
  datasets: Array<{ name: string; detail: string }>
  agents: AgentView[]
  activities: ActivityView[]
  timeline: TimelineView[]
  context?: ContextView
  gates?: import('@er-agent/protocol').BrowserGate[]
  workflow?: import('@er-agent/protocol').BrowserWorkflow
}

export type TimelineView = {
  id: string
  phase: 'input' | 'planning' | 'model' | 'tool' | 'output' | 'gate'
  status: 'queued' | 'running' | 'completed' | 'blocked'
  label: string
  detail?: string
  timestamp: string
}

export type ContextEntryView = {
  id: string
  title: string
  kind: string
  source: string
  content: string
  artifactIds: string[]
  gateIds: string[]
}

export type ContextView = {
  version: number
  coveredThroughPosition: number
  summary?: {
    id: string
    content: string
    artifactIds: string[]
    gateIds: string[]
  }
  entries: ContextEntryView[]
}

export const d1WorkbenchFixture: WorkbenchView = {
  project: { name: 'Exposure Response Lab', environment: 'Local workspace' },
  run: {
    id: 'run_d1_synthetic_001',
    title: 'Synthetic response review',
    status: 'blocked',
    lastDurableEvent: 'model.turn_recorded · provider failure',
  },
  datasets: [
    { name: 'No study data attached', detail: 'Synthetic-only D1 boundary' },
  ],
  agents: [
    {
      id: 'agt_d1_synthetic_coordinator_001',
      name: 'Coordinator',
      role: 'Orchestrator',
      objective: 'Release one bounded worker task packet.',
      status: 'completed',
    },
    {
      id: 'agt_d1_synthetic_worker_001',
      name: 'Worker',
      role: 'Synthetic tool worker',
      objective: 'Produce one governed text artifact.',
      status: 'completed',
    },
    {
      id: 'agt_d1_synthetic_auditor_001',
      name: 'Data Auditor',
      role: 'Read-only auditor',
      objective: 'Review provenance without changing evidence.',
      status: 'completed',
    },
  ],
  activities: [
    {
      id: 'activity-user-001',
      kind: 'user',
      body: 'Run the bounded synthetic multi-agent workflow and retain its evidence.',
      timestamp: '00:03',
    },
    {
      id: 'activity-agent-001',
      kind: 'agent',
      agent: 'Coordinator',
      body: 'Released one task packet with an exact tool grant and no undeclared context.',
      timestamp: '00:03',
      tone: 'complete',
    },
    {
      id: 'activity-agent-002',
      kind: 'agent',
      agent: 'Worker',
      body: 'Executed echo_text@1 once and registered a staged text artifact.',
      timestamp: '00:03',
      tone: 'complete',
    },
    {
      id: 'activity-artifact-001',
      kind: 'artifact',
      artifactId: 'art_d1_synthetic_worker_001',
      body: 'synthetic alpha',
      mediaType: 'text/plain',
      timestamp: '00:03',
    },
    {
      id: 'activity-agent-003',
      kind: 'agent',
      agent: 'Data Auditor',
      body: 'No synthetic provenance finding.',
      timestamp: '00:03',
      tone: 'complete',
    },
    {
      id: 'activity-agent-004',
      kind: 'agent',
      agent: 'Provider gateway',
      body: 'The live qwen3.7-plus probe returned 404 model_not_found. No D1 pass is claimed.',
      timestamp: '00:04',
      tone: 'blocked',
    },
  ],
  timeline: [
    { id: 'trace-input', phase: 'input', status: 'completed', label: 'Request received', detail: 'Synthetic fixture input', timestamp: '00:03' },
    { id: 'trace-plan', phase: 'planning', status: 'completed', label: 'Task packet released', detail: 'Exact tool grant and write scope', timestamp: '00:03' },
    { id: 'trace-tool', phase: 'tool', status: 'completed', label: 'Tool executed', detail: 'echo_text@1 · fixture only', timestamp: '00:03' },
    { id: 'trace-output', phase: 'output', status: 'blocked', label: 'Provider evidence blocked', detail: 'No D1 pass is claimed', timestamp: '00:04' },
  ],
}
