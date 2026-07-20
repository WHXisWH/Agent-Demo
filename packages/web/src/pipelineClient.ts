import { toCsvTable, type CsvTable } from './csv.js'

export type PipelineStudy = {
  study_key: string
  label: string
  study_root: string
  fixture: string
}

export type PipelineArtifact = {
  relative_path: string
  byte_size: number
  kind: string
  media_type: string
}

export type PipelineStatusRow = {
  core: string
  status: string
  reason: string
  artifacts: string[]
}

export type PipelineRunStatus =
  | 'running'
  | 'completed'
  | 'failed'
  | 'cancelled'

export type PipelineRunRecord = {
  run_id: string
  study_key: string
  fixture: string
  stop_after_core: number
  status: PipelineRunStatus
  created_at: string
  updated_at: string
  pipeline_status: PipelineStatusRow[]
  artifacts: PipelineArtifact[]
  error?: { code: string; detail: string }
}

export type PipelineClient = {
  listStudies(): Promise<PipelineStudy[]>
  listRuns(): Promise<PipelineRunRecord[]>
  launchRun(input: {
    study_key: string
    stop_after_core: number
  }): Promise<PipelineRunRecord>
  getRun(runId: string): Promise<PipelineRunRecord>
  artifactUrl(runId: string, relativePath: string): string
  loadTable(runId: string, relativePath: string): Promise<CsvTable>
}

export class PipelineClientError extends Error {
  constructor(readonly code: string, message: string) {
    super(message)
    this.name = 'PipelineClientError'
  }
}

export function createPipelineClient(options: {
  base_url?: string
  fetch_impl?: typeof fetch
} = {}): PipelineClient {
  const baseUrl = options.base_url ?? ''
  const fetchImpl = options.fetch_impl ?? fetch

  const requestData = async <T>(path: string, init?: RequestInit): Promise<T> => {
    const response = await fetchImpl(`${baseUrl}${path}`, init)
    const body = await readJson(response)
    if (!response.ok) {
      const code = errorCode(body)
      throw new PipelineClientError(code, `Pipeline request failed: ${code}`)
    }
    return (body as { data: T }).data
  }

  const artifactUrl = (runId: string, relativePath: string): string =>
    `${baseUrl}/api/v1/pipeline/runs/${encodeURIComponent(runId)}/artifact` +
    `?path=${encodeURIComponent(relativePath)}`

  return {
    listStudies: () =>
      requestData<PipelineStudy[]>('/api/v1/pipeline/studies'),
    listRuns: () => requestData<PipelineRunRecord[]>('/api/v1/pipeline/runs'),
    launchRun: input =>
      requestData<PipelineRunRecord>('/api/v1/pipeline/runs', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(input),
      }),
    getRun: runId =>
      requestData<PipelineRunRecord>(
        `/api/v1/pipeline/runs/${encodeURIComponent(runId)}`,
      ),
    artifactUrl,
    loadTable: async (runId, relativePath) => {
      const response = await fetchImpl(artifactUrl(runId, relativePath))
      if (!response.ok) {
        throw new PipelineClientError(
          'artifact_unavailable',
          'The table artifact could not be loaded.',
        )
      }
      return toCsvTable(await response.text())
    },
  }
}

async function readJson(response: Response): Promise<unknown> {
  try {
    return await response.json()
  } catch {
    return undefined
  }
}

function errorCode(body: unknown): string {
  if (
    typeof body === 'object' &&
    body !== null &&
    'error' in body &&
    typeof (body as { error: unknown }).error === 'object' &&
    (body as { error: { code?: unknown } }).error !== null &&
    typeof (body as { error: { code?: unknown } }).error.code === 'string'
  ) {
    return (body as { error: { code: string } }).error.code
  }
  return 'request_failed'
}
