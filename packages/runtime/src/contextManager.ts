import { createHash } from 'node:crypto'
import {
  contextEntryPayloadSchema,
  contextSummaryPayloadSchema,
  type ContextAudience,
  type ContextEntryPayload,
  type ContextSummaryPayload,
  type RuntimeEvent,
} from '@er-agent/protocol'
import { RuntimeCommandProcessor } from './commandProcessor.js'
import { RuntimeInvariantError } from './errors.js'
import type { EventStore } from './fileEventStore.js'

export type ContextCommandEnvelope = {
  project_id: string
  run_id: string
  conversation_id: string
  correlation_id: string
  timestamp: string
  visibility?: 'internal' | 'project' | 'conversation'
}

export type ContextRetrievalRequest = {
  run_id: string
  role: ContextAudience
  query?: string
  max_entries?: number
  max_characters?: number
  include_summary?: boolean
}

export type RetrievedContext = {
  context_version: number
  covered_through_position: number
  summary?: ContextSummaryPayload
  entries: ContextEntryPayload[]
  artifact_ids: string[]
  gate_ids: string[]
  entry_ids: string[]
  character_count: number
  prompt: string
}

export type RuntimeContextManagerOptions = {
  clock?: () => string
  event_id_factory?: () => string
}

export class RuntimeContextManager {
  private readonly processor: RuntimeCommandProcessor
  private readonly clock: () => string

  constructor(
    private readonly eventStore: EventStore,
    options: RuntimeContextManagerOptions = {},
  ) {
    this.clock = options.clock ?? (() => new Date().toISOString())
    this.processor = new RuntimeCommandProcessor(eventStore, {
      ...(options.event_id_factory
        ? { event_id_factory: options.event_id_factory }
        : {}),
    })
  }

  async record(
    envelope: ContextCommandEnvelope,
    input: ContextEntryPayload,
  ): Promise<RuntimeEvent> {
    const payload = contextEntryPayloadSchema.parse(input)
    await assertSourceEventsBelongToRun(
      this.eventStore,
      envelope.run_id,
      payload.source_event_ids,
    )
    const result = await this.processor.execute({
      schema_version: 1,
      command_id: commandId('record', payload.context_id),
      command_type: 'context.record',
      timestamp: envelope.timestamp,
      project_id: envelope.project_id,
      run_id: envelope.run_id,
      conversation_id: envelope.conversation_id,
      correlation_id: envelope.correlation_id,
      idempotency_key: idempotencyKey('record', payload.context_id),
      visibility: envelope.visibility ?? 'conversation',
      payload,
    })
    return result.event
  }

  async compact(
    envelope: ContextCommandEnvelope,
    input: ContextSummaryPayload,
  ): Promise<RuntimeEvent> {
    const payload = contextSummaryPayloadSchema.parse(input)
    const result = await this.processor.execute({
      schema_version: 1,
      command_id: commandId('compact', payload.summary_id),
      command_type: 'context.compact',
      timestamp: envelope.timestamp,
      project_id: envelope.project_id,
      run_id: envelope.run_id,
      conversation_id: envelope.conversation_id,
      correlation_id: envelope.correlation_id,
      idempotency_key: idempotencyKey('compact', payload.summary_id),
      visibility: envelope.visibility ?? 'conversation',
      payload,
    })
    return result.event
  }

  async retrieve(input: ContextRetrievalRequest): Promise<RetrievedContext> {
    const events = await this.eventStore.read()
    const entries: Array<{ entry: ContextEntryPayload; position: number }> = []
    const summaries: Array<{ summary: ContextSummaryPayload; position: number }> = []
    let coveredThroughPosition = 0
    for (const event of events) {
      if (event.run_id !== input.run_id) continue
      coveredThroughPosition = Math.max(coveredThroughPosition, event.stream_position)
      if (event.event_type === 'context.recorded') {
        entries.push({
          entry: structuredClone(event.payload),
          position: event.stream_position,
        })
      } else if (event.event_type === 'context.compacted') {
        summaries.push({
          summary: structuredClone(event.payload),
          position: event.stream_position,
        })
      }
    }

    const summaryRecord = summaries
      .sort((left, right) =>
        right.summary.covered_through_position -
        left.summary.covered_through_position,
      )[0]
    const visible = entries
      .filter(record =>
        !summaryRecord || record.position > summaryRecord.summary.covered_through_position,
      )
      .map(record => record.entry)
      .filter(entry =>
        entry.visible_to_roles.includes(input.role),
    )
    const queryTokens = tokenize(input.query ?? '')
    const ranked = visible
      .map((entry, index) => ({
        entry,
        score: scoreEntry(entry, queryTokens, index),
      }))
      .sort((left, right) =>
        right.score - left.score ||
        left.entry.context_id.localeCompare(right.entry.context_id),
      )
    const maxEntries = input.max_entries ?? 16
    const maxCharacters = input.max_characters ?? 16_384
    const selected: ContextEntryPayload[] = []
    let characterCount = 0
    for (const candidate of ranked) {
      if (selected.length >= maxEntries) break
      const content = modelSafeText(candidate.entry.content)
      const nextCount = characterCount + content.length
      if (nextCount > maxCharacters) continue
      selected.push({
        ...candidate.entry,
        content,
      })
      characterCount = nextCount
    }

    const summary = input.include_summary === false
      ? undefined
      : summaryRecord?.summary
    const summaryText = summary ? modelSafeText(summary.content) : ''
    const prompt = formatPrompt(summary, selected)
    const artifactIds = unique([
      ...(summary?.artifact_ids ?? []),
      ...selected.flatMap(entry => entry.artifact_ids),
    ])
    const gateIds = unique([
      ...(summary?.gate_ids ?? []),
      ...selected.flatMap(entry => entry.gate_ids),
    ])
    const entryIds = selected.map(entry => entry.context_id)
    return {
      context_version: Math.max(
        summary?.covered_through_position ?? 0,
        coveredThroughPosition,
      ),
      covered_through_position: coveredThroughPosition,
      ...(summary ? { summary: structuredClone(summary) } : {}),
      entries: selected,
      artifact_ids: artifactIds,
      gate_ids: gateIds,
      entry_ids: entryIds,
      character_count: characterCount + summaryText.length,
      prompt,
    }
  }

  async compactFromEntries(
    envelope: ContextCommandEnvelope,
    input: {
      run_id: string
      scope: ContextSummaryPayload['scope']
      summary_id: ContextSummaryPayload['summary_id']
      role: ContextAudience
      max_entries?: number
      max_characters?: number
      task_id?: string
    },
  ): Promise<RuntimeEvent> {
    const retrieved = await this.retrieve({
      run_id: input.run_id,
      role: input.role,
      max_entries: input.max_entries ?? 32,
      max_characters: input.max_characters ?? 12_000,
      include_summary: true,
    })
    const contentParts = [
      ...(retrieved.summary ? [modelSafeText(retrieved.summary.content)] : []),
      ...retrieved.entries.map(entry =>
        `- [${entry.source}] ${entry.title}: ${modelSafeText(entry.content)}`,
      ),
    ]
    const content = contentParts.length > 0
      ? contentParts.join('\n')
      : 'No durable context entries are available yet.'
    const payload = contextSummaryPayloadSchema.parse({
      summary_id: input.summary_id,
      scope: input.scope,
      content: content.slice(0, 16_384),
      source_context_ids: unique([
        ...(retrieved.summary?.source_context_ids ?? []),
        ...retrieved.entry_ids,
      ]),
      artifact_ids: retrieved.artifact_ids,
      gate_ids: retrieved.gate_ids,
      covered_through_position: retrieved.covered_through_position,
      strategy: 'deterministic_projection',
      content_hash: `sha256:${createHash('sha256').update(content).digest('hex')}`,
      ...(input.task_id ? { task_id: input.task_id } : {}),
    })
    return this.compact(envelope, payload)
  }
}

async function assertSourceEventsBelongToRun(
  eventStore: EventStore,
  runId: string,
  sourceEventIds: readonly string[],
): Promise<void> {
  if (sourceEventIds.length === 0) return
  const events = await eventStore.read()
  const byId = new Map(events.map(event => [event.event_id, event]))
  for (const sourceEventId of sourceEventIds) {
    const source = byId.get(sourceEventId)
    if (!source || source.run_id !== runId) {
      throw new RuntimeInvariantError(
        `Context provenance event is not owned by run ${runId}: ${sourceEventId}`,
      )
    }
  }
}

function scoreEntry(
  entry: ContextEntryPayload,
  queryTokens: readonly string[],
  index: number,
): number {
  const haystack = `${entry.title} ${entry.content} ${entry.tags.join(' ')}`.toLowerCase()
  const queryScore = queryTokens.reduce(
    (score, token) => score + (haystack.includes(token) ? 10 : 0),
    0,
  )
  const sourceWeight = entry.source === 'validator_result' ||
    entry.source === 'gate_decision'
    ? 4
    : entry.source === 'deterministic_tool_result'
      ? 3
      : entry.source === 'explicit_user_decision'
        ? 2
        : 1
  return queryScore + sourceWeight + Math.max(0, 100 - index) / 100
}

function tokenize(value: string): string[] {
  return [...new Set(value.toLowerCase().split(/[^a-z0-9_]+/).filter(token =>
    token.length >= 3))]
}

function formatPrompt(
  summary: ContextSummaryPayload | undefined,
  entries: readonly ContextEntryPayload[],
): string {
  const sections: string[] = []
  if (summary) sections.push(
    `Durable context summary:\n${modelSafeText(summary.content)}`,
  )
  if (entries.length > 0) sections.push(
    `Relevant context entries:\n${entries.map(entry =>
      `- ${entry.title} [${entry.source}]: ${modelSafeText(entry.content)}`,
    ).join('\n')}`,
  )
  return sections.join('\n\n')
}

function modelSafeText(value: string): string {
  return value
    .trim()
    .replace(/(?:[A-Za-z]:[\\/]|\/)(?:[^\s"'<>]+[\\/])*[^\s"'<>]*/g,
      '[local path withheld]')
    .replace(/\s+/g, ' ')
    .slice(0, 8_192)
}

function unique(values: readonly string[]): string[] {
  return [...new Set(values)]
}

function commandId(kind: 'record' | 'compact', id: string): string {
  return `cmd_context_${kind}_${shortHash(id)}`
}

function idempotencyKey(kind: 'record' | 'compact', id: string): string {
  return `context-${kind}-${shortHash(id)}`
}

function shortHash(value: string): string {
  return createHash('sha256').update(value).digest('hex').slice(0, 24)
}
