import { z } from 'zod'
import {
  agentIdSchema,
  artifactIdSchema,
  artifactSchemaRefSchema,
  artifactStorageRootSchema,
  attemptIdSchema,
  canonicalRelativePathSchema,
  contentHashSchema,
  conversationIdSchema,
  correlationIdSchema,
  contextEntryIdSchema,
  contextSummaryIdSchema,
  contextEntryPayloadSchema,
  contextSummaryPayloadSchema,
  d1TaskPacketSchema,
  branchStatusSchema,
  gateOptionSchema,
  eventIdSchema,
  eventVisibilitySchema,
  gateIdSchema,
  mediaTypeSchema,
  materializationFailureCodeSchema,
  projectIdSchema,
  runIdSchema,
  sideEffectIdSchema,
  taskIdSchema,
  validationIdSchema,
  validatorRefSchema,
  workflowIdSchema,
  workflowStatePayloadSchema,
} from '@er-agent/protocol'

export const runStateSchema = z
  .object({
    run_id: runIdSchema,
    objective: z.string().min(1),
    mode: z.enum(['formal', 'evaluation']),
    status: z.enum(['active', 'completed', 'failed', 'cancelled']),
    parent_run_id: runIdSchema.optional(),
    branch_id: z.string().regex(/^branch_[a-z0-9_-]{3,96}$/).optional(),
    branch_status: branchStatusSchema.optional(),
  })
  .strict()

export const taskStateSchema = z
  .object({
    task_id: taskIdSchema,
    run_id: runIdSchema,
    objective: z.string().min(1),
    role: z.enum(['orchestrator', 'worker', 'data_auditor', 'reviewer']),
    dependency_task_ids: z.array(taskIdSchema),
    parent_task_id: taskIdSchema.optional(),
    status: z.enum(['pending', 'running', 'completed', 'failed', 'cancelled']),
    active_attempt_id: attemptIdSchema.optional(),
    active_agent_id: agentIdSchema.optional(),
    artifact_ids: z.array(artifactIdSchema),
    summary: z.string().min(1).optional(),
    task_packet: d1TaskPacketSchema.optional(),
  })
  .strict()

export const gateStateSchema = z
  .object({
    gate_id: gateIdSchema,
    run_id: runIdSchema,
    workflow_id: workflowIdSchema.optional(),
    gate_code: z.string().min(1),
    prompt: z.string().min(1),
    blocking: z.boolean(),
    options: z.array(gateOptionSchema).max(8).optional(),
    status: z.enum(['pending', 'resolved']),
    selected_option_id: gateOptionSchema.shape.option_id.optional(),
    decision: z.enum(['approved', 'rejected', 'superseded']).optional(),
    rationale: z.string().min(1).optional(),
    decided_by: z.string().min(1).optional(),
  })
  .strict()

export const artifactValidationRecordStateSchema = z
  .object({
    validation_id: validationIdSchema,
    validator: validatorRefSchema,
    authority: z.literal('builder_owned'),
    outcome: z.enum(['passed', 'failed']),
    summary: z.string().min(1),
    evidence_artifact_ids: z.array(artifactIdSchema),
  })
  .strict()

export const artifactStateSchema = z
  .object({
    artifact_id: artifactIdSchema,
    run_id: runIdSchema,
    storage_root: artifactStorageRootSchema,
    relative_path: canonicalRelativePathSchema,
    canonical_path: canonicalRelativePathSchema.optional(),
    media_type: mediaTypeSchema,
    content_hash: contentHashSchema,
    size_bytes: z.number().int().nonnegative(),
    producer_task_id: taskIdSchema,
    source_artifact_ids: z.array(artifactIdSchema),
    schema_ref: artifactSchemaRefSchema.optional(),
    validation_requirement: z.enum(['required', 'not_required']),
    validation_status: z.enum(['pending', 'not_required', 'passed', 'failed']),
    validation_records: z.array(artifactValidationRecordStateSchema),
    lifecycle_state: z.enum(['staged', 'promoted']),
    promoted_by: z.string().min(1).optional(),
    promotion_rationale: z.string().min(1).optional(),
    materialization_status: z.enum([
      'not_requested',
      'pending',
      'succeeded',
      'failed',
    ]),
    materialization_ids: z.array(sideEffectIdSchema),
    materialization_id: sideEffectIdSchema.optional(),
    materialization_request_event_id: eventIdSchema.optional(),
    materialization_project_id: projectIdSchema.optional(),
    materialization_conversation_id: conversationIdSchema.optional(),
    materialization_correlation_id: correlationIdSchema.optional(),
    materialization_visibility: eventVisibilitySchema.optional(),
    materialization_error_code: materializationFailureCodeSchema.optional(),
    materialization_error_summary: z.string().min(1).optional(),
    materialization_completion_kind: z
      .enum(['published', 'reconciled_existing'])
      .optional(),
    materialized_content_hash: contentHashSchema.optional(),
    materialized_size_bytes: z.number().int().nonnegative().optional(),
  })
  .strict()

export const contextEntryStateSchema = contextEntryPayloadSchema
  .extend({
    run_id: runIdSchema,
    conversation_id: conversationIdSchema,
    recorded_event_id: eventIdSchema,
    recorded_at: z.string().datetime({ offset: true }),
  })
  .strict()

export const contextSummaryStateSchema = contextSummaryPayloadSchema
  .extend({
    run_id: runIdSchema,
    conversation_id: conversationIdSchema,
    recorded_event_id: eventIdSchema,
    recorded_at: z.string().datetime({ offset: true }),
  })
  .strict()

export const workflowStateSchema = workflowStatePayloadSchema
  .extend({ run_id: runIdSchema })
  .strict()

export const runtimeStateSchema = z
  .object({
    schema_version: z.literal(1),
    last_applied_position: z.number().int().nonnegative(),
    last_applied_event_id: eventIdSchema.nullable(),
    runs: z.record(runIdSchema, runStateSchema),
    tasks: z.record(taskIdSchema, taskStateSchema),
    gates: z.record(gateIdSchema, gateStateSchema),
    artifacts: z.record(artifactIdSchema, artifactStateSchema),
    // Defaults keep snapshots from before Context Manager v1 replayable.
    context_entries: z.record(contextEntryIdSchema, contextEntryStateSchema).default({}),
    context_summaries: z.record(contextSummaryIdSchema, contextSummaryStateSchema).default({}),
    workflows: z.record(workflowIdSchema, workflowStateSchema).default({}),
  })
  .strict()

export type RunState = z.infer<typeof runStateSchema>
export type TaskState = z.infer<typeof taskStateSchema>
export type GateState = z.infer<typeof gateStateSchema>
export type ArtifactValidationRecordState = z.infer<
  typeof artifactValidationRecordStateSchema
>
export type ArtifactState = z.infer<typeof artifactStateSchema>
export type ContextEntryState = z.infer<typeof contextEntryStateSchema>
export type ContextSummaryState = z.infer<typeof contextSummaryStateSchema>
export type WorkflowState = z.infer<typeof workflowStateSchema>
export type RuntimeState = z.infer<typeof runtimeStateSchema>

export function createInitialRuntimeState(): RuntimeState {
  return {
    schema_version: 1,
    last_applied_position: 0,
    last_applied_event_id: null,
    runs: {},
    tasks: {},
    gates: {},
    artifacts: {},
    context_entries: {},
    context_summaries: {},
    workflows: {},
  }
}
