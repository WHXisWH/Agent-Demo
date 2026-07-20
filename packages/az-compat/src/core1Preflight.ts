import { isAbsolute, resolve } from 'node:path'
import { runIdSchema, type NativeRunMode } from '@er-agent/protocol'
import { azCore1Manifest } from './core1Manifest.js'
import { loadAzCore1Pack } from './core1PackLoader.js'
import { createAzCore1TaskPlan } from './core1TaskPlan.js'

export type RPackageStatus = {
  name: string
  status: 'ready' | 'missing' | 'unknown'
}

export type RRuntimeInspection = {
  runtime:
    | { status: 'ready'; version: string }
    | { status: 'unavailable' }
  packages: RPackageStatus[]
}

export type RRuntimeProbe = {
  inspect(packageNames: readonly string[]): Promise<RRuntimeInspection>
}

export type AzCore1PrerequisiteReport = {
  schema_version: 1
  pack: { status: 'ready'; revision: string; asset_count: number }
  r_runtime: RRuntimeInspection['runtime']
  required_packages: RPackageStatus[]
  optional_packages: RPackageStatus[]
  execution:
    | { status: 'ready'; blockers: [] }
    | {
        status: 'blocked'
        blockers: Array<
          'r_runtime_unavailable' | 'required_r_packages_missing'
        >
      }
}

export class AzCore1PreparationError extends Error {
  constructor(readonly code: 'prerequisites_blocked' | 'invalid_execution_root') {
    super(`AZ Core 1 execution preparation failed: ${code}`)
    this.name = 'AzCore1PreparationError'
  }
}

export async function inspectAzCore1Prerequisites(
  packRoot: string,
  probe: RRuntimeProbe,
): Promise<AzCore1PrerequisiteReport> {
  const pack = await loadAzCore1Pack(packRoot)
  const packageNames = [
    ...azCore1Manifest.r_packages.required,
    ...azCore1Manifest.r_packages.optional,
  ]
  const inspection = await probe.inspect(packageNames)
  const statusByName = new Map(
    inspection.packages.map(item => [item.name, item.status]),
  )
  const requiredPackages = azCore1Manifest.r_packages.required.map(name => ({
    name,
    status: statusByName.get(name) ?? 'unknown' as const,
  }))
  const optionalPackages = azCore1Manifest.r_packages.optional.map(name => ({
    name,
    status: statusByName.get(name) ?? 'unknown' as const,
  }))
  const blockers: Array<
    'r_runtime_unavailable' | 'required_r_packages_missing'
  > = []
  if (inspection.runtime.status === 'unavailable') {
    blockers.push('r_runtime_unavailable')
  } else if (requiredPackages.some(item => item.status !== 'ready')) {
    blockers.push('required_r_packages_missing')
  }
  return {
    schema_version: 1,
    pack: {
      status: 'ready',
      revision: pack.revision,
      asset_count: pack.assets.length,
    },
    r_runtime: inspection.runtime,
    required_packages: requiredPackages,
    optional_packages: optionalPackages,
    execution: blockers.length === 0
      ? { status: 'ready', blockers: [] }
      : { status: 'blocked', blockers },
  }
}

export function prepareAzCore1Execution(
  report: AzCore1PrerequisiteReport,
  input: {
    run_id: string
    mode: NativeRunMode
    run_root: string
    source_root: string
  },
) {
  if (report.execution.status !== 'ready') {
    throw new AzCore1PreparationError('prerequisites_blocked')
  }
  const runId = runIdSchema.parse(input.run_id)
  if (!isAbsolute(input.run_root) || !isAbsolute(input.source_root)) {
    throw new AzCore1PreparationError('invalid_execution_root')
  }
  const request = {
    schema_version: 1 as const,
    run_id: runId,
    mode: input.mode,
    domain_pack_revision: report.pack.revision,
    entrypoint: azCore1Manifest.entrypoint.function_name,
    source_policy: 'read_only' as const,
    run_root: resolve(input.run_root),
    source_root: resolve(input.source_root),
    expected_artifacts: [...azCore1Manifest.required_artifacts],
    task_plan: createAzCore1TaskPlan(runId, input.mode),
  }
  return Object.freeze(request)
}
