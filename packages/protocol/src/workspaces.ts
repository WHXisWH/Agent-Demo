import { z } from 'zod'
import {
  conversationIdSchema,
  projectIdSchema,
  runIdSchema,
} from './identifiers.js'

export const nativeWorkspaceVersion = 1 as const

export const nativeProjectManifestSchema = z
  .object({
    schema_version: z.literal(1),
    workspace_version: z.literal(nativeWorkspaceVersion),
    kind: z.literal('er_agent_project'),
    project_id: projectIdSchema,
    created_at: z.string().datetime({ offset: true }),
  })
  .strict()

export const nativeRunManifestSchema = z
  .object({
    schema_version: z.literal(1),
    workspace_version: z.literal(nativeWorkspaceVersion),
    kind: z.literal('er_agent_run'),
    project_id: projectIdSchema,
    run_id: runIdSchema,
    conversation_id: conversationIdSchema,
    mode: z.enum(['formal', 'evaluation']),
    created_at: z.string().datetime({ offset: true }),
  })
  .strict()

export type NativeProjectManifest = z.infer<
  typeof nativeProjectManifestSchema
>
export type NativeRunManifest = z.infer<typeof nativeRunManifestSchema>
export type NativeRunMode = NativeRunManifest['mode']
