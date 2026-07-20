import { lstat, mkdir, readFile, realpath } from 'node:fs/promises'
import { isAbsolute, join, resolve } from 'node:path'
import {
  nativeProjectManifestSchema,
  nativeRunManifestSchema,
  projectIdSchema,
  runIdSchema,
  type NativeProjectManifest,
  type NativeRunManifest,
  type NativeRunMode,
} from '@er-agent/protocol'
import {
  WorkspaceIdentityError,
  WorkspacePathError,
} from './errors.js'
import {
  readActiveRunPointer,
  replaceActiveRunPointer,
} from './activeRunPointer.js'
import { writeJsonAtomically } from './fileEventStore.js'

const projectManifestFilename = 'project.json'
const runManifestFilename = 'run.json'
const workspaceTails = new Map<string, Promise<void>>()
const nativeRunInitializationSchema = nativeRunManifestSchema.pick({
  run_id: true,
  conversation_id: true,
  mode: true,
})

export type FileNativeWorkspaceOptions = {
  project_root: string
  clock?: () => Date
}

export type NativeRunInitialization = {
  run_id: string
  conversation_id: string
  mode: NativeRunMode
}

export type OpenedNativeRun = {
  manifest: NativeRunManifest
  run_root: string
}

export class FileNativeWorkspace {
  readonly projectRoot: string
  readonly metadataDirectory: string
  readonly runsDirectory: string
  private readonly clock: () => Date

  constructor(options: FileNativeWorkspaceOptions) {
    if (!isAbsolute(options.project_root)) {
      throw new WorkspacePathError('Native project root must be absolute')
    }
    this.projectRoot = resolve(options.project_root)
    this.metadataDirectory = join(this.projectRoot, '.keiji')
    this.runsDirectory = join(this.metadataDirectory, 'runs')
    this.clock = options.clock ?? (() => new Date())
  }

  async initializeProject(projectId: string): Promise<NativeProjectManifest> {
    return serializeWorkspace(portablePathKey(this.projectRoot), () =>
      this.initializeProjectExclusive(projectId),
    )
  }

  private async initializeProjectExclusive(
    projectId: string,
  ): Promise<NativeProjectManifest> {
    const parsedProjectId = parseProjectId(projectId)
    await assertPhysicalRoot(this.projectRoot)
    const metadataCreated = await createPhysicalDirectory(
      this.metadataDirectory,
    )
    if (!metadataCreated) {
      const existing = await this.readProjectManifestIfPresent()
      if (!existing) {
        throw new WorkspaceIdentityError(
          'Existing .keiji metadata is not a native ER Agent workspace',
        )
      }
      assertProjectIdentity(existing, parsedProjectId)
      await ensurePhysicalDirectory(this.runsDirectory)
      return existing
    }

    const manifest = parseProjectManifest({
      schema_version: 1,
      workspace_version: 1,
      kind: 'er_agent_project',
      project_id: parsedProjectId,
      created_at: this.clock().toISOString(),
    })
    try {
      await writeJsonAtomically(
        this.metadataDirectory,
        projectManifestFilename,
        manifest,
      )
      await ensurePhysicalDirectory(this.runsDirectory)
      return manifest
    } catch (error) {
      if (errorCode(error) !== 'EEXIST') throw error
      const concurrentlyCreated = await this.readProjectManifest()
      assertProjectIdentity(concurrentlyCreated, parsedProjectId)
      await ensurePhysicalDirectory(this.runsDirectory)
      return concurrentlyCreated
    }
  }

  async openProject(): Promise<NativeProjectManifest> {
    await assertPhysicalRoot(this.projectRoot)
    await assertPhysicalDirectory(this.metadataDirectory)
    return this.readProjectManifest()
  }

  async initializeRun(
    input: NativeRunInitialization,
  ): Promise<OpenedNativeRun> {
    return serializeWorkspace(portablePathKey(this.projectRoot), () =>
      this.initializeRunExclusive(input),
    )
  }

  private async initializeRunExclusive(
    input: NativeRunInitialization,
  ): Promise<OpenedNativeRun> {
    const parsedInput = parseRunInitialization(input)
    const project = await this.openProject()
    await ensurePhysicalDirectory(this.runsDirectory)
    const runRoot = join(this.runsDirectory, parsedInput.run_id)
    const runCreated = await createPhysicalDirectory(runRoot)
    if (!runCreated) {
      const existing = await readRunManifestIfPresent(runRoot)
      if (!existing) {
        throw new WorkspaceIdentityError(
          `Existing run directory is not a native run: ${parsedInput.run_id}`,
        )
      }
      assertRunIdentity(existing, project, parsedInput)
      return { manifest: existing, run_root: runRoot }
    }

    const manifest = parseRunManifest({
      schema_version: 1,
      workspace_version: 1,
      kind: 'er_agent_run',
      project_id: project.project_id,
      run_id: parsedInput.run_id,
      conversation_id: parsedInput.conversation_id,
      mode: parsedInput.mode,
      created_at: this.clock().toISOString(),
    })
    try {
      await writeJsonAtomically(runRoot, runManifestFilename, manifest)
      return { manifest, run_root: runRoot }
    } catch (error) {
      if (errorCode(error) !== 'EEXIST') throw error
      const concurrentlyCreated = await readRunManifest(runRoot)
      assertRunIdentity(concurrentlyCreated, project, parsedInput)
      return { manifest: concurrentlyCreated, run_root: runRoot }
    }
  }

  async openRun(runId: string): Promise<OpenedNativeRun> {
    const project = await this.openProject()
    await assertPhysicalDirectory(this.runsDirectory)
    const parsedRunId = parseRunId(runId)
    const runRoot = join(this.runsDirectory, parsedRunId)
    await assertPhysicalDirectory(runRoot)
    const manifest = await readRunManifest(runRoot)
    if (
      manifest.project_id !== project.project_id ||
      manifest.run_id !== parsedRunId
    ) {
      throw new WorkspaceIdentityError(
        `Run manifest does not match its native workspace: ${parsedRunId}`,
      )
    }
    return { manifest, run_root: runRoot }
  }

  async readActiveRun(): Promise<OpenedNativeRun | null> {
    await this.openProject()
    const runId = await readActiveRunPointer(this.metadataDirectory)
    if (runId === null) return null
    return this.openRun(runId)
  }

  async setActiveRun(runId: string): Promise<OpenedNativeRun> {
    const parsedRunId = parseRunId(runId)
    return serializeWorkspace(portablePathKey(this.projectRoot), async () => {
      const run = await this.openRun(parsedRunId)
      await replaceActiveRunPointer(this.metadataDirectory, parsedRunId)
      return run
    })
  }

  private async readProjectManifestIfPresent(): Promise<
    NativeProjectManifest | undefined
  > {
    const path = join(this.metadataDirectory, projectManifestFilename)
    if (!(await entryExists(path))) return undefined
    return readProjectManifestAt(path)
  }

  private readProjectManifest(): Promise<NativeProjectManifest> {
    return readProjectManifestAt(
      join(this.metadataDirectory, projectManifestFilename),
    )
  }
}

async function readProjectManifestAt(
  path: string,
): Promise<NativeProjectManifest> {
  await assertPhysicalFile(path, 'Native project manifest')
  try {
    return nativeProjectManifestSchema.parse(
      JSON.parse(await readFile(path, 'utf8')),
    )
  } catch (error) {
    if (error instanceof WorkspacePathError) throw error
    throw new WorkspaceIdentityError(
      'Native project manifest is invalid or unsupported',
      { cause: error },
    )
  }
}

async function readRunManifestIfPresent(
  runRoot: string,
): Promise<NativeRunManifest | undefined> {
  const path = join(runRoot, runManifestFilename)
  if (!(await entryExists(path))) return undefined
  return readRunManifestAt(path)
}

function readRunManifest(runRoot: string): Promise<NativeRunManifest> {
  return readRunManifestAt(join(runRoot, runManifestFilename))
}

async function readRunManifestAt(path: string): Promise<NativeRunManifest> {
  await assertPhysicalFile(path, 'Native run manifest')
  try {
    return nativeRunManifestSchema.parse(
      JSON.parse(await readFile(path, 'utf8')),
    )
  } catch (error) {
    if (error instanceof WorkspacePathError) throw error
    throw new WorkspaceIdentityError(
      'Native run manifest is invalid or unsupported',
      { cause: error },
    )
  }
}

function parseProjectManifest(value: unknown): NativeProjectManifest {
  try {
    return nativeProjectManifestSchema.parse(value)
  } catch (error) {
    throw new WorkspaceIdentityError('Native project identity is invalid', {
      cause: error,
    })
  }
}

function parseRunManifest(value: unknown): NativeRunManifest {
  try {
    return nativeRunManifestSchema.parse(value)
  } catch (error) {
    throw new WorkspaceIdentityError('Native run identity is invalid', {
      cause: error,
    })
  }
}

function parseRunId(runId: string): string {
  try {
    return runIdSchema.parse(runId)
  } catch (error) {
    throw new WorkspaceIdentityError('Native run identifier is invalid', {
      cause: error,
    })
  }
}

function parseProjectId(projectId: string): string {
  try {
    return projectIdSchema.parse(projectId)
  } catch (error) {
    throw new WorkspaceIdentityError('Native project identifier is invalid', {
      cause: error,
    })
  }
}

function parseRunInitialization(
  input: NativeRunInitialization,
): NativeRunInitialization {
  try {
    return nativeRunInitializationSchema.parse(input)
  } catch (error) {
    throw new WorkspaceIdentityError('Native run identity is invalid', {
      cause: error,
    })
  }
}

function assertProjectIdentity(
  manifest: NativeProjectManifest,
  requestedProjectId: string,
): void {
  if (manifest.project_id !== requestedProjectId) {
    throw new WorkspaceIdentityError(
      `Native workspace already belongs to project ${manifest.project_id}`,
    )
  }
}

function assertRunIdentity(
  manifest: NativeRunManifest,
  project: NativeProjectManifest,
  requested: NativeRunInitialization,
): void {
  if (
    manifest.project_id !== project.project_id ||
    manifest.run_id !== requested.run_id ||
    manifest.conversation_id !== requested.conversation_id ||
    manifest.mode !== requested.mode
  ) {
    throw new WorkspaceIdentityError(
      `Native run identity conflicts with existing run ${requested.run_id}`,
    )
  }
}

async function assertPhysicalRoot(root: string): Promise<void> {
  await assertPhysicalDirectory(root)
  let resolved: string
  try {
    resolved = await realpath(root)
  } catch (error) {
    throw new WorkspacePathError('Native project root cannot be resolved', {
      cause: error,
    })
  }
  if (portablePathKey(resolved) !== portablePathKey(root)) {
    throw new WorkspacePathError(
      'Native project root resolves through another location',
    )
  }
}

async function ensurePhysicalDirectory(path: string): Promise<void> {
  try {
    await mkdir(path, { mode: 0o700 })
  } catch (error) {
    if (errorCode(error) !== 'EEXIST') {
      throw new WorkspacePathError(
        `Native workspace directory cannot be created: ${path}`,
        { cause: error },
      )
    }
  }
  await assertPhysicalDirectory(path)
}

async function createPhysicalDirectory(path: string): Promise<boolean> {
  try {
    await mkdir(path, { mode: 0o700 })
    await assertPhysicalDirectory(path)
    return true
  } catch (error) {
    if (errorCode(error) !== 'EEXIST') {
      if (error instanceof WorkspacePathError) throw error
      throw new WorkspacePathError(
        `Native workspace directory cannot be created: ${path}`,
        { cause: error },
      )
    }
    await assertPhysicalDirectory(path)
    return false
  }
}

async function assertPhysicalDirectory(path: string): Promise<void> {
  try {
    const stats = await lstat(path)
    if (stats.isSymbolicLink() || !stats.isDirectory()) {
      throw new WorkspacePathError(
        `Native workspace path is not a physical directory: ${path}`,
      )
    }
  } catch (error) {
    if (error instanceof WorkspacePathError) throw error
    throw new WorkspacePathError(
      `Native workspace directory is not accessible: ${path}`,
      { cause: error },
    )
  }
}

async function assertPhysicalFile(path: string, label: string): Promise<void> {
  try {
    const stats = await lstat(path)
    if (stats.isSymbolicLink() || !stats.isFile()) {
      throw new WorkspacePathError(`${label} is not a physical file`)
    }
  } catch (error) {
    if (error instanceof WorkspacePathError) throw error
    throw new WorkspacePathError(`${label} is not accessible`, {
      cause: error,
    })
  }
}

async function entryExists(path: string): Promise<boolean> {
  try {
    await lstat(path)
    return true
  } catch (error) {
    if (errorCode(error) === 'ENOENT') return false
    throw new WorkspacePathError(
      `Native workspace entry cannot be inspected: ${path}`,
      { cause: error },
    )
  }
}

function portablePathKey(path: string): string {
  const resolved = resolve(path).normalize('NFC')
  return process.platform === 'win32' ? resolved.toLowerCase() : resolved
}

function errorCode(error: unknown): string | undefined {
  if (error && typeof error === 'object' && 'code' in error) {
    return String(error.code)
  }
  return undefined
}

function serializeWorkspace<Result>(
  key: string,
  operation: () => Promise<Result>,
): Promise<Result> {
  const previous = workspaceTails.get(key) ?? Promise.resolve()
  const result = previous.then(operation)
  const tail = result.then(
    () => undefined,
    () => undefined,
  )
  workspaceTails.set(key, tail)
  void tail.finally(() => {
    if (workspaceTails.get(key) === tail) workspaceTails.delete(key)
  })
  return result
}
