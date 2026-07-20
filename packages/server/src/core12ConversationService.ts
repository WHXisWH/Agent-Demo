import { createHash, randomUUID } from 'node:crypto'
import {
  assertAzToolGrant,
  localDataSearchV1Definition,
} from '@er-agent/az-compat'
import {
  AuditedModelGateway,
  D0SyntheticOnlyPolicy,
  type ModelAdapter,
} from '@er-agent/model-gateway'
import {
  browserConversationMessageRequestSchema,
  browserConversationStudySchema,
  canonicalModelRequestSchema,
  d1TaskPacketSchema,
  type BrowserConversationLaunch,
  type BrowserConversationStudy,
  type CanonicalModelRequest,
  type CanonicalModelStreamEvent,
  type D1TaskPacket,
} from '@er-agent/protocol'
import {
  D0SyntheticLoop,
  RuntimeCommandProcessor,
  RuntimeContextManager,
  RuntimeModelJournal,
  createInitialRuntimeState,
  reduceRuntimeEvent,
} from '@er-agent/runtime'
import type { BrowserProjectService } from './browserProjectService.js'
import type { PipelineStudy } from './pipelineRunService.js'
import { ConversationStreamHub } from './conversationStreamHub.js'
import {
  AzCore1WorkflowStartToolRuntime,
  azCore1WorkflowStartV1Definition,
} from './core1WorkflowStartTool.js'
import { LocalDataSearchToolRuntime } from './localDataSearchTool.js'
import type { AzWorkflowService } from './workflowService.js'

const TOOL_NAME = 'az_core1_workflow_start'
const TOOL_VERSION = '1'
const DEFAULT_TIMEOUT_MS = 180_000

const SYSTEM_INSTRUCTION = [
  'Act only as the governed coordinator for the first step of a prepared synthetic AZ workflow.',
  'Call az_core1_workflow_start exactly once with {"stage":"core1"}.',
  'Study data and filesystem paths are bound locally and must not be requested or emitted.',
  'After the tool returns, explain that Core 1 evidence reached review, name the Validator and Data Auditor disposition, and state that Core 2 has not started.',
  'The user must submit every typed Core 1 Gate decision before the durable coordinator can independently authorize and start Core 2.',
  'The Builder, Validator, Data Auditor, durable Gate records, and coordinator state—not model output—establish correctness.',
].join(' ')

export type Core12ConversationServiceOptions = {
  project_service: BrowserProjectService
  studies: readonly PipelineStudy[]
  az_root: string
  model_adapter: ModelAdapter
  workflow_service: AzWorkflowService
  explicit_secrets?: readonly string[]
  timeout_ms?: number
  clock?: () => string
  create_id_suffix?: () => string
  stream_hub?: ConversationStreamHub
}

export type Core12ConversationErrorCode =
  | 'unknown_study'
  | 'evaluation_mode_required'
  | 'run_busy'
  | 'run_blocked_by_gate'
  | 'run_already_has_workflow'

export type ConversationIntent =
  | 'chat'
  | 'run'
  | 'revision'
  | 'clarify'
  | 'discover'
  // `confirm_run` is never returned by the deterministic regex classifier. It
  // is produced only by the model-backed resolver when the model reads a
  // message as a run but the run-safety whitelist is not met — the user is
  // asked to confirm before any real analysis starts.
  | 'confirm_run'

export type ModelIntentLabel = 'run' | 'discover' | 'revision' | 'chat'

export function classifyConversationIntent(message: string): ConversationIntent {
  const normalized = message.trim().toLowerCase()
  // Questions about locating or inspecting local data files run the governed
  // read-only file search rather than a plain evidence answer.
  const dataDiscovery =
    /\b(?:where|find|locate|which|list|show|what)\b/u.test(normalized) &&
    /\b(?:file|files|dataset|datasets|data|csv|column|columns|folder|directory|path)\b/u.test(normalized)
  const chineseDiscovery =
    /(?:哪里|哪儿|在哪|找找|查找|列出|有哪些|看看).{0,12}(?:文件|数据|数据集|表|目录|csv|列)/u.test(normalized) ||
    /(?:文件|数据|数据集).{0,12}(?:在哪|哪里|有哪些|列出)/u.test(normalized)
  if ((dataDiscovery || chineseDiscovery) &&
    !/\b(?:run|execute|start)\b/u.test(normalized)) {
    return 'discover'
  }
  if (/^(?:\u5728\u5417|\u5728\u4e0d\u5728|hi|hello|hey|\u55e8|\u4f60\u597d|\u65e9\u4e0a\u597d|\u4e0b\u5348\u597d|\u665a\u4e0a\u597d)[!\uFF01\u3002.?\uFF1F\s]*$/u.test(normalized)) {
    return 'chat'
  }
  if (/^(?:run|analysis|gate|artifact|result|status|\u6570\u636e|\u7ed3\u679c|\u72b6\u6001|\u8bc1\u636e)\s*(?:status|result|history|evidence|\u662f\u4ec0\u4e48|\u5982\u4f55|\u600e\u4e48\u6837|\u8be6\u60c5)?[?\uFF1F]?$/u.test(normalized)) {
    return 'chat'
  }
  if (/^(?:what|why|how|which|show|explain|is|can|\u4ec0\u4e48|\u4e3a\u4ec0\u4e48|\u600e\u4e48|\u54ea\u4e2a|\u8bf7\u95ee)/u.test(normalized)) {
    return 'chat'
  }
  if (/(?:revise|revision|change|modify|update|redraw|edit|\u4fee\u6539|\u6539\u56fe|\u91cd\u65b0\u751f\u6210)/u.test(normalized)) {
    return 'revision'
  }
  // A run request may be phrased naturally ("ok run core 1-2", "help me run the
  // analysis", "let's kick off core 1"), so accept a run verb anywhere it pairs
  // with an analysis target, not only at the start of the message.
  const runVerb = /\b(?:run|execute|start|perform|launch|continue|kick\s*off)\b/u
  const analysisTarget = /\b(?:core\s*1|core\s*2|core\s*1[-\s]*(?:to[-\s]*)?2|core1|core2|analy[sz]e?s?|analysis|pipeline|exposure[-\s]?response|workflow)\b/u
  const explicitRun =
    /^(?:run|execute|start|perform|continue|launch)\b/u.test(normalized) ||
    /^core\s*[12]\b|^core1\b|^core2\b/u.test(normalized) ||
    (runVerb.test(normalized) && analysisTarget.test(normalized)) ||
    /^\u8fd0\u884c|^\u6267\u884c|^\u5206\u6790|^\u751f\u6210|^\u8dd1/u.test(normalized) ||
    /(?:\u8bf7|\u5e2e\u6211|\u5e2e\u5fd9|\u9ebb\u70e6|\u60f3|\u8981).{0,40}(?:\u8fd0\u884c|\u6267\u884c|\u5206\u6790|\u751f\u6210|\u7ed8\u56fe|\u56fe\u8868|\u8dd1|\u505a)/u.test(normalized)
  const question = /[?\uFF1F]|(what|why|how|which|show|explain|status|result|gate|artifact|data|answer|\u4ec0\u4e48|\u4e3a\u4ec0\u4e48|\u600e\u4e48|\u54ea\u4e2a|\u7ed3\u679c|\u72b6\u6001|\u6570\u636e|\u8bc1\u636e|\u95e8\u63a7)/u.test(normalized)
  if (explicitRun) return 'run'
  if (question || normalized.length <= 64) return 'chat'
  return 'clarify'
}

/**
 * Obvious chats never need a model classification pass: greetings, direct
 * questions, and bare status/result queries are handled by the deterministic
 * classifier, so the model is only consulted for genuinely ambiguous input.
 */
export function isObviousChat(message: string): boolean {
  const normalized = message.trim().toLowerCase()
  return (
    /^(?:\u5728\u5417|\u5728\u4e0d\u5728|hi|hello|hey|\u55e8|\u4f60\u597d|\u65e9\u4e0a\u597d|\u4e0b\u5348\u597d|\u665a\u4e0a\u597d)[!\uff01\u3002.?\uFF1F\s]*$/u.test(normalized) ||
    /^(?:run|analysis|gate|artifact|result|status|\u6570\u636e|\u7ed3\u679c|\u72b6\u6001|\u8bc1\u636e)\s*(?:status|result|history|evidence|\u662f\u4ec0\u4e48|\u5982\u4f55|\u600e\u4e48\u6837|\u8be6\u60c5)?[?\uFF1F]?$/u.test(normalized) ||
    /^(?:what|why|how|which|show|explain|is|can|\u4ec0\u4e48|\u4e3a\u4ec0\u4e48|\u600e\u4e48|\u54ea\u4e2a|\u8bf7\u95ee)/u.test(normalized)
  )
}

/**
 * Run-safety whitelist. Even when the model reads a message as a run, at least
 * one of these action/analysis signals must be present before a real analysis
 * starts. It is broad enough for abstract-but-actionable phrasing ("proceed",
 * "\u5f00\u59cb\u5427", "let's go with the exposure work") and blocks a model misfire on
 * clearly unrelated text.
 */
export function passesRunSafetyWhitelist(message: string): boolean {
  const normalized = message.trim().toLowerCase()
  return (
    /\b(?:run|execute|start|begin|proceed|kick|launch|continue|go\s+ahead|do\s+it|analy[sz]e?s?|analysis|pipeline|core\s*[12]|exposure|response|figure|plot|table|model)\b/u.test(normalized) ||
    /\u8fd0\u884c|\u6267\u884c|\u5206\u6790|\u5f00\u59cb|\u7ee7\u7eed|\u8dd1|\u505a|\u751f\u6210|\u7ed8\u56fe|\u63a8\u8fdb|\u5f80\u4e0b|\u4e0a\u5427|\u53ef\u4ee5\u4e86|\u597d\u7684/u.test(normalized)
  )
}

/**
 * Reconcile the deterministic classifier with the model label under the
 * run-safety whitelist. The model can promote an ambiguous message to run,
 * discover, or revision; a model-run that fails the whitelist becomes a
 * `confirm_run` request rather than silently launching analysis.
 */
export function reconcileIntent(
  regexIntent: ConversationIntent,
  modelLabel: ModelIntentLabel | undefined,
  message: string,
): ConversationIntent {
  if (!modelLabel) return regexIntent
  if (modelLabel === 'run') {
    return passesRunSafetyWhitelist(message) ? 'run' : 'confirm_run'
  }
  if (modelLabel === 'discover') return 'discover'
  if (modelLabel === 'revision') return 'revision'
  return regexIntent
}

export function parseIntentLabel(text: string): ModelIntentLabel | undefined {
  const upper = text.toUpperCase()
  if (/\bRUN\b/.test(upper)) return 'run'
  if (/\bDISCOVER\b/.test(upper)) return 'discover'
  if (/\bREVISION\b/.test(upper)) return 'revision'
  if (/\bCHAT\b/.test(upper)) return 'chat'
  return undefined
}

export class Core12ConversationError extends Error {
  constructor(readonly code: Core12ConversationErrorCode) {
    super(`Core 1-to-2 conversation request rejected: ${code}`)
    this.name = 'Core12ConversationError'
  }
}

export class Core12ConversationService {
  private readonly studies: Map<string, PipelineStudy>
  private readonly inflight = new Map<string, Promise<void>>()
  private readonly timeoutMs: number
  private readonly clock: () => string
  private readonly createIdSuffix: () => string

  constructor(private readonly options: Core12ConversationServiceOptions) {
    this.studies = new Map(options.studies.map(study => [study.study_key, study]))
    this.timeoutMs = options.timeout_ms ?? DEFAULT_TIMEOUT_MS
    this.clock = options.clock ?? (() => new Date().toISOString())
    this.createIdSuffix = options.create_id_suffix ?? (() =>
      randomUUID().replaceAll('-', '').slice(0, 20))
  }

  listStudies(): BrowserConversationStudy[] {
    return [...this.studies.values()].map(study =>
      browserConversationStudySchema.parse({
        study_key: study.study_key,
        label: study.label,
        fixture: study.fixture,
      }))
  }

  async launch(
    runId: string,
    input: unknown,
  ): Promise<BrowserConversationLaunch> {
    const request = browserConversationMessageRequestSchema.parse(input)
    const study = this.studies.get(request.study_key)
    if (!study) throw new Core12ConversationError('unknown_study')
    const opened = await this.options.project_service.openRun(runId)
    if (opened.manifest.mode !== 'evaluation') {
      throw new Core12ConversationError('evaluation_mode_required')
    }
    const eventStore = await this.options.project_service.openEventStore(runId)
    const events = await eventStore.read()
    const state = events.reduce(reduceRuntimeEvent, createInitialRuntimeState())
    const identityEvent = events.find(event => event.run_id === runId)
    if (!identityEvent) throw new Error('Native run identity event is missing')
    if (!identityEvent.correlation_id) {
      throw new Error('Native run correlation identity is missing')
    }
    const suffix = this.createIdSuffix()
    const runIdentity = {
      project_id: identityEvent.project_id,
      run_id: identityEvent.run_id,
      conversation_id: identityEvent.conversation_id,
      correlation_id: identityEvent.correlation_id,
    }
    const intent = await this.resolveIntent(
      request.message, eventStore, runIdentity, suffix)
    if (this.inflight.has(runId) && intent === 'run') {
      throw new Core12ConversationError('run_busy')
    }
    if (Object.values(state.tasks).some(task =>
      task.run_id === runId && task.status === 'running')) {
      throw new Core12ConversationError('run_busy')
    }
    if (intent === 'run' && Object.values(state.gates).some(gate =>
      gate.run_id === runId && gate.blocking && gate.status === 'pending')) {
      throw new Core12ConversationError('run_blocked_by_gate')
    }
    if (intent === 'run' && Object.values(state.workflows).some(workflow =>
      workflow.run_id === runId)) {
      throw new Core12ConversationError('run_already_has_workflow')
    }

    const identity = {
      project_id: identityEvent.project_id,
      run_id: identityEvent.run_id,
      conversation_id: identityEvent.conversation_id,
      correlation_id: identityEvent.correlation_id,
      task_id: `tsk_core12_conversation_${suffix}`,
      agent_id: `agt_core12_worker_${suffix}`,
      attempt_id: `atm_core12_worker_${suffix}`,
      execution_id: `sfx_core12_r_${suffix}`,
    }
    const streamId = `cstream_${suffix}`
    if (intent === 'confirm_run') {
      return this.confirmRunIntent({
        identity, suffix, study, userMessage: request.message,
        eventStore, stream_id: streamId,
      })
    }
    if (intent === 'revision') {
      const branch = await this.options.project_service.createBranch(
        runId,
        request.message,
      )
      return {
        schema_version: 1,
        status: 'branched',
        study_key: study.study_key,
        branch_id: branch.branch_id,
        parent_run_id: runId,
        run_id: branch.run_id,
        branch_status: 'exploratory',
        project: branch.project,
      }
    }
    if (intent === 'discover') {
      this.options.stream_hub?.publishStatus({
        run_id: identity.run_id,
        stream_id: streamId,
        timestamp: this.clock(),
        status: 'thinking',
        label: 'AI is searching the local study data',
        detail: 'Read-only file discovery within the prepared study workspace.',
      })
      return this.discoverLocalData({
        identity,
        suffix,
        study,
        userMessage: request.message,
        eventStore,
        stream_id: streamId,
      })
    }
    if (intent !== 'run') {
      this.options.stream_hub?.publishStatus({
        run_id: identity.run_id,
        stream_id: streamId,
        timestamp: this.clock(),
        status: 'thinking',
        label: 'AI is reading the run context',
        detail: 'The answer will use only the evidence available in this run.',
      })
      const createdEvent = events.find(event =>
        event.event_type === 'run.created' && event.run_id === runId)
      const parentRunId = createdEvent?.event_type === 'run.created'
        ? createdEvent.payload.parent_run_id
        : undefined
      return this.answerConversation({
        identity,
        suffix,
        study,
        userMessage: request.message,
        eventStore,
        stream_id: streamId,
        ...(parentRunId ? { parentRunId } : {}),
      })
    }
    const taskPacket = taskPacketFor(identity.task_id, request.message)
    assertAzToolGrant(taskPacket, TOOL_NAME, TOOL_VERSION)
    const processor = new RuntimeCommandProcessor(eventStore)
    const contextManager = new RuntimeContextManager(eventStore, {
      clock: this.clock,
    })
    const priorContext = await contextManager.retrieve({
      run_id: identity.run_id,
      role: 'worker',
      query: request.message,
      max_entries: 12,
      max_characters: 8_192,
    })
    await processor.execute(command(identity, suffix, 'task.create', {
      task_id: taskPacket.task_id,
      objective: taskPacket.objective,
      role: taskPacket.role,
      dependency_task_ids: taskPacket.dependency_task_ids,
      task_packet: taskPacket,
    }, this.clock()))
    await processor.execute(command(identity, suffix, 'task.start', {
      task_id: identity.task_id,
      agent_id: identity.agent_id,
      attempt_id: identity.attempt_id,
    }, this.clock()))
    this.options.stream_hub?.publishStatus({
      run_id: identity.run_id,
      stream_id: streamId,
      timestamp: this.clock(),
      status: 'queued',
      label: 'Task accepted',
      detail: 'Preparing the model and the governed analysis step.',
      task_id: identity.task_id,
    })
    await contextManager.record({
      ...identity,
      timestamp: this.clock(),
      visibility: 'conversation',
    }, {
      context_id: `ctx_core12_instruction_${suffix}`,
      scope: 'conversation',
      kind: 'user_instruction',
      title: 'User instruction',
      content: request.message,
      source: 'explicit_user_instruction',
      visible_to_roles: ['worker', 'orchestrator'],
      source_event_ids: [],
      artifact_ids: [],
      gate_ids: [],
      tags: ['core1', 'core2', 'user-request'],
      task_id: identity.task_id,
    })

    const execution = this.execute({
      identity,
      suffix,
      taskPacket,
      userMessage: request.message,
      study,
      eventStore,
      processor,
      contextManager,
      priorContextPrompt: priorContext.prompt,
      stream_id: streamId,
    }).finally(() => {
      this.inflight.delete(runId)
    })
    this.inflight.set(runId, execution)
    return {
      schema_version: 1,
      task_id: identity.task_id,
      study_key: study.study_key,
      status: 'accepted',
    }
  }

  async whenSettled(runId: string): Promise<void> {
    await this.inflight.get(runId)
  }

  private async resolveIntent(
    message: string,
    eventStore: Awaited<ReturnType<BrowserProjectService['openEventStore']>>,
    identity: {
      project_id: string
      run_id: string
      conversation_id: string
      correlation_id: string
    },
    suffix: string,
  ): Promise<ConversationIntent> {
    const regexIntent = classifyConversationIntent(message)
    // Trust the deterministic classifier when it is already confident and
    // actionable, or when the message is an obvious chat: no model call needed.
    if (
      regexIntent === 'run' ||
      regexIntent === 'discover' ||
      regexIntent === 'revision'
    ) {
      return regexIntent
    }
    if (isObviousChat(message)) return regexIntent
    const modelLabel = await this.classifyIntentWithModel(
      message, eventStore, identity, suffix)
    return reconcileIntent(regexIntent, modelLabel, message)
  }

  private async classifyIntentWithModel(
    message: string,
    eventStore: Awaited<ReturnType<BrowserProjectService['openEventStore']>>,
    identity: {
      project_id: string
      run_id: string
      conversation_id: string
      correlation_id: string
    },
    suffix: string,
  ): Promise<ModelIntentLabel | undefined> {
    try {
      const request = intentModelRequest(
        suffix, message, this.options.model_adapter)
      const modelJournal = new RuntimeModelJournal(eventStore, {
        event_id_factory: () => `evt_${randomUUID()}`,
        clock: this.clock,
      })
      const gateway = new AuditedModelGateway({
        adapter: this.options.model_adapter,
        auditStore: modelJournal,
        policy: new D0SyntheticOnlyPolicy({
          providerConfigurationId:
            this.options.model_adapter.capabilities.provider_configuration_id,
          modelProfileId:
            this.options.model_adapter.capabilities.model_profile_id,
          authorizeRequest: candidate =>
            candidate.tools.length === 0 && candidate.tool_choice === 'none',
          endpointPolicy: policyReference('core12-openai-compatible'),
          projectDataPolicy: policyReference('synthetic-metadata-only'),
          redactionPolicy: policyReference('core12-secret-redaction'),
        }),
        clock: this.clock,
      })
      const turn = await gateway.execute({
        request,
        context: {
          project_id: identity.project_id,
          run_id: identity.run_id,
          conversation_id: identity.conversation_id,
          correlation_id: identity.correlation_id,
          data_classes: ['synthetic'],
          artifact_refs: [],
          row_level_policy: 'none',
          transformations: [],
        },
        ...(this.options.explicit_secrets
          ? { explicitSecrets: this.options.explicit_secrets }
          : {}),
        signal: new AbortController().signal,
      })
      await modelJournal.recordTurn(turn)
      if (turn.outcome !== 'completed') return undefined
      return parseIntentLabel(turn.text)
    } catch {
      // A classification failure must never break the message: fall back to the
      // deterministic classifier's result.
      return undefined
    }
  }

  private async confirmRunIntent(input: {
    identity: ExecutionIdentity
    suffix: string
    study: PipelineStudy
    userMessage: string
    eventStore: Awaited<ReturnType<BrowserProjectService['openEventStore']>>
    stream_id: string
  }): Promise<BrowserConversationLaunch> {
    const { identity, suffix, study, userMessage, eventStore, stream_id } = input
    const answer =
      'It sounds like you may want to start the analysis, but I want to confirm before running anything. Do you want me to start the governed Core 1-to-2 analysis on this study? Reply "run core 1-2" to proceed, or ask a question about the data first.'
    const contextManager = new RuntimeContextManager(eventStore, {
      clock: this.clock,
    })
    const base = {
      project_id: identity.project_id,
      run_id: identity.run_id,
      conversation_id: identity.conversation_id,
      correlation_id: identity.correlation_id,
      visibility: 'conversation' as const,
    }
    await contextManager.record({ ...base, timestamp: this.clock() }, {
      context_id: `ctx_confirm_user_${suffix}`,
      scope: 'conversation',
      kind: 'user_instruction',
      title: 'Possible run request',
      content: userMessage,
      source: 'explicit_user_instruction',
      visible_to_roles: ['orchestrator', 'worker', 'reviewer'],
      source_event_ids: [],
      artifact_ids: [],
      gate_ids: [],
      tags: ['conversation', 'confirm-run'],
    })
    this.options.stream_hub?.publishCompleted({
      run_id: identity.run_id,
      stream_id,
      timestamp: this.clock(),
      text: answer,
    })
    await contextManager.record({ ...base, timestamp: this.clock() }, {
      context_id: `ctx_confirm_answer_${suffix}`,
      scope: 'conversation',
      kind: 'finding',
      title: 'Run confirmation request',
      content: answer,
      source: 'deterministic_tool_result',
      visible_to_roles: ['orchestrator', 'worker', 'reviewer'],
      source_event_ids: [],
      artifact_ids: [],
      gate_ids: [],
      tags: ['conversation', 'confirm-run', 'answer'],
    })
    return {
      schema_version: 1,
      response_id: `rsp_confirm_${suffix}`,
      study_key: study.study_key,
      status: 'answered',
      answer,
      evidence_context_ids: [
        `ctx_confirm_user_${suffix}`,
        `ctx_confirm_answer_${suffix}`,
      ],
      evidence_artifact_ids: [],
      evidence_gate_ids: [],
    }
  }

  private async discoverLocalData(input: {
    identity: ExecutionIdentity
    suffix: string
    study: PipelineStudy
    userMessage: string
    eventStore: Awaited<ReturnType<BrowserProjectService['openEventStore']>>
    stream_id: string
  }): Promise<BrowserConversationLaunch> {
    const { identity, suffix, study, userMessage, eventStore, stream_id } = input
    const contextBase = {
      project_id: identity.project_id,
      run_id: identity.run_id,
      conversation_id: identity.conversation_id,
      correlation_id: identity.correlation_id,
      visibility: 'conversation' as const,
    }
    const contextManager = new RuntimeContextManager(eventStore, {
      clock: this.clock,
    })
    await contextManager.record({ ...contextBase, timestamp: this.clock() }, {
      context_id: `ctx_discover_user_${suffix}`,
      scope: 'conversation',
      kind: 'user_instruction',
      title: 'Data discovery question',
      content: userMessage,
      source: 'explicit_user_instruction',
      visible_to_roles: ['orchestrator', 'worker', 'reviewer'],
      source_event_ids: [],
      artifact_ids: [],
      gate_ids: [],
      tags: ['conversation', 'discover'],
    })

    const initialRequest = discoveryModelRequest(
      suffix,
      study.study_key,
      userMessage,
      this.options.model_adapter,
    )
    const modelJournal = new RuntimeModelJournal(eventStore, {
      event_id_factory: () => `evt_${randomUUID()}`,
      clock: this.clock,
    })
    const gateway = new AuditedModelGateway({
      adapter: this.options.model_adapter,
      auditStore: modelJournal,
      policy: new D0SyntheticOnlyPolicy({
        providerConfigurationId:
          this.options.model_adapter.capabilities.provider_configuration_id,
        modelProfileId: this.options.model_adapter.capabilities.model_profile_id,
        authorizeRequest: candidate =>
          authorizedDiscoveryRequest(candidate, initialRequest),
        endpointPolicy: policyReference('core12-openai-compatible'),
        projectDataPolicy: policyReference('synthetic-metadata-only'),
        redactionPolicy: policyReference('core12-secret-redaction'),
      }),
      clock: this.clock,
    })
    const toolRuntime = new LocalDataSearchToolRuntime({
      search_root: study.study_root,
    })
    const streamFilter = new PublicStreamFilter()
    const loop = new D0SyntheticLoop({
      gateway,
      toolRuntime,
      turnRecorder: modelJournal,
    })

    let answer: string
    try {
      const result = await loop.run({
        initial_request: initialRequest,
        continuation_identity: {
          request_id: `mrq_discover_final_${suffix}`,
          audit_id: `aud_discover_final_${suffix}`,
        },
        context: {
          project_id: identity.project_id,
          run_id: identity.run_id,
          conversation_id: identity.conversation_id,
          correlation_id: identity.correlation_id,
          data_classes: ['synthetic'],
          artifact_refs: [],
          row_level_policy: 'none',
          transformations: [],
        },
        ...(this.options.explicit_secrets
          ? { explicit_secrets: this.options.explicit_secrets }
          : {}),
        signal: new AbortController().signal,
        on_model_event: (turn, event) => this.observeModelStream(
          identity.run_id, stream_id, undefined, turn, event, streamFilter),
      })
      const finalTurn = result.final_turn
      answer = (finalTurn.outcome === 'completed'
        ? boundedDiscoveryAnswer(finalTurn.text)
        : '') ||
        'The local data search completed but produced no summary.'
      const matched = parseMatchedCount(result.tool_result.content)
      await contextManager.record(
        { ...contextBase, timestamp: this.clock() }, {
          context_id: `ctx_discover_finding_${suffix}`,
          scope: 'run',
          kind: 'finding',
          title: 'Local data discovery',
          content: matched === undefined
            ? 'Read-only local data search completed for the prepared study workspace.'
            : `Read-only local data search matched ${matched} file(s) in the prepared study workspace.`,
          source: 'deterministic_tool_result',
          visible_to_roles: ['worker', 'orchestrator', 'reviewer'],
          source_event_ids: [],
          artifact_ids: [],
          gate_ids: [],
          tags: ['discover', 'local-data'],
        })
    } catch {
      answer =
        'I could not complete the read-only local data search for the prepared study.'
    }

    this.options.stream_hub?.publishCompleted({
      run_id: identity.run_id,
      stream_id,
      timestamp: this.clock(),
      text: answer,
    })
    await contextManager.record({ ...contextBase, timestamp: this.clock() }, {
      context_id: `ctx_discover_answer_${suffix}`,
      scope: 'conversation',
      kind: 'finding',
      title: 'AI data discovery answer',
      content: answer,
      source: 'model_inference',
      visible_to_roles: ['orchestrator', 'worker', 'reviewer'],
      source_event_ids: [],
      artifact_ids: [],
      gate_ids: [],
      tags: ['conversation', 'discover', 'answer'],
    })
    return {
      schema_version: 1,
      response_id: `rsp_discover_${suffix}`,
      study_key: study.study_key,
      status: 'answered',
      answer,
      evidence_context_ids: [
        `ctx_discover_user_${suffix}`,
        `ctx_discover_answer_${suffix}`,
      ],
      evidence_artifact_ids: [],
      evidence_gate_ids: [],
    }
  }

  private async readParentEvidence(
    parentRunId: string,
    query: string,
  ): Promise<string> {
    try {
      const parentStore =
        await this.options.project_service.openEventStore(parentRunId)
      const parentContext = new RuntimeContextManager(parentStore, {
        clock: this.clock,
      })
      const retrieved = await parentContext.retrieve({
        run_id: parentRunId,
        role: 'reviewer',
        query,
        max_entries: 12,
        max_characters: 8_000,
      })
      if (!retrieved.prompt) return ''
      return [
        `Parent (main) run ${parentRunId} evidence — read-only lineage.`,
        'This is the parent run result, not this exploratory branch. Cite it when asked about the main run, but do not claim the branch produced it or that it grants formal release.',
        retrieved.prompt,
      ].join('\n')
    } catch {
      // A missing, deleted, or unreadable parent must never break the branch
      // answer. Fall back to branch-only evidence.
      return ''
    }
  }

  private async answerConversation(input: {
    identity: ExecutionIdentity
    suffix: string
    study: PipelineStudy
    userMessage: string
    eventStore: Awaited<ReturnType<BrowserProjectService['openEventStore']>>
    stream_id: string
    parentRunId?: string
  }): Promise<BrowserConversationLaunch> {
    const { identity, suffix, study, userMessage, eventStore, stream_id } = input
    const contextManager = new RuntimeContextManager(eventStore, {
      clock: this.clock,
    })
    const prior = await contextManager.retrieve({
      run_id: identity.run_id,
      role: 'reviewer',
      query: userMessage,
      max_entries: 16,
      max_characters: 12_000,
    })
    // A branch keeps its own event store isolated, but a question about the
    // parent (main) run should still be answerable. Read the parent run's
    // durable evidence read-only and label it as lineage; the branch never
    // writes to the parent, registers its artifacts, or inherits its formal
    // release authority.
    const parentEvidence = input.parentRunId
      ? await this.readParentEvidence(input.parentRunId, userMessage)
      : ''
    const combinedContextPrompt = parentEvidence
      ? [prior.prompt, parentEvidence].filter(Boolean).join('\n\n')
      : prior.prompt
    const userContext = await contextManager.record({
      project_id: identity.project_id,
      run_id: identity.run_id,
      conversation_id: identity.conversation_id,
      correlation_id: identity.correlation_id,
      timestamp: this.clock(),
      visibility: 'conversation',
    }, {
      context_id: `ctx_chat_user_${suffix}`,
      scope: 'conversation',
      kind: 'user_instruction',
      title: 'Conversation question',
      content: userMessage,
      source: 'explicit_user_instruction',
      visible_to_roles: ['orchestrator', 'worker', 'reviewer'],
      source_event_ids: [],
      artifact_ids: [],
      gate_ids: [],
      tags: ['conversation', 'chat'],
    })
    const request = chatModelRequest(
      suffix,
      study.study_key,
      userMessage,
      combinedContextPrompt,
      this.options.model_adapter,
    )
    const modelJournal = new RuntimeModelJournal(eventStore, {
      event_id_factory: () => `evt_${randomUUID()}`,
      clock: this.clock,
    })
    const gateway = new AuditedModelGateway({
      adapter: this.options.model_adapter,
      auditStore: modelJournal,
      policy: new D0SyntheticOnlyPolicy({
        providerConfigurationId:
          this.options.model_adapter.capabilities.provider_configuration_id,
        modelProfileId: this.options.model_adapter.capabilities.model_profile_id,
        authorizeRequest: candidate =>
          candidate.tools.length === 0 && candidate.tool_choice === 'none',
        endpointPolicy: policyReference('core12-openai-compatible'),
        projectDataPolicy: policyReference('synthetic-metadata-only'),
        redactionPolicy: policyReference('core12-secret-redaction'),
      }),
      clock: this.clock,
    })
    const streamFilter = new PublicStreamFilter()
    const turn = await gateway.execute({
      request,
      context: {
        project_id: identity.project_id,
        run_id: identity.run_id,
        conversation_id: identity.conversation_id,
        correlation_id: identity.correlation_id,
        data_classes: ['synthetic'],
        artifact_refs: [],
        row_level_policy: 'none',
        transformations: [],
      },
      ...(this.options.explicit_secrets
        ? { explicitSecrets: this.options.explicit_secrets }
        : {}),
      signal: new AbortController().signal,
      on_event: event => this.observeModelStream(
        identity.run_id,
        stream_id,
        undefined,
        'chat',
        event,
        streamFilter,
      ),
    })
    const recorded = await modelJournal.recordTurn(turn)
    const modelCompleted = turn.outcome === 'completed'
    const answer = boundedAnswer(modelCompleted ? turn.text :
      'I could not produce a bounded answer from the durable run evidence.')
    this.options.stream_hub?.publishCompleted({
      run_id: identity.run_id,
      stream_id,
      timestamp: this.clock(),
      text: answer,
    })
    const answerContext = await contextManager.record({
      project_id: identity.project_id,
      run_id: identity.run_id,
      conversation_id: identity.conversation_id,
      correlation_id: identity.correlation_id,
      timestamp: this.clock(),
      visibility: 'conversation',
    }, {
      context_id: `ctx_chat_answer_${suffix}`,
      scope: 'conversation',
      kind: 'task_summary',
      title: modelCompleted ? 'AI answer' : 'Bounded fallback response',
      content: answer,
      source: modelCompleted ? 'model_inference' : 'deterministic_tool_result',
      visible_to_roles: ['orchestrator', 'worker', 'reviewer'],
      source_event_ids: [recorded.event_id],
      artifact_ids: prior.artifact_ids,
      gate_ids: prior.gate_ids,
      tags: modelCompleted
        ? ['conversation', 'chat', 'answer']
        : ['conversation', 'chat', 'fallback', 'provider-failure'],
    })
    await contextManager.compactFromEntries({
      project_id: identity.project_id,
      run_id: identity.run_id,
      conversation_id: identity.conversation_id,
      correlation_id: identity.correlation_id,
      timestamp: this.clock(),
      visibility: 'conversation',
    }, {
      run_id: identity.run_id,
      scope: 'conversation',
      summary_id: `csu_chat_${suffix}`,
      role: 'reviewer',
      max_entries: 24,
      max_characters: 12_000,
    })
    return {
      schema_version: 1,
      response_id: `rsp_chat_${suffix}`,
      study_key: study.study_key,
      status: 'answered',
      answer,
      evidence_context_ids: [`ctx_chat_user_${suffix}`, `ctx_chat_answer_${suffix}`],
      evidence_artifact_ids: prior.artifact_ids,
      evidence_gate_ids: prior.gate_ids,
    }
  }

  private async execute(input: {
    identity: ExecutionIdentity
    suffix: string
    taskPacket: D1TaskPacket
    userMessage: string
    study: PipelineStudy
    eventStore: Awaited<ReturnType<BrowserProjectService['openEventStore']>>
    processor: RuntimeCommandProcessor
    contextManager: RuntimeContextManager
    priorContextPrompt: string
    stream_id: string
  }): Promise<void> {
    const {
      identity,
      suffix,
      study,
      taskPacket,
      eventStore,
      processor,
      contextManager,
      priorContextPrompt,
      stream_id,
    } = input
    const controller = new AbortController()
    const timeout = setTimeout(() => controller.abort(), this.timeoutMs + 15_000)
    timeout.unref?.()
    try {
      const workflowId = `wfl_core12_${suffix}`
      const tool = new AzCore1WorkflowStartToolRuntime({
        event_store: eventStore,
        identity: {
          project_id: identity.project_id,
          run_id: identity.run_id,
          conversation_id: identity.conversation_id,
          correlation_id: identity.correlation_id,
        },
        workflow_service: this.options.workflow_service,
        workflow_id: workflowId,
        study,
        objective: taskPacket.objective,
        mode: 'evaluation',
      })
      const modelJournal = new RuntimeModelJournal(eventStore, {
        event_id_factory: () => `evt_${randomUUID()}`,
        clock: this.clock,
      })
      const initialRequest = modelRequest(
        suffix,
        study.study_key,
        input.userMessage,
        priorContextPrompt,
        this.options.model_adapter,
      )
      const gateway = new AuditedModelGateway({
        adapter: this.options.model_adapter,
        auditStore: modelJournal,
        policy: new D0SyntheticOnlyPolicy({
          providerConfigurationId:
            this.options.model_adapter.capabilities.provider_configuration_id,
          modelProfileId:
            this.options.model_adapter.capabilities.model_profile_id,
          authorizeRequest: candidate =>
            authorizedModelRequest(candidate, initialRequest),
          endpointPolicy: policyReference('core12-openai-compatible'),
          projectDataPolicy: policyReference('synthetic-metadata-only'),
          redactionPolicy: policyReference('core12-secret-redaction'),
        }),
        clock: this.clock,
      })
      const streamFilter = new PublicStreamFilter()
      const loop = new D0SyntheticLoop({
        gateway,
        toolRuntime: tool,
        turnRecorder: modelJournal,
      })
      this.options.stream_hub?.publishStatus({
        run_id: identity.run_id,
        stream_id,
        timestamp: this.clock(),
        status: 'thinking',
        label: 'AI is analyzing the request',
        detail: 'Selecting the next governed step.',
        task_id: identity.task_id,
      })
      const loopResult = await loop.run({
        initial_request: initialRequest,
        continuation_identity: {
          request_id: `mrq_core12_final_${suffix}`,
          audit_id: `aud_core12_final_${suffix}`,
        },
        context: {
          project_id: identity.project_id,
          run_id: identity.run_id,
          conversation_id: identity.conversation_id,
          correlation_id: identity.correlation_id,
          data_classes: ['synthetic'],
          artifact_refs: [],
          row_level_policy: 'none',
          transformations: [],
        },
        ...(this.options.explicit_secrets
          ? { explicit_secrets: this.options.explicit_secrets }
          : {}),
        signal: controller.signal,
        on_model_event: (turn, event) => this.observeModelStream(
          identity.run_id,
          stream_id,
          identity.task_id,
          turn,
          event,
          streamFilter,
        ),
      })
      if (loopResult.tool_result.is_error) {
        throw new Error('Core 1 workflow tool failed closed')
      }
      if (loopResult.final_turn.outcome !== 'completed') {
        throw new Error('Core 1 review model continuation did not complete')
      }

      const runtimeEvents = await eventStore.read()
      const runtimeState = runtimeEvents.reduce(
        reduceRuntimeEvent,
        createInitialRuntimeState(),
      )
      const workflow = runtimeState.workflows[workflowId]
      if (!workflow) throw new Error('Core 1 workflow state is missing')
      const core1 = workflow.stages.find(stage => stage.core_id === 'core1')
      const core2 = workflow.stages.find(stage => stage.core_id === 'core2')
      if (!core1 || !core1.completed_at || !core2 || core2.attempt !== 0) {
        throw new Error('Core 1 workflow did not stop at the review boundary')
      }
      const workflowGates = Object.values(runtimeState.gates).filter(gate =>
        gate.workflow_id === workflowId)
      if (workflowGates.length === 0 ||
        workflowGates.some(gate => !gate.blocking || gate.status !== 'pending')) {
        throw new Error('Core 1 workflow did not produce pending typed Gates')
      }
      const gateIds = workflowGates.map(gate => gate.gate_id)
      const artifactIds = core1.artifact_ids
      const deterministicSummary = [
        `Core 1 Builder execution ${core1.execution_status}.`,
        `Validator outcome ${core1.validator_status}.`,
        `Data Auditor outcome ${core1.auditor_status}; formal release ${core1.formal_release}.`,
        `${workflowGates.length} typed Core 1 Gate decisions are pending.`,
        'Core 2 has not started.',
      ].join(' ')
      const completed = await processor.execute(command(identity, suffix, 'task.complete', {
        task_id: identity.task_id,
        agent_id: identity.agent_id,
        attempt_id: identity.attempt_id,
        summary: deterministicSummary,
        // Workflow artifacts remain owned by the Core 1 Builder task. The
        // conversation task summarizes them but must not claim production
        // provenance for another task's outputs.
        artifact_ids: [],
      }, this.clock()))
      const gateEvents = runtimeEvents.filter(event =>
        event.event_type === 'gate.requested' &&
        event.payload.workflow_id === workflowId)
      await contextManager.record({
        ...identity,
        timestamp: this.clock(),
        visibility: 'conversation',
      }, {
        context_id: `ctx_core12_auditor_${suffix}`,
        scope: 'run',
        kind: 'finding',
        title: 'Core 1 Data Auditor finding',
        content: `Data Auditor outcome: ${safeContextToken(core1.auditor_status)}.${core1.reason ? ` ${boundedSummary(core1.reason)}` : ''}`,
        source: 'validator_result',
        visible_to_roles: ['worker', 'orchestrator', 'data_auditor', 'reviewer'],
        source_event_ids: gateEvents.map(event => event.event_id),
        artifact_ids: artifactIds.slice(0, 64),
        gate_ids: gateIds,
        tags: ['core1', 'data-auditor', 'validator'],
        task_id: identity.task_id,
      })
      await contextManager.record({
        ...identity,
        timestamp: this.clock(),
        visibility: 'conversation',
      }, {
        context_id: `ctx_core12_result_${suffix}`,
        scope: 'run',
        kind: 'task_summary',
        title: 'Core 1 review boundary',
        content: deterministicSummary,
        source: 'deterministic_tool_result',
        visible_to_roles: ['worker', 'orchestrator', 'data_auditor', 'reviewer'],
        source_event_ids: [completed.event.event_id, ...gateEvents.map(event => event.event_id)],
        artifact_ids: artifactIds.slice(0, 64),
        gate_ids: gateIds,
        tags: ['core1', 'gate-wait', core1.auditor_status],
        task_id: identity.task_id,
      })
      await contextManager.record({
        ...identity,
        timestamp: this.clock(),
        visibility: 'conversation',
      }, {
        context_id: `ctx_core12_answer_${suffix}`,
        scope: 'conversation',
        kind: 'task_summary',
        title: 'Model answer',
        content: boundedSummary(loopResult.final_turn.text),
        source: 'model_inference',
        visible_to_roles: ['worker', 'orchestrator'],
        source_event_ids: [completed.event.event_id],
        artifact_ids: [],
        gate_ids: gateIds,
        tags: ['model-answer'],
        task_id: identity.task_id,
      })
      await contextManager.compactFromEntries({
        ...identity,
        timestamp: this.clock(),
        visibility: 'conversation',
      }, {
        run_id: identity.run_id,
        scope: 'conversation',
        summary_id: `csu_core12_${suffix}`,
        role: 'worker',
        max_entries: 16,
        max_characters: 12_000,
        task_id: identity.task_id,
      })
      const answer = boundedAnswer(loopResult.final_turn.text)
      this.options.stream_hub?.publishCompleted({
        run_id: identity.run_id,
        stream_id,
        timestamp: this.clock(),
        text: answer,
      })
    } catch (error) {
      const failure = controller.signal.aborted
        ? 'Core 1 timed out before the Gate review boundary.'
        : `Core 1 stopped before Gate review: ${safeFailureDetail(error)}`
      this.options.stream_hub?.publishFailed({
        run_id: identity.run_id,
        stream_id,
        timestamp: this.clock(),
        message: failure,
      })
      await processor.execute(command(identity, suffix, 'task.cancel', {
        task_id: identity.task_id,
        reason: controller.signal.aborted ? 'timeout' : failure,
      }, this.clock())).catch(() => undefined)
    } finally {
      clearTimeout(timeout)
    }
  }

  private observeModelStream(
    runId: string,
    streamId: string,
    taskId: string | undefined,
    turn: 'initial' | 'final' | 'chat',
    event: CanonicalModelStreamEvent,
    filter: PublicStreamFilter,
  ): void {
    if (!this.options.stream_hub) return
    if (event.event_type === 'response.started') {
      this.options.stream_hub.publishStatus({
        run_id: runId,
        stream_id: streamId,
        timestamp: this.clock(),
        status: turn === 'initial' ? 'thinking' : 'writing',
        label: turn === 'initial' ? 'AI is analyzing the request' : 'AI is writing the answer',
        detail: turn === 'initial'
          ? 'Waiting for the governed tool selection.'
          : 'Answer text is arriving now.',
        ...(taskId ? { task_id: taskId } : {}),
      })
      return
    }
    if (event.event_type === 'tool_call.completed') {
      this.options.stream_hub.publishStatus({
        run_id: runId,
        stream_id: streamId,
        timestamp: this.clock(),
        status: 'running_tool',
        label: 'Running the governed analysis',
        detail: 'The local AZ/R step is running; this can take a moment.',
        ...(taskId ? { task_id: taskId } : {}),
      })
      return
    }
    if (event.event_type !== 'text.delta' || turn === 'initial') return
    const delta = filter.push(event.delta)
    if (delta) {
      this.options.stream_hub.publishDelta({
        run_id: runId,
        stream_id: streamId,
        timestamp: this.clock(),
        delta,
      })
    }
  }
}

class PublicStreamFilter {
  private insideThink = false
  private carry = ''

  push(value: string): string {
    let input = `${this.carry}${value}`
    this.carry = ''
    let visible = ''
    while (input) {
      if (this.insideThink) {
        const close = input.search(/<\/think>/i)
        if (close < 0) {
          this.carry = input
          break
        }
        input = input.slice(close + 8)
        this.insideThink = false
        continue
      }
      const open = input.search(/<think>/i)
      if (open < 0) {
        visible += input
        break
      }
      visible += input.slice(0, open)
      input = input.slice(open + 7)
      this.insideThink = true
    }
    return boundedAnswer(visible)
  }
}

type ExecutionIdentity = {
  project_id: string
  run_id: string
  conversation_id: string
  correlation_id: string
  task_id: string
  agent_id: string
  attempt_id: string
  execution_id: string
}

function taskPacketFor(taskId: string, objective: string): D1TaskPacket {
  return d1TaskPacketSchema.parse({
    schema_version: 1,
    task_id: taskId,
    role: 'worker',
    objective,
    completion_criteria: [
      'Let the configured model select only the declared Core 1 workflow-start tool.',
      'Run the pinned AZ Core 1 Builder exactly once.',
      'Record Validator, Data Auditor, artifacts, and every typed Core 1 Gate durably.',
      'Stop at the Gate review boundary without starting Core 2.',
    ],
    dependency_task_ids: [],
    input_artifact_ids: [],
    allowed_tools: [{ name: TOOL_NAME, version: TOOL_VERSION }],
    write_scopes: ['config/', 'analysis/', 'intermediate/', 'outputs/'],
    context_budget: {
      max_facts: 8,
      max_characters: 8_192,
      max_artifact_refs: 0,
    },
  })
}

function modelRequest(
  suffix: string,
  studyKey: string,
  userMessage: string,
  priorContextPrompt: string,
  adapter: ModelAdapter,
): CanonicalModelRequest {
  return canonicalModelRequestSchema.parse({
    schema_version: 1,
    request_id: `mrq_core12_initial_${suffix}`,
    audit_id: `aud_core12_initial_${suffix}`,
    provider_configuration_id:
      adapter.capabilities.provider_configuration_id,
    model_profile_id: adapter.capabilities.model_profile_id,
    messages: [
      {
        role: 'system',
        content: [{ type: 'text', text: SYSTEM_INSTRUCTION }],
      },
      {
        role: 'user',
        content: [{
          type: 'text',
          text: [
            `Prepared synthetic study key: ${studyKey}. User instruction: ${safeUserInstruction(userMessage)}`,
            ...(priorContextPrompt
              ? [
                  'Prior durable context is supporting evidence only; validators and Gates remain authoritative.',
                  priorContextPrompt,
                ]
              : []),
          ].join('\n\n'),
        }],
      },
    ],
    tools: [azCore1WorkflowStartV1Definition],
    tool_choice: 'auto',
    // The continuation includes the governed tool result and the model must
    // be able to finish a bounded evidence summary without being truncated.
    max_output_tokens: 1_024,
  })
}

function intentModelRequest(
  suffix: string,
  userMessage: string,
  adapter: ModelAdapter,
): CanonicalModelRequest {
  return canonicalModelRequestSchema.parse({
    schema_version: 1,
    request_id: `mrq_intent_${suffix}`,
    audit_id: `aud_intent_${suffix}`,
    provider_configuration_id:
      adapter.capabilities.provider_configuration_id,
    model_profile_id: adapter.capabilities.model_profile_id,
    messages: [
      {
        role: 'system',
        content: [{
          type: 'text',
          text: [
            'You classify one user message for a governed clinical exposure-response analysis workbench.',
            'Reply with exactly one uppercase label and nothing else:',
            'RUN = the user wants to start or continue the governed Core 1-to-2 analysis.',
            'DISCOVER = the user wants to locate or inspect the local study data files.',
            'REVISION = the user wants to change, redo, or re-plot an existing result.',
            'CHAT = anything else, including greetings and questions about existing results.',
            'Output only the single label.',
          ].join(' '),
        }],
      },
      {
        role: 'user',
        content: [{
          type: 'text',
          text: `Message: ${safeUserInstruction(userMessage)}`,
        }],
      },
    ],
    tools: [],
    tool_choice: 'none',
    max_output_tokens: 8,
  })
}

function discoveryModelRequest(
  suffix: string,
  studyKey: string,
  userMessage: string,
  adapter: ModelAdapter,
): CanonicalModelRequest {
  return canonicalModelRequestSchema.parse({
    schema_version: 1,
    request_id: `mrq_discover_${suffix}`,
    audit_id: `aud_discover_${suffix}`,
    provider_configuration_id:
      adapter.capabilities.provider_configuration_id,
    model_profile_id: adapter.capabilities.model_profile_id,
    messages: [
      {
        role: 'system',
        content: [{
          type: 'text',
          text: [
            'You are the ER Agent data-discovery assistant for a governed local AZ workbench.',
            'Call local_data_search exactly once with a concise query derived from the user question to locate and preview files in the prepared study data workspace.',
            'The data workspace root is server-bound; never request or emit absolute filesystem paths.',
            'After the tool returns, describe which data files exist, their relative paths and apparent structure, and where the analysis data lives, using only the returned listing and previews.',
            'Do not invent files, expose absolute paths, or reveal private reasoning.',
          ].join(' '),
        }],
      },
      {
        role: 'user',
        content: [{
          type: 'text',
          text: [
            `Prepared synthetic study key: ${studyKey}.`,
            `User question: ${safeUserInstruction(userMessage)}`,
          ].join('\n\n'),
        }],
      },
    ],
    tools: [localDataSearchV1Definition],
    tool_choice: 'auto',
    max_output_tokens: 1_024,
  })
}

function authorizedDiscoveryRequest(
  candidate: CanonicalModelRequest,
  initial: CanonicalModelRequest,
): boolean {
  if (
    JSON.stringify(candidate.tools) !== JSON.stringify(initial.tools) ||
    JSON.stringify(candidate.messages.slice(0, 2)) !==
      JSON.stringify(initial.messages) ||
    candidate.max_output_tokens !== initial.max_output_tokens
  ) return false
  if (candidate.tool_choice === 'auto') {
    return candidate.messages.length === 2
  }
  if (candidate.tool_choice !== 'none' || candidate.messages.length !== 4) {
    return false
  }
  const assistant = candidate.messages[2]
  const tool = candidate.messages[3]
  return assistant?.role === 'assistant' &&
    assistant.content.some(part =>
      part.type === 'tool_call' &&
      part.tool_name === localDataSearchV1Definition.name &&
      part.tool_version === localDataSearchV1Definition.version &&
      typeof part.arguments.query === 'string') &&
    tool?.role === 'tool'
}

function parseMatchedCount(content: string): number | undefined {
  try {
    const parsed: unknown = JSON.parse(content)
    if (parsed && typeof parsed === 'object' && 'matched_count' in parsed) {
      const value = (parsed as { matched_count: unknown }).matched_count
      return typeof value === 'number' ? value : undefined
    }
    return undefined
  } catch {
    return undefined
  }
}

function chatModelRequest(
  suffix: string,
  studyKey: string,
  userMessage: string,
  priorContextPrompt: string,
  adapter: ModelAdapter,
): CanonicalModelRequest {
  return canonicalModelRequestSchema.parse({
    schema_version: 1,
    request_id: `mrq_chat_${suffix}`,
    audit_id: `aud_chat_${suffix}`,
    provider_configuration_id:
      adapter.capabilities.provider_configuration_id,
    model_profile_id: adapter.capabilities.model_profile_id,
    messages: [
      {
        role: 'system',
        content: [{
          type: 'text',
          text: [
            'You are the ER Agent conversational assistant for a governed local AZ workbench.',
            'Answer only from the bounded durable context supplied in the user message.',
            'You may explain run status, Gate decisions, validator findings, artifact metadata, and next safe actions.',
            'Do not invent metrics, expose local paths or row-level data, reveal private reasoning, or claim formal release or clinical correctness.',
            'When evidence is absent, say that it is not available and ask a focused clarification question.',
          ].join(' '),
        }],
      },
      {
        role: 'user',
        content: [{
          type: 'text',
          text: [
            `Prepared synthetic study key: ${studyKey}.`,
            `User question: ${safeUserInstruction(userMessage)}`,
            ...(priorContextPrompt
              ? ['Durable run evidence (authoritative validators and Gates take precedence):', priorContextPrompt]
              : ['No durable run evidence is available yet.']),
          ].join('\n\n'),
        }],
      },
    ],
    tools: [],
    tool_choice: 'none',
    max_output_tokens: 512,
  })
}

function safeUserInstruction(value: string): string {
  return value
    .trim()
    .replace(/(?:[A-Za-z]:[\\/]|\/)(?:[^\s"'<>]+[\\/])*[^\s"'<>]*/g, '[local path withheld]')
    .replace(/\s+/g, ' ')
    .slice(0, 4_096)
}

function boundedAnswer(value: string): string {
  return value
    .trim()
    .replace(/(?:[A-Za-z]:[\\/]|\/(?:[^\s"'<>]+[\\/])*[^\s"'<>]*)/g, '[local path withheld]')
    .replace(/<think>[\s\S]*?<\/think>/gi, '')
    .replace(/\s+/g, ' ')
    .slice(0, 16_384)
}

/**
 * Discovery answers must be able to name relative workspace files (e.g.
 * `pk/concentrations.csv`) — that is the whole value of the search. Only
 * absolute paths (leading `/` at a token boundary, or a Windows drive prefix)
 * are redacted; relative workspace paths are preserved.
 */
function boundedDiscoveryAnswer(value: string): string {
  return value
    .trim()
    .replace(/[A-Za-z]:[\\/](?:[^\s"'<>]+[\\/])*[^\s"'<>]*/g, '[local path withheld]')
    .replace(/(^|\s)\/(?:[^\s"'<>]+[\\/])*[^\s"'<>]*/g, '$1[local path withheld]')
    .replace(/<think>[\s\S]*?<\/think>/gi, '')
    .replace(/\s+/g, ' ')
    .slice(0, 16_384)
}

function authorizedModelRequest(
  candidate: CanonicalModelRequest,
  initial: CanonicalModelRequest,
): boolean {
  if (
    JSON.stringify(candidate.tools) !== JSON.stringify(initial.tools) ||
    JSON.stringify(candidate.messages.slice(0, 2)) !==
      JSON.stringify(initial.messages) ||
    candidate.max_output_tokens !== initial.max_output_tokens
  ) return false
  if (candidate.tool_choice === 'auto') {
    return candidate.messages.length === 2
  }
  if (candidate.tool_choice !== 'none' || candidate.messages.length !== 4) {
    return false
  }
  const assistant = candidate.messages[2]
  const tool = candidate.messages[3]
  return assistant?.role === 'assistant' &&
    assistant.content.some(part =>
      part.type === 'tool_call' &&
      part.tool_name === TOOL_NAME &&
      part.tool_version === TOOL_VERSION &&
      part.arguments.stage === 'core1') &&
    tool?.role === 'tool'
}

function policyReference(name: string) {
  return {
    version: '1',
    content_hash: `sha256:${createHash('sha256').update(name).digest('hex')}`,
  }
}

function boundedSummary(text: string): string {
  const normalized = text.trim().replace(/\s+/g, ' ')
  return (normalized || 'The provider returned no textual summary.').slice(0, 2_048)
}

function safeFailureDetail(error: unknown): string {
  const message = error instanceof Error ? error.message : 'Unknown workflow failure.'
  return boundedAnswer(message)
    .replace(/[^A-Za-z0-9 .,:;()_@/-]/g, '')
    .slice(0, 512) || 'Unknown workflow failure.'
}

function safeContextToken(value: string): string {
  return /^[A-Za-z0-9][A-Za-z0-9_.-]{0,127}$/.test(value)
    ? value
    : 'unrecognized'
}

function command(
  identity: Pick<
    ExecutionIdentity,
    'project_id' | 'run_id' | 'conversation_id' | 'correlation_id'
  >,
  suffix: string,
  commandType: string,
  payload: unknown,
  timestamp: string,
  ordinal = 0,
) {
  const normalized = suffix.replace(/[^a-z0-9_-]/gi, '').toLowerCase()
  const commandSuffix = ordinal > 0 ? `${normalized}_${ordinal}` : normalized
  return {
    schema_version: 1,
    command_id: `cmd_core12_${commandType.replaceAll('.', '_')}_${commandSuffix}`,
    command_type: commandType,
    timestamp,
    project_id: identity.project_id,
    run_id: identity.run_id,
    conversation_id: identity.conversation_id,
    correlation_id: identity.correlation_id,
    idempotency_key:
      `core12-${commandType.replaceAll('.', '-')}-${commandSuffix}`,
    visibility: 'conversation',
    payload,
  }
}
