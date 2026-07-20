import { createHash } from 'node:crypto'
import {
  canonicalModelRequestSchema,
  modelBoundAuditRecordSchema,
  modelCapabilitiesSchema,
  modelTurnResultSchema,
  type CanonicalModelRequest,
  type CanonicalModelStreamEvent,
  type ModelBoundAuditRecord,
  type ModelTurnResult,
} from '@er-agent/protocol'
import type { ModelAdapter } from './modelAdapter.js'
import { sanitizeSecrets } from './secretSanitizer.js'
import { collectModelStream } from './streamCollector.js'

export interface ModelAuditStore {
  append(record: ModelBoundAuditRecord): Promise<void>
}

export type ModelRequestAuditContext = {
  project_id: string
  run_id: string
  conversation_id: string
  correlation_id: string
  data_classes: readonly ModelBoundAuditRecord['data_classes'][number][]
  artifact_refs: readonly ModelBoundAuditRecord['artifact_refs'][number][]
  row_level_policy: ModelBoundAuditRecord['row_level_policy']
  transformations: readonly ModelBoundAuditRecord['transformations'][number][]
}

export type D0SyntheticOnlyPolicyConfig = {
  providerConfigurationId: string
  modelProfileId: string
  authorizeRequest: (request: CanonicalModelRequest) => boolean
  endpointPolicy: ModelBoundAuditRecord['endpoint_policy']
  projectDataPolicy: ModelBoundAuditRecord['project_data_policy']
  redactionPolicy: ModelBoundAuditRecord['redaction_policy']
}

export class D0SyntheticOnlyPolicy {
  readonly providerConfigurationId: string
  readonly modelProfileId: string
  private readonly endpointPolicy: ModelBoundAuditRecord['endpoint_policy']
  private readonly projectDataPolicy: ModelBoundAuditRecord['project_data_policy']
  private readonly redactionPolicy: ModelBoundAuditRecord['redaction_policy']
  private readonly authorizeRequest: (
    request: CanonicalModelRequest,
  ) => boolean

  constructor(config: D0SyntheticOnlyPolicyConfig) {
    this.providerConfigurationId = config.providerConfigurationId
    this.modelProfileId = config.modelProfileId
    this.authorizeRequest = config.authorizeRequest
    this.endpointPolicy = structuredClone(config.endpointPolicy)
    this.projectDataPolicy = structuredClone(config.projectDataPolicy)
    this.redactionPolicy = structuredClone(config.redactionPolicy)
  }

  evaluate(input: {
    request: CanonicalModelRequest
    context: ModelRequestAuditContext
    timestamp: string
  }): ModelBoundAuditRecord {
    const serializedRequest = JSON.stringify(input.request)
    const reasonCode = denialReason(
      input.request,
      input.context,
      this.authorizeRequest,
    )
    return modelBoundAuditRecordSchema.parse({
      schema_version: 1,
      audit_id: input.request.audit_id,
      request_id: input.request.request_id,
      timestamp: input.timestamp,
      project_id: input.context.project_id,
      run_id: input.context.run_id,
      conversation_id: input.context.conversation_id,
      correlation_id: input.context.correlation_id,
      provider_configuration_id: input.request.provider_configuration_id,
      model_profile_id: input.request.model_profile_id,
      request_content_hash: `sha256:${createHash('sha256')
        .update(serializedRequest)
        .digest('hex')}`,
      endpoint_policy: this.endpointPolicy,
      project_data_policy: this.projectDataPolicy,
      redaction_policy: this.redactionPolicy,
      artifact_refs: [...input.context.artifact_refs],
      data_classes: [...input.context.data_classes],
      row_level_policy: input.context.row_level_policy,
      transformations: [...input.context.transformations],
      estimated_input_bytes: new TextEncoder().encode(
        serializedRequest,
      ).byteLength,
      decision: reasonCode ? 'denied' : 'allowed',
      reason_codes: [reasonCode ?? 'SYNTHETIC_ONLY'],
    })
  }
}

export type AuditedModelGatewayConfig = {
  adapter: ModelAdapter
  auditStore: ModelAuditStore
  policy: D0SyntheticOnlyPolicy
  clock: () => string
}

export type AuditedModelExecution = {
  request: unknown
  context: ModelRequestAuditContext
  explicitSecrets?: readonly string[]
  signal: AbortSignal
  on_event?: (event: CanonicalModelStreamEvent) => void | Promise<void>
}

export class ModelGatewayConfigError extends Error {
  readonly code = 'model_gateway_config_invalid' as const

  constructor() {
    super('Model gateway configuration is inconsistent')
    this.name = 'ModelGatewayConfigError'
  }
}

export class ModelAuditPersistenceError extends Error {
  readonly code = 'model_audit_persistence_failed' as const

  constructor() {
    super('Model request audit could not be persisted')
    this.name = 'ModelAuditPersistenceError'
  }
}

export class ModelRequestDeniedError extends Error {
  readonly code = 'model_request_denied' as const
  readonly audit: ModelBoundAuditRecord

  constructor(audit: ModelBoundAuditRecord) {
    super('Model request was denied by the active data policy')
    this.name = 'ModelRequestDeniedError'
    this.audit = structuredClone(audit)
  }
}

export class AuditedModelGateway {
  private readonly adapter: ModelAdapter
  private readonly auditStore: ModelAuditStore
  private readonly policy: D0SyntheticOnlyPolicy
  private readonly clock: () => string

  constructor(config: AuditedModelGatewayConfig) {
    const capabilities = modelCapabilitiesSchema.parse(
      config.adapter.capabilities,
    )
    if (
      capabilities.provider_configuration_id !==
        config.policy.providerConfigurationId ||
      capabilities.model_profile_id !== config.policy.modelProfileId
    ) {
      throw new ModelGatewayConfigError()
    }
    this.adapter = config.adapter
    this.auditStore = config.auditStore
    this.policy = config.policy
    this.clock = config.clock
  }

  async execute(input: AuditedModelExecution): Promise<ModelTurnResult> {
    const sanitizerOptions = {
      ...(input.explicitSecrets
        ? { explicitSecrets: input.explicitSecrets }
        : {}),
    }
    const request = canonicalModelRequestSchema.parse(
      sanitizeSecrets(input.request, sanitizerOptions),
    )
    const context = sanitizeSecrets(input.context, sanitizerOptions)
    if (
      request.provider_configuration_id !==
        this.policy.providerConfigurationId ||
      request.model_profile_id !== this.policy.modelProfileId
    ) {
      throw new ModelGatewayConfigError()
    }

    const audit = this.policy.evaluate({
      request,
      context,
      timestamp: this.clock(),
    })
    try {
      await this.auditStore.append(structuredClone(audit))
    } catch {
      throw new ModelAuditPersistenceError()
    }
    if (audit.decision === 'denied') {
      throw new ModelRequestDeniedError(audit)
    }

    const events = this.adapter.stream(request, { signal: input.signal })
    const result = await collectModelStream(events, {
      auditId: request.audit_id,
      ...(input.on_event ? { on_event: input.on_event } : {}),
    })
    return modelTurnResultSchema.parse(
      sanitizeSecrets(result, sanitizerOptions),
    )
  }
}

function denialReason(
  request: CanonicalModelRequest,
  context: ModelRequestAuditContext,
  authorizeRequest: (request: CanonicalModelRequest) => boolean,
):
  | 'D0_REQUEST_NOT_AUTHORIZED'
  | 'D0_NON_SYNTHETIC_DATA'
  | 'D0_ARTIFACTS_NOT_ALLOWED'
  | 'D0_ROW_POLICY_NOT_ALLOWED'
  | 'D0_TRANSFORMATIONS_NOT_ALLOWED'
  | undefined {
  try {
    if (!authorizeRequest(structuredClone(request))) {
      return 'D0_REQUEST_NOT_AUTHORIZED'
    }
  } catch {
    return 'D0_REQUEST_NOT_AUTHORIZED'
  }
  if (
    context.data_classes.length !== 1 ||
    context.data_classes[0] !== 'synthetic'
  ) {
    return 'D0_NON_SYNTHETIC_DATA'
  }
  if (context.artifact_refs.length !== 0) {
    return 'D0_ARTIFACTS_NOT_ALLOWED'
  }
  if (context.row_level_policy !== 'none') {
    return 'D0_ROW_POLICY_NOT_ALLOWED'
  }
  if (context.transformations.length !== 0) {
    return 'D0_TRANSFORMATIONS_NOT_ALLOWED'
  }
  return undefined
}
