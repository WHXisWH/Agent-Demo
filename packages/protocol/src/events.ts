import { z } from 'zod'
import { d1TaskPacketSchema } from './agent.js'
import {
  branchMergeActionSchema,
  branchStatusSchema,
  commandMetadataSchema,
  gateOptionSchema,
} from './commands.js'
import {
  contextEntryPayloadSchema,
  contextSummaryPayloadSchema,
} from './context.js'
import {
  artifactMaterializationFailurePayloadSchema,
  artifactMaterializationRequestPayloadSchema,
  artifactMaterializationSuccessPayloadSchema,
  artifactPromotionPayloadSchema,
  artifactRegistrationPayloadSchema,
  artifactValidationPayloadSchema,
} from './artifacts.js'
import {
  agentIdSchema,
  artifactIdSchema,
  attemptIdSchema,
  conversationIdSchema,
  correlationIdSchema,
  eventIdSchema,
  gateIdSchema,
  projectIdSchema,
  runIdSchema,
  sideEffectIdSchema,
  taskIdSchema,
  workflowIdSchema,
} from './identifiers.js'
import {
  modelBoundAuditRecordSchema,
  modelTurnResultSchema,
} from './model.js'
import {
  workflowCoreIdSchema,
  workflowExecutionPolicySchema,
  workflowExecutionStatusSchema,
  workflowAuditorStatusSchema,
  workflowValidatorStatusSchema,
  workflowFormalReleaseSchema,
  workflowFixtureSchema,
  workflowStatePayloadSchema,
} from './workflow.js'

export const protocolSchemaVersion = 1 as const

export const eventVisibilitySchema = z.enum([
  'internal',
  'project',
  'conversation',
])

const baseEnvelopeShape = {
  schema_version: z.literal(protocolSchemaVersion),
  event_id: eventIdSchema,
  timestamp: z.string().datetime({ offset: true }),
  project_id: projectIdSchema,
  run_id: runIdSchema,
  conversation_id: conversationIdSchema,
  task_id: taskIdSchema.optional(),
  agent_id: agentIdSchema.optional(),
  correlation_id: correlationIdSchema.optional(),
  causation_id: eventIdSchema.optional(),
  visibility: eventVisibilitySchema,
  command: commandMetadataSchema.optional(),
}

function eventSchema<
  Type extends string,
  Payload extends z.ZodTypeAny,
>(eventType: Type, payload: Payload) {
  return z
    .object({
      ...baseEnvelopeShape,
      event_type: z.literal(eventType),
      payload,
    })
    .strict()
}

const runCreatedEventSchema = eventSchema(
  'run.created',
  z
    .object({
      objective: z.string().min(1),
      mode: z.enum(['formal', 'evaluation']),
      parent_run_id: runIdSchema.optional(),
      branch_id: z.string().regex(/^branch_[a-z0-9_-]{3,96}$/).optional(),
    })
    .strict(),
)

const taskCreatedEventSchema = eventSchema(
  'task.created',
  z
    .object({
      objective: z.string().min(1),
      role: z.enum(['orchestrator', 'worker', 'data_auditor', 'reviewer']),
      dependency_task_ids: z.array(taskIdSchema),
      parent_task_id: taskIdSchema.optional(),
      task_packet: d1TaskPacketSchema.optional(),
    })
    .strict(),
).extend({ task_id: taskIdSchema })

const taskStartedEventSchema = eventSchema(
  'task.started',
  z.object({ attempt_id: attemptIdSchema }).strict(),
).extend({ task_id: taskIdSchema, agent_id: agentIdSchema })

const taskCompletedEventSchema = eventSchema(
  'task.completed',
  z
    .object({
      attempt_id: attemptIdSchema,
      summary: z.string().min(1).optional(),
      artifact_ids: z.array(artifactIdSchema),
    })
    .strict(),
).extend({ task_id: taskIdSchema, agent_id: agentIdSchema })

const taskCancelledEventSchema = eventSchema(
  'task.cancelled',
  z
    .object({
      reason: z.enum(['caller_abort', 'timeout', 'shutdown']),
      attempt_id: attemptIdSchema.optional(),
    })
    .strict(),
).extend({ task_id: taskIdSchema })

const gateRequestedEventSchema = eventSchema(
  'gate.requested',
  z
    .object({
      gate_id: gateIdSchema,
      workflow_id: workflowIdSchema.optional(),
      gate_code: z.string().regex(/^[A-Z][A-Z0-9_]{2,127}$/),
      prompt: z.string().min(1),
      blocking: z.boolean(),
      options: z.array(gateOptionSchema).max(8).optional(),
    })
    .strict(),
)

const gateResolvedEventSchema = eventSchema(
  'gate.resolved',
  z
    .object({
      gate_id: gateIdSchema,
      decision: z.enum(['approved', 'rejected', 'superseded']),
      rationale: z.string().min(1),
      decided_by: z.string().min(1),
      selected_option_id: gateOptionSchema.shape.option_id.optional(),
    })
    .strict(),
)

const branchMergedEventSchema = eventSchema(
  'branch.merged',
  z.object({
    branch_id: z.string().regex(/^branch_[a-z0-9_-]{3,96}$/),
    parent_run_id: runIdSchema,
    action: branchMergeActionSchema,
    status: branchStatusSchema,
    candidate_artifact_ids: z.array(artifactIdSchema).max(64),
    rationale: z.string().min(1).max(8_192),
  }).strict(),
)

const artifactRegisteredEventSchema = eventSchema(
  'artifact.registered',
  artifactRegistrationPayloadSchema,
)

const artifactValidationRecordedEventSchema = eventSchema(
  'artifact.validation_recorded',
  artifactValidationPayloadSchema,
)

const artifactPromotedEventSchema = eventSchema(
  'artifact.promoted',
  artifactPromotionPayloadSchema,
)

const artifactMaterializationRequestedEventSchema = eventSchema(
  'artifact.materialization_requested',
  artifactMaterializationRequestPayloadSchema,
)

const artifactMaterializationSucceededEventSchema = eventSchema(
  'artifact.materialization_succeeded',
  artifactMaterializationSuccessPayloadSchema,
).extend({ causation_id: eventIdSchema })

const artifactMaterializationFailedEventSchema = eventSchema(
  'artifact.materialization_failed',
  artifactMaterializationFailurePayloadSchema,
).extend({ causation_id: eventIdSchema })

const trustedInternalEventShape = {
  correlation_id: correlationIdSchema,
  visibility: z.literal('internal'),
  command: z.never().optional(),
}

const modelRequestAuditedEventSchema = eventSchema(
  'model.request_audited',
  modelBoundAuditRecordSchema,
).extend(trustedInternalEventShape)

const modelTurnRecordedEventSchema = eventSchema(
  'model.turn_recorded',
  modelTurnResultSchema,
).extend({
  ...trustedInternalEventShape,
  causation_id: eventIdSchema,
})

const processToolSchema = z
  .object({
    name: z.enum([
      'az_core1_builder',
      'az_core1_data_auditor',
      'az_core12_evaluation',
    ]),
    version: z.literal('1'),
  })
  .strict()

const processExecutionStartedEventSchema = eventSchema(
  'process.execution_started',
  z
    .object({
      execution_id: sideEffectIdSchema,
      attempt_id: attemptIdSchema,
      tool: processToolSchema,
      timeout_ms: z.number().int().min(1).max(3_600_000),
      max_output_bytes: z.number().int().min(1).max(16_777_216),
    })
    .strict(),
).extend({
  task_id: taskIdSchema,
  agent_id: agentIdSchema,
  correlation_id: correlationIdSchema,
  visibility: z.literal('internal'),
  command: z.never().optional(),
})

const processTerminalObservationShape = {
  execution_id: sideEffectIdSchema,
  stdout_bytes: z.number().int().nonnegative().max(16_777_216),
  stderr_bytes: z.number().int().nonnegative().max(16_777_216),
}

const processExecutionTerminalEventSchema = eventSchema(
  'process.execution_terminal',
  z.discriminatedUnion('status', [
    z.object({
      ...processTerminalObservationShape,
      status: z.literal('completed'),
      exit_code: z.literal(0),
    }).strict(),
    z.object({
      ...processTerminalObservationShape,
      status: z.literal('failed'),
      code: z.enum([
        'nonzero_exit',
        'output_limit_exceeded',
        'spawn_failed',
      ]),
      exit_code: z.number().int().nullable(),
    }).strict(),
    z.object({
      ...processTerminalObservationShape,
      status: z.literal('cancelled'),
      reason: z.enum(['caller_abort', 'timeout']),
    }).strict(),
  ]),
).extend({
  task_id: taskIdSchema,
  agent_id: agentIdSchema,
  correlation_id: correlationIdSchema,
  causation_id: eventIdSchema,
  visibility: z.literal('internal'),
  command: z.never().optional(),
})

const contextRecordedEventSchema = eventSchema(
  'context.recorded',
  contextEntryPayloadSchema,
)

const contextCompactedEventSchema = eventSchema(
  'context.compacted',
  contextSummaryPayloadSchema,
)

const workflowCreatedEventSchema = eventSchema(
  'workflow.created',
  workflowStatePayloadSchema,
).extend({ workflow_id: workflowIdSchema })

const workflowStageStartedEventSchema = eventSchema(
  'workflow.stage_started',
  z.object({
    workflow_id: workflowIdSchema,
    core_id: workflowCoreIdSchema,
    task_id: taskIdSchema,
    attempt_id: attemptIdSchema,
  }).strict(),
)

const workflowStageObservedEventSchema = eventSchema(
  'workflow.stage_observed',
  z.object({
    workflow_id: workflowIdSchema,
    core_id: workflowCoreIdSchema,
    task_id: taskIdSchema,
    attempt_id: attemptIdSchema,
    execution_status: workflowExecutionStatusSchema,
    auditor_status: workflowAuditorStatusSchema,
    validator_status: workflowValidatorStatusSchema,
    formal_release: workflowFormalReleaseSchema,
    reason: z.string().max(4096).optional(),
    artifact_ids: z.array(artifactIdSchema).max(512),
    artifact_names: z.array(z.string().regex(/^[A-Za-z0-9._/-]{1,512}$/)).max(512),
  }).strict(),
)

const workflowPausedEventSchema = eventSchema(
  'workflow.paused',
  z.object({ workflow_id: workflowIdSchema, reason: z.string().min(1).max(4096) }).strict(),
)

const workflowResumedEventSchema = eventSchema(
  'workflow.resumed',
  z.object({ workflow_id: workflowIdSchema }).strict(),
)

const workflowCancelledEventSchema = eventSchema(
  'workflow.cancelled',
  z.object({ workflow_id: workflowIdSchema, reason: z.string().min(1).max(4096) }).strict(),
)

const workflowRetryRequestedEventSchema = eventSchema(
  'workflow.retry_requested',
  z.object({ workflow_id: workflowIdSchema, core_id: workflowCoreIdSchema, rationale: z.string().min(1).max(4096) }).strict(),
)

const eventVariants = [
  runCreatedEventSchema,
  taskCreatedEventSchema,
  taskStartedEventSchema,
  taskCompletedEventSchema,
  taskCancelledEventSchema,
  gateRequestedEventSchema,
  gateResolvedEventSchema,
  branchMergedEventSchema,
  artifactRegisteredEventSchema,
  artifactValidationRecordedEventSchema,
  artifactPromotedEventSchema,
  artifactMaterializationRequestedEventSchema,
  artifactMaterializationSucceededEventSchema,
  artifactMaterializationFailedEventSchema,
  modelRequestAuditedEventSchema,
  modelTurnRecordedEventSchema,
  processExecutionStartedEventSchema,
  processExecutionTerminalEventSchema,
  contextRecordedEventSchema,
  contextCompactedEventSchema,
  workflowCreatedEventSchema,
  workflowStageStartedEventSchema,
  workflowStageObservedEventSchema,
  workflowPausedEventSchema,
  workflowResumedEventSchema,
  workflowCancelledEventSchema,
  workflowRetryRequestedEventSchema,
] as const

export const newRuntimeEventSchema = z.discriminatedUnion(
  'event_type',
  eventVariants,
)

const streamPositionSchema = z.number().int().positive()

export const runtimeEventSchema = z.discriminatedUnion('event_type', [
  runCreatedEventSchema.extend({ stream_position: streamPositionSchema }),
  taskCreatedEventSchema.extend({ stream_position: streamPositionSchema }),
  taskStartedEventSchema.extend({ stream_position: streamPositionSchema }),
  taskCompletedEventSchema.extend({ stream_position: streamPositionSchema }),
  taskCancelledEventSchema.extend({ stream_position: streamPositionSchema }),
  gateRequestedEventSchema.extend({ stream_position: streamPositionSchema }),
  gateResolvedEventSchema.extend({ stream_position: streamPositionSchema }),
  branchMergedEventSchema.extend({ stream_position: streamPositionSchema }),
  artifactRegisteredEventSchema.extend({
    stream_position: streamPositionSchema,
  }),
  artifactValidationRecordedEventSchema.extend({
    stream_position: streamPositionSchema,
  }),
  artifactPromotedEventSchema.extend({
    stream_position: streamPositionSchema,
  }),
  artifactMaterializationRequestedEventSchema.extend({
    stream_position: streamPositionSchema,
  }),
  artifactMaterializationSucceededEventSchema.extend({
    stream_position: streamPositionSchema,
  }),
  artifactMaterializationFailedEventSchema.extend({
    stream_position: streamPositionSchema,
  }),
  modelRequestAuditedEventSchema.extend({
    stream_position: streamPositionSchema,
  }),
  modelTurnRecordedEventSchema.extend({
    stream_position: streamPositionSchema,
  }),
  processExecutionStartedEventSchema.extend({
    stream_position: streamPositionSchema,
  }),
  processExecutionTerminalEventSchema.extend({
    stream_position: streamPositionSchema,
  }),
  contextRecordedEventSchema.extend({
    stream_position: streamPositionSchema,
  }),
  contextCompactedEventSchema.extend({
    stream_position: streamPositionSchema,
  }),
  workflowCreatedEventSchema.extend({ stream_position: streamPositionSchema }),
  workflowStageStartedEventSchema.extend({ stream_position: streamPositionSchema }),
  workflowStageObservedEventSchema.extend({ stream_position: streamPositionSchema }),
  workflowPausedEventSchema.extend({ stream_position: streamPositionSchema }),
  workflowResumedEventSchema.extend({ stream_position: streamPositionSchema }),
  workflowCancelledEventSchema.extend({ stream_position: streamPositionSchema }),
  workflowRetryRequestedEventSchema.extend({ stream_position: streamPositionSchema }),
])

export type NewRuntimeEvent = z.infer<typeof newRuntimeEventSchema>
export type RuntimeEvent = z.infer<typeof runtimeEventSchema>
export type RuntimeEventType = RuntimeEvent['event_type']
export type EventVisibility = z.infer<typeof eventVisibilitySchema>
