import {
  newRuntimeEventSchema,
  type RuntimeEvent,
} from '@er-agent/protocol'
import type { RProcessResult } from '@er-agent/tool-runtime'
import { RuntimeInvariantError } from './errors.js'
import type { EventStore } from './fileEventStore.js'

export type ProcessExecutor = {
  readonly outputLimitBytes: number
  execute(input: {
    cwd: string
    args: readonly string[]
    timeout_ms: number
    signal?: AbortSignal
  }): Promise<RProcessResult>
}

export type ProcessTool = {
  name:
    | 'az_core1_builder'
    | 'az_core1_data_auditor'
    | 'az_core12_evaluation'
  version: '1'
}

export type ProcessJournalInvariantCode =
  | 'duplicate_execution'
  | 'task_authority_missing'
  | 'attempt_not_active'
  | 'tool_not_authorized'
  | 'terminal_without_start'
  | 'duplicate_terminal'
  | 'terminal_causation_mismatch'
  | 'execution_envelope_mismatch'

export class ProcessJournalInvariantError extends RuntimeInvariantError {
  constructor(readonly code: ProcessJournalInvariantCode) {
    super(`Process journal invariant failed: ${code}`)
    this.name = 'ProcessJournalInvariantError'
  }
}

type ProcessStartedEvent = Extract<
  RuntimeEvent,
  { event_type: 'process.execution_started' }
>

type ProcessTerminalEvent = Extract<
  RuntimeEvent,
  { event_type: 'process.execution_terminal' }
>

export type ProcessJournalReplay = {
  executions: Array<{
    execution_id: string
    status: 'in_flight' | 'completed' | 'failed' | 'cancelled'
    started_event: ProcessStartedEvent
    terminal_event?: ProcessTerminalEvent
  }>
}

export type RuntimeProcessJournalOptions = {
  event_id_factory: () => string
  clock: () => string
}

export class RuntimeProcessJournal {
  private operationTail: Promise<void> = Promise.resolve()

  constructor(
    private readonly eventStore: EventStore,
    private readonly executor: ProcessExecutor,
    private readonly options: RuntimeProcessJournalOptions,
  ) {}

  execute(input: {
    execution_id: string
    project_id: string
    run_id: string
    conversation_id: string
    task_id: string
    agent_id: string
    attempt_id: string
    correlation_id: string
    tool: ProcessTool
    cwd: string
    args: readonly string[]
    timeout_ms: number
    signal?: AbortSignal
  }): Promise<{
    process_result: RProcessResult
    started_event: ProcessStartedEvent
    terminal_event: ProcessTerminalEvent
  }> {
    return this.enqueue(async () => {
      const events = await this.eventStore.read()
      const replay = validateReplay(events)
      if (
        replay.executions.some(
          execution => execution.execution_id === input.execution_id,
        )
      ) {
        throw new ProcessJournalInvariantError('duplicate_execution')
      }
      requireInputAuthority(events, input)

      const started = await this.eventStore.append(
        newRuntimeEventSchema.parse({
          schema_version: 1,
          event_id: this.options.event_id_factory(),
          event_type: 'process.execution_started',
          timestamp: this.options.clock(),
          project_id: input.project_id,
          run_id: input.run_id,
          conversation_id: input.conversation_id,
          task_id: input.task_id,
          agent_id: input.agent_id,
          correlation_id: input.correlation_id,
          visibility: 'internal',
          payload: {
            execution_id: input.execution_id,
            attempt_id: input.attempt_id,
            tool: input.tool,
            timeout_ms: input.timeout_ms,
            max_output_bytes: this.executor.outputLimitBytes,
          },
        }),
      )
      if (started.event_type !== 'process.execution_started') {
        throw new ProcessJournalInvariantError('execution_envelope_mismatch')
      }

      let processResult: RProcessResult
      try {
        processResult = await this.executor.execute({
          cwd: input.cwd,
          args: input.args,
          timeout_ms: input.timeout_ms,
          ...(input.signal ? { signal: input.signal } : {}),
        })
      } catch {
        processResult = {
          status: 'failed',
          code: 'spawn_failed',
          exit_code: null,
          stdout: '',
          stderr: '',
        }
      }

      const terminal = await this.eventStore.append(
        newRuntimeEventSchema.parse({
          schema_version: 1,
          event_id: this.options.event_id_factory(),
          event_type: 'process.execution_terminal',
          timestamp: this.options.clock(),
          project_id: input.project_id,
          run_id: input.run_id,
          conversation_id: input.conversation_id,
          task_id: input.task_id,
          agent_id: input.agent_id,
          correlation_id: input.correlation_id,
          causation_id: started.event_id,
          visibility: 'internal',
          payload: terminalPayload(input.execution_id, processResult),
        }),
      )
      if (terminal.event_type !== 'process.execution_terminal') {
        throw new ProcessJournalInvariantError('execution_envelope_mismatch')
      }
      return {
        process_result: processResult,
        started_event: started,
        terminal_event: terminal,
      }
    })
  }

  replay(): Promise<ProcessJournalReplay> {
    return this.enqueue(async () => validateReplay(await this.eventStore.read()))
  }

  private enqueue<Result>(operation: () => Promise<Result>): Promise<Result> {
    const queued = this.operationTail.then(operation)
    this.operationTail = queued.then(
      () => undefined,
      () => undefined,
    )
    return queued
  }
}

function terminalPayload(
  executionId: string,
  result: RProcessResult,
) {
  const observation = {
    execution_id: executionId,
    stdout_bytes: Buffer.byteLength(result.stdout, 'utf8'),
    stderr_bytes: Buffer.byteLength(result.stderr, 'utf8'),
  }
  if (result.status === 'completed') {
    return { ...observation, status: 'completed' as const, exit_code: 0 as const }
  }
  if (result.status === 'failed') {
    return {
      ...observation,
      status: 'failed' as const,
      code: result.code,
      exit_code: result.exit_code,
    }
  }
  return {
    ...observation,
    status: 'cancelled' as const,
    reason: result.reason,
  }
}

function requireInputAuthority(
  events: readonly RuntimeEvent[],
  input: {
    project_id: string
    run_id: string
    conversation_id: string
    task_id: string
    agent_id: string
    attempt_id: string
    correlation_id: string
    tool: ProcessTool
  },
): void {
  const taskCreated = events.find(event =>
    event.event_type === 'task.created' &&
    event.task_id === input.task_id &&
    sameBaseEnvelope(event, input),
  )
  if (taskCreated?.event_type !== 'task.created' || !taskCreated.payload.task_packet) {
    throw new ProcessJournalInvariantError('task_authority_missing')
  }
  const taskStarted = events.find(event =>
    event.event_type === 'task.started' &&
    event.task_id === input.task_id &&
    event.agent_id === input.agent_id &&
    event.correlation_id === input.correlation_id &&
    event.payload.attempt_id === input.attempt_id &&
    sameBaseEnvelope(event, input),
  )
  if (!taskStarted) {
    throw new ProcessJournalInvariantError('attempt_not_active')
  }
  if (events.some(event =>
    event.stream_position > taskStarted.stream_position &&
    event.task_id === input.task_id &&
    (
      event.event_type === 'task.completed' ||
      event.event_type === 'task.cancelled'
    ),
  )) {
    throw new ProcessJournalInvariantError('attempt_not_active')
  }
  if (!taskCreated.payload.task_packet.allowed_tools.some(tool =>
    tool.name === input.tool.name && tool.version === input.tool.version,
  )) {
    throw new ProcessJournalInvariantError('tool_not_authorized')
  }
}

function validateReplay(events: readonly RuntimeEvent[]): ProcessJournalReplay {
  const starts = new Map<string, ProcessStartedEvent>()
  const terminals = new Map<string, ProcessTerminalEvent>()
  const orderedStarts: ProcessStartedEvent[] = []
  for (let index = 0; index < events.length; index += 1) {
    const event = events[index]!
    if (event.event_type === 'process.execution_started') {
      const executionId = event.payload.execution_id
      if (starts.has(executionId)) {
        throw new ProcessJournalInvariantError('duplicate_execution')
      }
      requireInputAuthority(events.slice(0, index), {
        project_id: event.project_id,
        run_id: event.run_id,
        conversation_id: event.conversation_id,
        task_id: event.task_id,
        agent_id: event.agent_id,
        attempt_id: event.payload.attempt_id,
        correlation_id: event.correlation_id,
        tool: event.payload.tool,
      })
      starts.set(executionId, event)
      orderedStarts.push(event)
      continue
    }
    if (event.event_type !== 'process.execution_terminal') continue
    const executionId = event.payload.execution_id
    const start = starts.get(executionId)
    if (!start) {
      throw new ProcessJournalInvariantError('terminal_without_start')
    }
    if (terminals.has(executionId)) {
      throw new ProcessJournalInvariantError('duplicate_terminal')
    }
    if (event.causation_id !== start.event_id) {
      throw new ProcessJournalInvariantError('terminal_causation_mismatch')
    }
    if (!sameExecutionEnvelope(start, event)) {
      throw new ProcessJournalInvariantError('execution_envelope_mismatch')
    }
    terminals.set(executionId, event)
  }
  return {
    executions: orderedStarts.map(start => {
      const terminal = terminals.get(start.payload.execution_id)
      return {
        execution_id: start.payload.execution_id,
        status: terminal?.payload.status ?? 'in_flight',
        started_event: start,
        ...(terminal ? { terminal_event: terminal } : {}),
      }
    }),
  }
}

function sameBaseEnvelope(
  event: Pick<RuntimeEvent, 'project_id' | 'run_id' | 'conversation_id'>,
  expected: {
    project_id: string
    run_id: string
    conversation_id: string
  },
): boolean {
  return event.project_id === expected.project_id &&
    event.run_id === expected.run_id &&
    event.conversation_id === expected.conversation_id
}

function sameExecutionEnvelope(
  start: ProcessStartedEvent,
  terminal: ProcessTerminalEvent,
): boolean {
  return sameBaseEnvelope(start, terminal) &&
    start.task_id === terminal.task_id &&
    start.agent_id === terminal.agent_id &&
    start.correlation_id === terminal.correlation_id
}
