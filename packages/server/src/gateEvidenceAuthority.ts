import { randomUUID } from 'node:crypto'
import {
  lstat,
  mkdir,
  readFile,
  rename,
  rm,
  writeFile,
} from 'node:fs/promises'
import { dirname, join, resolve } from 'node:path'
import { workflowIdSchema } from '@er-agent/protocol'
import { resolveWithinRoot } from './artifactPath.js'

const evidencePaths = [
  'decisions/decision_log.csv',
  'decisions/review_gates.csv',
  'decisions/er_workflow_spec.patch.yaml',
] as const

export class GateEvidenceAuthorityError extends Error {
  constructor(
    readonly code:
    | 'invalid_boundary'
    | 'evidence_missing'
    | 'snapshot_incomplete'
    | 'snapshot_conflict'
    | 'restore_failed',
  ) {
    super(`Gate evidence authority failed closed: ${code}`)
    this.name = 'GateEvidenceAuthorityError'
  }
}

/**
 * Persist the three AZ Gate-decision files outside the mutable pipeline root.
 * The bounded Core 2 scaffold may rebuild review packaging, but it must never
 * erase the reviewed authority evidence that authorized the transition.
 */
export async function safeguardGateDecisionEvidence(
  nativeRunRoot: string,
  workflowId: string,
): Promise<void> {
  const paths = authorityPaths(nativeRunRoot, workflowId)
  const existing = await readSnapshot(paths.snapshot_root)
  if (existing) {
    await restoreBytes(paths.pipeline_root, existing)
    return
  }

  const source = await readEvidenceSet(paths.pipeline_root, 'evidence_missing')
  const temporaryRoot = `${paths.snapshot_root}.${randomUUID()}.tmp`
  await mkdir(temporaryRoot, { recursive: false, mode: 0o700 })
  try {
    for (const [relativePath, bytes] of source) {
      const target = resolveWithinRoot(temporaryRoot, relativePath)
      await mkdir(dirname(target), { recursive: true, mode: 0o700 })
      await writeFile(target, bytes, { flag: 'wx', mode: 0o400 })
    }
    try {
      await rename(temporaryRoot, paths.snapshot_root)
    } catch (error) {
      if (!await readSnapshot(paths.snapshot_root)) throw error
    }
  } finally {
    await rm(temporaryRoot, { recursive: true, force: true })
  }
  const snapshot = await readSnapshot(paths.snapshot_root)
  if (!snapshot || !sameEvidence(source, snapshot)) {
    throw new GateEvidenceAuthorityError('snapshot_conflict')
  }
}

/** Restore an existing authority snapshot. Returns false before Core 2. */
export async function restoreGateDecisionEvidence(
  nativeRunRoot: string,
  workflowId: string,
): Promise<boolean> {
  const paths = authorityPaths(nativeRunRoot, workflowId)
  const snapshot = await readSnapshot(paths.snapshot_root)
  if (!snapshot) return false
  await restoreBytes(paths.pipeline_root, snapshot)
  return true
}

function authorityPaths(nativeRunRoot: string, workflowId: string) {
  if (!workflowIdSchema.safeParse(workflowId).success) {
    throw new GateEvidenceAuthorityError('invalid_boundary')
  }
  const absoluteRunRoot = resolve(nativeRunRoot)
  const workflowRoot = resolveWithinRoot(
    absoluteRunRoot,
    join('workflow', workflowId),
  )
  return {
    pipeline_root: resolveWithinRoot(workflowRoot, 'pipeline'),
    snapshot_root: resolveWithinRoot(workflowRoot, 'gate-authority'),
  }
}

async function readSnapshot(
  snapshotRoot: string,
): Promise<Map<string, Buffer> | null> {
  let rootStat
  try {
    rootStat = await lstat(snapshotRoot)
  } catch (error) {
    if (isMissing(error)) return null
    throw error
  }
  if (!rootStat.isDirectory() || rootStat.isSymbolicLink()) {
    throw new GateEvidenceAuthorityError('snapshot_conflict')
  }
  return readEvidenceSet(snapshotRoot, 'snapshot_incomplete')
}

async function readEvidenceSet(
  root: string,
  missingCode: 'evidence_missing' | 'snapshot_incomplete',
): Promise<Map<string, Buffer>> {
  const result = new Map<string, Buffer>()
  for (const relativePath of evidencePaths) {
    const path = resolveWithinRoot(root, relativePath)
    try {
      const fileStat = await lstat(path)
      if (!fileStat.isFile() || fileStat.isSymbolicLink()) {
        throw new GateEvidenceAuthorityError(missingCode)
      }
      result.set(relativePath, await readFile(path))
    } catch (error) {
      if (error instanceof GateEvidenceAuthorityError) throw error
      if (isMissing(error)) throw new GateEvidenceAuthorityError(missingCode)
      throw error
    }
  }
  return result
}

async function restoreBytes(
  pipelineRoot: string,
  snapshot: ReadonlyMap<string, Buffer>,
): Promise<void> {
  for (const relativePath of evidencePaths) {
    const bytes = snapshot.get(relativePath)
    if (!bytes) throw new GateEvidenceAuthorityError('snapshot_incomplete')
    const target = resolveWithinRoot(pipelineRoot, relativePath)
    await mkdir(dirname(target), { recursive: true, mode: 0o700 })
    const temporary = `${target}.${randomUUID()}.tmp`
    try {
      await writeFile(temporary, bytes, { flag: 'wx', mode: 0o600 })
      await rename(temporary, target)
    } finally {
      await rm(temporary, { force: true })
    }
  }
  const restored = await readEvidenceSet(pipelineRoot, 'evidence_missing')
  if (!sameEvidence(snapshot, restored)) {
    throw new GateEvidenceAuthorityError('restore_failed')
  }
}

function sameEvidence(
  left: ReadonlyMap<string, Buffer>,
  right: ReadonlyMap<string, Buffer>,
): boolean {
  return evidencePaths.every(relativePath =>
    left.get(relativePath)?.equals(right.get(relativePath) ?? Buffer.alloc(0)))
}

function isMissing(error: unknown): boolean {
  return typeof error === 'object' && error !== null &&
    'code' in error && error.code === 'ENOENT'
}
