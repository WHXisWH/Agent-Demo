import { createHash } from 'node:crypto'
import { copyFile, mkdir, readFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import {
  type PipelineRunner,
  type PipelineStudy,
} from './pipelineRunService.js'
import {
  WorkflowCoordinator,
  type WorkflowStageExecution,
  type WorkflowCoordinatorIdentity,
} from '@er-agent/runtime'
import { azCore1GateRegistry } from '@er-agent/az-compat'
import type { FileEventStore } from '@er-agent/runtime'
import type { WorkflowCoreId, WorkflowStatePayload } from '@er-agent/protocol'
import { resolveWithinRoot } from './artifactPath.js'
import {
  restoreGateDecisionEvidence,
  safeguardGateDecisionEvidence,
} from './gateEvidenceAuthority.js'

const primaryCoreNames: Record<WorkflowCoreId, string> = {
  core1: 'core1_understanding_data',
  core2: 'core2_individual_pk_pd_review',
  core3: 'core3_exposure_metrics',
  core4: 'core4_exposure_response_exploration',
  core5: 'core5_statistical_modeling',
  core6: 'core6_reporting_review',
}

export type AzWorkflowServiceOptions = {
  az_root: string
  studies: readonly PipelineStudy[]
  runner: PipelineRunner
  timeout_ms?: number
  clock?: () => string
}

/** Connects the durable coordinator to the real pinned AZ/R scaffold. */
export class AzWorkflowService {
  private readonly studies: Map<string, PipelineStudy>
  private readonly clock: () => string
  private readonly workflowTails = new Map<string, Promise<void>>()

  constructor(private readonly options: AzWorkflowServiceOptions) {
    this.studies = new Map(options.studies.map(study => [study.study_key, study]))
    this.clock = options.clock ?? (() => new Date().toISOString())
  }

  async start(
    eventStore: FileEventStore,
    identity: WorkflowCoordinatorIdentity,
    input: {
      workflow_id: string
      objective: string
      mode: 'formal' | 'evaluation'
      study_key: string
      target_core: number
      execution_policy: 'stepwise' | 'full_auto'
    },
  ) {
    const study = this.studies.get(input.study_key)
    if (!study) throw new Error(`Unknown prepared study: ${input.study_key}`)
    return this.coordinator(eventStore, identity, study).start({
      workflow_id: input.workflow_id,
      objective: input.objective,
      mode: input.mode,
      fixture: study.fixture,
      target_core: input.target_core,
      execution_policy: input.execution_policy,
    })
  }

  async runUntilPause(
    eventStore: FileEventStore,
    identity: WorkflowCoordinatorIdentity,
    workflowId: string,
    signal?: AbortSignal,
  ): Promise<WorkflowStatePayload> {
    return this.serialize(workflowId, () =>
      this.coordinator(eventStore, identity, undefined).runUntilPause(workflowId, signal))
  }

  async advance(eventStore: FileEventStore, identity: WorkflowCoordinatorIdentity, workflowId: string) {
    return this.serialize(workflowId, () =>
      this.coordinator(eventStore, identity, undefined).advance(workflowId))
  }

  async pause(eventStore: FileEventStore, identity: WorkflowCoordinatorIdentity, workflowId: string, reason: string) {
    return this.coordinator(eventStore, identity, undefined).pause(workflowId, reason)
  }

  async resume(eventStore: FileEventStore, identity: WorkflowCoordinatorIdentity, workflowId: string) {
    return this.coordinator(eventStore, identity, undefined).resume(workflowId)
  }

  async cancel(eventStore: FileEventStore, identity: WorkflowCoordinatorIdentity, workflowId: string, reason: string) {
    return this.coordinator(eventStore, identity, undefined).cancel(workflowId, reason)
  }

  async retry(eventStore: FileEventStore, identity: WorkflowCoordinatorIdentity, workflowId: string, coreId: WorkflowCoreId, rationale: string) {
    return this.coordinator(eventStore, identity, undefined).retry(workflowId, coreId, rationale)
  }

  coordinator(
    eventStore: FileEventStore,
    identity: WorkflowCoordinatorIdentity,
    study?: PipelineStudy,
  ): WorkflowCoordinator {
    return new WorkflowCoordinator({
      event_store: eventStore,
      identity,
      clock: this.clock,
      required_core1_gate_codes: azCore1GateRegistry.map(gate => gate.gate_id),
      runner: async input => {
        const selectedStudy = study ?? this.studyForWorkflow(eventStore, input.fixture)
        return this.executeStage(eventStore, selectedStudy, input)
      },
    })
  }

  private async serialize<T>(workflowId: string, operation: () => Promise<T>): Promise<T> {
    const previous = this.workflowTails.get(workflowId) ?? Promise.resolve()
    let release!: () => void
    const tail = new Promise<void>(resolve => { release = resolve })
    this.workflowTails.set(workflowId, tail)
    await previous
    try {
      return await operation()
    } finally {
      release()
      if (this.workflowTails.get(workflowId) === tail) {
        this.workflowTails.delete(workflowId)
      }
    }
  }

  private async executeStage(
    eventStore: FileEventStore,
    study: PipelineStudy,
    input: Parameters<NonNullable<ConstructorParameters<typeof WorkflowCoordinator>[0]['runner']>>[0],
  ): Promise<WorkflowStageExecution> {
    // AZ's stepwise scaffold intentionally reuses one run root so Core N can
    // consume Core N-1 outputs. Runtime artifacts are copied into the current
    // task staging lane before registration, preserving task ownership.
    const pipelineRoot = join(eventStore.rootDirectory, 'workflow', input.workflow_id, 'pipeline')
    const stageRoot = join(eventStore.rootDirectory, 'tasks', input.task_id, 'staging')
    await mkdir(pipelineRoot, { recursive: true, mode: 0o700 })
    await mkdir(stageRoot, { recursive: true, mode: 0o700 })
    if (input.core_id === 'core2') {
      await safeguardGateDecisionEvidence(
        eventStore.rootDirectory,
        input.workflow_id,
      )
    }
    let result: Awaited<ReturnType<PipelineRunner>>
    try {
      result = await this.options.runner({
        az_root: this.options.az_root,
        study_root: study.study_root,
        run_root: pipelineRoot,
        fixture: study.fixture,
        stop_after_core: Number(input.core_id.slice(4)),
        timeout_ms: this.options.timeout_ms ?? 900_000,
        signal: input.signal,
        run_bio_artifact_builder: true,
        run_artifact_contract_validator: input.core_id === 'core6',
      })
    } finally {
      if (input.core_id === 'core2') {
        await restoreGateDecisionEvidence(
          eventStore.rootDirectory,
          input.workflow_id,
        )
      }
    }
    if (result.status !== 'completed') {
      return {
        execution_status: 'failed',
        validator_status: 'unknown',
        auditor_status: 'unknown',
        formal_release: 'blocked',
        reason: result.status === 'cancelled'
          ? `AZ/R execution cancelled: ${result.reason}`
          : `AZ/R execution failed: ${result.code}`,
        artifacts: [],
      }
    }
    const primary = result.pipeline_status.find(row => row.core === primaryCoreNames[input.core_id])
    const auditor = result.pipeline_status.find(row => row.core === `${input.core_id}_data_auditor`)
    const executionStatus = normalizeExecutionStatus(primary?.status)
    const auditorStatus = normalizeAuditorStatus(auditor?.status)
    const validatorStatus = result.artifact_contract_validator_status === 'passed'
      ? 'passed' as const
      : result.bio_artifact_builder_status === 'passed'
        ? 'needs_review' as const
        : 'unknown' as const
    const formalRelease = input.mode === 'formal'
      ? 'blocked' as const
      : executionStatus === 'ran' && auditorStatus === 'passed'
        ? 'evaluation_only' as const
        : executionStatus === 'ran_after_block_for_scaffold_eval'
          ? 'evaluation_only' as const
          : 'blocked' as const
    const declaredArtifactPaths = new Set([
      ...(primary?.artifacts ?? []),
      ...(auditor?.artifacts ?? []),
      'pipeline_status.csv',
      'outputs/workflow_status.json',
      'outputs/artifact_manifest.csv',
      'outputs/validation_summary.csv',
      'outputs/audit_bundle.json',
      'review_packet/index.html',
      'decisions/review_gates.csv',
      'decisions/decision_log.csv',
      'artifact_contract_validation.csv',
    ])
    const stageArtifacts = result.artifacts.filter(artifact =>
      declaredArtifactPaths.has(artifact.relative_path) ||
      [...declaredArtifactPaths].some(path =>
        path.endsWith(`/${artifact.relative_path}`) ||
        path.endsWith(`\\${artifact.relative_path}`)) ||
      isOwnedByStage(artifact.relative_path, input.core_id))
    const artifacts = await Promise.all(stageArtifacts.map(async artifact => {
      const source = resolveWithinRoot(pipelineRoot, artifact.relative_path)
      const target = resolveWithinRoot(stageRoot, artifact.relative_path)
      await mkdir(dirname(target), { recursive: true, mode: 0o700 })
      await copyFile(source, target)
      const bytes = await readFile(target)
      const digest = createHash('sha256').update(bytes).digest('hex')
      return {
        artifact_id: `art_wfl_${createHash('sha256').update(`${input.workflow_id}:${input.core_id}:${input.attempt}:${artifact.relative_path}`).digest('hex').slice(0, 24)}`,
        storage_root: 'task_staging' as const,
        relative_path: artifact.relative_path,
        media_type: artifact.media_type,
        content_hash: `sha256:${digest}`,
        size_bytes: bytes.byteLength,
        validation_requirement: 'required' as const,
      }
    }))
    const reason = safeStageReason(input.core_id, executionStatus, auditorStatus)
    return {
      execution_status: executionStatus,
      validator_status: validatorStatus,
      auditor_status: auditorStatus,
      formal_release: formalRelease,
      ...(reason ? { reason } : {}),
      artifacts,
      ...(input.core_id === 'core1'
        ? {
            gates: azCore1GateRegistry.map(gate => ({
              gate_code: gate.gate_id,
              prompt: gate.prompt,
              blocking: true,
              options: gate.options,
            })),
          }
        : {}),
    }
  }

  private studyForWorkflow(eventStore: FileEventStore, fixture: string): PipelineStudy {
    const study = [...this.studies.values()].find(candidate => candidate.fixture === fixture)
    if (!study) throw new Error(`No prepared study is configured for ${fixture}`)
    return study
  }
}

/**
 * AZ status rows contain the authority handoff files, but plot manifests are
 * allowed to reference stage-local figures without repeating every PNG in the
 * status row. Register the complete bounded stage directory so generated
 * figures remain visible, while excluding source data and later Core outputs.
 * Core 1 also owns the reproducibility config and analysis sources established
 * for the shared stepwise pipeline root.
 */
function isOwnedByStage(
  relativePath: string,
  coreId: WorkflowCoreId,
): boolean {
  const coreNumber = Number(coreId.slice(4))
  const stageNumber = String(coreNumber).padStart(2, '0')
  const stageName = primaryCoreNames[coreId].replace(/^core[1-6]_/, '')
  const stageRoot = `${stageNumber}_${stageName}`
  if (
    relativePath.startsWith(`intermediate/${stageRoot}/`) ||
    relativePath.startsWith(`outputs/${stageRoot}/`)
  ) return true
  return coreId === 'core1' && (
    relativePath.startsWith('config/') ||
    relativePath.startsWith('analysis/')
  )
}

function safeStageReason(
  coreId: WorkflowCoreId,
  executionStatus: WorkflowStageExecution['execution_status'],
  auditorStatus: WorkflowStageExecution['auditor_status'],
): string {
  if (auditorStatus === 'blocked' || executionStatus === 'blocked_by_auditor') {
    return `Data Auditor blocked the ${coreId.toUpperCase()} handoff on a Critical aggregate finding. Resolve or document the finding before formal downstream release.`
  }
  if (executionStatus === 'blocked_by_missing_source') {
    return `The ${coreId.toUpperCase()} handoff is blocked by a missing required source. Provide or resolve the source before formal release.`
  }
  if (executionStatus === 'failed') {
    return `AZ/R execution failed for ${coreId.toUpperCase()}. Inspect the durable process terminal event before retrying.`
  }
  if (executionStatus === 'ran_after_block_for_scaffold_eval') {
    return `${coreId.toUpperCase()} ran only as scaffold evaluation after an upstream Data Auditor block; formal release remains withheld.`
  }
  return `${coreId.toUpperCase()} output was recorded; builder-owned validator review remains pending.`
}

function normalizeExecutionStatus(status: string | undefined): WorkflowStageExecution['execution_status'] {
  switch ((status ?? '').toLowerCase()) {
    case 'ran': return 'ran'
    case 'ran_after_block_for_scaffold_eval': return 'ran_after_block_for_scaffold_eval'
    case 'needs_review': return 'needs_review'
    case 'blocked_by_missing_source': return 'blocked_by_missing_source'
    case 'blocked_by_auditor': return 'blocked_by_auditor'
    case 'failed': return 'failed'
    default: return 'unknown'
  }
}

function normalizeAuditorStatus(status: string | undefined): WorkflowStageExecution['auditor_status'] {
  const value = (status ?? '').toLowerCase()
  if (value.includes('block')) return 'blocked'
  if (value.includes('review')) return 'needs_review'
  if (value === 'ran') return 'passed'
  return 'unknown'
}
