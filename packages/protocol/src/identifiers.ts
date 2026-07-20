import { z } from 'zod'

const identifierBody = '[a-z0-9][a-z0-9_-]{2,127}'

function identifierSchema(prefix: string) {
  return z
    .string()
    .regex(
      new RegExp(`^${prefix}_${identifierBody}$`),
      `Expected a ${prefix}_ identifier`,
    )
}

export const eventIdSchema = identifierSchema('evt')
export const commandIdSchema = identifierSchema('cmd')
export const projectIdSchema = identifierSchema('prj')
export const runIdSchema = identifierSchema('run')
export const conversationIdSchema = identifierSchema('con')
export const taskIdSchema = identifierSchema('tsk')
export const agentIdSchema = identifierSchema('agt')
export const attemptIdSchema = identifierSchema('atm')
export const artifactIdSchema = identifierSchema('art')
export const validationIdSchema = identifierSchema('val')
export const sideEffectIdSchema = identifierSchema('sfx')
export const gateIdSchema = identifierSchema('gat')
export const correlationIdSchema = identifierSchema('cor')
export const modelRequestIdSchema = identifierSchema('mrq')
export const modelAuditIdSchema = identifierSchema('aud')
export const modelProfileIdSchema = identifierSchema('mdl')
export const providerConfigurationIdSchema = identifierSchema('pvd')
export const toolCallIdSchema = identifierSchema('tcl')
export const contextEntryIdSchema = identifierSchema('ctx')
export const contextSummaryIdSchema = identifierSchema('csu')
export const workflowIdSchema = identifierSchema('wfl')

export type EventId = z.infer<typeof eventIdSchema>
export type CommandId = z.infer<typeof commandIdSchema>
export type ProjectId = z.infer<typeof projectIdSchema>
export type RunId = z.infer<typeof runIdSchema>
export type ConversationId = z.infer<typeof conversationIdSchema>
export type TaskId = z.infer<typeof taskIdSchema>
export type AgentId = z.infer<typeof agentIdSchema>
export type AttemptId = z.infer<typeof attemptIdSchema>
export type ArtifactId = z.infer<typeof artifactIdSchema>
export type ValidationId = z.infer<typeof validationIdSchema>
export type SideEffectId = z.infer<typeof sideEffectIdSchema>
export type GateId = z.infer<typeof gateIdSchema>
export type CorrelationId = z.infer<typeof correlationIdSchema>
export type ModelRequestId = z.infer<typeof modelRequestIdSchema>
export type ModelAuditId = z.infer<typeof modelAuditIdSchema>
export type ModelProfileId = z.infer<typeof modelProfileIdSchema>
export type ProviderConfigurationId = z.infer<
  typeof providerConfigurationIdSchema
>
export type ToolCallId = z.infer<typeof toolCallIdSchema>
export type ContextEntryId = z.infer<typeof contextEntryIdSchema>
export type ContextSummaryId = z.infer<typeof contextSummaryIdSchema>
export type WorkflowId = z.infer<typeof workflowIdSchema>
