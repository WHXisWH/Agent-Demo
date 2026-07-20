import { createHash, randomUUID } from 'node:crypto'
import {
  newRuntimeEventSchema,
  runtimeCommandSchema,
  runtimeEventSchema,
  type CommandMetadata,
  type NewRuntimeEvent,
  type RuntimeCommand,
} from '@er-agent/protocol'
import type {
  CommandCommitResult,
  EventStore,
} from './fileEventStore.js'
import { reduceRuntimeEvent } from './reducer.js'
import { RuntimeInvariantError } from './errors.js'
import {
  createInitialRuntimeState,
  type RuntimeState,
} from './state.js'
import { initialWorkflowStages } from '@er-agent/protocol'

export type RuntimeCommandProcessorOptions = {
  event_id_factory?: () => string
  side_effect_id_factory?: () => string
}

export class RuntimeCommandProcessor {
  private readonly eventIdFactory: () => string
  private readonly sideEffectIdFactory: () => string

  constructor(
    private readonly eventStore: EventStore,
    options: RuntimeCommandProcessorOptions = {},
  ) {
    this.eventIdFactory =
      options.event_id_factory ?? (() => `evt_${randomUUID()}`)
    this.sideEffectIdFactory =
      options.side_effect_id_factory ?? (() => `sfx_${randomUUID()}`)
  }

  async execute(commandInput: unknown): Promise<CommandCommitResult> {
    const command = runtimeCommandSchema.parse(commandInput)
    const metadata: CommandMetadata = {
      command_id: command.command_id,
      idempotency_key: command.idempotency_key,
      fingerprint: fingerprintCommand(command),
    }

    return this.eventStore.commitCommand(metadata, events => {
      const state = events.reduce(
        reduceRuntimeEvent,
        createInitialRuntimeState(),
      )
      const event = commandToEvent(
        command,
        metadata,
        this.eventIdFactory(),
        state,
        this.sideEffectIdFactory,
      )
      reduceRuntimeEvent(
        state,
        runtimeEventSchema.parse({
          ...event,
          stream_position: events.length + 1,
        }),
      )
      return event
    })
  }
}

function commandToEvent(
  command: RuntimeCommand,
  metadata: CommandMetadata,
  eventId: string,
  state: RuntimeState,
  sideEffectIdFactory: () => string,
): NewRuntimeEvent {
  const envelope = {
    schema_version: command.schema_version,
    event_id: eventId,
    timestamp: command.timestamp,
    project_id: command.project_id,
    run_id: command.run_id,
    conversation_id: command.conversation_id,
    correlation_id: command.correlation_id,
    visibility: command.visibility,
    command: metadata,
  }

  switch (command.command_type) {
    case 'run.create':
      return newRuntimeEventSchema.parse({
        ...envelope,
        event_type: 'run.created',
        payload: command.payload,
      })

    case 'task.create': {
      const { task_id, ...payload } = command.payload
      return newRuntimeEventSchema.parse({
        ...envelope,
        event_type: 'task.created',
        task_id,
        payload,
      })
    }

    case 'task.start':
      return newRuntimeEventSchema.parse({
        ...envelope,
        event_type: 'task.started',
        task_id: command.payload.task_id,
        agent_id: command.payload.agent_id,
        payload: { attempt_id: command.payload.attempt_id },
      })

    case 'task.complete': {
      const { task_id, agent_id, ...payload } = command.payload
      return newRuntimeEventSchema.parse({
        ...envelope,
        event_type: 'task.completed',
        task_id,
        agent_id,
        payload,
      })
    }

    case 'task.cancel': {
      const task = state.tasks[command.payload.task_id]
      if (!task) {
        throw new RuntimeInvariantError(
          `Task does not exist: ${command.payload.task_id}`,
        )
      }
      return newRuntimeEventSchema.parse({
        ...envelope,
        event_type: 'task.cancelled',
        task_id: task.task_id,
        ...(task.active_agent_id ? { agent_id: task.active_agent_id } : {}),
        payload: {
          reason: command.payload.reason,
          ...(task.active_attempt_id
            ? { attempt_id: task.active_attempt_id }
            : {}),
        },
      })
    }

    case 'gate.request':
      return newRuntimeEventSchema.parse({
        ...envelope,
        event_type: 'gate.requested',
        payload: command.payload,
      })

    case 'gate.resolve':
      return newRuntimeEventSchema.parse({
        ...envelope,
        event_type: 'gate.resolved',
        payload: command.payload,
      })

    case 'branch.merge': {
      const run = state.runs[command.run_id]
      if (!run || run.branch_id !== command.payload.branch_id ||
        run.parent_run_id !== command.payload.parent_run_id) {
        throw new RuntimeInvariantError(
          `Branch merge does not match run lineage: ${command.payload.branch_id}`,
        )
      }
      if (run.branch_status && run.branch_status !== 'exploratory') {
        throw new RuntimeInvariantError(
          `Branch is already closed: ${command.payload.branch_id}`,
        )
      }
      const status = command.payload.action === 'discard'
        ? 'discarded'
        : command.payload.action === 'merge_context'
          ? 'merged-context'
          : 'merged-context-artifacts'
      return newRuntimeEventSchema.parse({
        ...envelope,
        event_type: 'branch.merged',
        payload: {
          ...command.payload,
          status,
        },
      })
    }

    case 'artifact.register':
      return newRuntimeEventSchema.parse({
        ...envelope,
        event_type: 'artifact.registered',
        payload: command.payload,
      })

    case 'artifact.validation.record':
      return newRuntimeEventSchema.parse({
        ...envelope,
        event_type: 'artifact.validation_recorded',
        payload: command.payload,
      })

    case 'artifact.promote':
      return newRuntimeEventSchema.parse({
        ...envelope,
        event_type: 'artifact.promoted',
        payload: command.payload,
      })

    case 'context.record':
      return newRuntimeEventSchema.parse({
        ...envelope,
        event_type: 'context.recorded',
        payload: command.payload,
      })

    case 'context.compact':
      return newRuntimeEventSchema.parse({
        ...envelope,
        event_type: 'context.compacted',
        payload: command.payload,
      })

    case 'workflow.start':
      return newRuntimeEventSchema.parse({
        ...envelope,
        event_type: 'workflow.created',
        workflow_id: command.payload.workflow_id,
        payload: {
          ...command.payload,
          status: 'active',
          stages: initialWorkflowStages(),
        },
      })

    case 'workflow.stage.start':
      return newRuntimeEventSchema.parse({
        ...envelope,
        event_type: 'workflow.stage_started',
        payload: command.payload,
      })

    case 'workflow.stage.observe':
      return newRuntimeEventSchema.parse({
        ...envelope,
        event_type: 'workflow.stage_observed',
        payload: command.payload,
      })

    case 'workflow.pause':
      return newRuntimeEventSchema.parse({
        ...envelope,
        event_type: 'workflow.paused',
        payload: command.payload,
      })

    case 'workflow.resume':
      return newRuntimeEventSchema.parse({
        ...envelope,
        event_type: 'workflow.resumed',
        payload: command.payload,
      })

    case 'workflow.cancel':
      return newRuntimeEventSchema.parse({
        ...envelope,
        event_type: 'workflow.cancelled',
        payload: command.payload,
      })

    case 'workflow.retry':
      return newRuntimeEventSchema.parse({
        ...envelope,
        event_type: 'workflow.retry_requested',
        payload: command.payload,
      })

    case 'artifact.materialize': {
      const artifact = state.artifacts[command.payload.artifact_id]
      if (!artifact) {
        throw new RuntimeInvariantError(
          `Artifact does not exist: ${command.payload.artifact_id}`,
        )
      }
      if (!artifact.canonical_path) {
        throw new RuntimeInvariantError(
          `Artifact is not promoted: ${command.payload.artifact_id}`,
        )
      }
      return newRuntimeEventSchema.parse({
        ...envelope,
        event_type: 'artifact.materialization_requested',
        payload: {
          artifact_id: artifact.artifact_id,
          materialization_id: sideEffectIdFactory(),
          storage_root: artifact.storage_root,
          source_relative_path: artifact.relative_path,
          canonical_path: artifact.canonical_path,
          expected_content_hash: artifact.content_hash,
          expected_size_bytes: artifact.size_bytes,
        },
      })
    }
  }
}

function fingerprintCommand(command: RuntimeCommand): string {
  const semanticCommand = {
    schema_version: command.schema_version,
    command_type: command.command_type,
    project_id: command.project_id,
    run_id: command.run_id,
    conversation_id: command.conversation_id,
    correlation_id: command.correlation_id,
    visibility: command.visibility,
    payload: command.payload,
  }
  return createHash('sha256')
    .update(JSON.stringify(canonicalize(semanticCommand)))
    .digest('hex')
}

function canonicalize(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(canonicalize)
  if (value && typeof value === 'object') {
    return Object.fromEntries(
      Object.entries(value)
        .sort(([left], [right]) => left.localeCompare(right))
        .map(([key, item]) => [key, canonicalize(item)]),
    )
  }
  return value
}
