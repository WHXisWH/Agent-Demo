import { z } from 'zod'
import { contentHashSchema } from './artifacts.js'
import {
  artifactIdSchema,
  conversationIdSchema,
  correlationIdSchema,
  modelAuditIdSchema,
  modelProfileIdSchema,
  modelRequestIdSchema,
  projectIdSchema,
  providerConfigurationIdSchema,
  runIdSchema,
  toolCallIdSchema,
} from './identifiers.js'

export const maxToolResultBytes = 16_384 as const

const toolVersionSchema = z
  .string()
  .regex(/^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/)

export type JsonPrimitive = string | number | boolean | null
export type JsonValue = JsonPrimitive | JsonValue[] | JsonObject
export type JsonObject = { [key: string]: JsonValue }

export const jsonValueSchema: z.ZodType<JsonValue> = z.lazy(() =>
  z.union([
    z.string(),
    z.number().finite(),
    z.boolean(),
    z.null(),
    z.array(jsonValueSchema),
    z.record(z.string(), jsonValueSchema),
  ]),
)

export const jsonObjectSchema: z.ZodType<JsonObject> = z.record(
  z.string(),
  jsonValueSchema,
)

export const modelTextBlockSchema = z
  .object({
    type: z.literal('text'),
    text: z.string().min(1).max(65_536),
  })
  .strict()

export const modelToolCallSchema = z
  .object({
    tool_call_id: toolCallIdSchema,
    tool_name: z.string().regex(/^[A-Za-z0-9_-]{1,64}$/),
    tool_version: toolVersionSchema,
    arguments: jsonObjectSchema,
  })
  .strict()

export const modelToolCallBlockSchema = modelToolCallSchema.extend({
  type: z.literal('tool_call'),
})

export const modelToolResultMessageSchema = z
  .object({
    role: z.literal('tool'),
    tool_call_id: toolCallIdSchema,
    content: z.string().refine(
      value => new TextEncoder().encode(value).byteLength <= maxToolResultBytes,
      `Tool result must not exceed ${maxToolResultBytes} UTF-8 bytes`,
    ),
    is_error: z.boolean(),
  })
  .strict()

export const modelContentBlockSchema = z.discriminatedUnion('type', [
  modelTextBlockSchema,
  modelToolCallBlockSchema,
])

const modelSystemMessageSchema = z
  .object({
    role: z.literal('system'),
    content: z.array(modelTextBlockSchema).min(1).max(64),
  })
  .strict()

const modelUserMessageSchema = z
  .object({
    role: z.literal('user'),
    content: z.array(modelTextBlockSchema).min(1).max(64),
  })
  .strict()

const modelAssistantMessageSchema = z
  .object({
    role: z.literal('assistant'),
    content: z.array(modelContentBlockSchema).min(1).max(64),
  })
  .strict()

export const modelMessageSchema = z.discriminatedUnion('role', [
  modelSystemMessageSchema,
  modelUserMessageSchema,
  modelAssistantMessageSchema,
  modelToolResultMessageSchema,
])

export const modelToolDefinitionSchema = z
  .object({
    name: z.string().regex(/^[A-Za-z0-9_-]{1,64}$/),
    version: toolVersionSchema,
    description: z.string().min(1).max(2_048),
    input_schema: jsonObjectSchema.refine(
      schema => schema.type === 'object',
      'Tool input schema must describe a JSON object',
    ),
  })
  .strict()

export const canonicalModelRequestSchema = z
  .object({
    schema_version: z.literal(1),
    request_id: modelRequestIdSchema,
    audit_id: modelAuditIdSchema,
    provider_configuration_id: providerConfigurationIdSchema,
    model_profile_id: modelProfileIdSchema,
    messages: z.array(modelMessageSchema).min(1).max(128),
    tools: z.array(modelToolDefinitionSchema).max(16),
    tool_choice: z.enum(['auto', 'required', 'none']),
    max_output_tokens: z.number().int().positive().max(65_536),
  })
  .strict()
  .superRefine((request, context) => {
    const toolNames = request.tools.map(tool => tool.name)
    if (new Set(toolNames).size !== toolNames.length) {
      context.addIssue({
        code: z.ZodIssueCode.custom,
        message: 'Tool names must be unique',
        path: ['tools'],
      })
    }
    if (request.tool_choice === 'required' && request.tools.length === 0) {
      context.addIssue({
        code: z.ZodIssueCode.custom,
        message: 'A required tool choice needs at least one tool',
        path: ['tools'],
      })
    }

    const definitions = new Map(
      request.tools.map(tool => [tool.name, tool] as const),
    )
    const pendingCalls = new Map<
      string,
      { tool_name: string; tool_version: string }
    >()
    const seenCallIds = new Set<string>()
    for (const [messageIndex, message] of request.messages.entries()) {
      if (message.role === 'assistant') {
        if (pendingCalls.size > 0) {
          context.addIssue({
            code: z.ZodIssueCode.custom,
            message: 'Tool calls must be resolved before another message',
            path: ['messages', messageIndex],
          })
        }
        for (const block of message.content) {
          if (block.type !== 'tool_call') continue
          if (seenCallIds.has(block.tool_call_id)) {
            context.addIssue({
              code: z.ZodIssueCode.custom,
              message: 'Tool call identifiers must be unique in history',
              path: ['messages', messageIndex, 'content'],
            })
            continue
          }
          seenCallIds.add(block.tool_call_id)
          pendingCalls.set(block.tool_call_id, block)
          const definition = definitions.get(block.tool_name)
          if (definition?.version !== block.tool_version) {
            context.addIssue({
              code: z.ZodIssueCode.custom,
              message: 'Tool calls must match a declared tool version',
              path: ['messages', messageIndex, 'content'],
            })
          }
        }
        continue
      }

      if (message.role === 'tool') {
        if (!pendingCalls.delete(message.tool_call_id)) {
          context.addIssue({
            code: z.ZodIssueCode.custom,
            message: 'Tool results must resolve a preceding tool call once',
            path: ['messages', messageIndex, 'tool_call_id'],
          })
        }
        continue
      }

      if (pendingCalls.size > 0) {
        context.addIssue({
          code: z.ZodIssueCode.custom,
          message: 'Tool calls must be resolved before another message',
          path: ['messages', messageIndex],
        })
      }
    }
    if (pendingCalls.size > 0) {
      context.addIssue({
        code: z.ZodIssueCode.custom,
        message: 'Every tool call in request history needs one result',
        path: ['messages'],
      })
    }
  })

const modelStreamEnvelopeShape = {
  schema_version: z.literal(1),
  request_id: modelRequestIdSchema,
  sequence: z.number().int().nonnegative(),
}

function modelStreamEventSchema<
  EventType extends string,
  PayloadShape extends z.ZodRawShape,
>(eventType: EventType, payloadShape: PayloadShape) {
  return z
    .object({
      ...modelStreamEnvelopeShape,
      event_type: z.literal(eventType),
      ...payloadShape,
    })
    .strict()
}

const modelUsageShape = {
  input_tokens: z.number().int().nonnegative(),
  output_tokens: z.number().int().nonnegative(),
  total_tokens: z.number().int().nonnegative(),
}

export const modelUsageSchema = z
  .object(modelUsageShape)
  .strict()
  .refine(
    usage => usage.total_tokens >= usage.input_tokens + usage.output_tokens,
    'Total tokens must include input and output tokens',
  )

export const modelProviderErrorSchema = z
  .object({
    code: z.enum([
      'authentication',
      'permission',
      'rate_limit',
      'invalid_request',
      'model_not_found',
      'timeout',
      'unavailable',
      'network',
      'protocol',
      'invalid_tool_arguments',
      'unknown',
    ]),
    message: z.string().min(1).max(512),
    retryable: z.boolean(),
    status_code: z.number().int().min(100).max(599).optional(),
  })
  .strict()

const responseStartedEventSchema = modelStreamEventSchema(
  'response.started',
  {},
)
const textDeltaEventSchema = modelStreamEventSchema('text.delta', {
  delta: z.string().min(1).max(65_536),
})
const toolCallStartedEventSchema = modelStreamEventSchema(
  'tool_call.started',
  {
    tool_call_ordinal: z.number().int().nonnegative().max(15),
    tool_call_id: toolCallIdSchema,
    tool_name: z.string().regex(/^[A-Za-z0-9_-]{1,64}$/),
    tool_version: toolVersionSchema,
  },
)
const toolCallArgumentsDeltaEventSchema = modelStreamEventSchema(
  'tool_call.arguments_delta',
  {
    tool_call_id: toolCallIdSchema,
    arguments_delta: z.string().min(1).max(65_536),
  },
)
const toolCallCompletedEventSchema = modelStreamEventSchema(
  'tool_call.completed',
  {
    tool_call_ordinal: z.number().int().nonnegative().max(15),
    ...modelToolCallSchema.shape,
  },
)
const usageReportedEventSchema = modelStreamEventSchema('usage.reported', {
  ...modelUsageShape,
})
const responseCompletedEventSchema = modelStreamEventSchema(
  'response.completed',
  {
    finish_reason: z.enum([
      'stop',
      'tool_call',
      'length',
      'content_filter',
    ]),
  },
)
const responseCancelledEventSchema = modelStreamEventSchema(
  'response.cancelled',
  {
    reason: z.enum(['caller_abort', 'timeout', 'shutdown']),
  },
)
const responseFailedEventSchema = modelStreamEventSchema('response.failed', {
  error: modelProviderErrorSchema,
})

export const canonicalModelStreamEventSchema = z
  .discriminatedUnion('event_type', [
    responseStartedEventSchema,
    textDeltaEventSchema,
    toolCallStartedEventSchema,
    toolCallArgumentsDeltaEventSchema,
    toolCallCompletedEventSchema,
    usageReportedEventSchema,
    responseCompletedEventSchema,
    responseCancelledEventSchema,
    responseFailedEventSchema,
  ])
  .superRefine((event, context) => {
    if (
      event.event_type === 'usage.reported' &&
      event.total_tokens < event.input_tokens + event.output_tokens
    ) {
      context.addIssue({
        code: z.ZodIssueCode.custom,
        message: 'Total tokens must include input and output tokens',
        path: ['total_tokens'],
      })
    }
  })

export const modelCapabilitiesSchema = z
  .object({
    schema_version: z.literal(1),
    provider_kind: z.literal('openai_compatible'),
    provider_configuration_id: providerConfigurationIdSchema,
    model_profile_id: modelProfileIdSchema,
    streaming: z.boolean(),
    tool_calls: z.boolean(),
    parallel_tool_calls: z.boolean(),
    cancellation: z.boolean(),
    structured_output: z.enum(['none', 'json_object', 'json_schema']),
    streaming_usage: z.enum(['reported', 'unavailable']),
    max_context_tokens: z.number().int().positive().nullable(),
    max_output_tokens: z.number().int().positive(),
    max_tool_result_bytes: z.number().int().positive(),
  })
  .strict()

export const modelPolicyReferenceSchema = z
  .object({
    version: z.string().min(1).max(64),
    content_hash: contentHashSchema,
  })
  .strict()

export const modelAuditArtifactReferenceSchema = z
  .object({
    artifact_id: artifactIdSchema,
    content_hash: contentHashSchema,
  })
  .strict()

export const modelAuditTransformationSchema = z
  .object({
    name: z.string().regex(/^[a-z0-9][a-z0-9._-]{1,127}$/),
    version: z.string().min(1).max(64),
    content_hash: contentHashSchema,
  })
  .strict()

export const modelDataClassSchema = z.enum([
  'synthetic',
  'public',
  'study_aggregate',
  'study_row_level',
])

export const modelBoundAuditRecordSchema = z
  .object({
    schema_version: z.literal(1),
    audit_id: modelAuditIdSchema,
    request_id: modelRequestIdSchema,
    timestamp: z.string().datetime({ offset: true }),
    project_id: projectIdSchema,
    run_id: runIdSchema,
    conversation_id: conversationIdSchema,
    correlation_id: correlationIdSchema,
    provider_configuration_id: providerConfigurationIdSchema,
    model_profile_id: modelProfileIdSchema,
    request_content_hash: contentHashSchema,
    endpoint_policy: modelPolicyReferenceSchema,
    project_data_policy: modelPolicyReferenceSchema,
    redaction_policy: modelPolicyReferenceSchema,
    artifact_refs: z.array(modelAuditArtifactReferenceSchema).max(64),
    data_classes: z
      .array(modelDataClassSchema)
      .min(1)
      .max(8)
      .refine(
        values => new Set(values).size === values.length,
        'Data classes must be unique',
      ),
    row_level_policy: z.enum(['none', 'disallowed', 'transformed_allowed']),
    transformations: z.array(modelAuditTransformationSchema).max(16),
    estimated_input_bytes: z.number().int().nonnegative().max(16_777_216),
    decision: z.enum(['allowed', 'transformed', 'denied']),
    reason_codes: z
      .array(z.string().regex(/^[A-Z][A-Z0-9_]{2,63}$/))
      .min(1)
      .max(16),
  })
  .strict()
  .superRefine((audit, context) => {
    const artifactIds = audit.artifact_refs.map(ref => ref.artifact_id)
    if (new Set(artifactIds).size !== artifactIds.length) {
      context.addIssue({
        code: z.ZodIssueCode.custom,
        message: 'Artifact references must be unique',
        path: ['artifact_refs'],
      })
    }
    const transformationKeys = audit.transformations.map(
      transformation => `${transformation.name}\u0000${transformation.version}`,
    )
    if (new Set(transformationKeys).size !== transformationKeys.length) {
      context.addIssue({
        code: z.ZodIssueCode.custom,
        message: 'Transformation references must be unique',
        path: ['transformations'],
      })
    }
    if (
      audit.decision === 'transformed' &&
      audit.transformations.length === 0
    ) {
      context.addIssue({
        code: z.ZodIssueCode.custom,
        message: 'A transformed decision requires transformation evidence',
        path: ['transformations'],
      })
    }
    if (new Set(audit.reason_codes).size !== audit.reason_codes.length) {
      context.addIssue({
        code: z.ZodIssueCode.custom,
        message: 'Audit reason codes must be unique',
        path: ['reason_codes'],
      })
    }
  })

export const modelUsageResultSchema = z
  .discriminatedUnion('availability', [
    z
      .object({
        availability: z.literal('reported'),
        ...modelUsageShape,
      })
      .strict(),
    z.object({ availability: z.literal('unavailable') }).strict(),
  ])
  .superRefine((usage, context) => {
    if (
      usage.availability === 'reported' &&
      usage.total_tokens < usage.input_tokens + usage.output_tokens
    ) {
      context.addIssue({
        code: z.ZodIssueCode.custom,
        message: 'Total tokens must include input and output tokens',
        path: ['total_tokens'],
      })
    }
  })

const modelTurnResultEnvelopeShape = {
  schema_version: z.literal(1),
  request_id: modelRequestIdSchema,
  audit_id: modelAuditIdSchema,
  terminal_sequence: z.number().int().nonnegative(),
}

const completedModelTurnResultSchema = z
  .object({
    ...modelTurnResultEnvelopeShape,
    outcome: z.literal('completed'),
    finish_reason: z.enum([
      'stop',
      'tool_call',
      'length',
      'content_filter',
    ]),
    text: z.string().max(262_144),
    tool_calls: z.array(modelToolCallSchema).max(16),
    usage: modelUsageResultSchema,
  })
  .strict()

const cancelledModelTurnResultSchema = z
  .object({
    ...modelTurnResultEnvelopeShape,
    outcome: z.literal('cancelled'),
    reason: z.enum(['caller_abort', 'timeout', 'shutdown']),
    usage: modelUsageResultSchema,
  })
  .strict()

const failedModelTurnResultSchema = z
  .object({
    ...modelTurnResultEnvelopeShape,
    outcome: z.literal('failed'),
    error: modelProviderErrorSchema,
    usage: modelUsageResultSchema,
  })
  .strict()

export const modelTurnResultSchema = z
  .discriminatedUnion('outcome', [
    completedModelTurnResultSchema,
    cancelledModelTurnResultSchema,
    failedModelTurnResultSchema,
  ])
  .superRefine((result, context) => {
    if (result.outcome !== 'completed') return
    const expectsToolCall = result.finish_reason === 'tool_call'
    if (expectsToolCall !== (result.tool_calls.length > 0)) {
      context.addIssue({
        code: z.ZodIssueCode.custom,
        message: 'Finish reason and tool calls must agree',
        path: ['tool_calls'],
      })
    }
    const toolCallIds = result.tool_calls.map(call => call.tool_call_id)
    if (new Set(toolCallIds).size !== toolCallIds.length) {
      context.addIssue({
        code: z.ZodIssueCode.custom,
        message: 'Tool call identifiers must be unique',
        path: ['tool_calls'],
      })
    }
  })

export type CanonicalModelRequest = z.infer<
  typeof canonicalModelRequestSchema
>
export type CanonicalModelStreamEvent = z.infer<
  typeof canonicalModelStreamEventSchema
>
export type ModelCapabilities = z.infer<typeof modelCapabilitiesSchema>
export type ModelBoundAuditRecord = z.infer<
  typeof modelBoundAuditRecordSchema
>
export type ModelProviderError = z.infer<typeof modelProviderErrorSchema>
export type ModelToolCall = z.infer<typeof modelToolCallSchema>
export type ModelTurnResult = z.infer<typeof modelTurnResultSchema>
export type ModelUsageResult = z.infer<typeof modelUsageResultSchema>
