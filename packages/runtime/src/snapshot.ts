import { mkdir, readdir, readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { z } from 'zod'
import { eventIdSchema } from '@er-agent/protocol'
import { SnapshotCorruptionError } from './errors.js'
import {
  runtimeStateSchema,
  type RuntimeState,
} from './state.js'
import { writeJsonAtomically } from './fileEventStore.js'

const snapshotFilePattern = /^snapshot-(\d{12})\.json$/

const runtimeSnapshotSchema = z
  .object({
    schema_version: z.literal(1),
    created_at: z.string().datetime({ offset: true }),
    last_applied_position: z.number().int().positive(),
    last_applied_event_id: eventIdSchema,
    state: runtimeStateSchema,
  })
  .strict()

export type RuntimeSnapshot = z.infer<typeof runtimeSnapshotSchema>

export interface SnapshotStore {
  write(state: RuntimeState, lastAppliedEventId: string): Promise<RuntimeSnapshot>
  loadLatest(): Promise<RuntimeSnapshot | null>
}

export interface RootedSnapshotStore extends SnapshotStore {
  readonly rootDirectory: string
}

export class FileSnapshotStore implements RootedSnapshotStore {
  readonly snapshotsDirectory: string

  constructor(readonly rootDirectory: string) {
    this.snapshotsDirectory = join(rootDirectory, 'snapshots')
  }

  async write(
    state: RuntimeState,
    lastAppliedEventId: string,
  ): Promise<RuntimeSnapshot> {
    const parsedState = runtimeStateSchema.parse(state)
    if (parsedState.last_applied_position === 0) {
      throw new SnapshotCorruptionError('Cannot snapshot an empty event stream')
    }
    if (parsedState.last_applied_event_id !== lastAppliedEventId) {
      throw new SnapshotCorruptionError(
        'Snapshot event identifier does not match runtime state',
      )
    }
    const snapshot = runtimeSnapshotSchema.parse({
      schema_version: 1,
      created_at: new Date().toISOString(),
      last_applied_position: parsedState.last_applied_position,
      last_applied_event_id: lastAppliedEventId,
      state: parsedState,
    })
    await mkdir(this.snapshotsDirectory, { recursive: true, mode: 0o700 })
    await writeJsonAtomically(
      this.snapshotsDirectory,
      snapshotFilename(snapshot.last_applied_position),
      snapshot,
    )
    return snapshot
  }

  async loadLatest(): Promise<RuntimeSnapshot | null> {
    await mkdir(this.snapshotsDirectory, { recursive: true, mode: 0o700 })
    const filenames = (await readdir(this.snapshotsDirectory, { withFileTypes: true }))
      .filter(entry => entry.isFile() && snapshotFilePattern.test(entry.name))
      .map(entry => entry.name)
      .sort()
      .reverse()
    const latest = filenames[0]
    if (!latest) return null

    try {
      const snapshot = runtimeSnapshotSchema.parse(
        JSON.parse(
          await readFile(join(this.snapshotsDirectory, latest), 'utf8'),
        ),
      )
      if (snapshot.state.last_applied_position !== snapshot.last_applied_position) {
        throw new SnapshotCorruptionError(
          `Snapshot state cursor differs from envelope: ${latest}`,
        )
      }
      return snapshot
    } catch (error) {
      if (error instanceof SnapshotCorruptionError) throw error
      throw new SnapshotCorruptionError(`Cannot parse snapshot: ${latest}`, {
        cause: error,
      })
    }
  }
}

function snapshotFilename(position: number): string {
  return `snapshot-${position.toString().padStart(12, '0')}.json`
}
