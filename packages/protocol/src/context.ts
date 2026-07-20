import { z } from 'zod'
import {
  artifactIdSchema,
  contextEntryIdSchema,
  contextSummaryIdSchema,
  eventIdSchema,
  gateIdSchema,
  taskIdSchema,
} from './identifiers.js'

export const contextScopeSchema = z.enum([
  'conversation',
  'run',
  'task',
  'branch',
])

export const contextEntryKindSchema = z.enum([
  'user_instruction',
  'task_objective',
  'decision',
  'finding',
  'artifact_summary',
  'task_summary',
  'branch_note',
])

export const contextEntrySourceSchema = z.enum([
  'explicit_user_instruction',
  'explicit_user_decision',
  'deterministic_tool_result',
  'validator_result',
  'gate_decision',
  'artifact_metadata',
  'model_inference',
  'imported_domain_rule',
])

export const contextAudienceSchema = z.enum([
  'orchestrator',
  'worker',
  'data_auditor',
  'reviewer',
])

const uniqueIds = <Schema extends z.ZodTypeAny>(schema: Schema, max: number) =>
  z.array(schema).max(max).refine(
    values => new Set(values).size === values.length,
    'Context references must be unique',
  )

export const contextEntryPayloadSchema = z
  .object({
    context_id: contextEntryIdSchema,
    scope: contextScopeSchema,
    kind: contextEntryKindSchema,
    title: z.string().min(1).max(256),
    content: z.string().min(1).max(8_192),
    source: contextEntrySourceSchema,
    visible_to_roles: z.array(contextAudienceSchema).min(1).max(4).refine(
      values => new Set(values).size === values.length,
      'Context audiences must be unique',
    ),
    source_event_ids: uniqueIds(eventIdSchema, 32),
    artifact_ids: uniqueIds(artifactIdSchema, 64),
    gate_ids: uniqueIds(gateIdSchema, 16),
    tags: z.array(z.string().regex(/^[a-z][a-z0-9_-]{1,63}$/)).max(16).refine(
      values => new Set(values).size === values.length,
      'Context tags must be unique',
    ),
    task_id: taskIdSchema.optional(),
    supersedes_context_id: contextEntryIdSchema.optional(),
  })
  .strict()

export const contextSummaryPayloadSchema = z
  .object({
    summary_id: contextSummaryIdSchema,
    scope: contextScopeSchema,
    content: z.string().min(1).max(16_384),
    source_context_ids: uniqueIds(contextEntryIdSchema, 128),
    artifact_ids: uniqueIds(artifactIdSchema, 64),
    gate_ids: uniqueIds(gateIdSchema, 16),
    covered_through_position: z.number().int().nonnegative(),
    strategy: z.literal('deterministic_projection'),
    content_hash: z.string().regex(/^sha256:[a-f0-9]{64}$/),
    task_id: taskIdSchema.optional(),
  })
  .strict()

export type ContextScope = z.infer<typeof contextScopeSchema>
export type ContextEntryKind = z.infer<typeof contextEntryKindSchema>
export type ContextEntrySource = z.infer<typeof contextEntrySourceSchema>
export type ContextAudience = z.infer<typeof contextAudienceSchema>
export type ContextEntryPayload = z.infer<typeof contextEntryPayloadSchema>
export type ContextSummaryPayload = z.infer<typeof contextSummaryPayloadSchema>
