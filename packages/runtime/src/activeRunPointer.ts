import { randomUUID } from 'node:crypto'
import { constants } from 'node:fs'
import {
  lstat,
  open,
  readdir,
  rename,
  rm,
} from 'node:fs/promises'
import { join } from 'node:path'
import { runIdSchema } from '@er-agent/protocol'
import { WorkspaceIdentityError, WorkspacePathError } from './errors.js'

const activeRunFilename = 'active_run'
const activeRunMaximumBytes = 133
const activeRunTemporaryPrefix = '.active_run.'
const activeRunTemporarySuffix = '.tmp'
const uuidPattern =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/

type ActiveRunPointerInspection =
  | { kind: 'missing' }
  | { kind: 'invalid' }
  | { kind: 'valid'; run_id: string }

export type ActiveRunPointerReplacementOptions = {
  publish?: (temporaryPath: string, finalPath: string) => Promise<void>
}

export async function readActiveRunPointer(
  metadataDirectory: string,
): Promise<string | null> {
  const inspection = await inspectActiveRunPointer(metadataDirectory)
  if (inspection.kind === 'missing') return null
  if (inspection.kind === 'invalid') {
    throw new WorkspaceIdentityError(
      'Native active-run pointer is invalid or unsupported',
    )
  }
  return inspection.run_id
}

export async function replaceActiveRunPointer(
  metadataDirectory: string,
  runId: string,
  options: ActiveRunPointerReplacementOptions = {},
): Promise<void> {
  const parsedRunId = parsePointerRunId(runId)
  const finalPath = join(metadataDirectory, activeRunFilename)
  const temporaryPath = join(
    metadataDirectory,
    `${activeRunTemporaryPrefix}${randomUUID()}${activeRunTemporarySuffix}`,
  )

  try {
    await scavengeActiveRunTemporaries(metadataDirectory)
    const current = await inspectActiveRunPointer(metadataDirectory)
    if (current.kind === 'valid' && current.run_id === parsedRunId) return

    const handle = await open(temporaryPath, 'wx', 0o600)
    try {
      await handle.writeFile(`${parsedRunId}\n`, 'utf8')
      await handle.sync()
    } finally {
      await handle.close()
    }

    await (options.publish ?? rename)(temporaryPath, finalPath)
  } catch (error) {
    if (
      error instanceof WorkspaceIdentityError ||
      error instanceof WorkspacePathError
    ) {
      throw error
    }
    throw new WorkspacePathError('Cannot replace native active-run pointer', {
      cause: error,
    })
  } finally {
    await rm(temporaryPath, { force: true }).catch(() => undefined)
  }
}

async function inspectActiveRunPointer(
  metadataDirectory: string,
): Promise<ActiveRunPointerInspection> {
  const path = join(metadataDirectory, activeRunFilename)
  const stats = await lstatIfExists(path)
  if (!stats) return { kind: 'missing' }
  if (stats.isSymbolicLink() || !stats.isFile()) {
    throw new WorkspacePathError(
      'Native active-run pointer is not a physical file',
    )
  }
  if (stats.size > activeRunMaximumBytes) return { kind: 'invalid' }

  let handle
  try {
    handle = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW)
  } catch (error) {
    if (isNodeError(error, 'ENOENT')) return { kind: 'missing' }
    throw new WorkspacePathError('Native active-run pointer is not accessible', {
      cause: error,
    })
  }

  try {
    const openedStats = await handle.stat()
    if (!openedStats.isFile()) {
      throw new WorkspacePathError(
        'Native active-run pointer is not a physical file',
      )
    }
    if (openedStats.size > activeRunMaximumBytes) return { kind: 'invalid' }
    const bytes = Buffer.alloc(activeRunMaximumBytes + 1)
    let totalBytesRead = 0
    while (totalBytesRead < bytes.length) {
      const { bytesRead } = await handle.read(
        bytes,
        totalBytesRead,
        bytes.length - totalBytesRead,
        totalBytesRead,
      )
      if (bytesRead === 0) break
      totalBytesRead += bytesRead
    }
    if (totalBytesRead > activeRunMaximumBytes) return { kind: 'invalid' }
    return parsePointerBytes(
      bytes.subarray(0, totalBytesRead).toString('utf8'),
    )
  } catch (error) {
    if (
      error instanceof WorkspaceIdentityError ||
      error instanceof WorkspacePathError
    ) {
      throw error
    }
    throw new WorkspacePathError('Native active-run pointer cannot be read', {
      cause: error,
    })
  } finally {
    try {
      await handle.close()
    } catch (error) {
      throw new WorkspacePathError(
        'Native active-run pointer file cannot be closed',
        { cause: error },
      )
    }
  }
}

function parsePointerBytes(value: string): ActiveRunPointerInspection {
  if (!value.endsWith('\n')) return { kind: 'invalid' }
  const candidate = value.slice(0, -1)
  const parsed = runIdSchema.safeParse(candidate)
  if (!parsed.success || value !== `${parsed.data}\n`) {
    return { kind: 'invalid' }
  }
  return { kind: 'valid', run_id: parsed.data }
}

function parsePointerRunId(runId: string): string {
  const parsed = runIdSchema.safeParse(runId)
  if (!parsed.success) {
    throw new WorkspaceIdentityError('Native run identifier is invalid', {
      cause: parsed.error,
    })
  }
  return parsed.data
}

async function scavengeActiveRunTemporaries(
  metadataDirectory: string,
): Promise<void> {
  let entries
  try {
    entries = await readdir(metadataDirectory, { withFileTypes: true })
  } catch (error) {
    throw new WorkspacePathError(
      'Native workspace metadata cannot be inspected for pointer recovery',
      { cause: error },
    )
  }

  for (const entry of entries) {
    if (
      !entry.name.startsWith(activeRunTemporaryPrefix) ||
      !entry.name.endsWith(activeRunTemporarySuffix)
    ) {
      continue
    }
    const identifier = entry.name.slice(
      activeRunTemporaryPrefix.length,
      -activeRunTemporarySuffix.length,
    )
    if (!uuidPattern.test(identifier)) continue
    if (entry.isSymbolicLink() || !entry.isFile()) {
      throw new WorkspacePathError(
        'Abandoned active-run temporary path is not a physical file',
      )
    }
    try {
      await rm(join(metadataDirectory, entry.name))
    } catch (error) {
      if (!isNodeError(error, 'ENOENT')) {
        throw new WorkspacePathError(
          'Abandoned active-run temporary file cannot be removed',
          { cause: error },
        )
      }
    }
  }
}

async function lstatIfExists(path: string) {
  try {
    return await lstat(path)
  } catch (error) {
    if (isNodeError(error, 'ENOENT')) return null
    throw new WorkspacePathError('Native active-run pointer cannot be inspected', {
      cause: error,
    })
  }
}

function isNodeError(error: unknown, code: string): error is NodeJS.ErrnoException {
  return (
    error instanceof Error &&
    'code' in error &&
    (error as NodeJS.ErrnoException).code === code
  )
}
