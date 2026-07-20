import { z } from 'zod'
import { canonicalRelativePathSchema } from './artifacts.js'
import {
  artifactIdSchema,
  taskIdSchema,
} from './identifiers.js'

export const agentRoleSchema = z.enum([
  'orchestrator',
  'worker',
  'data_auditor',
  'reviewer',
])

const uniqueTaskIdsSchema = z
  .array(taskIdSchema)
  .max(16)
  .refine(
    values => new Set(values).size === values.length,
    'Dependency task identifiers must be unique',
  )

const uniqueArtifactIdsSchema = z
  .array(artifactIdSchema)
  .max(64)
  .refine(
    values => new Set(values).size === values.length,
    'Artifact identifiers must be unique',
  )

export const d1ToolGrantSchema = z
  .object({
    name: z.string().regex(/^[a-z][a-z0-9_]{1,63}$/),
    version: z.string().regex(/^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/),
  })
  .strict()

export const d1WriteScopeSchema = z
  .string()
  .max(1025)
  .refine(scope => scope.endsWith('/'), 'Write scope must end with a slash')
  .refine(
    scope => canonicalRelativePathSchema.safeParse(scope.slice(0, -1)).success,
    'Write scope must contain a canonical relative path',
  )

export const d1ContextBudgetSchema = z
  .object({
    max_facts: z.number().int().min(1).max(128),
    max_characters: z.number().int().min(1).max(65_536),
    max_artifact_refs: z.number().int().min(0).max(64),
  })
  .strict()

export const d1TaskPacketSchema = z
  .object({
    schema_version: z.literal(1),
    task_id: taskIdSchema,
    parent_task_id: taskIdSchema.optional(),
    role: agentRoleSchema,
    objective: z.string().min(1).max(4096),
    completion_criteria: z.array(z.string().min(1).max(1024)).min(1).max(16),
    dependency_task_ids: uniqueTaskIdsSchema,
    input_artifact_ids: uniqueArtifactIdsSchema,
    allowed_tools: z.array(d1ToolGrantSchema).max(16).refine(
      tools =>
        new Set(tools.map(tool => `${tool.name}@${tool.version}`)).size ===
        tools.length,
      'Tool grants must be unique',
    ),
    write_scopes: z.array(d1WriteScopeSchema).max(16).refine(
      scopes => new Set(scopes).size === scopes.length,
      'Write scopes must be unique',
    ),
    context_budget: d1ContextBudgetSchema,
  })
  .strict()
  .superRefine((packet, context) => {
    if (packet.dependency_task_ids.includes(packet.task_id)) {
      context.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['dependency_task_ids'],
        message: 'A task cannot depend on itself',
      })
    }
    if (packet.parent_task_id === packet.task_id) {
      context.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['parent_task_id'],
        message: 'A task cannot parent itself',
      })
    }
  })

export const d1ContextFactSchema = z
  .object({
    fact_id: z.string().regex(/^fact_[a-z0-9][a-z0-9_-]{2,127}$/),
    text: z.string().min(1).max(4096),
    source: z.enum([
      'explicit_user_decision',
      'source_data_observation',
      'deterministic_tool_result',
      'validator_result',
      'model_inference',
      'imported_domain_rule',
    ]),
    visible_to_roles: z.array(agentRoleSchema).min(1).refine(
      roles => new Set(roles).size === roles.length,
      'Visible roles must be unique',
    ),
    artifact_ids: uniqueArtifactIdsSchema,
  })
  .strict()

export type AgentRole = z.infer<typeof agentRoleSchema>
export type D1ToolGrant = z.infer<typeof d1ToolGrantSchema>
export type D1ContextBudget = z.infer<typeof d1ContextBudgetSchema>
export type D1TaskPacket = z.infer<typeof d1TaskPacketSchema>
export type D1ContextFact = z.infer<typeof d1ContextFactSchema>
