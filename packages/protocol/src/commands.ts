import { z } from 'zod'
import { d1TaskPacketSchema } from './agent.js'
import {
  contextEntryPayloadSchema,
  contextSummaryPayloadSchema,
} from './context.js'
import {
  artifactPromotionPayloadSchema,
  artifactRegistrationPayloadSchema,
  artifactValidationPayloadSchema,
} from './artifacts.js'
import {
  agentIdSchema,
  artifactIdSchema,
  attemptIdSchema,
  commandIdSchema,
  conversationIdSchema,
  correlationIdSchema,
  gateIdSchema,
  projectIdSchema,
  runIdSchema,
  taskIdSchema,
  workflowIdSchema,
} from './identifiers.js'
import {
  workflowCoreIdSchema,
  workflowExecutionPolicySchema,
  workflowExecutionStatusSchema,
  workflowAuditorStatusSchema,
  workflowValidatorStatusSchema,
  workflowFormalReleaseSchema,
  workflowFixtureSchema,
} from './workflow.js'

export const idempotencyKeySchema = z
  .string()
  .regex(/^[A-Za-z0-9][A-Za-z0-9._:-]{7,127}$/)

export const commandFingerprintSchema = z.string().regex(/^[a-f0-9]{64}$/)

export const gateOptionSchema = z
  .object({
    option_id: z.string().regex(/^[a-z][a-z0-9_-]{1,63}$/),
    label: z.string().min(1).max(256),
    description: z.string().min(1).max(1_024),
    decision: z.enum(['approved', 'rejected', 'superseded']),
  })
  .strict()

export const branchMergeActionSchema = z.enum([
  'discard',
  'merge_context',
  'merge_context_artifacts',
])

export const branchStatusSchema = z.enum([
  'exploratory',
  'discarded',
  'merged-context',
  'merged-context-artifacts',
])

export const commandMetadataSchema = z
  .object({
    command_id: commandIdSchema,
    idempotency_key: idempotencyKeySchema,
    fingerprint: commandFingerprintSchema,
  })
  .strict()

const commandEnvelopeShape = {
  schema_version: z.literal(1),
  command_id: commandIdSchema,
  timestamp: z.string().datetime({ offset: true }),
  project_id: projectIdSchema,
  run_id: runIdSchema,
  conversation_id: conversationIdSchema,
  correlation_id: correlationIdSchema,
  idempotency_key: idempotencyKeySchema,
  visibility: z.enum(['internal', 'project', 'conversation']),
}

function commandSchema<Type extends string, Payload extends z.ZodTypeAny>(
  commandType: Type,
  payload: Payload,
) {
  return z
    .object({
      ...commandEnvelopeShape,
      command_type: z.literal(commandType),
      payload,
    })
    .strict()
}

const runCreateCommandSchema = commandSchema(
  'run.create',
  z
    .object({
      objective: z.string().min(1),
      mode: z.enum(['formal', 'evaluation']),
      parent_run_id: runIdSchema.optional(),
      branch_id: z.string().regex(/^branch_[a-z0-9_-]{3,96}$/).optional(),
    })
    .strict(),
)

const taskCreatePayloadSchema = z
  .object({
    task_id: taskIdSchema,
    objective: z.string().min(1),
    role: z.enum(['orchestrator', 'worker', 'data_auditor', 'reviewer']),
    dependency_task_ids: z.array(taskIdSchema),
    parent_task_id: taskIdSchema.optional(),
    task_packet: d1TaskPacketSchema.optional(),
  })
  .strict()
  .superRefine((payload, context) => {
    const packet = payload.task_packet
    if (!packet) return
    if (
      packet.task_id !== payload.task_id ||
      packet.objective !== payload.objective ||
      packet.role !== payload.role ||
      packet.parent_task_id !== payload.parent_task_id ||
      packet.dependency_task_ids.length !== payload.dependency_task_ids.length ||
      packet.dependency_task_ids.some(
        (dependencyId, index) =>
          dependencyId !== payload.dependency_task_ids[index],
      )
    ) {
      context.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['task_packet'],
        message: 'Task packet does not match task command fields',
      })
    }
  })

const taskCreateCommandSchema = commandSchema(
  'task.create',
  taskCreatePayloadSchema,
)

const taskStartCommandSchema = commandSchema(
  'task.start',
  z
    .object({
      task_id: taskIdSchema,
      agent_id: agentIdSchema,
      attempt_id: attemptIdSchema,
    })
    .strict(),
)

const taskCompleteCommandSchema = commandSchema(
  'task.complete',
  z
    .object({
      task_id: taskIdSchema,
      agent_id: agentIdSchema,
      attempt_id: attemptIdSchema,
      summary: z.string().min(1).optional(),
      artifact_ids: z.array(artifactIdSchema),
    })
    .strict(),
)

const taskCancelCommandSchema = commandSchema(
  'task.cancel',
  z
    .object({
      task_id: taskIdSchema,
      reason: z.enum(['caller_abort', 'timeout', 'shutdown']),
    })
    .strict(),
)

const gateRequestCommandSchema = commandSchema(
  'gate.request',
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

const gateResolveCommandSchema = commandSchema(
  'gate.resolve',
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

const branchMergeCommandSchema = commandSchema(
  'branch.merge',
  z.object({
    branch_id: z.string().regex(/^branch_[a-z0-9_-]{3,96}$/),
    parent_run_id: runIdSchema,
    action: branchMergeActionSchema,
    candidate_artifact_ids: z.array(artifactIdSchema).max(64),
    rationale: z.string().min(1).max(8_192),
  }).strict(),
)

const artifactRegisterCommandSchema = commandSchema(
  'artifact.register',
  artifactRegistrationPayloadSchema,
)

const artifactValidationRecordCommandSchema = commandSchema(
  'artifact.validation.record',
  artifactValidationPayloadSchema,
)

const artifactPromoteCommandSchema = commandSchema(
  'artifact.promote',
  artifactPromotionPayloadSchema,
)

const artifactMaterializeCommandSchema = commandSchema(
  'artifact.materialize',
  z.object({ artifact_id: artifactIdSchema }).strict(),
)

const contextRecordCommandSchema = commandSchema(
  'context.record',
  contextEntryPayloadSchema,
)

const contextCompactCommandSchema = commandSchema(
  'context.compact',
  contextSummaryPayloadSchema,
)

const workflowStartCommandSchema = commandSchema(
  'workflow.start',
  z.object({
    workflow_id: workflowIdSchema,
    objective: z.string().min(1).max(8192),
    mode: z.enum(['formal', 'evaluation']),
    fixture: workflowFixtureSchema,
    target_core: z.number().int().min(1).max(6),
    execution_policy: workflowExecutionPolicySchema,
  }).strict(),
)

const workflowStageStartCommandSchema = commandSchema(
  'workflow.stage.start',
  z.object({
    workflow_id: workflowIdSchema,
    core_id: workflowCoreIdSchema,
    task_id: taskIdSchema,
    attempt_id: attemptIdSchema,
  }).strict(),
)

const workflowStageObserveCommandSchema = commandSchema(
  'workflow.stage.observe',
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

const workflowPauseCommandSchema = commandSchema(
  'workflow.pause',
  z.object({ workflow_id: workflowIdSchema, reason: z.string().min(1).max(4096) }).strict(),
)

const workflowResumeCommandSchema = commandSchema(
  'workflow.resume',
  z.object({ workflow_id: workflowIdSchema }).strict(),
)

const workflowCancelCommandSchema = commandSchema(
  'workflow.cancel',
  z.object({ workflow_id: workflowIdSchema, reason: z.string().min(1).max(4096) }).strict(),
)

const workflowRetryCommandSchema = commandSchema(
  'workflow.retry',
  z.object({ workflow_id: workflowIdSchema, core_id: workflowCoreIdSchema, rationale: z.string().min(1).max(4096) }).strict(),
)

export const runtimeCommandSchema = z.discriminatedUnion('command_type', [
  runCreateCommandSchema,
  taskCreateCommandSchema,
  taskStartCommandSchema,
  taskCompleteCommandSchema,
  taskCancelCommandSchema,
  gateRequestCommandSchema,
  gateResolveCommandSchema,
  branchMergeCommandSchema,
  artifactRegisterCommandSchema,
  artifactValidationRecordCommandSchema,
  artifactPromoteCommandSchema,
  artifactMaterializeCommandSchema,
  contextRecordCommandSchema,
  contextCompactCommandSchema,
  workflowStartCommandSchema,
  workflowStageStartCommandSchema,
  workflowStageObserveCommandSchema,
  workflowPauseCommandSchema,
  workflowResumeCommandSchema,
  workflowCancelCommandSchema,
  workflowRetryCommandSchema,
])

export type CommandMetadata = z.infer<typeof commandMetadataSchema>
export type GateOption = z.infer<typeof gateOptionSchema>
export type BranchMergeAction = z.infer<typeof branchMergeActionSchema>
export type BranchStatus = z.infer<typeof branchStatusSchema>
export type RuntimeCommand = z.infer<typeof runtimeCommandSchema>
export type RuntimeCommandType = RuntimeCommand['command_type']
