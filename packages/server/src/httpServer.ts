import { createServer, type IncomingMessage, type ServerResponse } from 'node:http'
import type { AddressInfo } from 'node:net'

export type LocalHttpServerOptions = {
  handler: (request: Request) => Promise<Response>
  host?: string
  port?: number
}

export type LocalHttpServer = {
  origin: string
  close: () => Promise<void>
}

export async function startLocalHttpServer(
  options: LocalHttpServerOptions,
): Promise<LocalHttpServer> {
  const host = options.host ?? '127.0.0.1'
  const server = createServer(async (incoming, outgoing) => {
    try {
      const request = await toFetchRequest(incoming, host)
      const response = await options.handler(request)
      await writeFetchResponse(outgoing, response)
    } catch {
      outgoing.writeHead(500, {
        'content-type': 'application/json; charset=utf-8',
        'cache-control': 'no-store',
      })
      outgoing.end(JSON.stringify({
        error: {
          code: 'internal_error',
          message: 'The local API could not complete the request.',
        },
      }))
    }
  })

  await new Promise<void>((resolve, reject) => {
    server.once('error', reject)
    server.listen(options.port ?? 4318, host, () => {
      server.off('error', reject)
      resolve()
    })
  })
  const address = server.address() as AddressInfo

  return {
    origin: `http://${host}:${address.port}`,
    close: () => new Promise<void>((resolve, reject) => {
      server.close(error => error ? reject(error) : resolve())
    }),
  }
}

async function toFetchRequest(
  incoming: IncomingMessage,
  fallbackHost: string,
): Promise<Request> {
  const method = incoming.method ?? 'GET'
  const body = method === 'GET' || method === 'HEAD'
    ? undefined
    : await readBody(incoming)
  const init: RequestInit = {
    method,
    headers: incoming.headers as HeadersInit,
  }
  if (body !== undefined) init.body = body as BodyInit
  return new Request(
    `http://${incoming.headers.host ?? fallbackHost}${incoming.url ?? '/'}`,
    init,
  )
}

async function readBody(incoming: IncomingMessage): Promise<Uint8Array> {
  const chunks: Buffer[] = []
  for await (const chunk of incoming) {
    chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk))
  }
  return Buffer.concat(chunks)
}

async function writeFetchResponse(
  outgoing: ServerResponse,
  response: Response,
): Promise<void> {
  outgoing.writeHead(response.status, Object.fromEntries(response.headers))
  outgoing.end(Buffer.from(await response.arrayBuffer()))
}
