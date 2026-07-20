import { createHash, randomUUID } from 'node:crypto'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import type {
  BrowserBranchMergeRequest,
  NativeRunMode,
} from '@er-agent/protocol'
import {
  browserProjectSchema,
  type BrowserBranchMerge,
  type BrowserProject,
} from '@er-agent/protocol'
import {
  FileEventStore,
  FileNativeWorkspace,
  FileRunProjectionStore,
  RuntimeContextManager,
  RuntimeCommandProcessor,
  createInitialRuntimeState,
  reduceRuntimeEvent,
} from '@er-agent/runtime'
import { resolveWithinRoot } from './artifactPath.js'

export type BrowserProjectIdentity = {
  run_id: string
  conversation_id: string
  correlation_id: string
}

export type BrowserProjectServiceOptions = {
  project_root: string
  clock?: () => string
  identity_factory: () => BrowserProjectIdentity
}

export class BrowserNativeRunNotFoundError extends Error {}
export class BrowserBranchNotFoundError extends Error {}
export class BrowserBranchMergeConflictError extends Error {}

export class BrowserProjectService {
  private readonly workspace: FileNativeWorkspace
  private readonly projections: FileRunProjectionStore
  private readonly clock: () => string

  constructor(private readonly options: BrowserProjectServiceOptions) {
    this.workspace = new FileNativeWorkspace({
      project_root: options.project_root,
    })
    this.projections = new FileRunProjectionStore({
      project_root: options.project_root,
    })
    this.clock = options.clock ?? (() => new Date().toISOString())
  }

  async getProject(): Promise<BrowserProject> {
    const project = await this.workspace.openProject()
    const [index, active] = await Promise.all([
      this.projections.rebuild(),
      this.workspace.readActiveRun(),
    ])
    const runs = await Promise.all(index.runs.map(async run => {
      const eventStore = new FileEventStore(
        join(this.options.project_root, '.keiji', 'runs', run.run_id),
      )
      const events = await eventStore.read()
      const created = events.find(event =>
        event.event_type === 'run.created')
      const state = events.reduce(
        reduceRuntimeEvent,
        createInitialRuntimeState(),
      )
      const runState = state.runs[run.run_id]
      return {
        run_id: run.run_id,
        conversation_id: run.conversation_id,
        mode: run.mode,
        projection_state: run.projection_state,
        runtime_status: run.runtime_status,
        ...(created?.event_type === 'run.created' && created.payload.parent_run_id
          ? { parent_run_id: created.payload.parent_run_id }
          : {}),
        ...(created?.event_type === 'run.created' && created.payload.branch_id
          ? { branch_id: created.payload.branch_id }
          : {}),
        ...(runState?.branch_status
          ? { branch_status: runState.branch_status }
          : {}),
        counts: run.counts,
      }
    }))
    return browserProjectSchema.parse({
      schema_version: 1,
      project_id: project.project_id,
      active_run_id: active?.manifest.run_id ?? null,
      runs,
    })
  }

  async createRun(input: {
    objective: string
    mode: NativeRunMode
    parent_run_id?: string
    branch_id?: string
  }, options: { skip_parent_validation?: boolean } = {}): Promise<BrowserProject> {
    const project = await this.workspace.openProject()
    if (input.parent_run_id && !options.skip_parent_validation) {
      const known = (await this.getProject()).runs.some(run =>
        run.run_id === input.parent_run_id)
      if (!known) throw new BrowserNativeRunNotFoundError()
    }
    const identity = this.options.identity_factory()
    const opened = await this.workspace.initializeRun({
      run_id: identity.run_id,
      conversation_id: identity.conversation_id,
      mode: input.mode,
    })
    const processor = new RuntimeCommandProcessor(
      new FileEventStore(opened.run_root),
    )
    await processor.execute({
      schema_version: 1,
      command_id: `cmd_browser_create_${identity.run_id.slice(4)}`,
      command_type: 'run.create',
      timestamp: this.clock(),
      project_id: project.project_id,
      run_id: opened.manifest.run_id,
      conversation_id: opened.manifest.conversation_id,
      correlation_id: identity.correlation_id,
      idempotency_key: `browser-create-${identity.run_id}`,
      visibility: 'project',
      payload: {
        objective: input.objective,
        mode: input.mode,
        ...(input.parent_run_id ? { parent_run_id: input.parent_run_id } : {}),
        ...(input.branch_id ? { branch_id: input.branch_id } : {}),
      },
    })
    await this.workspace.setActiveRun(opened.manifest.run_id)
    return this.getProject()
  }

  async createBranch(parentRunId: string, objective?: string): Promise<{
    branch_id: string
    parent_run_id: string
    run_id: string
    branch_status: 'exploratory'
    project: BrowserProject
  }> {
    try {
      await this.workspace.openRun(parentRunId)
    } catch {
      throw new BrowserNativeRunNotFoundError()
    }
    const branchId = `branch_${randomUUID().replaceAll('-', '').slice(0, 16)}`
    const project = await this.createRun({
      objective: objective?.trim() || `Exploratory branch from ${parentRunId}`,
      // Exploratory branches never inherit formal release authority. They are
      // isolated evaluation runs and cannot promote into the parent chain.
      mode: 'evaluation',
      parent_run_id: parentRunId,
      branch_id: branchId,
    }, { skip_parent_validation: true })
    const runId = project.active_run_id
    if (!runId) throw new Error('Branch run was created without an active run')
    const branchEventStore = await this.openEventStore(runId)
    const branchIdentity = (await branchEventStore.read()).find(event =>
      event.event_type === 'run.created')
    if (!branchIdentity?.correlation_id) {
      throw new Error('Branch run is missing a correlation identity')
    }
    await new RuntimeContextManager(branchEventStore, {
      clock: this.clock,
    }).record({
      project_id: branchIdentity.project_id,
      run_id: branchIdentity.run_id,
      conversation_id: branchIdentity.conversation_id,
      correlation_id: branchIdentity.correlation_id,
      timestamp: this.clock(),
      visibility: 'conversation',
    }, {
      context_id: `ctx_branch_${branchId.slice('branch_'.length)}`,
      scope: 'branch',
      kind: 'branch_note',
      title: 'Exploratory branch context',
      content: `Created from ${parentRunId}. Parent context is not inherited automatically; branch evidence remains isolated.`,
      source: 'deterministic_tool_result',
      visible_to_roles: ['worker', 'orchestrator', 'data_auditor', 'reviewer'],
      source_event_ids: [branchIdentity.event_id],
      artifact_ids: [],
      gate_ids: [],
      tags: ['branch', 'isolated'],
    })
    // The AZ-style Branch window is an overlay on the active main chain. Keep
    // the parent run selected so a refresh never silently switches the user
    // away from the main conversation.
    await this.workspace.setActiveRun(parentRunId)
    const stableProject = browserProjectSchema.parse({
      ...project,
      active_run_id: parentRunId,
    })
    return {
      branch_id: branchId,
      parent_run_id: parentRunId,
      run_id: runId,
      branch_status: 'exploratory',
      project: stableProject,
    }
  }

  async mergeBranch(
    parentRunId: string,
    branchId: string,
    input: BrowserBranchMergeRequest,
  ): Promise<BrowserBranchMerge> {
    const project = await this.getProject()
    const branch = project.runs.find(run =>
      run.parent_run_id === parentRunId && run.branch_id === branchId)
    if (!branch) throw new BrowserBranchNotFoundError()
    if (branch.branch_status && branch.branch_status !== 'exploratory') {
      throw new BrowserBranchMergeConflictError(
        `Branch ${branchId} is already closed.`,
      )
    }
    if (input.action !== 'merge_context_artifacts' &&
      input.candidate_artifact_ids.length > 0) {
      throw new BrowserBranchMergeConflictError(
        'Only an artifact merge may include candidate artifact identifiers.',
      )
    }

    const branchStore = new FileEventStore(
      join(this.options.project_root, '.keiji', 'runs', branch.run_id),
    )
    const branchEvents = await branchStore.read()
    const branchIdentity = branchEvents.find(event =>
      event.event_type === 'run.created')
    if (!branchIdentity?.correlation_id) {
      throw new BrowserBranchMergeConflictError(
        'The branch is missing a durable identity.',
      )
    }
    const branchCommandIdentity = {
      project_id: branchIdentity.project_id,
      run_id: branchIdentity.run_id,
      conversation_id: branchIdentity.conversation_id,
      correlation_id: branchIdentity.correlation_id,
    }
    const branchState = branchEvents.reduce(
      reduceRuntimeEvent,
      createInitialRuntimeState(),
    )
    const candidateArtifacts = input.candidate_artifact_ids.map(artifactId => {
      const artifact = branchState.artifacts[artifactId]
      if (!artifact || artifact.run_id !== branch.run_id) {
        throw new BrowserBranchMergeConflictError(
          `Candidate artifact is not owned by branch ${branchId}: ${artifactId}`,
        )
      }
      return artifact
    })

    const parentEvents = await new FileEventStore(
      join(this.options.project_root, '.keiji', 'runs', parentRunId),
    ).read()
    const parentIdentity = parentEvents.find(event =>
      event.event_type === 'run.created')
    if (!parentIdentity?.correlation_id) {
      throw new BrowserBranchMergeConflictError(
        'The parent run is missing a durable identity.',
      )
    }
    const parentCommandIdentity = {
      project_id: parentIdentity.project_id,
      run_id: parentIdentity.run_id,
      conversation_id: parentIdentity.conversation_id,
      correlation_id: parentIdentity.correlation_id,
    }
    const parentStore = new FileEventStore(
      join(this.options.project_root, '.keiji', 'runs', parentRunId),
    )
    const parentProcessor = new RuntimeCommandProcessor(parentStore)
    const suffix = createHash('sha256')
      .update(`${branchId}:${input.idempotency_key}`)
      .digest('hex')
      .slice(0, 20)
    const promotedArtifactIds: string[] = []

    if (input.action === 'merge_context_artifacts' && candidateArtifacts.length > 0) {
      const taskId = `tsk_branch_merge_${suffix}`
      const agentId = `agt_branch_merge_${suffix}`
      const attemptId = `atm_branch_merge_${suffix}`
      const taskRoot = join(
        this.options.project_root,
        '.keiji',
        'runs',
        parentRunId,
        'tasks',
        taskId,
        'staging',
        'branch-candidates',
        branchId,
      )
      await mkdir(taskRoot, { recursive: true, mode: 0o700 })
      await parentProcessor.execute(projectCommand(
        parentCommandIdentity,
        `cmd_branch_merge_task_${suffix}`,
        'task.create',
        {
          task_id: taskId,
          objective: `Review candidate artifacts from ${branchId}.`,
          role: 'orchestrator',
          dependency_task_ids: [],
        },
        this.clock(),
      ))
      await parentProcessor.execute(projectCommand(
        parentCommandIdentity,
        `cmd_branch_merge_start_${suffix}`,
        'task.start',
        { task_id: taskId, agent_id: agentId, attempt_id: attemptId },
        this.clock(),
      ))
      for (const artifact of candidateArtifacts) {
        const served = await this.readArtifact(branch.run_id, artifact.artifact_id)
        if (!served) {
          throw new BrowserBranchMergeConflictError(
            `Candidate artifact content is unavailable: ${artifact.artifact_id}`,
          )
        }
        const extension = artifact.relative_path.includes('.')
          ? `.${artifact.relative_path.split('.').pop()}`
          : ''
        const relativePath = `branch-candidates/${branchId}/${artifact.artifact_id}__from_branch_${branchId}${extension}`
        const target = join(
          this.options.project_root,
          '.keiji',
          'runs',
          parentRunId,
          'tasks',
          taskId,
          'staging',
          relativePath,
        )
        await mkdir(dirname(target), { recursive: true, mode: 0o700 })
        await writeFile(target, served.bytes, { mode: 0o600 })
        const promotedId = `art_branch_${createHash('sha256')
          .update(`${parentRunId}:${branchId}:${artifact.artifact_id}`)
          .digest('hex')
          .slice(0, 24)}`
        await parentProcessor.execute(projectCommand(
          parentCommandIdentity,
          `cmd_branch_merge_artifact_${promotedId.slice(4)}`,
          'artifact.register',
          {
            artifact_id: promotedId,
            storage_root: 'task_staging',
            relative_path: relativePath,
            media_type: artifact.media_type,
            content_hash: `sha256:${createHash('sha256').update(served.bytes).digest('hex')}`,
            size_bytes: served.bytes.byteLength,
            producer_task_id: taskId,
            source_artifact_ids: [],
            validation_requirement: 'required',
          },
          this.clock(),
        ))
        promotedArtifactIds.push(promotedId)
      }
      const promotionRows = candidateArtifacts.map((artifact, index) => {
        const promotedId = promotedArtifactIds[index]
        return [
          branchId,
          artifact.artifact_id,
          promotedId ?? '',
          `candidate_${artifact.artifact_id}__from_branch_${branchId}`,
          'true',
          'validator_review_required',
        ].map(csvCell).join(',')
      })
      const promotionRelativePath = `branch-candidates/${branchId}/branch_promotions.csv`
      const promotionBytes = Buffer.from([
        'branch_id,source_artifact_id,candidate_artifact_id,candidate_name,candidate,gating',
        ...promotionRows,
        '',
      ].join('\n'), 'utf8')
      const promotionTarget = join(taskRoot, 'branch_promotions.csv')
      await writeFile(promotionTarget, promotionBytes, { mode: 0o600 })
      const promotionArtifactId = `art_branch_promotions_${suffix}`
      await parentProcessor.execute(projectCommand(
        parentCommandIdentity,
        `cmd_branch_merge_promotions_${suffix}`,
        'artifact.register',
        {
          artifact_id: promotionArtifactId,
          storage_root: 'task_staging',
          relative_path: promotionRelativePath,
          media_type: 'text/csv',
          content_hash: `sha256:${createHash('sha256').update(promotionBytes).digest('hex')}`,
          size_bytes: promotionBytes.byteLength,
          producer_task_id: taskId,
          source_artifact_ids: [],
          validation_requirement: 'required',
        },
        this.clock(),
      ))
      promotedArtifactIds.push(promotionArtifactId)
      await parentProcessor.execute(projectCommand(
        parentCommandIdentity,
        `cmd_branch_merge_complete_${suffix}`,
        'task.complete',
        {
          task_id: taskId,
          agent_id: agentId,
          attempt_id: attemptId,
          summary: 'Candidate branch artifacts were copied into an isolated parent staging lane; validator review remains required.',
          artifact_ids: promotedArtifactIds,
        },
        this.clock(),
      ))
    }

    if (input.action === 'merge_context' || input.action === 'merge_context_artifacts') {
      const parentContext = new RuntimeContextManager(parentStore, {
        clock: this.clock,
      })
      await parentContext.record({
        project_id: parentIdentity.project_id,
        run_id: parentIdentity.run_id,
        conversation_id: parentIdentity.conversation_id,
        correlation_id: parentIdentity.correlation_id,
        timestamp: this.clock(),
        visibility: 'conversation',
      }, {
        context_id: `ctx_branch_merge_${suffix}`,
        scope: 'conversation',
        kind: 'branch_note',
        title: `Branch merge · ${branchId}`,
        content: input.action === 'merge_context_artifacts'
          ? `Candidate context and ${promotedArtifactIds.length} artifact(s) from ${branchId} were merged. Parent outputs remain unchanged; validator review is still required.`
          : `Context from ${branchId} was merged into the conversation. Parent outputs remain unchanged.`,
        source: 'deterministic_tool_result',
        visible_to_roles: ['worker', 'orchestrator', 'data_auditor', 'reviewer'],
        source_event_ids: [],
        artifact_ids: promotedArtifactIds,
        gate_ids: [],
        tags: ['branch', 'merge', input.action === 'merge_context_artifacts' ? 'artifacts' : 'context'],
      })
    }

    await new RuntimeCommandProcessor(branchStore).execute(
      projectCommand(
        branchCommandIdentity,
        `cmd_branch_merge_${suffix}`,
        'branch.merge',
        {
          branch_id: branchId,
          parent_run_id: parentRunId,
          action: input.action,
          candidate_artifact_ids: input.candidate_artifact_ids,
          rationale: input.rationale,
        },
        this.clock(),
      ),
    )
    const status = input.action === 'discard'
      ? 'discarded'
      : input.action === 'merge_context'
        ? 'merged-context'
        : 'merged-context-artifacts'
    return {
      schema_version: 1,
      branch_id: branchId,
      parent_run_id: parentRunId,
      run_id: branch.run_id,
      action: input.action,
      status,
      candidate_artifact_ids: [...input.candidate_artifact_ids],
      promoted_artifact_ids: promotedArtifactIds,
      project: await this.getProject(),
    }
  }

  async selectRun(runId: string): Promise<BrowserProject> {
    const current = await this.getProject()
    if (!current.runs.some(run => run.run_id === runId)) {
      throw new BrowserNativeRunNotFoundError()
    }
    await this.workspace.setActiveRun(runId)
    return this.getProject()
  }

  async openEventStore(runId: string): Promise<FileEventStore> {
    const opened = await this.openRun(runId)
    return new FileEventStore(opened.run_root)
  }

  async openRun(runId: string) {
    // `workspace.openRun` validates the run manifest against the native
    // project identity. Avoid rebuilding the entire project projection here:
    // message and artifact requests are per-run operations, and rebuilding
    // every historical run made the composer appear to hang as the project
    // grew. Project-wide listing remains the responsibility of `getProject`.
    try {
      return await this.workspace.openRun(runId)
    } catch {
      throw new BrowserNativeRunNotFoundError()
    }
  }

  async readArtifact(
    runId: string,
    artifactId: string,
  ): Promise<{ bytes: Buffer; media_type: string } | undefined> {
    const opened = await this.openRun(runId)
    const store = new FileEventStore(opened.run_root)
    const state = (await store.read()).reduce(
      reduceRuntimeEvent,
      createInitialRuntimeState(),
    )
    const artifact = state.artifacts[artifactId]
    if (!artifact || artifact.run_id !== runId) return undefined
    const sourceRoot = artifact.storage_root === 'run_intermediate'
      ? join(opened.run_root, 'intermediate')
      : join(
          opened.run_root,
          'tasks',
          artifact.producer_task_id,
          'staging',
        )
    try {
      const bytes = await readFile(
        resolveWithinRoot(sourceRoot, artifact.relative_path),
      )
      return { bytes, media_type: artifact.media_type }
    } catch {
      return undefined
    }
  }
}

function projectCommand(
  identity: {
    project_id: string
    run_id: string
    conversation_id: string
    correlation_id: string
  },
  commandId: string,
  commandType: string,
  payload: unknown,
  timestamp: string,
) {
  return {
    schema_version: 1 as const,
    command_id: commandId,
    command_type: commandType,
    timestamp,
    project_id: identity.project_id,
    run_id: identity.run_id,
    conversation_id: identity.conversation_id,
    correlation_id: identity.correlation_id,
    idempotency_key: `browser-${commandId}`,
    visibility: 'project' as const,
    payload,
  }
}

function csvCell(value: string): string {
  return `"${value.replaceAll('"', '""')}"`
}
