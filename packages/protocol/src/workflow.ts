import { z } from 'zod'
import {
  artifactIdSchema,
  attemptIdSchema,
  runIdSchema,
  taskIdSchema,
  workflowIdSchema,
} from './identifiers.js'

export const workflowCoreIdSchema = z.enum([
  'core1',
  'core2',
  'core3',
  'core4',
  'core5',
  'core6',
])

export const workflowFixtureSchema = z.enum([
  'mock01_small_molecule_oncology',
  'mock02_cart_nononco',
  'study_intake',
])

export const workflowExecutionPolicySchema = z.enum(['stepwise', 'full_auto'])
export const workflowStatusSchema = z.enum([
  'active',
  'paused',
  'completed',
  'blocked',
  'failed',
  'cancelled',
])
export const workflowStageStatusSchema = z.enum([
  'pending',
  'ready',
  'running',
  'paused',
  'blocked',
  'completed',
  'evaluation_only',
  'failed',
  'cancelled',
])
export const workflowExecutionStatusSchema = z.enum([
  'pending',
  'ran',
  'ran_after_block_for_scaffold_eval',
  'needs_review',
  'blocked_by_missing_source',
  'blocked_by_auditor',
  'failed',
  'unknown',
])

export const workflowAuditorStatusSchema = z.enum([
  'pending',
  'passed',
  'blocked',
  'needs_review',
  'unknown',
])
export const workflowValidatorStatusSchema = z.enum([
  'pending',
  'passed',
  'failed',
  'needs_review',
  'unknown',
])

export const workflowFormalReleaseSchema = z.enum([
  'pending',
  'released',
  'evaluation_only',
  'blocked',
  'not_applicable',
])

export const workflowStageSchema = z.object({
  core_id: workflowCoreIdSchema,
  label: z.string().min(1).max(256),
  status: workflowStageStatusSchema,
  execution_status: workflowExecutionStatusSchema,
  auditor_status: workflowAuditorStatusSchema,
  validator_status: workflowValidatorStatusSchema,
  formal_release: workflowFormalReleaseSchema,
  attempt: z.number().int().nonnegative(),
  task_id: taskIdSchema.optional(),
  attempt_id: attemptIdSchema.optional(),
  artifact_ids: z.array(artifactIdSchema).max(512),
  artifact_names: z.array(z.string().regex(/^[A-Za-z0-9._/-]{1,512}$/)).max(512),
  reason: z.string().max(4096).optional(),
  started_at: z.string().datetime({ offset: true }).optional(),
  completed_at: z.string().datetime({ offset: true }).optional(),
}).strict()

export const workflowStatePayloadSchema = z.object({
  workflow_id: workflowIdSchema,
  objective: z.string().min(1).max(8192),
  mode: z.enum(['formal', 'evaluation']),
  fixture: workflowFixtureSchema,
  target_core: z.number().int().min(1).max(6),
  execution_policy: workflowExecutionPolicySchema,
  status: workflowStatusSchema,
  current_core: workflowCoreIdSchema.optional(),
  stages: z.array(workflowStageSchema).length(6),
  blocking_reason: z.string().max(4096).optional(),
}).strict()

export type WorkflowCoreId = z.infer<typeof workflowCoreIdSchema>
export type WorkflowFixture = z.infer<typeof workflowFixtureSchema>
export type WorkflowExecutionPolicy = z.infer<typeof workflowExecutionPolicySchema>
export type WorkflowStatus = z.infer<typeof workflowStatusSchema>
export type WorkflowStageStatus = z.infer<typeof workflowStageStatusSchema>
export type WorkflowExecutionStatus = z.infer<typeof workflowExecutionStatusSchema>
export type WorkflowAuditorStatus = z.infer<typeof workflowAuditorStatusSchema>
export type WorkflowValidatorStatus = z.infer<typeof workflowValidatorStatusSchema>
export type WorkflowFormalRelease = z.infer<typeof workflowFormalReleaseSchema>
export type WorkflowStage = z.infer<typeof workflowStageSchema>
export type WorkflowStatePayload = z.infer<typeof workflowStatePayloadSchema>

export const workflowCoreDefinitions = [
  { core_id: 'core1', label: 'Understanding data' },
  { core_id: 'core2', label: 'Individual PK/PD review' },
  { core_id: 'core3', label: 'Exposure metrics' },
  { core_id: 'core4', label: 'Exposure-response exploration' },
  { core_id: 'core5', label: 'Statistical modeling' },
  { core_id: 'core6', label: 'Reporting and review' },
] as const

export function coreIndex(core: WorkflowCoreId): number {
  return Number(core.slice(4))
}

export function coreId(index: number): WorkflowCoreId {
  if (!Number.isInteger(index) || index < 1 || index > 6) {
    throw new Error(`Core index is outside 1-6: ${index}`)
  }
  return `core${index}` as WorkflowCoreId
}

export function initialWorkflowStages(): WorkflowStage[] {
  return workflowCoreDefinitions.map((definition, index) => ({
    core_id: definition.core_id,
    label: definition.label,
    status: index === 0 ? 'ready' : 'pending',
    execution_status: 'pending',
    auditor_status: 'pending',
    validator_status: 'pending',
    formal_release: 'pending',
    attempt: 0,
    artifact_ids: [],
    artifact_names: [],
  }))
}

export function stageFor(
  stages: readonly WorkflowStage[],
  core: WorkflowCoreId,
): WorkflowStage {
  const stage = stages.find(candidate => candidate.core_id === core)
  if (!stage) throw new Error(`Workflow stage is missing: ${core}`)
  return stage
}

export function toRunId(workflowId: string): string {
  return runIdSchema.parse(workflowId.replace(/^wfl_/, 'run_wfl_'))
}
