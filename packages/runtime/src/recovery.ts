import { isDeepStrictEqual } from 'node:util'
import { EventStoreCorruptionError } from './errors.js'
import type { EventStore } from './fileEventStore.js'
import { reduceRuntimeEvent } from './reducer.js'
import type { SnapshotStore } from './snapshot.js'
import {
  createInitialRuntimeState,
  runtimeStateSchema,
  type RuntimeState,
} from './state.js'

export async function recoverRuntimeState(
  eventStore: EventStore,
  snapshotStore: SnapshotStore,
): Promise<RuntimeState> {
  const [events, snapshot] = await Promise.all([
    eventStore.read(),
    snapshotStore.loadLatest(),
  ])
  let state = snapshot?.state ?? createInitialRuntimeState()

  if (snapshot) {
    const anchor = events.find(
      event => event.stream_position === snapshot.last_applied_position,
    )
    if (!anchor || anchor.event_id !== snapshot.last_applied_event_id) {
      throw new EventStoreCorruptionError(
        'Snapshot anchor does not match the event stream',
      )
    }
    const authoritativeState = events
      .filter(
        event => event.stream_position <= snapshot.last_applied_position,
      )
      .reduce(reduceRuntimeEvent, createInitialRuntimeState())
    if (!isDeepStrictEqual(snapshot.state, authoritativeState)) {
      throw new EventStoreCorruptionError(
        'Snapshot state does not match the authoritative event prefix',
      )
    }
  }

  for (const event of events) {
    if (event.stream_position > state.last_applied_position) {
      state = reduceRuntimeEvent(state, event)
    }
  }
  return runtimeStateSchema.parse(state)
}
