import {
  modelBoundAuditRecordSchema,
  modelTurnResultSchema,
  newRuntimeEventSchema,
  type ModelBoundAuditRecord,
  type ModelTurnResult,
  type RuntimeEvent,
} from '@er-agent/protocol'
import { RuntimeInvariantError } from './errors.js'
import type { EventStore } from './fileEventStore.js'

export type ModelJournalInvariantCode =
  | 'duplicate_audit'
  | 'duplicate_request'
  | 'audit_missing'
  | 'request_audit_linkage_mismatch'
  | 'audit_not_allowed'
  | 'audit_not_synthetic'
  | 'audit_not_d0_eligible'
  | 'duplicate_turn'
  | 'audit_envelope_mismatch'
  | 'turn_envelope_mismatch'
  | 'turn_causation_mismatch'

export class ModelJournalInvariantError extends RuntimeInvariantError {
  readonly code: ModelJournalInvariantCode

  constructor(code: ModelJournalInvariantCode) {
    super(`Model journal invariant failed: ${code}`)
    this.name = 'ModelJournalInvariantError'
    this.code = code
  }
}

export type ModelRequestAuditedRuntimeEvent = Extract<
  RuntimeEvent,
  { event_type: 'model.request_audited' }
>

export type ModelTurnRecordedRuntimeEvent = Extract<
  RuntimeEvent,
  { event_type: 'model.turn_recorded' }
>

export type ModelJournalReplay = {
  audits: ModelRequestAuditedRuntimeEvent[]
  turns: ModelTurnRecordedRuntimeEvent[]
}

export type RuntimeModelJournalOptions = {
  event_id_factory: () => string
  clock: () => string
}

export class RuntimeModelJournal {
  private operationTail: Promise<void> = Promise.resolve()

  constructor(
    private readonly eventStore: EventStore,
    private readonly options: RuntimeModelJournalOptions,
  ) {}

  append(record: ModelBoundAuditRecord): Promise<void> {
    return this.enqueue(async () => {
      const audit = modelBoundAuditRecordSchema.parse(record)
      const replay = await this.readAndValidate()
      if (
        replay.audits.some(event => event.payload.audit_id === audit.audit_id)
      ) {
        throw new ModelJournalInvariantError('duplicate_audit')
      }
      if (
        replay.audits.some(
          event => event.payload.request_id === audit.request_id,
        )
      ) {
        throw new ModelJournalInvariantError('duplicate_request')
      }

      await this.eventStore.append(
        newRuntimeEventSchema.parse({
          schema_version: 1,
          event_id: this.options.event_id_factory(),
          event_type: 'model.request_audited',
          timestamp: this.options.clock(),
          project_id: audit.project_id,
          run_id: audit.run_id,
          conversation_id: audit.conversation_id,
          correlation_id: audit.correlation_id,
          visibility: 'internal',
          payload: audit,
        }),
      )
    })
  }

  recordTurn(resultInput: unknown): Promise<ModelTurnRecordedRuntimeEvent> {
    return this.enqueue(async () => {
      const result = modelTurnResultSchema.parse(resultInput)
      const replay = await this.readAndValidate()
      const auditById = replay.audits.find(
        event => event.payload.audit_id === result.audit_id,
      )
      const auditByRequest = replay.audits.find(
        event => event.payload.request_id === result.request_id,
      )
      if (!auditById && !auditByRequest) {
        throw new ModelJournalInvariantError('audit_missing')
      }
      if (!auditById || !auditByRequest || auditById !== auditByRequest) {
        throw new ModelJournalInvariantError('request_audit_linkage_mismatch')
      }
      requireAllowedSyntheticAudit(auditById)
      if (
        replay.turns.some(
          event =>
            event.payload.audit_id === result.audit_id ||
            event.payload.request_id === result.request_id,
        )
      ) {
        throw new ModelJournalInvariantError('duplicate_turn')
      }

      const audit = auditById.payload
      const recorded = await this.eventStore.append(
        newRuntimeEventSchema.parse({
          schema_version: 1,
          event_id: this.options.event_id_factory(),
          event_type: 'model.turn_recorded',
          timestamp: this.options.clock(),
          project_id: audit.project_id,
          run_id: audit.run_id,
          conversation_id: audit.conversation_id,
          correlation_id: audit.correlation_id,
          causation_id: auditById.event_id,
          visibility: 'internal',
          payload: result,
        }),
      )
      if (recorded.event_type !== 'model.turn_recorded') {
        throw new ModelJournalInvariantError('turn_envelope_mismatch')
      }
      return recorded
    })
  }

  replay(): Promise<ModelJournalReplay> {
    return this.enqueue(() => this.readAndValidate())
  }

  private enqueue<Result>(operation: () => Promise<Result>): Promise<Result> {
    const queued = this.operationTail.then(operation)
    this.operationTail = queued.then(
      () => undefined,
      () => undefined,
    )
    return queued
  }

  private async readAndValidate(): Promise<ModelJournalReplay> {
    const events = await this.eventStore.read()
    const audits: ModelRequestAuditedRuntimeEvent[] = []
    const turns: ModelTurnRecordedRuntimeEvent[] = []
    const auditIds = new Set<string>()
    const requestIds = new Set<string>()
    const turnAuditIds = new Set<string>()
    const turnRequestIds = new Set<string>()

    for (const event of events) {
      if (event.event_type === 'model.request_audited') {
        requireAuditEnvelope(event)
        if (auditIds.has(event.payload.audit_id)) {
          throw new ModelJournalInvariantError('duplicate_audit')
        }
        if (requestIds.has(event.payload.request_id)) {
          throw new ModelJournalInvariantError('duplicate_request')
        }
        auditIds.add(event.payload.audit_id)
        requestIds.add(event.payload.request_id)
        audits.push(event)
        continue
      }
      if (event.event_type !== 'model.turn_recorded') continue

      const auditById = audits.find(
        audit => audit.payload.audit_id === event.payload.audit_id,
      )
      const auditByRequest = audits.find(
        audit => audit.payload.request_id === event.payload.request_id,
      )
      if (!auditById && !auditByRequest) {
        throw new ModelJournalInvariantError('audit_missing')
      }
      if (!auditById || !auditByRequest || auditById !== auditByRequest) {
        throw new ModelJournalInvariantError('request_audit_linkage_mismatch')
      }
      requireAllowedSyntheticAudit(auditById)
      requireTurnEnvelope(event, auditById)
      if (
        turnAuditIds.has(event.payload.audit_id) ||
        turnRequestIds.has(event.payload.request_id)
      ) {
        throw new ModelJournalInvariantError('duplicate_turn')
      }
      turnAuditIds.add(event.payload.audit_id)
      turnRequestIds.add(event.payload.request_id)
      turns.push(event)
    }

    return { audits, turns }
  }
}

function requireAuditEnvelope(event: ModelRequestAuditedRuntimeEvent): void {
  const audit = event.payload
  if (
    event.project_id !== audit.project_id ||
    event.run_id !== audit.run_id ||
    event.conversation_id !== audit.conversation_id ||
    event.correlation_id !== audit.correlation_id
  ) {
    throw new ModelJournalInvariantError('audit_envelope_mismatch')
  }
}

function requireAllowedSyntheticAudit(
  event: ModelRequestAuditedRuntimeEvent,
): void {
  if (event.payload.decision !== 'allowed') {
    throw new ModelJournalInvariantError('audit_not_allowed')
  }
  if (
    event.payload.data_classes.length !== 1 ||
    event.payload.data_classes[0] !== 'synthetic'
  ) {
    throw new ModelJournalInvariantError('audit_not_synthetic')
  }
  if (
    event.payload.artifact_refs.length !== 0 ||
    event.payload.row_level_policy !== 'none' ||
    event.payload.transformations.length !== 0
  ) {
    throw new ModelJournalInvariantError('audit_not_d0_eligible')
  }
}

function requireTurnEnvelope(
  event: ModelTurnRecordedRuntimeEvent,
  auditEvent: ModelRequestAuditedRuntimeEvent,
): void {
  const audit = auditEvent.payload
  if (
    event.project_id !== audit.project_id ||
    event.run_id !== audit.run_id ||
    event.conversation_id !== audit.conversation_id ||
    event.correlation_id !== audit.correlation_id
  ) {
    throw new ModelJournalInvariantError('turn_envelope_mismatch')
  }
  if (event.causation_id !== auditEvent.event_id) {
    throw new ModelJournalInvariantError('turn_causation_mismatch')
  }
}
