import { createHash } from 'node:crypto'
import { lstat, readFile, realpath } from 'node:fs/promises'
import { isAbsolute, relative, resolve, sep } from 'node:path'
import { azCore1Manifest } from './core1Manifest.js'

export type AzPackIntegrityErrorCode =
  | 'invalid_root'
  | 'revision_mismatch'
  | 'worktree_dirty'
  | 'worktree_unverifiable'
  | 'asset_missing'
  | 'asset_boundary_violation'
  | 'asset_hash_mismatch'
  | 'plugin_invalid'

export class AzPackIntegrityError extends Error {
  constructor(
    readonly code: AzPackIntegrityErrorCode,
    readonly asset_path?: string,
  ) {
    super(`AZ Core 1 pack integrity check failed: ${code}`)
    this.name = 'AzPackIntegrityError'
  }
}

export async function loadAzCore1Pack(root: string) {
  if (!isAbsolute(root)) throw new AzPackIntegrityError('invalid_root')
  const resolvedRoot = resolve(root)
  let rootStat
  try {
    rootStat = await lstat(resolvedRoot)
  } catch {
    throw new AzPackIntegrityError('invalid_root')
  }
  if (!rootStat.isDirectory() || rootStat.isSymbolicLink()) {
    throw new AzPackIntegrityError('invalid_root')
  }
  const physicalRoot = await realpath(resolvedRoot)
  const revision = (await safeRead(resolve(resolvedRoot, '.git/HEAD')))
    .toString('utf8').trim()
  if (revision !== azCore1Manifest.revision) {
    throw new AzPackIntegrityError('revision_mismatch')
  }

  const loaded = new Map<string, Buffer>()
  for (const asset of azCore1Manifest.assets) {
    const candidate = resolve(resolvedRoot, asset.path)
    let stat
    try {
      stat = await lstat(candidate)
    } catch {
      throw new AzPackIntegrityError('asset_missing', asset.path)
    }
    if (!stat.isFile() || stat.isSymbolicLink()) {
      throw new AzPackIntegrityError('asset_boundary_violation', asset.path)
    }
    const physical = await realpath(candidate)
    const inside = relative(physicalRoot, physical)
    if (inside === '..' || inside.startsWith(`..${sep}`) || isAbsolute(inside)) {
      throw new AzPackIntegrityError('asset_boundary_violation', asset.path)
    }
    const content = await readFile(physical)
    const digest = createHash('sha256').update(content).digest('hex')
    if (digest !== asset.sha256) {
      throw new AzPackIntegrityError('asset_hash_mismatch', asset.path)
    }
    loaded.set(asset.path, content)
  }

  let plugin: { name: string; version: string; description: string }
  try {
    const value: unknown = JSON.parse(
      loaded.get('.claude-plugin/plugin.json')!.toString('utf8'),
    )
    if (
      typeof value !== 'object' || value === null ||
      !('name' in value) || typeof value.name !== 'string' ||
      !('version' in value) || typeof value.version !== 'string' ||
      !('description' in value) || typeof value.description !== 'string'
    ) throw new Error('invalid plugin')
    plugin = {
      name: value.name,
      version: value.version,
      description: value.description,
    }
  } catch {
    throw new AzPackIntegrityError('plugin_invalid', '.claude-plugin/plugin.json')
  }

  return {
    schema_version: azCore1Manifest.schema_version,
    revision: azCore1Manifest.revision,
    plugin,
    entrypoint: azCore1Manifest.entrypoint,
    assets: azCore1Manifest.assets.map(item => ({ ...item })),
    gates: azCore1Manifest.gates.map(item => ({ ...item })),
    required_artifacts: [...azCore1Manifest.required_artifacts],
    r_packages: {
      required: [...azCore1Manifest.r_packages.required],
      optional: [...azCore1Manifest.r_packages.optional],
    },
    instructions: {
      domain: loaded.get('SKILL.md')!.toString('utf8'),
      core1: loaded.get('skills/er-understanding-data/SKILL.md')!.toString('utf8'),
      review_agent: loaded.get(
        'skills/er-understanding-data/agents/review.yaml',
      )!.toString('utf8'),
    },
  }
}

async function safeRead(path: string): Promise<Buffer> {
  try {
    return await readFile(path)
  } catch {
    throw new AzPackIntegrityError('invalid_root')
  }
}
