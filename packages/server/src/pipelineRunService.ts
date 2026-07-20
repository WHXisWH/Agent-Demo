import { mkdir, readFile, readdir, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import type {
  AzPipelineArtifact,
  AzPipelineFixture,
  AzPipelineRunResult,
  PipelineStatusRow,
} from '@er-agent/az-compat'
import { resolveWithinRoot } from './artifactPath.js'

const RUN_SUMMARY_FILENAME = 'pipeline_run.json'
const MIN_CORE = 1
const MAX_CORE = 6

export type PipelineStudy = {
  study_key: string
  label: string
  study_root: string
  fixture: AzPipelineFixture
}

export type PipelineRunner = (input: {
  az_root: string
  study_root: string
  run_root: string
  fixture: AzPipelineFixture
  stop_after_core: number
  timeout_ms: number
  signal?: AbortSignal
  run_bio_artifact_builder?: boolean
  run_artifact_contract_validator?: boolean
}) => Promise<AzPipelineRunResult>

export type PipelineRunStatus =
  | 'running'
  | 'completed'
  | 'failed'
  | 'cancelled'

export type PipelineRunRecord = {
  run_id: string
  study_key: string
  fixture: AzPipelineFixture
  stop_after_core: number
  status: PipelineRunStatus
  created_at: string
  updated_at: string
  pipeline_status: PipelineStatusRow[]
  artifacts: AzPipelineArtifact[]
  error?: { code: string; detail: string }
}

export type PipelineRunServiceOptions = {
  runs_root: string
  az_root: string
  studies: readonly PipelineStudy[]
  runner: PipelineRunner
  timeout_ms?: number
  now?: () => string
  create_run_id?: () => string
}

export class PipelineRunRequestError extends Error {
  constructor(readonly code: 'unknown_study' | 'stop_after_core_out_of_range') {
    super(`Pipeline run request rejected: ${code}`)
    this.name = 'PipelineRunRequestError'
  }
}

export class PipelineRunNotFoundError extends Error {
  constructor(readonly run_id: string) {
    super(`Pipeline run not found: ${run_id}`)
    this.name = 'PipelineRunNotFoundError'
  }
}

const DEFAULT_TIMEOUT_MS = 900_000

export class PipelineRunService {
  private readonly runsRoot: string
  private readonly azRoot: string
  private readonly studies: Map<string, PipelineStudy>
  private readonly runner: PipelineRunner
  private readonly timeoutMs: number
  private readonly now: () => string
  private readonly createRunId: () => string
  private readonly records = new Map<string, PipelineRunRecord>()
  private readonly inflight = new Map<string, Promise<void>>()
  private sequence = 0

  constructor(options: PipelineRunServiceOptions) {
    this.runsRoot = options.runs_root
    this.azRoot = options.az_root
    this.studies = new Map(options.studies.map(study => [study.study_key, study]))
    this.runner = options.runner
    this.timeoutMs = options.timeout_ms ?? DEFAULT_TIMEOUT_MS
    this.now = options.now ?? (() => new Date().toISOString())
    this.createRunId =
      options.create_run_id ??
      (() => {
        this.sequence += 1
        return `pln_${Date.now().toString(36)}_${this.sequence}`
      })
  }

  listStudies(): PipelineStudy[] {
    return [...this.studies.values()]
  }

  async launch(request: {
    study_key: string
    stop_after_core: number
  }): Promise<PipelineRunRecord> {
    const study = this.studies.get(request.study_key)
    if (!study) throw new PipelineRunRequestError('unknown_study')
    if (
      !Number.isInteger(request.stop_after_core) ||
      request.stop_after_core < MIN_CORE ||
      request.stop_after_core > MAX_CORE
    ) {
      throw new PipelineRunRequestError('stop_after_core_out_of_range')
    }

    const runId = this.createRunId()
    const runRoot = join(this.runsRoot, runId)
    await mkdir(runRoot, { recursive: true })
    const timestamp = this.now()
    const record: PipelineRunRecord = {
      run_id: runId,
      study_key: study.study_key,
      fixture: study.fixture,
      stop_after_core: request.stop_after_core,
      status: 'running',
      created_at: timestamp,
      updated_at: timestamp,
      pipeline_status: [],
      artifacts: [],
    }
    this.records.set(runId, record)
    await this.persist(runRoot, record)

    this.inflight.set(
      runId,
      this.execute(study, request.stop_after_core, runId, runRoot),
    )
    return { ...record }
  }

  private async execute(
    study: PipelineStudy,
    stopAfterCore: number,
    runId: string,
    runRoot: string,
  ): Promise<void> {
    let next: PipelineRunRecord
    try {
      const result = await this.runner({
        az_root: this.azRoot,
        study_root: study.study_root,
        run_root: runRoot,
        fixture: study.fixture,
        stop_after_core: stopAfterCore,
        timeout_ms: this.timeoutMs,
      })
      next = this.applyResult(runId, result)
    } catch (error) {
      next = {
        ...this.require(runId),
        status: 'failed',
        updated_at: this.now(),
        error: {
          code: 'runner_threw',
          detail: error instanceof Error ? error.message : String(error),
        },
      }
    }
    this.records.set(runId, next)
    await this.persist(runRoot, next)
    this.inflight.delete(runId)
  }

  private applyResult(
    runId: string,
    result: AzPipelineRunResult,
  ): PipelineRunRecord {
    const base = this.require(runId)
    const updatedAt = this.now()
    if (result.status === 'completed') {
      return {
        ...base,
        status: 'completed',
        updated_at: updatedAt,
        pipeline_status: result.pipeline_status,
        artifacts: result.artifacts,
      }
    }
    if (result.status === 'cancelled') {
      return {
        ...base,
        status: 'cancelled',
        updated_at: updatedAt,
        error: { code: 'cancelled', detail: result.reason },
      }
    }
    return {
      ...base,
      status: 'failed',
      updated_at: updatedAt,
      error: {
        code: result.code,
        detail: result.stderr_tail.slice(-1_024),
      },
    }
  }

  /** Resolve once the run's background execution has settled (test hook). */
  async whenSettled(runId: string): Promise<void> {
    await this.inflight.get(runId)
  }

  get(runId: string): PipelineRunRecord {
    return { ...this.require(runId) }
  }

  list(): PipelineRunRecord[] {
    return [...this.records.values()]
      .map(record => ({ ...record }))
      .sort((a, b) => b.created_at.localeCompare(a.created_at))
  }

  async readArtifact(
    runId: string,
    relativePath: string,
  ): Promise<{ bytes: Buffer; media_type: string } | undefined> {
    const record = this.require(runId)
    const artifact = record.artifacts.find(
      item => item.relative_path === relativePath,
    )
    if (!artifact) return undefined
    const absolute = resolveWithinRoot(join(this.runsRoot, runId), relativePath)
    const bytes = await readFile(absolute)
    return { bytes, media_type: artifact.media_type }
  }

  private require(runId: string): PipelineRunRecord {
    const record = this.records.get(runId)
    if (!record) throw new PipelineRunNotFoundError(runId)
    return record
  }

  private async persist(
    runRoot: string,
    record: PipelineRunRecord,
  ): Promise<void> {
    await writeFile(
      join(runRoot, RUN_SUMMARY_FILENAME),
      `${JSON.stringify(record, null, 2)}\n`,
      'utf8',
    )
  }

  /** Rehydrate in-memory records from persisted summaries (used at startup). */
  async rehydrate(): Promise<void> {
    let entries
    try {
      entries = await readdir(this.runsRoot, { withFileTypes: true })
    } catch {
      return
    }
    for (const entry of entries) {
      if (!entry.isDirectory()) continue
      try {
        const raw = await readFile(
          join(this.runsRoot, entry.name, RUN_SUMMARY_FILENAME),
          'utf8',
        )
        const record = JSON.parse(raw) as PipelineRunRecord
        if (record.status === 'running') {
          record.status = 'failed'
          record.error = {
            code: 'interrupted',
            detail: 'Run did not finish before the server restarted.',
          }
        }
        this.records.set(record.run_id, record)
      } catch {
        // Skip unreadable/partial run directories.
      }
    }
  }
}
