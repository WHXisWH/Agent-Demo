/**
 * Runs the pinned AZ ER pipeline scaffold (`scripts/run_er_pipeline_scaffold.R`)
 * through a bounded process executor and reports the governed artifacts it wrote.
 *
 * The scaffold is the source of truth for the clinical analysis: it loads the
 * study SourceData, runs Core 1..N (bounded by `stop_after_core`), and writes
 * tables + figures under the run root. This module only launches it and reads
 * back what landed on disk — it never re-derives analysis results in TypeScript.
 */

import { isAbsolute, join, resolve } from 'node:path'
import { readdir, readFile, stat } from 'node:fs/promises'
import { parsePipelineStatus, type PipelineStatusRow } from './pipelineStatus.js'

export const AZ_PIPELINE_FIXTURES = [
  'mock01_small_molecule_oncology',
  'mock02_cart_nononco',
  'study_intake',
] as const

export type AzPipelineFixture = (typeof AZ_PIPELINE_FIXTURES)[number]

export const AZ_PIPELINE_SCAFFOLD_RELATIVE_PATH =
  'scripts/run_er_pipeline_scaffold.R'
export const AZ_BIO_ARTIFACT_BUILDER_RELATIVE_PATH =
  'validators/build_bio_artifacts.R'
export const AZ_ARTIFACT_CONTRACT_VALIDATOR_RELATIVE_PATH =
  'validators/validate_artifact_contract.R'

const MIN_CORE = 1
const MAX_CORE = 6
const OUTPUT_TAIL_BYTES = 4_096

/** Structural mirror of tool-runtime's `RProcessResult` (kept dependency-light). */
export type AzProcessResult =
  | { status: 'completed'; exit_code: 0; stdout: string; stderr: string }
  | {
      status: 'failed'
      code: string
      exit_code: number | null
      stdout: string
      stderr: string
    }
  | { status: 'cancelled'; reason: string; stdout: string; stderr: string }

export type AzPipelineExecutor = {
  execute(input: {
    cwd: string
    args: readonly string[]
    timeout_ms: number
    signal?: AbortSignal
  }): Promise<AzProcessResult>
}

export type AzPipelineArtifactKind =
  | 'figure'
  | 'table'
  | 'config'
  | 'notebook'
  | 'manifest'
  | 'status'
  | 'other'

export type AzPipelineArtifact = {
  relative_path: string
  byte_size: number
  kind: AzPipelineArtifactKind
  media_type: string
}

export type AzPipelineRunRequest = {
  az_root: string
  study_root: string
  run_root: string
  fixture: AzPipelineFixture
  stop_after_core: number
  timeout_ms: number
  signal?: AbortSignal
  /** Run the same builder-owned packaging step used by AZ stepwise workflow. */
  run_bio_artifact_builder?: boolean
  /** Run the final builder-owned artifact contract validator (normally Core 6). */
  run_artifact_contract_validator?: boolean
}

export type AzPipelineRunResult =
  | {
      status: 'completed'
      run_root: string
      stop_after_core: number
      pipeline_status: PipelineStatusRow[]
      artifacts: AzPipelineArtifact[]
      stdout_tail: string
      bio_artifact_builder_status?: 'passed' | 'not_run'
      artifact_contract_validator_status?: 'passed' | 'not_run'
    }
  | {
      status: 'failed'
      code: string
      exit_code: number | null
      stdout_tail: string
      stderr_tail: string
    }
  | {
      status: 'cancelled'
      reason: string
      stdout_tail: string
      stderr_tail: string
    }

export class AzPipelineRequestError extends Error {
  constructor(readonly code: string) {
    super(`AZ pipeline request is invalid: ${code}`)
    this.name = 'AzPipelineRequestError'
  }
}

export function buildScaffoldArguments(request: AzPipelineRunRequest): string[] {
  return [
    join(request.az_root, AZ_PIPELINE_SCAFFOLD_RELATIVE_PATH),
    `--study-root=${request.study_root}`,
    `--run-root=${request.run_root}`,
    `--fixture=${request.fixture}`,
    `--stop-after-core=${request.stop_after_core}`,
  ]
}

export async function runAzPipeline(
  executor: AzPipelineExecutor,
  request: AzPipelineRunRequest,
): Promise<AzPipelineRunResult> {
  validateRequest(request)
  const result = await executor.execute({
    cwd: request.az_root,
    args: buildScaffoldArguments(request),
    timeout_ms: request.timeout_ms,
    ...(request.signal ? { signal: request.signal } : {}),
  })

  if (result.status === 'cancelled') {
    return {
      status: 'cancelled',
      reason: result.reason,
      stdout_tail: tail(result.stdout),
      stderr_tail: tail(result.stderr),
    }
  }
  if (result.status === 'failed') {
    return {
      status: 'failed',
      code: result.code,
      exit_code: result.exit_code,
      stdout_tail: tail(result.stdout),
      stderr_tail: tail(result.stderr),
    }
  }

  let builderStatus: 'passed' | 'not_run' = 'not_run'
  let validatorStatus: 'passed' | 'not_run' = 'not_run'
  if (request.run_bio_artifact_builder) {
    const builder = await executor.execute({
      cwd: request.az_root,
      args: [
        join(request.az_root, AZ_BIO_ARTIFACT_BUILDER_RELATIVE_PATH),
        '--skilllib=er',
        `--run-root=${request.run_root}`,
      ],
      timeout_ms: request.timeout_ms,
      ...(request.signal ? { signal: request.signal } : {}),
    })
    const builderFailure = auxiliaryFailure(builder, 'bio_artifact_builder_failed')
    if (builderFailure) return builderFailure
    builderStatus = 'passed'
  }
  if (request.run_artifact_contract_validator) {
    const validator = await executor.execute({
      cwd: request.az_root,
      args: [
        join(request.az_root, AZ_ARTIFACT_CONTRACT_VALIDATOR_RELATIVE_PATH),
        `--run-root=${request.run_root}`,
      ],
      timeout_ms: request.timeout_ms,
      ...(request.signal ? { signal: request.signal } : {}),
    })
    const validatorFailure = auxiliaryFailure(validator, 'artifact_contract_validator_failed')
    if (validatorFailure) return validatorFailure
    validatorStatus = 'passed'
  }

  const pipelineStatus = await readPipelineStatus(request.run_root)
  const artifacts = await collectArtifacts(request.run_root)
  return {
    status: 'completed',
    run_root: resolve(request.run_root),
    stop_after_core: request.stop_after_core,
    pipeline_status: pipelineStatus,
    artifacts,
    stdout_tail: tail(result.stdout),
    bio_artifact_builder_status: builderStatus,
    artifact_contract_validator_status: validatorStatus,
  }
}

function auxiliaryFailure(
  result: AzProcessResult,
  code: string,
): Extract<AzPipelineRunResult, { status: 'failed' }> | Extract<AzPipelineRunResult, { status: 'cancelled' }> | undefined {
  if (result.status === 'completed') return undefined
  if (result.status === 'cancelled') {
    return {
      status: 'cancelled',
      reason: result.reason,
      stdout_tail: tail(result.stdout),
      stderr_tail: tail(result.stderr),
    }
  }
  return {
    status: 'failed',
    code,
    exit_code: result.exit_code,
    stdout_tail: tail(result.stdout),
    stderr_tail: tail(result.stderr),
  }
}

function validateRequest(request: AzPipelineRunRequest): void {
  for (const [key, value] of [
    ['az_root', request.az_root],
    ['study_root', request.study_root],
    ['run_root', request.run_root],
  ] as const) {
    if (typeof value !== 'string' || !isAbsolute(value)) {
      throw new AzPipelineRequestError(`${key}_must_be_absolute`)
    }
  }
  if (!AZ_PIPELINE_FIXTURES.includes(request.fixture)) {
    throw new AzPipelineRequestError('unknown_fixture')
  }
  if (
    !Number.isInteger(request.stop_after_core) ||
    request.stop_after_core < MIN_CORE ||
    request.stop_after_core > MAX_CORE
  ) {
    throw new AzPipelineRequestError('stop_after_core_out_of_range')
  }
  if (
    !Number.isSafeInteger(request.timeout_ms) ||
    request.timeout_ms < 1 ||
    request.timeout_ms > 3_600_000
  ) {
    throw new AzPipelineRequestError('timeout_out_of_range')
  }
}

async function readPipelineStatus(
  runRoot: string,
): Promise<PipelineStatusRow[]> {
  try {
    const content = await readFile(join(runRoot, 'pipeline_status.csv'), 'utf8')
    return parsePipelineStatus(content)
  } catch {
    return []
  }
}

async function collectArtifacts(
  runRoot: string,
): Promise<AzPipelineArtifact[]> {
  const absoluteRoot = resolve(runRoot)
  const files: AzPipelineArtifact[] = []
  await walk(absoluteRoot, absoluteRoot, files)
  files.sort((a, b) => a.relative_path.localeCompare(b.relative_path))
  return files
}

async function walk(
  current: string,
  root: string,
  sink: AzPipelineArtifact[],
): Promise<void> {
  let entries
  try {
    entries = await readdir(current, { withFileTypes: true })
  } catch {
    return
  }
  for (const entry of entries) {
    const entryPath = join(current, entry.name)
    if (entry.isDirectory()) {
      await walk(entryPath, root, sink)
      continue
    }
    if (!entry.isFile()) continue
    let size = 0
    try {
      size = (await stat(entryPath)).size
    } catch {
      continue
    }
    const relativePath = toPosix(entryPath.slice(root.length + 1))
    sink.push({
      relative_path: relativePath,
      byte_size: size,
      kind: classifyKind(relativePath),
      media_type: mediaTypeFor(relativePath),
    })
  }
}

function classifyKind(relativePath: string): AzPipelineArtifactKind {
  const lower = relativePath.toLowerCase()
  if (lower.endsWith('pipeline_status.csv')) return 'status'
  if (lower.endsWith('.png') || lower.endsWith('.pdf')) return 'figure'
  if (lower.endsWith('.csv')) return 'table'
  if (lower.endsWith('.yaml') || lower.endsWith('.yml')) return 'config'
  if (lower.endsWith('.rmd')) return 'notebook'
  if (lower.endsWith('.json')) return 'manifest'
  return 'other'
}

function mediaTypeFor(relativePath: string): string {
  const lower = relativePath.toLowerCase()
  if (lower.endsWith('.png')) return 'image/png'
  if (lower.endsWith('.pdf')) return 'application/pdf'
  if (lower.endsWith('.csv')) return 'text/csv'
  if (lower.endsWith('.yaml') || lower.endsWith('.yml')) return 'text/yaml'
  if (lower.endsWith('.rmd')) return 'text/markdown'
  if (lower.endsWith('.json')) return 'application/json'
  return 'application/octet-stream'
}

function toPosix(path: string): string {
  return path.split(/[\\/]+/).join('/')
}

function tail(text: string): string {
  if (text.length <= OUTPUT_TAIL_BYTES) return text
  return text.slice(text.length - OUTPUT_TAIL_BYTES)
}
