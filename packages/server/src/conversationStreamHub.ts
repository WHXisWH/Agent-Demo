import {
  browserConversationStreamEventSchema,
  type BrowserConversationStreamEvent,
} from '@er-agent/protocol'

type StreamListener = (event: BrowserConversationStreamEvent) => void

type RunStreamState = {
  next_sequence: number
  events: BrowserConversationStreamEvent[]
  listeners: Set<StreamListener>
}

const MAX_BUFFERED_EVENTS = 512

/**
 * Delivers safe, public assistant deltas without writing provider chunks into
 * the durable event journal. Durable task/model events remain the authority;
 * this in-memory channel only improves perceived responsiveness while a turn
 * is active.
 */
export class ConversationStreamHub {
  private readonly runs = new Map<string, RunStreamState>()

  publishStatus(input: {
    run_id: string
    stream_id: string
    timestamp: string
    status: 'queued' | 'thinking' | 'running_tool' | 'writing' | 'completed' | 'failed'
    label: string
    detail?: string
    task_id?: string
  }): void {
    this.publish(input.run_id, input.stream_id, input.timestamp, {
      event_type: 'conversation.status',
      data: {
        status: input.status,
        label: input.label,
        ...(input.detail ? { detail: input.detail } : {}),
        ...(input.task_id ? { task_id: input.task_id } : {}),
      },
    })
  }

  publishDelta(input: {
    run_id: string
    stream_id: string
    timestamp: string
    delta: string
  }): void {
    if (!input.delta) return
    this.publish(input.run_id, input.stream_id, input.timestamp, {
      event_type: 'conversation.delta',
      data: { delta: input.delta.slice(0, 2_048) },
    })
  }

  publishCompleted(input: {
    run_id: string
    stream_id: string
    timestamp: string
    text: string
  }): void {
    this.publish(input.run_id, input.stream_id, input.timestamp, {
      event_type: 'conversation.completed',
      data: { text: input.text.slice(0, 16_384) },
    })
  }

  publishFailed(input: {
    run_id: string
    stream_id: string
    timestamp: string
    message: string
  }): void {
    this.publish(input.run_id, input.stream_id, input.timestamp, {
      event_type: 'conversation.failed',
      data: { message: input.message.slice(0, 1_024) },
    })
  }

  subscribe(
    runId: string,
    afterSequence: number,
    listener: StreamListener,
  ): () => void {
    const state = this.stateFor(runId)
    for (const event of state.events) {
      if (event.sequence > afterSequence) listener(event)
    }
    state.listeners.add(listener)
    return () => state.listeners.delete(listener)
  }

  openSse(runId: string, afterSequence: number): Response {
    const encoder = new TextEncoder()
    let unsubscribe: (() => void) | undefined
    let heartbeat: ReturnType<typeof setInterval> | undefined
    let closed = false
    const stream = new ReadableStream<Uint8Array>({
      start: controller => {
        const write = (event: BrowserConversationStreamEvent) => {
          controller.enqueue(encoder.encode([
            `id: ${event.sequence}`,
            `event: ${event.event_type}`,
            `data: ${JSON.stringify(event)}`,
            '',
          ].join('\n')))
        }
        controller.enqueue(encoder.encode(': connected\n\n'))
        unsubscribe = this.subscribe(runId, afterSequence, write)
        heartbeat = setInterval(() => {
          if (!closed) controller.enqueue(encoder.encode(': heartbeat\n\n'))
        }, 15_000)
      },
      cancel: () => {
        closed = true
        unsubscribe?.()
        if (heartbeat) clearInterval(heartbeat)
      },
    })
    return new Response(stream, {
      status: 200,
      headers: {
        'content-type': 'text/event-stream; charset=utf-8',
        'cache-control': 'no-store',
        connection: 'keep-alive',
      },
    })
  }

  private publish(
    runId: string,
    streamId: string,
    timestamp: string,
    input: Pick<BrowserConversationStreamEvent, 'event_type' | 'data'>,
  ): void {
    const state = this.stateFor(runId)
    const event = browserConversationStreamEventSchema.parse({
      schema_version: 1,
      stream_id: streamId,
      run_id: runId,
      sequence: state.next_sequence++,
      timestamp,
      ...input,
    })
    state.events.push(event)
    if (state.events.length > MAX_BUFFERED_EVENTS) state.events.shift()
    for (const listener of state.listeners) listener(event)
  }

  private stateFor(runId: string): RunStreamState {
    const existing = this.runs.get(runId)
    if (existing) return existing
    const state: RunStreamState = {
      next_sequence: 1,
      events: [],
      listeners: new Set(),
    }
    this.runs.set(runId, state)
    return state
  }
}
