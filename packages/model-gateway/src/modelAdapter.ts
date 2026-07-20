import type {
  CanonicalModelRequest,
  CanonicalModelStreamEvent,
  ModelCapabilities,
} from '@er-agent/protocol'

export type ModelStreamOptions = {
  signal: AbortSignal
}

export interface ModelAdapter {
  readonly capabilities: ModelCapabilities

  stream(
    request: CanonicalModelRequest,
    options: ModelStreamOptions,
  ): AsyncIterable<CanonicalModelStreamEvent>
}
