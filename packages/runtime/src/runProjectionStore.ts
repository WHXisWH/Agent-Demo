import { randomUUID } from 'node:crypto'
import type { Dirent, Stats } from 'node:fs'
import { isDeepStrictEqual } from 'node:util'
import {
  lstat,
  mkdir,
  open,
  readdir,
  readFile,
  realpath,
  rename,
  rm,
} from 'node:fs/promises'
import { isAbsolute, join, resolve } from 'node:path'
import {
  eventIdSchema,
  nativeProjectManifestSchema,
  nativeRunManifestSchema,
  runIdSchema,
  type NativeRunManifest,
} from '@er-agent/protocol'
import { z } from 'zod'
import {
  ProjectionCorruptionError,
  ProjectionSourceError,
} from './errors.js'
import { FileEventStore } from './fileEventStore.js'
import { reduceRuntimeEvent } from './reducer.js'
import { createInitialRuntimeState } from './state.js'

const projectionTails = new Map<string, Promise<void>>()

const sourceCursorSchema = z
  .object({
    last_stream_position: z.number().int().positive(),
    last_event_id: eventIdSchema,
  })
  .strict()

const projectionCountsSchema = z
  .object({
    tasks: z.number().int().nonnegative(),
    pending_gates: z.number().int().nonnegative(),
    artifacts: z.number().int().nonnegative(),
  })
  .strict()

export const nativeRunIndexSchema = z
  .object({
    schema_version: z.literal(1),
    projector_version: z.literal(1),
    kind: z.literal('native_run_index'),
    project_id: nativeProjectManifestSchema.shape.project_id,
    run_id: runIdSchema,
    conversation_id: nativeRunManifestSchema.shape.conversation_id,
    mode: z.enum(['formal', 'evaluation']),
    projection_state: z.enum(['initializing', 'ready']),
    runtime_status: z
      .enum(['active', 'completed', 'failed', 'cancelled'])
      .nullable(),
    source_cursor: sourceCursorSchema.nullable(),
    counts: projectionCountsSchema,
  })
  .strict()
  .superRefine((index, context) => {
    const isInitializing = index.projection_state === 'initializing'
    if (isInitializing !== (index.runtime_status === null)) {
      context.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['runtime_status'],
        message: 'Runtime status must agree with projection state',
      })
    }
    if (isInitializing !== (index.source_cursor === null)) {
      context.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['source_cursor'],
        message: 'Source cursor must agree with projection state',
      })
    }
  })

export const projectRunIndexSchema = z
  .object({
    schema_version: z.literal(1),
    projector_version: z.literal(1),
    kind: z.literal('project_run_index'),
    project_id: nativeProjectManifestSchema.shape.project_id,
    runs: z.array(nativeRunIndexSchema),
  })
  .strict()
  .superRefine((index, context) => {
    for (let position = 0; position < index.runs.length; position += 1) {
      const run = index.runs[position]
      if (!run) continue
      if (run.project_id !== index.project_id) {
        context.addIssue({
          code: z.ZodIssueCode.custom,
          path: ['runs', position, 'project_id'],
          message: 'Run index belongs to another project',
        })
      }
      const previous = index.runs[position - 1]
      if (previous && previous.run_id >= run.run_id) {
        context.addIssue({
          code: z.ZodIssueCode.custom,
          path: ['runs', position, 'run_id'],
          message: 'Run indexes must be uniquely sorted by run identifier',
        })
      }
    }
  })

export type NativeRunIndex = z.infer<typeof nativeRunIndexSchema>
export type ProjectRunIndex = z.infer<typeof projectRunIndexSchema>

export type FileRunProjectionStoreOptions = {
  project_root: string
}

export class FileRunProjectionStore {
  private readonly projectRoot: string
  private readonly workspaceRoot: string
  private readonly runsRoot: string
  private readonly indexesRoot: string
  private readonly runIndexesRoot: string

  constructor(options: FileRunProjectionStoreOptions) {
    if (!isAbsolute(options.project_root)) {
      throw new ProjectionSourceError('Projection project root must be absolute')
    }
    this.projectRoot = resolve(options.project_root)
    this.workspaceRoot = join(this.projectRoot, '.keiji')
    this.runsRoot = join(this.workspaceRoot, 'runs')
    this.indexesRoot = join(this.workspaceRoot, 'indexes')
    this.runIndexesRoot = join(this.indexesRoot, 'runs')
  }

  rebuild(): Promise<ProjectRunIndex> {
    return serializeProjection(portablePathKey(this.projectRoot), () =>
      this.rebuildExclusive(),
    )
  }

  async readRunIndex(runId: string): Promise<NativeRunIndex | null> {
    const parsedRunId = runIdSchema.safeParse(runId)
    if (!parsedRunId.success) {
      throw new ProjectionCorruptionError('Invalid run index identifier')
    }
    await this.assertReadableIndexBoundary(true)
    const runIndex = await readProjectionFile(
      join(this.runIndexesRoot, `${parsedRunId.data}.json`),
      nativeRunIndexSchema,
      'run index',
    )
    if (!runIndex) return null

    const project = await readAuthoritativeJson(
      join(this.workspaceRoot, 'project.json'),
      nativeProjectManifestSchema,
      'project manifest',
    )
    const projectIndex = await readProjectionFile(
      join(this.indexesRoot, 'project.json'),
      projectRunIndexSchema,
      'project index',
    )
    let runManifest: NativeRunManifest
    const runRoot = join(this.runsRoot, parsedRunId.data)
    try {
      await requirePhysicalDirectory(this.runsRoot, 'native runs boundary')
      await requirePhysicalDirectory(runRoot, `native run ${parsedRunId.data}`)
      runManifest = await readAuthoritativeJson(
        join(runRoot, 'run.json'),
        nativeRunManifestSchema,
        `run manifest ${parsedRunId.data}`,
      )
    } catch (error) {
      throw new ProjectionCorruptionError(
        'Run index has no current native source manifest',
        { cause: error },
      )
    }
    await assertRunProjectionCursor(runRoot, runManifest, runIndex)
    const catalogEntry = projectIndex?.runs.find(
      entry => entry.run_id === parsedRunId.data,
    )
    if (
      runIndex.project_id !== project.project_id ||
      runIndex.run_id !== parsedRunId.data ||
      runManifest.project_id !== project.project_id ||
      runManifest.run_id !== parsedRunId.data ||
      runIndex.conversation_id !== runManifest.conversation_id ||
      runIndex.mode !== runManifest.mode ||
      !catalogEntry ||
      !isDeepStrictEqual(catalogEntry, runIndex)
    ) {
      throw new ProjectionCorruptionError(
        'Run index is not bound to its current manifest and project catalog',
      )
    }
    return runIndex
  }

  async readProjectIndex(): Promise<ProjectRunIndex | null> {
    await this.assertReadableIndexBoundary(false)
    const projectIndex = await readProjectionFile(
      join(this.indexesRoot, 'project.json'),
      projectRunIndexSchema,
      'project index',
    )
    if (!projectIndex) return null
    const project = await readAuthoritativeJson(
      join(this.workspaceRoot, 'project.json'),
      nativeProjectManifestSchema,
      'project manifest',
    )
    if (projectIndex.project_id !== project.project_id) {
      throw new ProjectionCorruptionError(
        'Project index is not bound to its current native project',
      )
    }
    return projectIndex
  }

  private async rebuildExclusive(): Promise<ProjectRunIndex> {
    await assertPhysicalProjectRoot(this.projectRoot)
    await requirePhysicalDirectory(this.workspaceRoot, 'native workspace')
    const project = await readAuthoritativeJson(
      join(this.workspaceRoot, 'project.json'),
      nativeProjectManifestSchema,
      'project manifest',
    )
    const runEntries = await readNativeRunEntries(this.runsRoot)
    const runIndexes: NativeRunIndex[] = []

    for (const entry of runEntries) {
      runIndexes.push(await this.projectRun(project.project_id, entry))
    }
    runIndexes.sort((left, right) =>
      comparePortableIdentifiers(left.run_id, right.run_id),
    )

    const projectIndex = projectRunIndexSchema.parse({
      schema_version: 1,
      projector_version: 1,
      kind: 'project_run_index',
      project_id: project.project_id,
      runs: runIndexes,
    })

    await ensurePhysicalDirectoryTree(this.workspaceRoot, ['indexes', 'runs'])
    for (const runIndex of runIndexes) {
      await replaceProjectionJson(
        this.runIndexesRoot,
        `${runIndex.run_id}.json`,
        runIndex,
      )
    }
    await replaceProjectionJson(this.indexesRoot, 'project.json', projectIndex)
    return structuredClone(projectIndex)
  }

  private async projectRun(
    projectId: string,
    entry: Dirent,
  ): Promise<NativeRunIndex> {
    const runRoot = join(this.runsRoot, entry.name)
    if (entry.isSymbolicLink() || !entry.isDirectory()) {
      throw new ProjectionSourceError(
        `Native run boundary is not a physical directory: ${entry.name}`,
      )
    }
    await requirePhysicalDirectory(runRoot, `native run ${entry.name}`)
    const manifest = await readAuthoritativeJson(
      join(runRoot, 'run.json'),
      nativeRunManifestSchema,
      `run manifest ${entry.name}`,
    )
    if (manifest.project_id !== projectId || manifest.run_id !== entry.name) {
      throw new ProjectionSourceError(
        `Native run identity disagrees with its workspace: ${entry.name}`,
      )
    }

    const eventsRoot = join(runRoot, 'events')
    const eventsStats = await lstatIfExists(eventsRoot)
    if (!eventsStats) return initializingIndex(manifest)
    if (eventsStats.isSymbolicLink() || !eventsStats.isDirectory()) {
      throw new ProjectionSourceError(
        `Event stream boundary is not a physical directory: ${entry.name}`,
      )
    }

    try {
      const events = await new FileEventStore(runRoot).read()
      if (events.length === 0) return initializingIndex(manifest)
      const first = events[0]
      if (
        !first ||
        first.event_type !== 'run.created' ||
        first.project_id !== manifest.project_id ||
        first.run_id !== manifest.run_id ||
        first.conversation_id !== manifest.conversation_id ||
        first.payload.mode !== manifest.mode
      ) {
        throw new ProjectionSourceError(
          `Event stream does not match native run identity: ${entry.name}`,
        )
      }
      for (const event of events) {
        if (
          event.project_id !== manifest.project_id ||
          event.run_id !== manifest.run_id ||
          event.conversation_id !== manifest.conversation_id
        ) {
          throw new ProjectionSourceError(
            `Event identity changes within native run: ${entry.name}`,
          )
        }
      }

      const state = events.reduce(
        reduceRuntimeEvent,
        createInitialRuntimeState(),
      )
      const runState = state.runs[manifest.run_id]
      const lastEvent = events.at(-1)
      if (
        !runState ||
        Object.keys(state.runs).length !== 1 ||
        !lastEvent
      ) {
        throw new ProjectionSourceError(
          `Event stream does not reduce to one native run: ${entry.name}`,
        )
      }

      return nativeRunIndexSchema.parse({
        schema_version: 1,
        projector_version: 1,
        kind: 'native_run_index',
        project_id: manifest.project_id,
        run_id: manifest.run_id,
        conversation_id: manifest.conversation_id,
        mode: manifest.mode,
        projection_state: 'ready',
        runtime_status: runState.status,
        source_cursor: {
          last_stream_position: lastEvent.stream_position,
          last_event_id: lastEvent.event_id,
        },
        counts: {
          tasks: Object.values(state.tasks).filter(
            task => task.run_id === manifest.run_id,
          ).length,
          pending_gates: Object.values(state.gates).filter(
            gate =>
              gate.run_id === manifest.run_id && gate.status === 'pending',
          ).length,
          artifacts: Object.values(state.artifacts).filter(
            artifact => artifact.run_id === manifest.run_id,
          ).length,
        },
      })
    } catch (error) {
      if (error instanceof ProjectionSourceError) throw error
      throw new ProjectionSourceError(
        `Cannot rebuild projection from native run: ${entry.name}`,
        { cause: error },
      )
    }
  }

  private async assertReadableIndexBoundary(includeRuns: boolean): Promise<void> {
    await assertPhysicalProjectRoot(this.projectRoot)
    await requirePhysicalDirectory(this.workspaceRoot, 'native workspace')
    const indexes = await lstatIfExists(this.indexesRoot)
    if (!indexes) return
    if (indexes.isSymbolicLink() || !indexes.isDirectory()) {
      throw new ProjectionCorruptionError(
        'Projection index boundary is not a physical directory',
      )
    }
    if (!includeRuns) return
    const runs = await lstatIfExists(this.runIndexesRoot)
    if (
      runs &&
      (runs.isSymbolicLink() || !runs.isDirectory())
    ) {
      throw new ProjectionCorruptionError(
        'Run index boundary is not a physical directory',
      )
    }
  }
}

async function assertRunProjectionCursor(
  runRoot: string,
  manifest: NativeRunManifest,
  runIndex: NativeRunIndex,
): Promise<void> {
  const eventsRoot = join(runRoot, 'events')
  const eventsStats = await lstatIfExists(eventsRoot)
  if (!eventsStats) {
    if (runIndex.projection_state === 'initializing') return
    throw new ProjectionCorruptionError(
      'Ready run index has no current authoritative event stream',
    )
  }
  if (eventsStats.isSymbolicLink() || !eventsStats.isDirectory()) {
    throw new ProjectionSourceError(
      'Current event stream boundary is not a physical directory',
    )
  }

  let events: Awaited<ReturnType<FileEventStore['read']>>
  try {
    events = await new FileEventStore(runRoot).read()
  } catch (error) {
    throw new ProjectionSourceError(
      'Cannot verify run index against its authoritative event stream',
      { cause: error },
    )
  }
  if (events.length === 0) {
    if (runIndex.projection_state === 'initializing') return
    throw new ProjectionCorruptionError(
      'Ready run index is not anchored to an authoritative event',
    )
  }
  if (runIndex.projection_state !== 'ready' || !runIndex.source_cursor) {
    throw new ProjectionCorruptionError(
      'Initializing run index has a current authoritative event stream',
    )
  }

  const first = events[0]
  const last = events.at(-1)
  if (
    !first ||
    first.event_type !== 'run.created' ||
    first.project_id !== manifest.project_id ||
    first.run_id !== manifest.run_id ||
    first.conversation_id !== manifest.conversation_id ||
    first.payload.mode !== manifest.mode ||
    events.some(
      event =>
        event.project_id !== manifest.project_id ||
        event.run_id !== manifest.run_id ||
        event.conversation_id !== manifest.conversation_id,
    )
  ) {
    throw new ProjectionSourceError(
      'Current event stream does not match its native run identity',
    )
  }
  if (
    !last ||
    last.stream_position !== runIndex.source_cursor.last_stream_position ||
    last.event_id !== runIndex.source_cursor.last_event_id
  ) {
    throw new ProjectionCorruptionError(
      'Run index cursor is stale or belongs to another run incarnation',
    )
  }
}

function initializingIndex(manifest: NativeRunManifest): NativeRunIndex {
  return nativeRunIndexSchema.parse({
    schema_version: 1,
    projector_version: 1,
    kind: 'native_run_index',
    project_id: manifest.project_id,
    run_id: manifest.run_id,
    conversation_id: manifest.conversation_id,
    mode: manifest.mode,
    projection_state: 'initializing',
    runtime_status: null,
    source_cursor: null,
    counts: { tasks: 0, pending_gates: 0, artifacts: 0 },
  })
}

async function readNativeRunEntries(runsRoot: string): Promise<Dirent[]> {
  const stats = await lstatIfExists(runsRoot)
  if (!stats) return []
  if (stats.isSymbolicLink() || !stats.isDirectory()) {
    throw new ProjectionSourceError(
      'Native runs boundary is not a physical directory',
    )
  }
  const entries = await readdir(runsRoot, { withFileTypes: true })
  const nativeEntries: Dirent[] = []
  for (const entry of entries.sort((left, right) =>
    comparePortableIdentifiers(left.name, right.name),
  )) {
    const hasNativeName = runIdSchema.safeParse(entry.name).success
    if (entry.isSymbolicLink() || !entry.isDirectory()) {
      if (hasNativeName) nativeEntries.push(entry)
      continue
    }
    const runRoot = join(runsRoot, entry.name)
    const manifest = await lstatIfExists(join(runRoot, 'run.json'))
    if (manifest) {
      nativeEntries.push(entry)
      continue
    }
    if (!hasNativeName || (await hasLegacyAzMarker(runRoot))) continue
    nativeEntries.push(entry)
  }
  return nativeEntries
}

async function hasLegacyAzMarker(runRoot: string): Promise<boolean> {
  for (const path of [
    join(runRoot, 'pipeline_status.csv'),
    join(runRoot, 'artifact_manifest.csv'),
    join(runRoot, 'logs', 'raw_events.jsonl'),
  ]) {
    if (await lstatIfExists(path)) return true
  }
  const config = await lstatIfExists(join(runRoot, 'config'))
  if (!config || config.isSymbolicLink() || !config.isDirectory()) return false
  return Boolean(
    await lstatIfExists(join(runRoot, 'config', 'run_metadata.json')),
  )
}

async function assertPhysicalProjectRoot(projectRoot: string): Promise<void> {
  let stats: Stats
  let canonical: string
  try {
    ;[stats, canonical] = await Promise.all([
      lstat(projectRoot),
      realpath(projectRoot),
    ])
  } catch {
    throw new ProjectionSourceError('Projection project root is not readable')
  }
  if (
    stats.isSymbolicLink() ||
    !stats.isDirectory() ||
    portablePathKey(canonical) !== portablePathKey(projectRoot)
  ) {
    throw new ProjectionSourceError(
      'Projection project root must be a physical directory',
    )
  }
}

async function requirePhysicalDirectory(
  directory: string,
  label: string,
): Promise<void> {
  const stats = await lstatIfExists(directory)
  if (!stats || stats.isSymbolicLink() || !stats.isDirectory()) {
    throw new ProjectionSourceError(`${label} is not a physical directory`)
  }
}

async function ensurePhysicalDirectoryTree(
  trustedRoot: string,
  segments: readonly string[],
): Promise<void> {
  await requirePhysicalDirectory(trustedRoot, 'native workspace')
  let current = trustedRoot
  for (const segment of segments) {
    current = join(current, segment)
    try {
      await mkdir(current, { mode: 0o700 })
    } catch (error) {
      if (!isNodeError(error, 'EEXIST')) {
        throw new ProjectionSourceError(
          'Cannot create a physical projection directory',
        )
      }
    }
    const stats = await lstatIfExists(current)
    if (!stats || stats.isSymbolicLink() || !stats.isDirectory()) {
      throw new ProjectionSourceError(
        'Projection directory is not a physical directory',
      )
    }
  }
}

async function readAuthoritativeJson<Output>(
  path: string,
  schema: z.ZodType<Output>,
  label: string,
): Promise<Output> {
  try {
    const stats = await lstat(path)
    if (stats.isSymbolicLink() || !stats.isFile()) {
      throw new Error('Not a physical file')
    }
    return schema.parse(JSON.parse(await readFile(path, 'utf8')))
  } catch (error) {
    throw new ProjectionSourceError(`Cannot read authoritative ${label}`, {
      cause: error,
    })
  }
}

async function readProjectionFile<Output>(
  path: string,
  schema: z.ZodType<Output>,
  label: string,
): Promise<Output | null> {
  const stats = await lstatIfExists(path)
  if (!stats) return null
  if (stats.isSymbolicLink() || !stats.isFile()) {
    throw new ProjectionCorruptionError(`${label} is not a physical file`)
  }
  try {
    return schema.parse(JSON.parse(await readFile(path, 'utf8')))
  } catch (error) {
    throw new ProjectionCorruptionError(`Cannot parse ${label}`, {
      cause: error,
    })
  }
}

async function replaceProjectionJson(
  directory: string,
  filename: string,
  value: unknown,
): Promise<void> {
  const temporaryPath = join(directory, `.${filename}.${randomUUID()}.tmp`)
  const finalPath = join(directory, filename)
  try {
    await scavengeProjectionTemps(directory, filename)
    const destination = await lstatIfExists(finalPath)
    if (
      destination &&
      (destination.isSymbolicLink() || !destination.isFile())
    ) {
      throw new ProjectionSourceError(
        'Projection destination is not a physical file',
      )
    }
    const handle = await open(temporaryPath, 'wx', 0o600)
    try {
      await handle.writeFile(`${JSON.stringify(value)}\n`, 'utf8')
      await handle.sync()
    } finally {
      await handle.close()
    }
    await rename(temporaryPath, finalPath)
  } catch (error) {
    if (error instanceof ProjectionSourceError) throw error
    throw new ProjectionSourceError('Cannot publish projection file', {
      cause: error,
    })
  } finally {
    await rm(temporaryPath, { force: true }).catch(() => undefined)
  }
}

async function scavengeProjectionTemps(
  directory: string,
  filename: string,
): Promise<void> {
  const prefix = `.${filename}.`
  const suffix = '.tmp'
  const uuidPattern =
    /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/
  const entries = await readdir(directory, { withFileTypes: true })
  for (const entry of entries) {
    if (!entry.name.startsWith(prefix) || !entry.name.endsWith(suffix)) {
      continue
    }
    const identifier = entry.name.slice(prefix.length, -suffix.length)
    if (!uuidPattern.test(identifier)) continue
    if (entry.isSymbolicLink() || !entry.isFile()) {
      throw new ProjectionSourceError(
        'Abandoned projection temporary path is not a physical file',
      )
    }
    await rm(join(directory, entry.name))
  }
}

async function lstatIfExists(path: string): Promise<Stats | null> {
  try {
    return await lstat(path)
  } catch (error) {
    if (isNodeError(error, 'ENOENT')) return null
    throw error
  }
}

function isNodeError(error: unknown, code: string): error is NodeJS.ErrnoException {
  return (
    error instanceof Error &&
    'code' in error &&
    (error as NodeJS.ErrnoException).code === code
  )
}

function portablePathKey(path: string): string {
  const normalized = resolve(path).normalize('NFC')
  return process.platform === 'win32' ? normalized.toLowerCase() : normalized
}

function comparePortableIdentifiers(left: string, right: string): number {
  if (left < right) return -1
  if (left > right) return 1
  return 0
}

function serializeProjection<Result>(
  key: string,
  operation: () => Promise<Result>,
): Promise<Result> {
  const previous = projectionTails.get(key) ?? Promise.resolve()
  const result = previous.then(operation)
  const tail = result.then(
    () => undefined,
    () => undefined,
  )
  projectionTails.set(key, tail)
  void tail.finally(() => {
    if (projectionTails.get(key) === tail) projectionTails.delete(key)
  })
  return result
}
