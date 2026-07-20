export type OpenAiSseEvent =
  | { kind: 'data'; data: string }
  | { kind: 'done' }

export type OpenAiSseLimits = {
  maxEventBytes: number
  maxTotalBytes: number
}

export type OpenAiSseLimitCode =
  | 'event_bytes_exceeded'
  | 'total_bytes_exceeded'

export class OpenAiSseLimitError extends Error {
  readonly code: OpenAiSseLimitCode

  constructor(code: OpenAiSseLimitCode) {
    super(`OpenAI-compatible event stream exceeded ${code}`)
    this.name = 'OpenAiSseLimitError'
    this.code = code
  }
}

export class OpenAiSseProtocolError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'OpenAiSseProtocolError'
  }
}

export async function* parseOpenAiSse(
  response: Response,
  limits: OpenAiSseLimits,
): AsyncGenerator<OpenAiSseEvent> {
  assertLimit(limits.maxEventBytes, 'maxEventBytes')
  assertLimit(limits.maxTotalBytes, 'maxTotalBytes')
  if (!response.body) {
    throw new OpenAiSseProtocolError('Response body is unavailable')
  }

  const reader = response.body.getReader()
  const decoder = new TextDecoder('utf-8', { fatal: true })
  const lineBytes: number[] = []
  let dataLines: string[] = []
  let eventBytes = 0
  let totalBytes = 0
  let pendingCarriageReturn = false
  let firstLine = true
  let fullyRead = false

  const countEventByte = (): void => {
    eventBytes += 1
    if (eventBytes > limits.maxEventBytes) {
      throw new OpenAiSseLimitError('event_bytes_exceeded')
    }
  }

  const finishLine = (): OpenAiSseEvent | undefined => {
    let line = decoder.decode(Uint8Array.from(lineBytes))
    lineBytes.length = 0
    if (firstLine) {
      firstLine = false
      if (line.startsWith('\uFEFF')) line = line.slice(1)
    }

    if (line === '') {
      const data = dataLines.join('\n')
      dataLines = []
      eventBytes = 0
      if (data === '') return undefined
      return data === '[DONE]' ? { kind: 'done' } : { kind: 'data', data }
    }

    if (line.startsWith(':')) return undefined
    const colon = line.indexOf(':')
    const field = colon === -1 ? line : line.slice(0, colon)
    let value = colon === -1 ? '' : line.slice(colon + 1)
    if (value.startsWith(' ')) value = value.slice(1)
    if (field === 'data') dataLines.push(value)
    return undefined
  }

  try {
    while (true) {
      const chunk = await reader.read()
      if (chunk.done) {
        fullyRead = true
        if (pendingCarriageReturn) {
          const event = finishLine()
          if (event) yield event
        }
        return
      }

      totalBytes += chunk.value.byteLength
      if (totalBytes > limits.maxTotalBytes) {
        throw new OpenAiSseLimitError('total_bytes_exceeded')
      }

      for (const byte of chunk.value) {
        if (pendingCarriageReturn) {
          if (byte === 0x0a) {
            countEventByte()
            pendingCarriageReturn = false
            const event = finishLine()
            if (event) {
              yield event
              if (event.kind === 'done') return
            }
            continue
          }
          pendingCarriageReturn = false
          const event = finishLine()
          if (event) {
            yield event
            if (event.kind === 'done') return
          }
        }

        countEventByte()
        if (byte === 0x0d) {
          pendingCarriageReturn = true
          continue
        }
        if (byte === 0x0a) {
          const event = finishLine()
          if (event) {
            yield event
            if (event.kind === 'done') return
          }
          continue
        }
        lineBytes.push(byte)
      }
    }
  } catch (error) {
    if (error instanceof OpenAiSseLimitError) throw error
    if (error instanceof OpenAiSseProtocolError) throw error
    throw new OpenAiSseProtocolError('Event stream is not valid UTF-8')
  } finally {
    if (!fullyRead) {
      await reader.cancel().catch(() => undefined)
    }
    reader.releaseLock()
  }
}

function assertLimit(value: number, name: string): void {
  if (!Number.isSafeInteger(value) || value <= 0) {
    throw new OpenAiSseProtocolError(`${name} must be a positive integer`)
  }
}
