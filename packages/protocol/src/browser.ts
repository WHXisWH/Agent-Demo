import { z } from 'zod'
import {
  contentHashSchema,
  mediaTypeSchema,
} from './artifacts.js'
import {
  artifactIdSchema,
  contextEntryIdSchema,
  contextSummaryIdSchema,
  conversationIdSchema,
  eventIdSchema,
  gateIdSchema,
  modelRequestIdSchema,
  projectIdSchema,
  runIdSchema,
  taskIdSchema,
  workflowIdSchema,
} from './identifiers.js'
import { modelProviderErrorSchema } from './model.js'
import {
  branchMergeActionSchema,
  branchStatusSchema,
  gateOptionSchema,
} from './commands.js'
import {
  workflowAuditorStatusSchema,
  workflowValidatorStatusSchema,
  workflowCoreIdSchema,
  workflowExecutionStatusSchema,
  workflowFormalReleaseSchema,
  workflowStageStatusSchema,
  workflowStatusSchema,
} from './workflow.js'

export const browserCursorSchema = z.object({
  stream_position: z.number().int().nonnegative(),
  event_id: eventIdSchema.nullable(),
}).strict()

export const browserRunSchema = z.object({
  run_id: runIdSchema,
  objective: z.string().min(1).max(8_192),
  mode: z.enum(['formal', 'evaluation']),
  status: z.enum(['active', 'completed', 'failed', 'cancelled']),
  parent_run_id: runIdSchema.optional(),
  branch_id: z.string().regex(/^branch_[a-z0-9_-]{3,96}$/).optional(),
  branch_status: branchStatusSchema.optional(),
}).strict()

export const browserTaskSchema = z.object({
  task_id: taskIdSchema,
  role: z.enum(['orchestrator', 'worker', 'data_auditor', 'reviewer']),
  objective: z.string().min(1).max(8_192),
  status: z.enum(['pending', 'running', 'completed', 'failed', 'cancelled']),
  artifact_ids: z.array(artifactIdSchema).max(64),
  summary: z.string().min(1).max(8_192).optional(),
}).strict()

export const browserGateSchema = z.object({
  gate_id: gateIdSchema,
  workflow_id: workflowIdSchema.optional(),
  gate_code: z.string().min(1).max(128),
  prompt: z.string().min(1).max(8_192),
  blocking: z.boolean(),
  status: z.enum(['pending', 'resolved']),
  options: z.array(gateOptionSchema).max(8).optional(),
  selected_option_id: gateOptionSchema.shape.option_id.optional(),
  recommendation: z.string().min(1).max(2_048).optional(),
  why_it_matters: z.string().min(1).max(1_024).optional(),
  evidence: z.array(z.string().min(1).max(512)).max(32).optional(),
  decision: z.enum(['approved', 'rejected', 'superseded']).optional(),
  rationale: z.string().min(1).max(8_192).optional(),
  decided_by: z.string().min(1).max(256).optional(),
}).strict()

export const browserArtifactSchema = z.object({
  artifact_id: artifactIdSchema,
  // Only the safe basename is exposed to the browser; workspace-relative
  // paths remain server-owned while users still get the governed output name.
  display_name: z.string().regex(/^[A-Za-z0-9._-]{1,128}$/).optional(),
  media_type: mediaTypeSchema,
  content_hash: contentHashSchema,
  size_bytes: z.number().int().nonnegative(),
  producer_task_id: taskIdSchema,
  validation_status: z.enum(['pending', 'not_required', 'passed', 'failed']),
  lifecycle_state: z.enum(['staged', 'promoted']),
}).strict()

export const browserProviderIssueSchema = modelProviderErrorSchema.pick({
  code: true,
  message: true,
  retryable: true,
}).extend({ request_id: modelRequestIdSchema }).strict()

export const browserActivitySchema = z.object({
  activity_id: z.string().regex(/^[a-z][a-z0-9_.:-]{2,191}$/),
  phase: z.enum(['input', 'planning', 'model', 'tool', 'output', 'gate']),
  status: z.enum(['queued', 'running', 'completed', 'blocked']),
  label: z.string().min(1).max(256),
  detail: z.string().max(4_096).optional(),
  task_id: taskIdSchema.optional(),
  timestamp: z.string().datetime({ offset: true }),
}).strict()

export const browserContextEntrySchema = z.object({
  context_id: contextEntryIdSchema,
  scope: z.enum(['conversation', 'run', 'task', 'branch']),
  kind: z.enum([
    'user_instruction',
    'task_objective',
    'decision',
    'finding',
    'artifact_summary',
    'task_summary',
    'branch_note',
  ]),
  title: z.string().min(1).max(256),
  content: z.string().min(1).max(4_096),
  source: z.enum([
    'explicit_user_instruction',
    'explicit_user_decision',
    'deterministic_tool_result',
    'validator_result',
    'gate_decision',
    'artifact_metadata',
    'model_inference',
    'imported_domain_rule',
  ]),
  artifact_ids: z.array(artifactIdSchema).max(64),
  gate_ids: z.array(gateIdSchema).max(16),
  task_id: taskIdSchema.optional(),
}).strict()

export const browserContextSummarySchema = z.object({
  summary_id: contextSummaryIdSchema,
  scope: z.enum(['conversation', 'run', 'task', 'branch']),
  content: z.string().min(1).max(4_096),
  covered_through_position: z.number().int().nonnegative(),
  artifact_ids: z.array(artifactIdSchema).max(64),
  gate_ids: z.array(gateIdSchema).max(16),
  strategy: z.literal('deterministic_projection'),
}).strict()

export const browserContextSchema = z.object({
  context_version: z.number().int().nonnegative(),
  covered_through_position: z.number().int().nonnegative(),
  summary: browserContextSummarySchema.optional(),
  entries: z.array(browserContextEntrySchema).max(128),
}).strict()

export const browserWorkflowStageSchema = z.object({
  core_id: workflowCoreIdSchema,
  label: z.string().min(1).max(256),
  status: workflowStageStatusSchema,
  execution_status: workflowExecutionStatusSchema,
  auditor_status: workflowAuditorStatusSchema,
  validator_status: workflowValidatorStatusSchema,
  formal_release: workflowFormalReleaseSchema,
  attempt: z.number().int().nonnegative(),
  artifact_ids: z.array(artifactIdSchema).max(64),
  artifact_names: z.array(z.string().regex(/^[A-Za-z0-9._/-]{1,512}$/)).max(64),
  reason: z.string().max(4096).optional(),
}).strict()

export const browserWorkflowSchema = z.object({
  workflow_id: workflowIdSchema,
  objective: z.string().min(1).max(8192),
  mode: z.enum(['formal', 'evaluation']),
  fixture: z.string().min(1).max(128),
  target_core: z.number().int().min(1).max(6),
  execution_policy: z.enum(['stepwise', 'full_auto']),
  status: workflowStatusSchema,
  current_core: workflowCoreIdSchema.optional(),
  blocking_reason: z.string().max(4096).optional(),
  stages: z.array(browserWorkflowStageSchema).length(6),
}).strict()

export const browserWorkflowStartRequestSchema = z.object({
  workflow_id: workflowIdSchema,
  objective: z.string().min(1).max(8192),
  mode: z.enum(['formal', 'evaluation']),
  study_key: z.string().regex(/^[a-z0-9][a-z0-9_-]{1,63}$/),
  target_core: z.number().int().min(1).max(6),
  execution_policy: z.enum(['stepwise', 'full_auto']),
}).strict()

export const browserWorkflowControlRequestSchema = z.object({
  workflow_id: workflowIdSchema,
  core_id: workflowCoreIdSchema.optional(),
  reason: z.string().min(1).max(4096).optional(),
  rationale: z.string().min(1).max(4096).optional(),
}).strict()

export const browserWorkbenchSchema = z.object({
  schema_version: z.literal(1),
  cursor: browserCursorSchema,
  project_id: projectIdSchema,
  conversation_id: conversationIdSchema,
  run: browserRunSchema,
  tasks: z.array(browserTaskSchema).max(1_024),
  gates: z.array(browserGateSchema).max(1_024),
  artifacts: z.array(browserArtifactSchema).max(4_096),
  provider_issues: z.array(browserProviderIssueSchema).max(128),
  activities: z.array(browserActivitySchema).max(4_096).optional(),
  context: browserContextSchema.optional(),
  workflow: browserWorkflowSchema.optional(),
}).strict()

export const browserWorkbenchResponseSchema = z.object({
  data: browserWorkbenchSchema,
}).strict()

const browserPackageStatusSchema = z.object({
  name: z.string().regex(/^[A-Za-z][A-Za-z0-9.]{0,127}$/),
  status: z.enum(['ready', 'missing', 'unknown']),
}).strict()

const browserCore1GateSchema = z.object({
  gate_code: z.string().regex(/^CORE1_[A-Z0-9_]{2,96}$/),
  owner: z.string().regex(/^[A-Za-z][A-Za-z0-9_]{1,127}$/),
  blocking_scope: z.string().min(1).max(256),
}).strict()

const browserExpectedArtifactSchema = z.string()
  .min(1)
  .max(512)
  .regex(/^[A-Za-z0-9._/-]+$/)
  .refine(value => !value.startsWith('/') && !value.split('/').includes('..'), {
    message: 'Expected a contained relative artifact identifier',
  })

export const browserCore1PreflightSchema = z.object({
  schema_version: z.literal(1),
  domain_pack: z.object({
    name: z.string().min(1).max(128),
    revision: z.string().regex(/^[0-9a-f]{40}$/),
    asset_count: z.number().int().positive(),
    status: z.literal('ready'),
  }).strict(),
  core: z.object({
    core_id: z.literal('core1'),
    label: z.string().min(1).max(128),
    entrypoint: z.literal('er_initialize_understanding_data'),
    gate_count: z.number().int().nonnegative(),
    expected_artifact_count: z.number().int().nonnegative(),
    gates: z.array(browserCore1GateSchema).max(32),
    expected_artifacts: z.array(browserExpectedArtifactSchema).max(256),
  }).strict(),
  r_runtime: z.discriminatedUnion('status', [
    z.object({ status: z.literal('unavailable') }).strict(),
    z.object({
      status: z.literal('ready'),
      version: z.string().regex(/^\d+\.\d+\.\d+$/),
    }).strict(),
  ]),
  required_packages: z.array(browserPackageStatusSchema).max(128),
  optional_packages: z.array(browserPackageStatusSchema).max(128),
  execution: z.discriminatedUnion('status', [
    z.object({ status: z.literal('ready'), blockers: z.tuple([]) }).strict(),
    z.object({
      status: z.literal('blocked'),
      blockers: z.array(z.enum([
        'r_runtime_unavailable',
        'required_r_packages_missing',
      ])).min(1).max(2),
    }).strict(),
  ]),
}).strict()

const browserRunIndexSchema = z.object({
  run_id: runIdSchema,
  conversation_id: conversationIdSchema,
  mode: z.enum(['formal', 'evaluation']),
  projection_state: z.enum(['initializing', 'ready']),
  runtime_status: z.enum(['active', 'completed', 'failed', 'cancelled']).nullable(),
  parent_run_id: runIdSchema.optional(),
  branch_id: z.string().regex(/^branch_[a-z0-9_-]{3,96}$/).optional(),
  branch_status: branchStatusSchema.optional(),
  counts: z.object({
    tasks: z.number().int().nonnegative(),
    pending_gates: z.number().int().nonnegative(),
    artifacts: z.number().int().nonnegative(),
  }).strict(),
}).strict()

export const browserProjectSchema = z.object({
  schema_version: z.literal(1),
  project_id: projectIdSchema,
  active_run_id: runIdSchema.nullable(),
  runs: z.array(browserRunIndexSchema).max(1_024),
}).strict()

export const createBrowserRunRequestSchema = z.object({
  objective: z.string().min(1).max(8_192),
  mode: z.enum(['formal', 'evaluation']),
}).strict()

export const browserBranchSchema = z.object({
  schema_version: z.literal(1),
  branch_id: z.string().regex(/^branch_[a-z0-9_-]{3,96}$/),
  parent_run_id: runIdSchema,
  run_id: runIdSchema,
  branch_status: branchStatusSchema,
  project: browserProjectSchema,
}).strict()

export const browserBranchMergeRequestSchema = z.object({
  action: branchMergeActionSchema,
  rationale: z.string().min(1).max(8_192),
  idempotency_key: z.string().regex(/^[A-Za-z0-9][A-Za-z0-9._:-]{2,127}$/),
  candidate_artifact_ids: z.array(artifactIdSchema).max(64),
}).strict()

export const browserBranchMergeSchema = z.object({
  schema_version: z.literal(1),
  branch_id: z.string().regex(/^branch_[a-z0-9_-]{3,96}$/),
  parent_run_id: runIdSchema,
  run_id: runIdSchema,
  action: branchMergeActionSchema,
  status: branchStatusSchema,
  candidate_artifact_ids: z.array(artifactIdSchema).max(64),
  promoted_artifact_ids: z.array(artifactIdSchema).max(64),
  project: browserProjectSchema,
}).strict()

export const selectBrowserRunRequestSchema = z.object({
  run_id: runIdSchema,
}).strict()

export const browserConversationStudySchema = z.object({
  study_key: z.string().regex(/^[a-z][a-z0-9_-]{1,63}$/),
  label: z.string().min(1).max(256),
  fixture: z.string().regex(/^[a-z][a-z0-9_-]{1,127}$/),
}).strict()

export const browserConversationMessageRequestSchema = z.object({
  message: z.string().trim().min(1).max(4_096),
  study_key: z.string().regex(/^[a-z][a-z0-9_-]{1,63}$/),
}).strict()

export const browserConversationLaunchSchema = z.discriminatedUnion('status', [
  z.object({
    schema_version: z.literal(1),
    task_id: taskIdSchema,
    study_key: z.string().regex(/^[a-z][a-z0-9_-]{1,63}$/),
    status: z.literal('accepted'),
  }).strict(),
  z.object({
    schema_version: z.literal(1),
    response_id: z.string().regex(/^rsp_[a-z0-9_-]{3,127}$/),
    study_key: z.string().regex(/^[a-z][a-z0-9_-]{1,63}$/),
    status: z.literal('answered'),
    answer: z.string().min(1).max(16_384),
    evidence_context_ids: z.array(contextEntryIdSchema).max(32),
    evidence_artifact_ids: z.array(artifactIdSchema).max(64),
    evidence_gate_ids: z.array(gateIdSchema).max(16),
  }).strict(),
  z.object({
    schema_version: z.literal(1),
    status: z.literal('branched'),
    study_key: z.string().regex(/^[a-z][a-z0-9_-]{1,63}$/),
    branch_id: z.string().regex(/^branch_[a-z0-9_-]{3,96}$/),
    parent_run_id: runIdSchema,
    run_id: runIdSchema,
    branch_status: branchStatusSchema,
    project: browserProjectSchema,
  }).strict(),
])

const browserConversationStreamEnvelope = {
  schema_version: z.literal(1),
  stream_id: z.string().regex(/^cstream_[a-z0-9_-]{3,96}$/),
  run_id: runIdSchema,
  sequence: z.number().int().nonnegative(),
  timestamp: z.string().datetime({ offset: true }),
}

export const browserConversationStreamEventSchema = z.discriminatedUnion(
  'event_type',
  [
    z.object({
      ...browserConversationStreamEnvelope,
      event_type: z.literal('conversation.status'),
      data: z.object({
        status: z.enum(['queued', 'thinking', 'running_tool', 'writing', 'completed', 'failed']),
        label: z.string().min(1).max(256),
        detail: z.string().max(1_024).optional(),
        task_id: taskIdSchema.optional(),
      }).strict(),
    }).strict(),
    z.object({
      ...browserConversationStreamEnvelope,
      event_type: z.literal('conversation.delta'),
      data: z.object({
        delta: z.string().min(1).max(2_048),
      }).strict(),
    }).strict(),
    z.object({
      ...browserConversationStreamEnvelope,
      event_type: z.literal('conversation.completed'),
      data: z.object({
        text: z.string().max(16_384),
      }).strict(),
    }).strict(),
    z.object({
      ...browserConversationStreamEnvelope,
      event_type: z.literal('conversation.failed'),
      data: z.object({
        message: z.string().min(1).max(1_024),
      }).strict(),
    }).strict(),
  ],
)

export const gateDecisionRequestSchema = z.object({
  decision: z.enum(['approved', 'rejected', 'superseded']),
  rationale: z.string().min(1).max(8_192),
  decided_by: z.string().min(1).max(256),
  idempotency_key: z.string().regex(/^[A-Za-z0-9][A-Za-z0-9._:-]{2,127}$/),
  selected_option_id: gateOptionSchema.shape.option_id.optional(),
}).strict()

const browserEventEnvelope = {
  schema_version: z.literal(1),
  cursor: browserCursorSchema,
  run_id: runIdSchema,
  timestamp: z.string().datetime({ offset: true }),
}

export const browserEventSchema = z.discriminatedUnion('event_type', [
  z.object({
    ...browserEventEnvelope,
    event_type: z.literal('task.changed'),
    data: browserTaskSchema,
  }).strict(),
  z.object({
    ...browserEventEnvelope,
    event_type: z.literal('gate.changed'),
    data: browserGateSchema,
  }).strict(),
  z.object({
    ...browserEventEnvelope,
    event_type: z.literal('artifact.changed'),
    data: browserArtifactSchema,
  }).strict(),
  z.object({
    ...browserEventEnvelope,
    event_type: z.literal('provider.issue'),
    data: browserProviderIssueSchema,
  }).strict(),
  z.object({
    ...browserEventEnvelope,
    event_type: z.literal('activity.changed'),
    data: browserActivitySchema,
  }).strict(),
])

export type BrowserCursor = z.infer<typeof browserCursorSchema>
export type BrowserRun = z.infer<typeof browserRunSchema>
export type BrowserTask = z.infer<typeof browserTaskSchema>
export type BrowserGate = z.infer<typeof browserGateSchema>
export type BrowserGateOption = z.infer<typeof gateOptionSchema>
export type BrowserArtifact = z.infer<typeof browserArtifactSchema>
export type BrowserProviderIssue = z.infer<typeof browserProviderIssueSchema>
export type BrowserActivity = z.infer<typeof browserActivitySchema>
export type BrowserWorkbench = z.infer<typeof browserWorkbenchSchema>
export type BrowserWorkflow = z.infer<typeof browserWorkflowSchema>
export type BrowserWorkflowStartRequest = z.infer<typeof browserWorkflowStartRequestSchema>
export type BrowserWorkflowControlRequest = z.infer<typeof browserWorkflowControlRequestSchema>
export type BrowserCore1Preflight = z.infer<typeof browserCore1PreflightSchema>
export type BrowserProject = z.infer<typeof browserProjectSchema>
export type BrowserBranch = z.infer<typeof browserBranchSchema>
export type BrowserBranchMergeRequest = z.infer<typeof browserBranchMergeRequestSchema>
export type BrowserBranchMerge = z.infer<typeof browserBranchMergeSchema>
export type CreateBrowserRunRequest = z.infer<typeof createBrowserRunRequestSchema>
export type BrowserConversationStudy = z.infer<
  typeof browserConversationStudySchema
>
export type BrowserConversationMessageRequest = z.infer<
  typeof browserConversationMessageRequestSchema
>
export type BrowserConversationLaunch = z.infer<
  typeof browserConversationLaunchSchema
>
export type BrowserConversationStreamEvent = z.infer<
  typeof browserConversationStreamEventSchema
>
export type BrowserEvent = z.infer<typeof browserEventSchema>
export type GateDecisionRequest = z.infer<typeof gateDecisionRequestSchema>
