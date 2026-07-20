import type { CanonicalModelRequest, D1TaskPacket } from '@er-agent/protocol'
import {
  azCore1BuilderV1Definition,
} from './core1BuilderTool.js'

export type AzToolRegistryEntry = {
  name: string
  version: '1'
  definition: CanonicalModelRequest['tools'][number]
  allowed_roles: readonly D1TaskPacket['role'][]
  write_scopes: readonly string[]
  executor: 'pinned_az_r' | 'workflow_coordinator' | 'governed_fs'
  evidence_contract: readonly string[]
}

export const localDataSearchV1Definition:
CanonicalModelRequest['tools'][number] = {
  name: 'local_data_search',
  version: '1',
  description:
    'Search and preview files inside the prepared local study data workspace to locate datasets and understand their structure. Read-only. Provide a natural-language query; the workspace root is bound by the server and is never a caller argument.',
  input_schema: {
    type: 'object',
    properties: {
      query: {
        type: 'string',
        description:
          'What to look for in the local data workspace, e.g. "PK concentration files", "subject demographics", or "everything" to list the workspace.',
      },
    },
    required: ['query'],
    additionalProperties: false,
  },
}

export const azCore1WorkflowStartV1Definition:
CanonicalModelRequest['tools'][number] = {
  name: 'az_core1_workflow_start',
  version: '1',
  description:
    'Start the durable AZ workflow at Core 1, run the governed Builder, Validator, and Data Auditor stages, then stop for typed Core 1 Gate decisions without starting Core 2.',
  input_schema: {
    type: 'object',
    properties: {
      stage: { type: 'string', enum: ['core1'] },
    },
    required: ['stage'],
    additionalProperties: false,
  },
}

/** Canonical executable-tool registry. Runtime task packets must refer here. */
export const azToolRegistry: readonly AzToolRegistryEntry[] = [
  {
    name: 'az_core1_workflow_start',
    version: '1',
    definition: azCore1WorkflowStartV1Definition,
    allowed_roles: ['worker'],
    write_scopes: ['config/', 'analysis/', 'intermediate/', 'outputs/'],
    executor: 'workflow_coordinator',
    evidence_contract: [
      'Core 1 Builder artifacts',
      'Validator outcome',
      'Data Auditor outcome',
      'four typed durable Core 1 Gates',
      'Core 2 not started',
    ],
  },
  {
    name: 'az_core1_builder',
    version: '1',
    definition: azCore1BuilderV1Definition,
    allowed_roles: ['worker'],
    write_scopes: ['config/', 'analysis/', 'intermediate/', 'outputs/'],
    executor: 'pinned_az_r',
    evidence_contract: ['pipeline_status.csv', 'outputs/manifest.json', 'Core 1 artifact hashes'],
  },
  {
    name: 'az_core1_data_auditor',
    version: '1',
    definition: {
      name: 'az_core1_data_auditor',
      version: '1',
      description: 'Validate the deterministic Core 1 evidence and emit structured findings.',
      input_schema: {
        type: 'object',
        properties: { stage: { type: 'string', enum: ['core1_audit'] } },
        required: ['stage'],
        additionalProperties: false,
      },
    },
    allowed_roles: ['data_auditor'],
    write_scopes: [],
    executor: 'pinned_az_r',
    evidence_contract: ['data_quality_findings.csv', 'core1_review_findings.csv'],
  },
  {
    name: 'local_data_search',
    version: '1',
    definition: localDataSearchV1Definition,
    allowed_roles: ['worker'],
    write_scopes: [],
    executor: 'governed_fs',
    evidence_contract: [
      'relative file listing',
      'file sizes',
      'bounded structural preview',
    ],
  },
] as const

export function findAzTool(name: string, version = '1'):
  AzToolRegistryEntry | undefined {
  return azToolRegistry.find(tool => tool.name === name && tool.version === version)
}

export function assertAzToolGrant(
  packet: Pick<D1TaskPacket, 'role' | 'allowed_tools' | 'write_scopes'>,
  name: string,
  version: '1',
): AzToolRegistryEntry {
  const tool = findAzTool(name, version)
  if (!tool) throw new Error(`Unregistered AZ tool: ${name}@${version}`)
  if (!tool.allowed_roles.includes(packet.role)) {
    throw new Error(`AZ tool role grant denied: ${name}@${version}/${packet.role}`)
  }
  if (!packet.allowed_tools.some(grant => grant.name === name && grant.version === version)) {
    throw new Error(`AZ tool is not declared in the task packet: ${name}@${version}`)
  }
  for (const scope of tool.write_scopes) {
    if (!packet.write_scopes.some(granted => granted === scope || granted.startsWith(scope))) {
      throw new Error(`AZ tool write scope is not granted: ${name}@${version}/${scope}`)
    }
  }
  return tool
}
