import {
  PipelineRunNotFoundError,
  PipelineRunRequestError,
  type PipelineRunService,
} from './pipelineRunService.js'

export type PipelineApiOptions = {
  service: PipelineRunService
}

const RUN_MATCH = /^\/api\/v1\/pipeline\/runs\/([^/]+)$/
const ARTIFACT_MATCH = /^\/api\/v1\/pipeline\/runs\/([^/]+)\/artifact$/

/**
 * HTTP surface for launching and inspecting AZ pipeline runs. Owns only the
 * `/api/v1/pipeline/*` namespace so it can be composed beside the browser API.
 */
export function createPipelineApiHandler(options: PipelineApiOptions) {
  const { service } = options

  return async (request: Request): Promise<Response> => {
    const url = new URL(request.url)
    const pathname = url.pathname
    const method = request.method

    try {
      if (method === 'GET' && pathname === '/api/v1/pipeline/studies') {
        return json({ data: service.listStudies() }, 200)
      }
      if (method === 'GET' && pathname === '/api/v1/pipeline/runs') {
        return json({ data: service.list() }, 200)
      }
      if (method === 'POST' && pathname === '/api/v1/pipeline/runs') {
        const input = await readRequestJson(request)
        if (input instanceof Response) return input
        const parsed = parseLaunchRequest(input)
        if (parsed instanceof Response) return parsed
        const record = await service.launch(parsed)
        return json({ data: record }, 201)
      }

      const runMatch = pathname.match(RUN_MATCH)
      if (method === 'GET' && runMatch?.[1]) {
        return json({ data: service.get(runMatch[1]) }, 200)
      }

      const artifactMatch = pathname.match(ARTIFACT_MATCH)
      if (method === 'GET' && artifactMatch?.[1]) {
        const relativePath = url.searchParams.get('path') ?? ''
        if (relativePath.length === 0) {
          return apiError(400, 'missing_path', 'An artifact path is required.')
        }
        const served = await service.readArtifact(artifactMatch[1], relativePath)
        if (!served) {
          return apiError(404, 'artifact_not_found', 'No such artifact in this run.')
        }
        return new Response(new Uint8Array(served.bytes), {
          status: 200,
          headers: {
            'content-type': served.media_type,
            'cache-control': 'no-store',
          },
        })
      }

      return apiError(404, 'route_not_found', 'No such pipeline route.')
    } catch (error) {
      if (error instanceof PipelineRunRequestError) {
        return apiError(400, error.code, error.message)
      }
      if (error instanceof PipelineRunNotFoundError) {
        return apiError(404, 'run_not_found', error.message)
      }
      throw error
    }
  }
}

function parseLaunchRequest(
  input: unknown,
): { study_key: string; stop_after_core: number } | Response {
  if (typeof input !== 'object' || input === null) {
    return apiError(400, 'invalid_body', 'A JSON object body is required.')
  }
  const record = input as Record<string, unknown>
  const studyKey = record.study_key
  const stopAfterCore = record.stop_after_core
  if (typeof studyKey !== 'string' || studyKey.length === 0) {
    return apiError(400, 'invalid_study_key', 'study_key must be a non-empty string.')
  }
  if (typeof stopAfterCore !== 'number' || !Number.isInteger(stopAfterCore)) {
    return apiError(400, 'invalid_stop_after_core', 'stop_after_core must be an integer.')
  }
  return { study_key: studyKey, stop_after_core: stopAfterCore }
}

async function readRequestJson(request: Request): Promise<unknown | Response> {
  try {
    return await request.json()
  } catch {
    return apiError(400, 'invalid_json', 'The request body must be valid JSON.')
  }
}

function json(value: unknown, status: number): Response {
  return Response.json(value, {
    status,
    headers: { 'cache-control': 'no-store' },
  })
}

function apiError(status: number, code: string, message: string): Response {
  return json({ error: { code, message } }, status)
}
