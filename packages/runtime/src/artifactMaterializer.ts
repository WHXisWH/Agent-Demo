import { createHash, randomUUID } from 'node:crypto'
import type { Stats } from 'node:fs'
import {
  lstat,
  link,
  mkdir,
  open,
  realpath,
  unlink,
  type FileHandle,
} from 'node:fs/promises'
import {
  dirname,
  isAbsolute,
  join,
  relative,
  resolve,
  sep,
} from 'node:path'
import {
  newRuntimeEventSchema,
  runtimeEventSchema,
  type CommandMetadata,
  type MaterializationFailureCode,
} from '@er-agent/protocol'
import type { RootedEventStore } from './fileEventStore.js'
import { reduceRuntimeEvent } from './reducer.js'
import type { RootedSnapshotStore } from './snapshot.js'
import {
  createInitialRuntimeState,
  type ArtifactState,
} from './state.js'
import { recoverRuntimeState } from './recovery.js'
import { MaterializedArtifactCorruptionError } from './errors.js'

const reconciliationTails = new Map<string, Promise<void>>()

type PendingArtifact = ArtifactState & {
  canonical_path: string
  materialization_id: string
  materialization_request_event_id: string
  materialization_project_id: string
  materialization_conversation_id: string
  materialization_correlation_id: string
  materialization_visibility: 'internal' | 'project' | 'conversation'
}

export type MaterializationReconciliation =
  | {
      artifact_id: string
      materialization_id: string
      status: 'completed'
      completion_kind: 'published' | 'reconciled_existing'
    }
  | {
      artifact_id: string
      materialization_id: string
      status: 'failed'
      error_code: MaterializationFailureCode
    }
  | {
      artifact_id: string
      materialization_id: string
      status: 'pending'
    }

export type LocalArtifactMaterializerOptions = {
  run_root: string
  event_store: RootedEventStore
  snapshot_store: RootedSnapshotStore
  event_id_factory?: () => string
  clock?: () => Date
}

type VerifiedFile = {
  content_hash: string
  size_bytes: number
}

class MaterializationFailure extends Error {
  constructor(
    readonly code: MaterializationFailureCode,
    message: string,
    readonly retryable: boolean,
  ) {
    super(message)
    this.name = 'MaterializationFailure'
  }
}

class MaterializationIndeterminate extends Error {
  constructor() {
    super('Materialization durability could not be confirmed')
    this.name = 'MaterializationIndeterminate'
  }
}

export class LocalArtifactMaterializer {
  private readonly runRoot: string
  private readonly eventStore: RootedEventStore
  private readonly snapshotStore: RootedSnapshotStore
  private readonly eventIdFactory: () => string
  private readonly clock: () => Date

  constructor(options: LocalArtifactMaterializerOptions) {
    if (!isAbsolute(options.run_root)) {
      throw new Error('Materializer run root must be absolute')
    }
    this.runRoot = resolve(options.run_root)
    if (
      !isAbsolute(options.event_store.rootDirectory) ||
      !isAbsolute(options.snapshot_store.rootDirectory) ||
      portableRootKey(options.event_store.rootDirectory) !==
        portableRootKey(this.runRoot) ||
      portableRootKey(options.snapshot_store.rootDirectory) !==
        portableRootKey(this.runRoot)
    ) {
      throw new Error(
        'Materializer, event store, and snapshot store must use the same run root',
      )
    }
    this.eventStore = options.event_store
    this.snapshotStore = options.snapshot_store
    this.eventIdFactory =
      options.event_id_factory ?? (() => `evt_${randomUUID()}`)
    this.clock = options.clock ?? (() => new Date())
  }

  async reconcilePending(): Promise<MaterializationReconciliation[]> {
    return serializeReconciliation(portableRootKey(this.runRoot), () =>
      this.reconcilePendingExclusive(),
    )
  }

  private async reconcilePendingExclusive(): Promise<
    MaterializationReconciliation[]
  > {
    const state = await recoverRuntimeState(
      this.eventStore,
      this.snapshotStore,
    )
    for (const artifact of Object.values(state.artifacts)) {
      if (artifact.materialization_status === 'succeeded') {
        await this.verifySucceededArtifact(artifact)
        await this.removeOperationEntriesAfterSuccess(artifact)
      }
    }
    const pending = Object.values(state.artifacts).filter(isPendingArtifact)
    const results: MaterializationReconciliation[] = []
    for (const artifact of pending) {
      results.push(await this.reconcileArtifact(artifact))
    }
    return results
  }

  private async verifySucceededArtifact(artifact: ArtifactState): Promise<void> {
    try {
      if (!artifact.canonical_path) throw new Error('Missing canonical path')
      const outputRoot = join(this.runRoot, 'outputs')
      await assertExistingRegularFileChain(
        outputRoot,
        artifact.canonical_path,
      )
      const verified = await verifyFile(
        resolveWithin(outputRoot, artifact.canonical_path),
      )
      if (
        verified.content_hash !== artifact.materialized_content_hash ||
        verified.size_bytes !== artifact.materialized_size_bytes ||
        verified.content_hash !== artifact.content_hash ||
        verified.size_bytes !== artifact.size_bytes
      ) {
        throw new Error('Materialized identity mismatch')
      }
    } catch {
      throw new MaterializedArtifactCorruptionError(artifact.artifact_id)
    }
  }

  private async reconcileArtifact(
    artifact: PendingArtifact,
  ): Promise<MaterializationReconciliation> {
    let completion: {
      completion_kind: 'published' | 'reconciled_existing'
      verified: VerifiedFile
    }
    try {
      completion = await this.publishOrReconcile(artifact)
    } catch (error) {
      if (error instanceof MaterializationIndeterminate) {
        return pendingResult(artifact)
      }
      const failure =
        error instanceof MaterializationFailure
          ? error
          : new MaterializationFailure(
              'io_error',
              'Artifact materialization failed.',
              true,
            )
      try {
        await this.recordFailure(artifact, failure)
      } catch {
        return pendingResult(artifact)
      }
      return {
        artifact_id: artifact.artifact_id,
        materialization_id: artifact.materialization_id,
        status: 'failed',
        error_code: failure.code,
      }
    }

    try {
      await this.recordSuccess(artifact, completion)
    } catch {
      return pendingResult(artifact)
    }
    await this.removeOperationEntriesAfterSuccess(artifact)
    return {
      artifact_id: artifact.artifact_id,
      materialization_id: artifact.materialization_id,
      status: 'completed',
      completion_kind: completion.completion_kind,
    }
  }

  private async publishOrReconcile(artifact: PendingArtifact): Promise<{
    completion_kind: 'published' | 'reconciled_existing'
    verified: VerifiedFile
  }> {
    await assertApprovedRoot(this.runRoot)
    const sourceRoot = this.sourceRootFor(artifact)
    const outputRoot = join(this.runRoot, 'outputs')
    const sourcePath = resolveWithin(sourceRoot, artifact.relative_path)
    const destinationPath = resolveWithin(
      outputRoot,
      artifact.canonical_path,
    )
    const destinationParent = dirname(destinationPath)
    await ensureDirectoryTree(
      this.runRoot,
      relativeSegments(this.runRoot, destinationParent),
    )
    const evidencePath = join(
      destinationParent,
      `.er-agent-${artifact.materialization_id}.tmp`,
    )
    const scratchPath = join(
      destinationParent,
      `.er-agent-${artifact.materialization_id}.partial`,
    )

    const destination = await lstatPublicationIfExists(destinationPath)
    if (destination) {
      const verified = await reconcileExistingPublicationAndSync(
        destinationPath,
        evidencePath,
        destinationParent,
        artifact,
      )
      return { completion_kind: 'reconciled_existing', verified }
    }

    const evidence = await lstatIfExists(evidencePath)
    if (evidence) {
      if (evidence.isSymbolicLink() || !evidence.isFile()) {
        throw new MaterializationFailure(
          'path_escape',
          'Materialization evidence is not a regular file.',
          false,
        )
      }
      const existingEvidence = await verifyFile(evidencePath)
      if (!matchesArtifact(existingEvidence, artifact)) {
        throw new MaterializationFailure(
          'destination_conflict',
          'Materialization evidence is already occupied by different content.',
          false,
        )
      }
    }
    if (!evidence) {
      await prepareOperationEvidence(
        sourceRoot,
        sourcePath,
        scratchPath,
        evidencePath,
        artifact,
      )
    }
    await removeEntryWhenLinkedTo(scratchPath, evidencePath)
    await syncDirectory(destinationParent)

    try {
      await link(evidencePath, destinationPath)
    } catch (error) {
      const code = errorCode(error)
      if (code === 'EEXIST') {
        const verified = await reconcileExistingPublicationAndSync(
          destinationPath,
          evidencePath,
          destinationParent,
          artifact,
        )
        return { completion_kind: 'reconciled_existing', verified }
      }
      if (
        code === 'EXDEV' ||
        code === 'EPERM' ||
        code === 'ENOSYS' ||
        code === 'EOPNOTSUPP'
      ) {
        throw new MaterializationFailure(
          'publish_unsupported',
          'The approved output root does not support no-clobber publication.',
          false,
        )
      }
      throw error
    }
    try {
      await syncDirectory(destinationParent)
      const verified = await verifyFile(destinationPath)
      if (!matchesArtifact(verified, artifact)) {
        throw new MaterializationIndeterminate()
      }
      return { completion_kind: 'published', verified }
    } catch {
      throw new MaterializationIndeterminate()
    }
  }

  private sourceRootFor(artifact: PendingArtifact): string {
    if (artifact.storage_root === 'run_intermediate') {
      return join(this.runRoot, 'intermediate')
    }
    return join(
      this.runRoot,
      'tasks',
      artifact.producer_task_id,
      'staging',
    )
  }

  private async recordSuccess(
    artifact: PendingArtifact,
    completion: {
      completion_kind: 'published' | 'reconciled_existing'
      verified: VerifiedFile
    },
  ): Promise<void> {
    const payload = {
      artifact_id: artifact.artifact_id,
      materialization_id: artifact.materialization_id,
      canonical_path: artifact.canonical_path,
      observed_content_hash: completion.verified.content_hash,
      observed_size_bytes: completion.verified.size_bytes,
      completion_kind: completion.completion_kind,
    } as const
    await this.recordTerminal(
      artifact,
      'artifact.materialization_succeeded',
      payload,
      terminalFingerprint({
        status: 'succeeded',
        artifact_id: artifact.artifact_id,
        materialization_id: artifact.materialization_id,
        content_hash: completion.verified.content_hash,
        size_bytes: completion.verified.size_bytes,
      }),
    )
  }

  private async recordFailure(
    artifact: PendingArtifact,
    failure: MaterializationFailure,
  ): Promise<void> {
    const payload = {
      artifact_id: artifact.artifact_id,
      materialization_id: artifact.materialization_id,
      error_code: failure.code,
      summary: failure.message,
      retryable: failure.retryable,
    }
    await this.recordTerminal(
      artifact,
      'artifact.materialization_failed',
      payload,
      terminalFingerprint({
        status: 'failed',
        artifact_id: artifact.artifact_id,
        materialization_id: artifact.materialization_id,
        error_code: failure.code,
      }),
    )
  }

  private async recordTerminal(
    artifact: PendingArtifact,
    eventType:
      | 'artifact.materialization_succeeded'
      | 'artifact.materialization_failed',
    payload: unknown,
    fingerprint: string,
  ): Promise<void> {
    const terminalIdentity = createHash('sha256')
      .update(artifact.materialization_id)
      .digest('hex')
    const metadata: CommandMetadata = {
      command_id: `cmd_materialization_${terminalIdentity.slice(0, 48)}`,
      idempotency_key: `materialization:${terminalIdentity}:terminal`,
      fingerprint,
    }
    await this.eventStore.commitCommand(metadata, events => {
      const state = events.reduce(
        reduceRuntimeEvent,
        createInitialRuntimeState(),
      )
      const event = newRuntimeEventSchema.parse({
        schema_version: 1,
        event_id: this.eventIdFactory(),
        event_type: eventType,
        timestamp: this.clock().toISOString(),
        project_id: artifact.materialization_project_id,
        run_id: artifact.run_id,
        conversation_id: artifact.materialization_conversation_id,
        correlation_id: artifact.materialization_correlation_id,
        causation_id: artifact.materialization_request_event_id,
        visibility: artifact.materialization_visibility,
        command: metadata,
        payload,
      })
      reduceRuntimeEvent(
        state,
        runtimeEventSchema.parse({
          ...event,
          stream_position: events.length + 1,
        }),
      )
      return event
    })
  }

  private async removeOperationEntriesAfterSuccess(
    artifact: ArtifactState,
  ): Promise<void> {
    if (!artifact.canonical_path || !artifact.materialization_id) return
    const outputRoot = join(this.runRoot, 'outputs')
    const destinationPath = resolveWithin(
      outputRoot,
      artifact.canonical_path,
    )
    const evidencePath = join(
      dirname(destinationPath),
      `.er-agent-${artifact.materialization_id}.tmp`,
    )
    const scratchPath = join(
      dirname(destinationPath),
      `.er-agent-${artifact.materialization_id}.partial`,
    )
    const [destination, evidence, scratch] = await Promise.all([
      lstatIfExists(destinationPath),
      lstatIfExists(evidencePath),
      lstatIfExists(scratchPath),
    ]).catch(() => [undefined, undefined, undefined] as const)
    if (
      !destination ||
      destination.isSymbolicLink() ||
      !destination.isFile()
    ) {
      return
    }
    if (scratch && samePhysicalFile(destination, scratch)) {
      await unlink(scratchPath).catch(() => undefined)
    }
    if (evidence && samePhysicalFile(destination, evidence)) {
      await unlink(evidencePath).catch(() => undefined)
    }
  }
}

function serializeReconciliation<Result>(
  root: string,
  operation: () => Promise<Result>,
): Promise<Result> {
  const previous = reconciliationTails.get(root) ?? Promise.resolve()
  const result = previous.then(operation)
  const tail = result.then(
    () => undefined,
    () => undefined,
  )
  reconciliationTails.set(root, tail)
  return result.finally(() => {
    if (reconciliationTails.get(root) === tail) {
      reconciliationTails.delete(root)
    }
  })
}

function isPendingArtifact(artifact: ArtifactState): artifact is PendingArtifact {
  return (
    artifact.materialization_status === 'pending' &&
    artifact.canonical_path !== undefined &&
    artifact.materialization_id !== undefined &&
    artifact.materialization_request_event_id !== undefined &&
    artifact.materialization_project_id !== undefined &&
    artifact.materialization_conversation_id !== undefined &&
    artifact.materialization_correlation_id !== undefined &&
    artifact.materialization_visibility !== undefined
  )
}

function pendingResult(artifact: PendingArtifact): MaterializationReconciliation {
  return {
    artifact_id: artifact.artifact_id,
    materialization_id: artifact.materialization_id,
    status: 'pending',
  }
}

function portableRootKey(root: string): string {
  const key = resolve(root)
  return process.platform === 'win32' ? key.toLowerCase() : key
}

async function assertApprovedRoot(root: string): Promise<void> {
  const rootStat = await lstat(root)
  if (rootStat.isSymbolicLink() || !rootStat.isDirectory()) {
    throw new MaterializationFailure(
      'path_escape',
      'The approved run root is not a physical directory.',
      false,
    )
  }
  const resolved = await realpath(root)
  if (portableRootKey(resolved) !== portableRootKey(root)) {
    throw new MaterializationFailure(
      'path_escape',
      'The approved run root resolves through another location.',
      false,
    )
  }
}

function resolveWithin(root: string, canonicalPath: string): string {
  const resolved = resolve(root, ...canonicalPath.split('/'))
  const fromRoot = relative(resolve(root), resolved)
  if (
    fromRoot === '..' ||
    fromRoot.startsWith(`..${sep}`) ||
    isAbsolute(fromRoot)
  ) {
    throw new MaterializationFailure(
      'path_escape',
      'Artifact path escapes its approved root.',
      false,
    )
  }
  return resolved
}

function relativeSegments(root: string, target: string): string[] {
  const fromRoot = relative(resolve(root), resolve(target))
  if (
    fromRoot === '..' ||
    fromRoot.startsWith(`..${sep}`) ||
    isAbsolute(fromRoot)
  ) {
    throw new MaterializationFailure(
      'path_escape',
      'Artifact path escapes its approved root.',
      false,
    )
  }
  return fromRoot.split(/[\\/]/).filter(Boolean)
}

async function ensureDirectoryTree(
  root: string,
  segments: string[],
): Promise<void> {
  let current = root
  for (const segment of segments) {
    current = join(current, segment)
    try {
      await mkdir(current, { mode: 0o700 })
    } catch (error) {
      if (errorCode(error) !== 'EEXIST') {
        throw new MaterializationIndeterminate()
      }
    }
    let currentStat: Stats
    try {
      currentStat = await lstat(current)
    } catch {
      throw new MaterializationIndeterminate()
    }
    if (currentStat.isSymbolicLink() || !currentStat.isDirectory()) {
      throw new MaterializationFailure(
        'path_escape',
        'Artifact path contains a linked or non-directory ancestor.',
        false,
      )
    }
  }
}

async function prepareOperationEvidence(
  sourceRoot: string,
  sourcePath: string,
  scratchPath: string,
  evidencePath: string,
  artifact: PendingArtifact,
): Promise<void> {
  let scratch = await lstatIfExists(scratchPath)
  if (scratch) {
    if (scratch.isSymbolicLink() || !scratch.isFile()) {
      throw new MaterializationFailure(
        'path_escape',
        'Materialization scratch is not a regular file.',
        false,
      )
    }
    let verified: VerifiedFile
    try {
      verified = await verifyFile(scratchPath)
    } catch {
      throw new MaterializationIndeterminate()
    }
    if (!matchesArtifact(verified, artifact)) {
      if (!(await unlinkEntryIfSame(scratchPath, scratch))) {
        throw new MaterializationIndeterminate()
      }
      scratch = undefined
    }
  }

  if (!scratch) {
    await copyVerifiedSource(sourceRoot, sourcePath, scratchPath, artifact)
    scratch = await lstatIfExists(scratchPath)
    if (!scratch || scratch.isSymbolicLink() || !scratch.isFile()) {
      throw new MaterializationIndeterminate()
    }
  }

  await syncFile(scratchPath)
  try {
    await link(scratchPath, evidencePath)
  } catch (error) {
    const code = errorCode(error)
    if (code === 'EEXIST') {
      const evidence = await lstatIfExists(evidencePath).catch(() => {
        throw new MaterializationIndeterminate()
      })
      if (!evidence || !samePhysicalFile(scratch, evidence)) {
        throw new MaterializationFailure(
          'destination_conflict',
          'Materialization evidence is already occupied.',
          false,
        )
      }
    } else if (
      code === 'EXDEV' ||
      code === 'EPERM' ||
      code === 'ENOSYS' ||
      code === 'EOPNOTSUPP'
    ) {
      throw new MaterializationFailure(
        'publish_unsupported',
        'The approved output root does not support operation evidence.',
        false,
      )
    } else {
      throw error
    }
  }

  let verifiedEvidence: VerifiedFile
  try {
    verifiedEvidence = await verifyFile(evidencePath)
  } catch {
    throw new MaterializationIndeterminate()
  }
  if (!matchesArtifact(verifiedEvidence, artifact)) {
    throw new MaterializationFailure(
      'destination_conflict',
      'Materialization evidence changed before publication.',
      false,
    )
  }
}

async function syncFile(path: string): Promise<void> {
  try {
    const handle = await open(path, 'r')
    try {
      await handle.sync()
    } finally {
      await handle.close()
    }
  } catch {
    throw new MaterializationIndeterminate()
  }
}

async function unlinkEntryIfSame(
  path: string,
  expected: Stats,
): Promise<boolean> {
  try {
    const current = await lstatIfExists(path)
    if (!current) return true
    if (!samePhysicalFile(current, expected)) return false
    await unlink(path)
    return true
  } catch {
    return false
  }
}

async function removeEntryWhenLinkedTo(
  entryPath: string,
  targetPath: string,
): Promise<void> {
  const [entry, target] = await Promise.all([
    lstatIfExists(entryPath),
    lstatIfExists(targetPath),
  ]).catch(() => [undefined, undefined] as const)
  if (entry && target && samePhysicalFile(entry, target)) {
    await unlink(entryPath).catch(() => undefined)
  }
}

async function copyVerifiedSource(
  sourceRoot: string,
  sourcePath: string,
  scratchPath: string,
  artifact: PendingArtifact,
): Promise<void> {
  const expectedSource = await assertExistingSourceChain(
    sourceRoot,
    artifact.relative_path,
  )
  let sourceHandle: FileHandle | undefined
  let scratchHandle: FileHandle | undefined
  let createdScratch: Stats | undefined
  try {
    sourceHandle = await open(sourcePath, 'r')
    const sourceStat = await sourceHandle.stat()
    if (!sourceStat.isFile()) {
      throw new MaterializationFailure(
        'source_not_regular',
        'The staged artifact is not a regular file.',
        false,
      )
    }
    if (
      expectedSource.ino === 0 ||
      sourceStat.dev !== expectedSource.dev ||
      sourceStat.ino !== expectedSource.ino
    ) {
      throw new MaterializationFailure(
        'path_escape',
        'The staged artifact changed while it was being opened.',
        false,
      )
    }
    scratchHandle = await open(scratchPath, 'wx', 0o600)
    createdScratch = await scratchHandle.stat()
    const observed = await copyAndHash(sourceHandle, scratchHandle)
    await scratchHandle.sync()
    if (observed.content_hash !== artifact.content_hash) {
      throw new MaterializationFailure(
        'source_hash_mismatch',
        'The staged file does not match the registered content hash.',
        false,
      )
    }
    if (observed.size_bytes !== artifact.size_bytes) {
      throw new MaterializationFailure(
        'source_size_mismatch',
        'The staged file does not match the registered size.',
        false,
      )
    }
  } catch (error) {
    if (errorCode(error) === 'ENOENT') {
      throw new MaterializationFailure(
        'source_missing',
        'The staged artifact file does not exist.',
        true,
      )
    }
    throw error
  } finally {
    await sourceHandle?.close()
    await scratchHandle?.close()
    const scratch = await lstatIfExists(scratchPath)
    if (
      scratch &&
      createdScratch &&
      samePhysicalFile(scratch, createdScratch)
    ) {
      const verified = await verifyFile(scratchPath).catch(() => undefined)
      if (!verified || !matchesArtifact(verified, artifact)) {
        await unlink(scratchPath).catch(() => undefined)
      }
    }
  }
}

function samePhysicalFile(left: Stats, right: Stats): boolean {
  return left.ino !== 0 && left.dev === right.dev && left.ino === right.ino
}

async function assertExistingSourceChain(
  root: string,
  canonicalPath: string,
): Promise<Stats> {
  const rootStat = await lstatIfExists(root)
  if (!rootStat) {
    throw new MaterializationFailure(
      'source_missing',
      'The staged artifact root does not exist.',
      true,
    )
  }
  if (rootStat.isSymbolicLink() || !rootStat.isDirectory()) {
    throw new MaterializationFailure(
      'path_escape',
      'The staged artifact root is not a physical directory.',
      false,
    )
  }
  let current = root
  const segments = canonicalPath.split('/')
  let leafStat: Stats | undefined
  for (const [index, segment] of segments.entries()) {
    current = join(current, segment)
    const currentStat = await lstatIfExists(current)
    if (!currentStat) {
      throw new MaterializationFailure(
        'source_missing',
        'The staged artifact file does not exist.',
        true,
      )
    }
    if (currentStat.isSymbolicLink()) {
      throw new MaterializationFailure(
        'path_escape',
        'The staged artifact path contains a symbolic link.',
        false,
      )
    }
    const isLeaf = index === segments.length - 1
    if (
      (!isLeaf && !currentStat.isDirectory()) ||
      (isLeaf && !currentStat.isFile())
    ) {
      throw new MaterializationFailure(
        'source_not_regular',
        'The staged artifact path is not a regular file.',
        false,
      )
    }
    if (isLeaf) leafStat = currentStat
  }
  return leafStat!
}

async function assertExistingRegularFileChain(
  root: string,
  canonicalPath: string,
): Promise<void> {
  const rootStat = await lstat(root)
  if (rootStat.isSymbolicLink() || !rootStat.isDirectory()) {
    throw new Error('Invalid canonical root')
  }
  let current = root
  const segments = canonicalPath.split('/')
  for (const [index, segment] of segments.entries()) {
    current = join(current, segment)
    const currentStat = await lstat(current)
    if (currentStat.isSymbolicLink()) throw new Error('Linked canonical path')
    const isLeaf = index === segments.length - 1
    if (
      (!isLeaf && !currentStat.isDirectory()) ||
      (isLeaf && !currentStat.isFile())
    ) {
      throw new Error('Invalid canonical file')
    }
  }
}

async function copyAndHash(
  source: FileHandle,
  destination: FileHandle,
): Promise<VerifiedFile> {
  const hash = createHash('sha256')
  const buffer = Buffer.allocUnsafe(64 * 1024)
  let sizeBytes = 0
  while (true) {
    const { bytesRead } = await source.read(buffer, 0, buffer.length, null)
    if (bytesRead === 0) break
    hash.update(buffer.subarray(0, bytesRead))
    await writeAll(destination, buffer, bytesRead)
    sizeBytes += bytesRead
  }
  return {
    content_hash: `sha256:${hash.digest('hex')}`,
    size_bytes: sizeBytes,
  }
}

async function writeAll(
  destination: FileHandle,
  buffer: Buffer,
  length: number,
): Promise<void> {
  let offset = 0
  while (offset < length) {
    const { bytesWritten } = await destination.write(
      buffer,
      offset,
      length - offset,
      null,
    )
    offset += bytesWritten
  }
}

async function reconcileExistingPublication(
  destinationPath: string,
  evidencePath: string,
  artifact: PendingArtifact,
): Promise<VerifiedFile> {
  const destination = await lstatIfExists(destinationPath)
  const evidence = await lstatIfExists(evidencePath)
  if (
    !destination ||
    destination.isSymbolicLink() ||
    !destination.isFile() ||
    !evidence ||
    evidence.isSymbolicLink() ||
    !evidence.isFile() ||
    destination.ino === 0 ||
    destination.dev !== evidence.dev ||
    destination.ino !== evidence.ino
  ) {
    throw new MaterializationFailure(
      'destination_conflict',
      'The canonical artifact destination is already occupied.',
      false,
    )
  }
  const verified = await verifyFile(destinationPath)
  if (!matchesArtifact(verified, artifact)) {
    throw new MaterializationFailure(
      'destination_conflict',
      'The canonical artifact destination has different content.',
      false,
    )
  }
  return verified
}

async function reconcileExistingPublicationAndSync(
  destinationPath: string,
  evidencePath: string,
  destinationParent: string,
  artifact: PendingArtifact,
): Promise<VerifiedFile> {
  try {
    const verified = await reconcileExistingPublication(
      destinationPath,
      evidencePath,
      artifact,
    )
    await syncDirectory(destinationParent)
    return verified
  } catch (error) {
    if (
      error instanceof MaterializationFailure &&
      error.code === 'destination_conflict'
    ) {
      throw error
    }
    throw new MaterializationIndeterminate()
  }
}

async function verifyFile(path: string): Promise<VerifiedFile> {
  const handle = await open(path, 'r')
  try {
    const fileStat = await handle.stat()
    if (!fileStat.isFile()) {
      throw new MaterializationFailure(
        'source_not_regular',
        'Expected a regular file.',
        false,
      )
    }
    const hash = createHash('sha256')
    const buffer = Buffer.allocUnsafe(64 * 1024)
    let sizeBytes = 0
    while (true) {
      const { bytesRead } = await handle.read(buffer, 0, buffer.length, null)
      if (bytesRead === 0) break
      hash.update(buffer.subarray(0, bytesRead))
      sizeBytes += bytesRead
    }
    return {
      content_hash: `sha256:${hash.digest('hex')}`,
      size_bytes: sizeBytes,
    }
  } finally {
    await handle.close()
  }
}

function matchesArtifact(
  verified: VerifiedFile,
  artifact: PendingArtifact,
): boolean {
  return (
    verified.content_hash === artifact.content_hash &&
    verified.size_bytes === artifact.size_bytes
  )
}

async function syncDirectory(directory: string): Promise<void> {
  try {
    const handle = await open(directory, 'r')
    try {
      await handle.sync()
    } finally {
      await handle.close()
    }
  } catch {
    throw new MaterializationIndeterminate()
  }
}

async function lstatIfExists(path: string) {
  try {
    return await lstat(path)
  } catch (error) {
    if (errorCode(error) === 'ENOENT') return undefined
    throw error
  }
}

async function lstatPublicationIfExists(path: string) {
  try {
    return await lstatIfExists(path)
  } catch {
    throw new MaterializationIndeterminate()
  }
}

function errorCode(error: unknown): string | undefined {
  if (error && typeof error === 'object' && 'code' in error) {
    return String(error.code)
  }
  return undefined
}

function terminalFingerprint(value: unknown): string {
  return createHash('sha256').update(JSON.stringify(value)).digest('hex')
}
