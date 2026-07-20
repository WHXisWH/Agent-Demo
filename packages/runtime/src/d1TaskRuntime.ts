import {
  canonicalRelativePathSchema,
  d1ContextFactSchema,
  d1TaskPacketSchema,
  type D1ContextFact,
  type D1TaskPacket,
  type D1ToolGrant,
} from '@er-agent/protocol'
import { RuntimeInvariantError } from './errors.js'
import type { RuntimeState, TaskState } from './state.js'

export type D1CapabilityRequest = {
  tool?: D1ToolGrant
  write_path?: string
}

export type D1CapabilityDecision =
  | { allowed: true }
  | {
      allowed: false
      reason: 'tool_not_allowed' | 'write_scope_denied'
    }

export type D1TaskContext = {
  task_packet: D1TaskPacket
  facts: D1ContextFact[]
  artifact_ids: string[]
}

export function selectNextD1Task(
  state: RuntimeState,
  packetInputs: readonly D1TaskPacket[],
): D1TaskPacket | null {
  const packets = packetInputs.map(packet => d1TaskPacketSchema.parse(packet))
  const packetIds = new Set<string>()
  for (const packet of packets) {
    if (packetIds.has(packet.task_id)) {
      throw new RuntimeInvariantError(
        `Duplicate D1 task packet: ${packet.task_id}`,
      )
    }
    packetIds.add(packet.task_id)
    const task = state.tasks[packet.task_id]
    if (!task || !packetMatchesTask(packet, task)) {
      throw new RuntimeInvariantError(
        `D1 task packet does not match durable task: ${packet.task_id}`,
      )
    }
  }

  if (Object.values(state.tasks).some(task => task.status === 'running')) {
    return null
  }

  const packetRunIds = new Set(
    packets.map(packet => state.tasks[packet.task_id]!.run_id),
  )
  if (
    Object.values(state.gates).some(
      gate =>
        packetRunIds.has(gate.run_id) &&
        gate.blocking &&
        gate.status === 'pending',
    )
  ) {
    return null
  }

  const runnable = packets.filter(packet => {
    const task = state.tasks[packet.task_id]!
    const run = state.runs[task.run_id]
    return (
      run?.status === 'active' &&
      task.status === 'pending' &&
      packet.dependency_task_ids.every(
        dependencyId => state.tasks[dependencyId]?.status === 'completed',
      )
    )
  })
  runnable.sort((left, right) => left.task_id.localeCompare(right.task_id))
  return runnable[0] ? structuredClone(runnable[0]) : null
}

export function authorizeD1TaskCapability(
  packetInput: D1TaskPacket,
  request: D1CapabilityRequest,
): D1CapabilityDecision {
  const packet = d1TaskPacketSchema.parse(packetInput)
  if (
    request.tool &&
    !packet.allowed_tools.some(
      grant =>
        grant.name === request.tool?.name &&
        grant.version === request.tool.version,
    )
  ) {
    return { allowed: false, reason: 'tool_not_allowed' }
  }
  if (request.write_path !== undefined) {
    const parsedPath = canonicalRelativePathSchema.safeParse(request.write_path)
    if (
      !parsedPath.success ||
      !packet.write_scopes.some(scope => parsedPath.data.startsWith(scope))
    ) {
      return { allowed: false, reason: 'write_scope_denied' }
    }
  }
  return { allowed: true }
}

export function assembleD1TaskContext(
  packetInput: D1TaskPacket,
  factInputs: readonly D1ContextFact[],
): D1TaskContext {
  const packet = d1TaskPacketSchema.parse(packetInput)
  const visibleFacts = factInputs
    .map(fact => d1ContextFactSchema.parse(fact))
    .filter(fact => fact.visible_to_roles.includes(packet.role))

  for (const fact of visibleFacts) {
    if (
      fact.artifact_ids.some(
        artifactId => !packet.input_artifact_ids.includes(artifactId),
      )
    ) {
      throw new RuntimeInvariantError(
        `D1 task context contains an undeclared artifact reference: ${fact.fact_id}`,
      )
    }
  }

  const artifactIds = [
    ...new Set(visibleFacts.flatMap(fact => fact.artifact_ids)),
  ]
  const characterCount = visibleFacts.reduce(
    (total, fact) => total + fact.text.length,
    0,
  )
  if (
    visibleFacts.length > packet.context_budget.max_facts ||
    characterCount > packet.context_budget.max_characters ||
    artifactIds.length > packet.context_budget.max_artifact_refs
  ) {
    throw new RuntimeInvariantError(
      `D1 task context exceeds the context budget: ${packet.task_id}`,
    )
  }

  return {
    task_packet: structuredClone(packet),
    facts: structuredClone(visibleFacts),
    artifact_ids: artifactIds,
  }
}

function packetMatchesTask(packet: D1TaskPacket, task: TaskState): boolean {
  return (
    task.task_packet !== undefined &&
    JSON.stringify(packet) === JSON.stringify(task.task_packet) &&
    packet.objective === task.objective &&
    packet.role === task.role &&
    packet.parent_task_id === task.parent_task_id &&
    packet.dependency_task_ids.length === task.dependency_task_ids.length &&
    packet.dependency_task_ids.every(
      (dependencyId, index) => dependencyId === task.dependency_task_ids[index],
    )
  )
}
