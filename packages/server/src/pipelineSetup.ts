import { execFile } from 'node:child_process'
import { access } from 'node:fs/promises'
import { resolve } from 'node:path'
import { promisify } from 'node:util'
import {
  AzPackIntegrityError,
  createAzPipelineExecutor,
  loadAzCore1Pack,
  runAzPipeline,
  type AzPipelineFixture,
} from '@er-agent/az-compat'
import type { PipelineRunner, PipelineStudy } from './pipelineRunService.js'

const execFileAsync = promisify(execFile)

type KnownStudy = {
  study_key: string
  label: string
  dir: string
  fixture: AzPipelineFixture
}

export const KNOWN_STUDIES: readonly KnownStudy[] = [
  {
    study_key: 'mock01',
    label: 'Mock 01 — Small-molecule oncology (ADC)',
    dir: 'mock_dataset_01_small_molecules_onco',
    fixture: 'mock01_small_molecule_oncology',
  },
  {
    study_key: 'mock02',
    label: 'Mock 02 — CAR-T / SLE (non-oncology)',
    dir: 'mock_dataset_02_cart_nononco',
    fixture: 'mock02_cart_nononco',
  },
]

/**
 * Resolve the known mock studies to absolute study roots, keeping only those
 * whose dataset directory exists on disk. The web can only launch these keys,
 * so the R process never receives a caller-controlled study path.
 */
export async function buildStudyCatalog(
  datasetsRoot: string,
): Promise<PipelineStudy[]> {
  const absoluteRoot = resolve(datasetsRoot)
  const studies: PipelineStudy[] = []
  for (const known of KNOWN_STUDIES) {
    const studyRoot = resolve(absoluteRoot, known.dir)
    if (await pathExists(studyRoot)) {
      studies.push({
        study_key: known.study_key,
        label: known.label,
        study_root: studyRoot,
        fixture: known.fixture,
      })
    }
  }
  return studies
}

/**
 * Build a runner that launches the AZ scaffold through a fresh bounded R
 * executor per run (each run's approved roots include its own run root).
 */
export function createRealPipelineRunner(config: {
  rscript_path: string
  max_output_bytes?: number
}): PipelineRunner {
  return async input => {
    const executor = createAzPipelineExecutor({
      rscript_path: config.rscript_path,
      az_root: input.az_root,
      study_root: input.study_root,
      run_root: input.run_root,
      ...(config.max_output_bytes !== undefined
        ? { max_output_bytes: config.max_output_bytes }
        : {}),
    })
    return runAzPipeline(executor, input)
  }
}

/**
 * Verify the exact checkout that the bounded R process will execute.
 *
 * Browser preflight evidence is not an execution authorization by itself. The
 * runner root must independently pass the pinned revision and asset hashes so
 * a differently configured ER_AGENT_AZ_PACK_ROOT can never make an unverified
 * ER_AGENT_AZ_ROOT appear trusted.
 */
export async function resolvePinnedAzRuntimeRoot(azRoot: string): Promise<string> {
  const resolvedRoot = resolve(azRoot)
  await loadAzCore1Pack(resolvedRoot)
  let status: string
  try {
    const result = await execFileAsync(
      'git',
      ['-C', resolvedRoot, 'status', '--porcelain=v1', '--untracked-files=all'],
      { maxBuffer: 1_048_576 },
    )
    status = result.stdout
  } catch {
    throw new AzPackIntegrityError('worktree_unverifiable')
  }
  assertCleanPinnedAzWorktree(status)
  return resolvedRoot
}

export function assertCleanPinnedAzWorktree(status: string): void {
  if (status.trim()) throw new AzPackIntegrityError('worktree_dirty')
}

async function pathExists(target: string): Promise<boolean> {
  try {
    await access(target)
    return true
  } catch {
    return false
  }
}
