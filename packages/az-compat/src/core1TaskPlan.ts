import { createHash } from 'node:crypto'
import {
  d1TaskPacketSchema,
  runIdSchema,
  type D1TaskPacket,
  type NativeRunMode,
} from '@er-agent/protocol'
import { azCore1Manifest } from './core1Manifest.js'

export type AzCore1ArtifactBinding = {
  artifact_id: string
  relative_path: string
  producer_task_id: string
}

const auditorArtifactPaths = new Set([
  'intermediate/01_understanding_data/core1_review_findings.csv',
  'intermediate/audit/data_quality_audit_events.csv',
])

export function createAzCore1TaskPlan(
  runIdInput: string,
  mode: NativeRunMode,
) {
  const runId = runIdSchema.parse(runIdInput)
  const coordinatorId = taskId(runId, 'orchestrator')
  const builderId = taskId(runId, 'builder')
  const auditorId = taskId(runId, 'data_auditor')
  const artifacts: AzCore1ArtifactBinding[] =
    azCore1Manifest.required_artifacts.map(relativePath => ({
      artifact_id: artifactId(runId, relativePath),
      relative_path: relativePath,
      producer_task_id: auditorArtifactPaths.has(relativePath)
        ? auditorId
        : builderId,
    }))
  const builderArtifacts = artifacts.filter(
    artifact => artifact.producer_task_id === builderId,
  )
  const taskPackets: D1TaskPacket[] = [
    d1TaskPacketSchema.parse({
      schema_version: 1,
      task_id: coordinatorId,
      role: 'orchestrator',
      objective: 'Release the verified AZ Core 1 authority plan.',
      completion_criteria: [
        'Release only the declared builder and Data Auditor task packets.',
      ],
      dependency_task_ids: [],
      input_artifact_ids: [],
      allowed_tools: [],
      write_scopes: [],
      context_budget: {
        max_facts: 16,
        max_characters: 16_384,
        max_artifact_refs: 0,
      },
    }),
    d1TaskPacketSchema.parse({
      schema_version: 1,
      task_id: builderId,
      parent_task_id: coordinatorId,
      role: 'worker',
      objective: mode === 'formal'
        ? 'Execute the verified builder-owned AZ Core 1 path for formal evidence.'
        : 'Execute the verified builder-owned AZ Core 1 path as evaluation evidence.',
      completion_criteria: [
        `Invoke ${azCore1Manifest.entrypoint.function_name} through the declared tool.`,
        'Return only registered artifacts from the expected Core 1 manifest.',
        'Do not claim validator or gate acceptance from model output.',
      ],
      dependency_task_ids: [coordinatorId],
      input_artifact_ids: [],
      allowed_tools: [{ name: 'az_core1_builder', version: '1' }],
      write_scopes: ['config/', 'analysis/', 'intermediate/', 'outputs/'],
      context_budget: {
        max_facts: 64,
        max_characters: 65_536,
        max_artifact_refs: 0,
      },
    }),
    d1TaskPacketSchema.parse({
      schema_version: 1,
      task_id: auditorId,
      parent_task_id: coordinatorId,
      role: 'data_auditor',
      objective: 'Audit Core 1 evidence without changing builder-owned output.',
      completion_criteria: [
        'Invoke only the declared read-only Data Auditor tool.',
        'Record findings separately from builder artifacts and validator state.',
      ],
      dependency_task_ids: [builderId],
      input_artifact_ids: builderArtifacts.map(artifact => artifact.artifact_id),
      allowed_tools: [{ name: 'az_core1_data_auditor', version: '1' }],
      write_scopes: [
        'intermediate/01_understanding_data/',
        'intermediate/audit/',
      ],
      context_budget: {
        max_facts: 64,
        max_characters: 65_536,
        max_artifact_refs: builderArtifacts.length,
      },
    }),
  ]
  return {
    schema_version: 1 as const,
    run_id: runId,
    mode,
    domain_pack_revision: azCore1Manifest.revision,
    source_policy: 'read_only' as const,
    release_order: [
      'orchestrator',
      'builder',
      'validators',
      'data_auditor',
      'human_gates',
    ] as const,
    task_packets: taskPackets,
    artifacts,
    validator_assets: azCore1Manifest.assets
      .filter(asset => asset.role === 'validator')
      .map(asset => asset.path),
    gates: azCore1Manifest.gates.map(gate => ({ ...gate })),
  }
}

function taskId(runId: string, role: string): string {
  return `tsk_core1_${role}_${digest(`${runId}:${role}`)}`
}

function artifactId(runId: string, relativePath: string): string {
  return `art_core1_${digest(`${runId}:${relativePath}`)}`
}

function digest(value: string): string {
  return createHash('sha256').update(value).digest('hex').slice(0, 20)
}
