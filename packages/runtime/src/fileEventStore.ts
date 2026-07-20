import {
  mkdir,
  lstat,
  link,
  open,
  readdir,
  readFile,
  realpath,
  rm,
} from 'node:fs/promises'
import { isAbsolute, join, resolve } from 'node:path'
import { randomUUID } from 'node:crypto'
import type { Dirent } from 'node:fs'
import {
  commandMetadataSchema,
  newRuntimeEventSchema,
  runtimeEventSchema,
  type CommandMetadata,
  type NewRuntimeEvent,
  type RuntimeEvent,
} from '@er-agent/protocol'
import {
  DuplicateEventError,
  EventStoreCorruptionError,
  EventStreamIdentityError,
  IdempotencyConflictError,
  RuntimeInvariantError,
} from './errors.js'

const eventFilePattern = /^(\d{12})_(evt_[a-z0-9][a-z0-9_-]{2,127})\.json$/
const eventTemporaryFilePattern =
  /^\.\d{12}_evt_[a-z0-9][a-z0-9_-]{2,127}\.json\.[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\.tmp$/

export type EventReadCursor = {
  after_position?: number
}

export type CommandCommitResult = {
  event: RuntimeEvent
  deduplicated: boolean
}

export type CommandDecision = (
  events: readonly RuntimeEvent[],
) => NewRuntimeEvent

export interface EventStore {
  append(event: NewRuntimeEvent): Promise<RuntimeEvent>
  commitCommand(
    metadata: CommandMetadata,
    decide: CommandDecision,
  ): Promise<CommandCommitResult>
  read(cursor?: EventReadCursor): Promise<RuntimeEvent[]>
}

export interface RootedEventStore extends EventStore {
  readonly rootDirectory: string
}

type EventIndex = {
  events: RuntimeEvent[]
  eventIds: Set<string>
  lastPosition: number
  streamIdentity?: StreamIdentity
  commandEvents: Map<string, RuntimeEvent>
}

type StreamIdentity = Pick<RuntimeEvent, 'project_id' | 'run_id'>

export class FileEventStore implements RootedEventStore {
  readonly rootDirectory: string
  readonly eventsDirectory: string
  private appendTail: Promise<void> = Promise.resolve()
  private indexPromise: Promise<EventIndex> | undefined

  constructor(rootDirectory: string) {
    if (!isAbsolute(rootDirectory)) {
      throw new EventStoreCorruptionError('Event store root must be absolute')
    }
    this.rootDirectory = resolve(rootDirectory)
    this.eventsDirectory = join(this.rootDirectory, 'events')
  }

  append(event: NewRuntimeEvent): Promise<RuntimeEvent> {
    return this.enqueue(() => this.appendInternal(event))
  }

  commitCommand(
    metadata: CommandMetadata,
    decide: CommandDecision,
  ): Promise<CommandCommitResult> {
    return this.enqueue(() => this.commitCommandInternal(metadata, decide))
  }

  private enqueue<Result>(operation: () => Promise<Result>): Promise<Result> {
    const queued = this.appendTail.then(operation)
    this.appendTail = queued.then(
      () => undefined,
      () => undefined,
    )
    return queued
  }

  async read(cursor: EventReadCursor = {}): Promise<RuntimeEvent[]> {
    await this.appendTail
    const index = await this.getIndex()
    await assertPhysicalEventStoreBoundary(
      this.rootDirectory,
      this.eventsDirectory,
    )
    const afterPosition = cursor.after_position ?? 0
    return index.events
      .filter(event => event.stream_position > afterPosition)
      .map(cloneEvent)
  }

  private async appendInternal(event: NewRuntimeEvent): Promise<RuntimeEvent> {
    const parsed = newRuntimeEventSchema.parse(event)
    const index = await this.getIndex()
    return this.persist(parsed, index)
  }

  private async commitCommandInternal(
    metadata: CommandMetadata,
    decide: CommandDecision,
  ): Promise<CommandCommitResult> {
    const parsedMetadata = commandMetadataSchema.parse(metadata)
    const index = await this.getIndex()
    const existing = index.commandEvents.get(parsedMetadata.idempotency_key)
    if (existing) {
      if (existing.command?.fingerprint !== parsedMetadata.fingerprint) {
        throw new IdempotencyConflictError(parsedMetadata.idempotency_key)
      }
      return { event: cloneEvent(existing), deduplicated: true }
    }

    const parsed = newRuntimeEventSchema.parse(
      decide(index.events.map(cloneEvent)),
    )
    if (!sameCommandMetadata(parsed.command, parsedMetadata)) {
      throw new RuntimeInvariantError(
        'Committed event command metadata does not match the transaction',
      )
    }
    return {
      event: await this.persist(parsed, index),
      deduplicated: false,
    }
  }

  private async persist(
    parsed: NewRuntimeEvent,
    index: EventIndex,
  ): Promise<RuntimeEvent> {
    if (index.eventIds.has(parsed.event_id)) {
      throw new DuplicateEventError(parsed.event_id)
    }
    if (
      parsed.command &&
      index.commandEvents.has(parsed.command.idempotency_key)
    ) {
      throw new IdempotencyConflictError(parsed.command.idempotency_key)
    }
    if (index.streamIdentity) {
      assertStreamIdentity(index.streamIdentity, parsed)
    }

    const persisted = runtimeEventSchema.parse({
      ...parsed,
      stream_position: index.lastPosition + 1,
    })
    await assertPhysicalEventStoreBoundary(
      this.rootDirectory,
      this.eventsDirectory,
    )
    const filename = eventFilename(
      persisted.stream_position,
      persisted.event_id,
    )
    await writeJsonAtomically(
      this.eventsDirectory,
      filename,
      persisted,
    )

    index.events.push(persisted)
    index.eventIds.add(persisted.event_id)
    index.lastPosition = persisted.stream_position
    index.streamIdentity ??= streamIdentityOf(persisted)
    if (persisted.command) {
      index.commandEvents.set(persisted.command.idempotency_key, persisted)
    }
    return cloneEvent(persisted)
  }

  private getIndex(): Promise<EventIndex> {
    this.indexPromise ??= this.loadIndex()
    return this.indexPromise
  }

  private async loadIndex(): Promise<EventIndex> {
    await ensurePhysicalEventStoreBoundary(
      this.rootDirectory,
      this.eventsDirectory,
    )
    const entries = await readdir(this.eventsDirectory, { withFileTypes: true })
    const eventEntries: Dirent[] = []
    for (const entry of entries) {
      if (eventFilePattern.test(entry.name)) {
        if (entry.isSymbolicLink() || !entry.isFile()) {
          throw new EventStoreCorruptionError(
            `Event path is not a physical file: ${entry.name}`,
          )
        }
        eventEntries.push(entry)
        continue
      }
      if (
        eventTemporaryFilePattern.test(entry.name) &&
        !entry.isSymbolicLink() &&
        entry.isFile()
      ) {
        continue
      }
      if (eventTemporaryFilePattern.test(entry.name)) {
        throw new EventStoreCorruptionError(
          `Event temporary path is not a physical file: ${entry.name}`,
        )
      }
      throw new EventStoreCorruptionError(
        `Unexpected entry in event directory: ${entry.name}`,
      )
    }
    const filenames = eventEntries.map(entry => entry.name).sort()

    const events: RuntimeEvent[] = []
    const eventIds = new Set<string>()
    const commandEvents = new Map<string, RuntimeEvent>()
    let streamIdentity: StreamIdentity | undefined
    let expectedPosition = 1

    for (const filename of filenames) {
      const match = eventFilePattern.exec(filename)!
      const position = Number(match[1])
      if (position !== expectedPosition) {
        throw new EventStoreCorruptionError(
          `Expected event file at position ${expectedPosition}, found ${position}`,
        )
      }
      try {
        const event = runtimeEventSchema.parse(
          JSON.parse(await readFile(join(this.eventsDirectory, filename), 'utf8')),
        )
        if (event.stream_position !== position) {
          throw new EventStoreCorruptionError(
            `Event filename and payload positions differ: ${filename}`,
          )
        }
        if (event.event_id !== match[2]) {
          throw new EventStoreCorruptionError(
            `Event filename and payload identifiers differ: ${filename}`,
          )
        }
        if (eventIds.has(event.event_id)) {
          throw new EventStoreCorruptionError(
            `Duplicate event identifier on disk: ${event.event_id}`,
          )
        }
        if (event.command) {
          if (commandEvents.has(event.command.idempotency_key)) {
            throw new EventStoreCorruptionError(
              `Duplicate idempotency key on disk: ${event.command.idempotency_key}`,
            )
          }
          commandEvents.set(event.command.idempotency_key, event)
        }
        if (streamIdentity) {
          try {
            assertStreamIdentity(streamIdentity, event)
          } catch (error) {
            throw new EventStoreCorruptionError(
              `Event does not match stream identity: ${filename}`,
              { cause: error },
            )
          }
        } else {
          streamIdentity = streamIdentityOf(event)
        }
        eventIds.add(event.event_id)
        events.push(event)
      } catch (error) {
        if (error instanceof EventStoreCorruptionError) throw error
        throw new EventStoreCorruptionError(
          `Cannot parse event file: ${filename}`,
          { cause: error },
        )
      }
      expectedPosition += 1
    }

    return {
      events,
      eventIds,
      commandEvents,
      lastPosition: events.at(-1)?.stream_position ?? 0,
      ...(streamIdentity ? { streamIdentity } : {}),
    }
  }
}

function sameCommandMetadata(
  actual: CommandMetadata | undefined,
  expected: CommandMetadata,
): boolean {
  return (
    actual?.command_id === expected.command_id &&
    actual.idempotency_key === expected.idempotency_key &&
    actual.fingerprint === expected.fingerprint
  )
}

function cloneEvent(event: RuntimeEvent): RuntimeEvent {
  return structuredClone(event)
}

function streamIdentityOf(
  event: Pick<RuntimeEvent, 'project_id' | 'run_id'>,
): StreamIdentity {
  return { project_id: event.project_id, run_id: event.run_id }
}

function assertStreamIdentity(
  expected: StreamIdentity,
  event: Pick<RuntimeEvent, 'project_id' | 'run_id'>,
): void {
  if (
    event.project_id !== expected.project_id ||
    event.run_id !== expected.run_id
  ) {
    throw new EventStreamIdentityError(
      `Event ${event.project_id}/${event.run_id} does not match stream identity ` +
        `${expected.project_id}/${expected.run_id}`,
    )
  }
}

function eventFilename(position: number, eventId: string): string {
  return `${position.toString().padStart(12, '0')}_${eventId}.json`
}

async function ensurePhysicalEventStoreBoundary(
  rootDirectory: string,
  eventsDirectory: string,
): Promise<void> {
  await assertPhysicalRoot(rootDirectory)
  try {
    await mkdir(eventsDirectory, { mode: 0o700 })
  } catch (error) {
    if (errorCode(error) !== 'EEXIST') {
      throw new EventStoreCorruptionError(
        'Event directory cannot be created',
        { cause: error },
      )
    }
  }
  await assertPhysicalDirectory(eventsDirectory, 'Event directory')
}

async function assertPhysicalEventStoreBoundary(
  rootDirectory: string,
  eventsDirectory: string,
): Promise<void> {
  await assertPhysicalRoot(rootDirectory)
  await assertPhysicalDirectory(eventsDirectory, 'Event directory')
}

async function assertPhysicalRoot(rootDirectory: string): Promise<void> {
  try {
    const [stats, canonical] = await Promise.all([
      lstat(rootDirectory),
      realpath(rootDirectory),
    ])
    if (
      stats.isSymbolicLink() ||
      !stats.isDirectory() ||
      portablePathKey(canonical) !== portablePathKey(rootDirectory)
    ) {
      throw new EventStoreCorruptionError(
        'Event store root must be a physical directory',
      )
    }
  } catch (error) {
    if (error instanceof EventStoreCorruptionError) throw error
    throw new EventStoreCorruptionError(
      'Event store root cannot be resolved',
      { cause: error },
    )
  }
}

async function assertPhysicalDirectory(
  directory: string,
  label: string,
): Promise<void> {
  try {
    const stats = await lstat(directory)
    if (stats.isSymbolicLink() || !stats.isDirectory()) {
      throw new EventStoreCorruptionError(
        `${label} must be a physical directory`,
      )
    }
  } catch (error) {
    if (error instanceof EventStoreCorruptionError) throw error
    throw new EventStoreCorruptionError(`${label} is not accessible`, {
      cause: error,
    })
  }
}

function portablePathKey(path: string): string {
  const normalized = resolve(path).normalize('NFC')
  return process.platform === 'win32' ? normalized.toLowerCase() : normalized
}

function errorCode(error: unknown): string | undefined {
  if (error && typeof error === 'object' && 'code' in error) {
    return String(error.code)
  }
  return undefined
}

export async function writeJsonAtomically(
  directory: string,
  filename: string,
  value: unknown,
  options: {
    syncDirectory?: (directory: string) => Promise<void>
  } = {},
): Promise<void> {
  const temporaryPath = join(directory, `.${filename}.${randomUUID()}.tmp`)
  const finalPath = join(directory, filename)
  const syncDirectory = options.syncDirectory ?? syncDirectoryMetadata
  let linked = false
  try {
    const handle = await open(temporaryPath, 'wx', 0o600)
    try {
      await handle.writeFile(`${JSON.stringify(value)}\n`, 'utf8')
      await handle.sync()
    } finally {
      await handle.close()
    }
    await link(temporaryPath, finalPath)
    linked = true
    try {
      await syncDirectory(directory)
    } catch (error) {
      await rm(finalPath, { force: true }).catch(() => undefined)
      linked = false
      throw error
    }
    await rm(temporaryPath, { force: true })
    await syncDirectory(directory).catch(() => undefined)
  } catch (error) {
    await rm(temporaryPath, { force: true })
    if (linked) {
      await rm(finalPath, { force: true }).catch(() => undefined)
    }
    throw error
  }
}

async function syncDirectoryMetadata(directory: string): Promise<void> {
  if (process.platform === 'win32') return
  const handle = await open(directory, 'r')
  try {
    await handle.sync()
  } finally {
    await handle.close()
  }
}
