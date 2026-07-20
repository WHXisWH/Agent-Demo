import { z } from 'zod'
import {
  artifactIdSchema,
  sideEffectIdSchema,
  taskIdSchema,
  validationIdSchema,
} from './identifiers.js'

export const canonicalRelativePathSchema = z
  .string()
  .min(1)
  .max(1024)
  .refine(path => !path.includes('\\'), 'Path must use forward slashes')
  .refine(path => !path.startsWith('/'), 'Path must be relative')
  .refine(path => !/^[A-Za-z]:/.test(path), 'Path must not use a drive prefix')
  .refine(
    path => !/[\u0000-\u001f\u007f<>:"|?*]/.test(path),
    'Path contains a non-portable character',
  )
  .refine(path => path === path.normalize('NFC'), 'Path must use NFC')
  .refine(
    path =>
      path
        .split('/')
        .every(
          segment => segment !== '' && segment !== '.' && segment !== '..',
        ),
    'Path must not contain empty, current, or parent segments',
  )
  .refine(
    path =>
      path
        .split('/')
        .every(segment => !segment.endsWith('.') && !segment.endsWith(' ')),
    'Path segments must not end with a dot or space',
  )
  .refine(
    path =>
      path.split('/').every(
        segment =>
          !/^(con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\..*)?$/i.test(segment),
    ),
    'Path contains a reserved device name',
  )
  .refine(
    path =>
      path
        .split('/')
        .every(segment => !/^\.er-agent(?:-|$)/i.test(segment)),
    'Path contains a runtime-reserved segment',
  )

export const artifactStorageRootSchema = z.enum([
  'run_intermediate',
  'task_staging',
])

export const mediaTypeSchema = z
  .string()
  .regex(/^[a-z0-9][a-z0-9!#$&^_.+-]*\/[a-z0-9][a-z0-9!#$&^_.+-]*$/)

export const contentHashSchema = z.string().regex(/^sha256:[a-f0-9]{64}$/)

const uniqueArtifactIdListSchema = z
  .array(artifactIdSchema)
  .refine(
    artifactIds => new Set(artifactIds).size === artifactIds.length,
    'Artifact identifiers must be unique',
  )

export const artifactSchemaRefSchema = z
  .object({
    name: z.string().regex(/^[a-z0-9][a-z0-9._-]{1,127}$/),
    version: z.string().min(1).max(64),
  })
  .strict()

export const validatorRefSchema = z
  .object({
    name: z.string().regex(/^[a-z0-9][a-z0-9._-]{1,127}$/),
    version: z.string().min(1).max(64),
    content_hash: contentHashSchema,
  })
  .strict()

export const artifactRegistrationPayloadSchema = z
  .object({
    artifact_id: artifactIdSchema,
    storage_root: artifactStorageRootSchema,
    relative_path: canonicalRelativePathSchema,
    media_type: mediaTypeSchema,
    content_hash: contentHashSchema,
    size_bytes: z.number().int().nonnegative(),
    producer_task_id: taskIdSchema,
    source_artifact_ids: uniqueArtifactIdListSchema,
    schema_ref: artifactSchemaRefSchema.optional(),
    validation_requirement: z.enum(['required', 'not_required']),
  })
  .strict()

export const artifactValidationPayloadSchema = z
  .object({
    artifact_id: artifactIdSchema,
    validation_id: validationIdSchema,
    validator: validatorRefSchema,
    authority: z.literal('builder_owned'),
    outcome: z.enum(['passed', 'failed']),
    summary: z.string().min(1),
    evidence_artifact_ids: uniqueArtifactIdListSchema,
  })
  .strict()

export const artifactPromotionPayloadSchema = z
  .object({
    artifact_id: artifactIdSchema,
    canonical_path: canonicalRelativePathSchema,
    promoted_by: z.string().min(1),
    rationale: z.string().min(1),
  })
  .strict()

export const artifactMaterializationRequestPayloadSchema = z
  .object({
    artifact_id: artifactIdSchema,
    materialization_id: sideEffectIdSchema,
    storage_root: artifactStorageRootSchema,
    source_relative_path: canonicalRelativePathSchema,
    canonical_path: canonicalRelativePathSchema,
    expected_content_hash: contentHashSchema,
    expected_size_bytes: z.number().int().nonnegative(),
  })
  .strict()

export const materializationFailureCodeSchema = z.enum([
  'source_missing',
  'source_not_regular',
  'source_hash_mismatch',
  'source_size_mismatch',
  'destination_conflict',
  'path_escape',
  'publish_unsupported',
  'io_error',
])

export const artifactMaterializationSuccessPayloadSchema = z
  .object({
    artifact_id: artifactIdSchema,
    materialization_id: sideEffectIdSchema,
    canonical_path: canonicalRelativePathSchema,
    observed_content_hash: contentHashSchema,
    observed_size_bytes: z.number().int().nonnegative(),
    completion_kind: z.enum(['published', 'reconciled_existing']),
  })
  .strict()

export const artifactMaterializationFailurePayloadSchema = z
  .object({
    artifact_id: artifactIdSchema,
    materialization_id: sideEffectIdSchema,
    error_code: materializationFailureCodeSchema,
    summary: z.string().min(1),
    retryable: z.boolean(),
  })
  .strict()

export type ArtifactSchemaRef = z.infer<typeof artifactSchemaRefSchema>
export type ValidatorRef = z.infer<typeof validatorRefSchema>
export type ArtifactRegistrationPayload = z.infer<
  typeof artifactRegistrationPayloadSchema
>
export type ArtifactValidationPayload = z.infer<
  typeof artifactValidationPayloadSchema
>
export type ArtifactPromotionPayload = z.infer<
  typeof artifactPromotionPayloadSchema
>
export type ArtifactMaterializationRequestPayload = z.infer<
  typeof artifactMaterializationRequestPayloadSchema
>
export type ArtifactMaterializationSuccessPayload = z.infer<
  typeof artifactMaterializationSuccessPayloadSchema
>
export type ArtifactMaterializationFailurePayload = z.infer<
  typeof artifactMaterializationFailurePayloadSchema
>
export type MaterializationFailureCode = z.infer<
  typeof materializationFailureCodeSchema
>
