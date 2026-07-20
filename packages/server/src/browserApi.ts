import { createHash } from 'node:crypto'
import {
  browserCore1PreflightSchema,
  browserBranchSchema,
  browserBranchMergeRequestSchema,
  browserBranchMergeSchema,
  browserConversationLaunchSchema,
  browserConversationMessageRequestSchema,
  browserConversationStudySchema,
  browserProjectSchema,
  createBrowserRunRequestSchema,
  browserGateSchema,
  browserWorkbenchResponseSchema,
  browserWorkflowControlRequestSchema,
  browserWorkflowStartRequestSchema,
  gateDecisionRequestSchema,
  selectBrowserRunRequestSchema,
} from '@er-agent/protocol'
import type { AzCore1PrerequisiteReport } from '@er-agent/az-compat'
import { azCore1Manifest, findAzCore1Gate } from '@er-agent/az-compat'
import {
  RuntimeContextManager,
  RuntimeCommandProcessor,
  FileEventStore,
  IdempotencyConflictError,
  type EventStore,
} from '@er-agent/runtime'
import {
  BrowserProjectionService,
  BrowserRunNotFoundError,
} from './browserProjection.js'
import {
  BrowserNativeRunNotFoundError,
  BrowserBranchMergeConflictError,
  BrowserBranchNotFoundError,
  type BrowserProjectService,
} from './browserProjectService.js'
import {
  Core12ConversationError,
  type Core12ConversationService,
} from './core12ConversationService.js'
import { AzWorkflowService } from './workflowService.js'
import { ConversationStreamHub } from './conversationStreamHub.js'
import {
  AzGateDecisionRecorderError,
  type AzGateDecisionRecorder,
} from './azGateDecisionRecorder.js'

export type PostGateContinuationInput = {
  event_store: FileEventStore
  identity: {
    project_id: string
    run_id: string
    conversation_id: string
    correlation_id: string
  }
  workflow_id: string
  gate_id: string
  gate_code: string
  decision: 'approved' | 'rejected' | 'superseded'
  resolution_event_id: string
  idempotency_key: string
}

export type PostGateContinuation = (
  input: PostGateContinuationInput,
) => void | Promise<void>

export type BrowserApiOptions = {
  event_store?: EventStore
  event_store_for_run?: (runId: string) => EventStore | Promise<EventStore>
  clock?: () => string
  core1_preflight?: () => Promise<AzCore1PrerequisiteReport>
  project_service?: BrowserProjectService
  conversation_service?: Core12ConversationService
  workflow_service?: AzWorkflowService
  conversation_stream_hub?: ConversationStreamHub
  gate_decision_recorder?: Pick<AzGateDecisionRecorder, 'record'>
  post_gate_continuation?: PostGateContinuation
}

export function createBrowserApiHandler(options: BrowserApiOptions) {
  const clock = options.clock ?? (() => new Date().toISOString())

  const servicesForRun = async (runId: string) => {
    const eventStore = options.event_store_for_run
      ? await options.event_store_for_run(runId)
      : options.event_store
    if (!eventStore) {
      throw new Error('A browser event store resolver is required.')
    }
    return {
      eventStore,
      projection: new BrowserProjectionService(eventStore),
      processor: new RuntimeCommandProcessor(eventStore),
    }
  }

  return async (request: Request): Promise<Response> => {
    const url = new URL(request.url)
    const workbenchMatch = url.pathname.match(
      /^\/api\/v1\/runs\/([^/]+)\/workbench$/,
    )
    const workflowMatch = url.pathname.match(
      /^\/api\/v1\/runs\/([^/]+)\/workflow\/(start|advance|pause|resume|cancel|retry)$/,
    )
    const eventsMatch = url.pathname.match(
      /^\/api\/v1\/runs\/([^/]+)\/events$/,
    )
    const conversationStreamMatch = url.pathname.match(
      /^\/api\/v1\/runs\/([^/]+)\/conversation-stream$/,
    )
    const gateMatch = url.pathname.match(
      /^\/api\/v1\/runs\/([^/]+)\/gates\/([^/]+)\/decisions$/,
    )
    const messageMatch = url.pathname.match(
      /^\/api\/v1\/runs\/([^/]+)\/messages$/,
    )
    const branchMatch = url.pathname.match(
      /^\/api\/v1\/runs\/([^/]+)\/branches$/,
    )
    const branchMergeMatch = url.pathname.match(
      /^\/api\/v1\/runs\/([^/]+)\/branches\/([^/]+)\/merge$/,
    )
    const artifactContentMatch = url.pathname.match(
      /^\/api\/v1\/runs\/([^/]+)\/artifacts\/([^/]+)\/content$/,
    )
    try {
      if (request.method === 'GET' && url.pathname === '/api/v1/project') {
        if (!options.project_service) return projectServiceUnavailable()
        return json({
          data: browserProjectSchema.parse(
            await options.project_service.getProject(),
          ),
        }, 200)
      }
      if (request.method === 'POST' && url.pathname === '/api/v1/project/runs') {
        if (!options.project_service) return projectServiceUnavailable()
        const input = await readRequestJson(request)
        if (input instanceof Response) return input
        const parsed = createBrowserRunRequestSchema.safeParse(input)
        if (!parsed.success) {
          return apiError(422, 'validation_error', 'The run request is invalid.')
        }
        return json({
          data: browserProjectSchema.parse(
            await options.project_service.createRun(parsed.data),
          ),
        }, 201)
      }
      if (
        request.method === 'POST' &&
        url.pathname === '/api/v1/project/active-run'
      ) {
        if (!options.project_service) return projectServiceUnavailable()
        const input = await readRequestJson(request)
        if (input instanceof Response) return input
        const parsed = selectBrowserRunRequestSchema.safeParse(input)
        if (!parsed.success) {
          return apiError(422, 'validation_error', 'The run selection is invalid.')
        }
        return json({
          data: browserProjectSchema.parse(
            await options.project_service.selectRun(parsed.data.run_id),
          ),
        }, 200)
      }
      if (request.method === 'GET' && url.pathname === '/api/v1/core1/preflight') {
        if (!options.core1_preflight) {
          return apiError(
            503,
            'core1_preflight_unavailable',
            'The Core 1 prerequisite service is not configured.',
          )
        }
        const report = await options.core1_preflight()
        return json({
          data: browserCore1PreflightSchema.parse({
            schema_version: 1,
            domain_pack: {
              name: 'ERcoding',
              ...report.pack,
            },
            core: {
              core_id: 'core1',
              label: 'Understanding data',
              entrypoint: azCore1Manifest.entrypoint.function_name,
              gate_count: azCore1Manifest.gates.length,
              expected_artifact_count:
                azCore1Manifest.required_artifacts.length,
              gates: azCore1Manifest.gates.map(gate => ({
                gate_code: gate.gate_id,
                owner: gate.owner,
                blocking_scope: gate.blocking_scope,
              })),
              expected_artifacts: [...azCore1Manifest.required_artifacts],
            },
            r_runtime: report.r_runtime,
            required_packages: report.required_packages,
            optional_packages: report.optional_packages,
            execution: report.execution,
          }),
        }, 200)
      }
      if (
        request.method === 'GET' &&
        url.pathname === '/api/v1/conversation/studies'
      ) {
        if (!options.conversation_service) return conversationServiceUnavailable()
        return json({
          data: options.conversation_service.listStudies().map(study =>
            browserConversationStudySchema.parse(study)),
        }, 200)
      }
      if (request.method === 'POST' && messageMatch) {
        if (!options.conversation_service) return conversationServiceUnavailable()
        const input = await readRequestJson(request)
        if (input instanceof Response) return input
        const parsed = browserConversationMessageRequestSchema.safeParse(input)
        if (!parsed.success) {
          return apiError(
            422,
            'validation_error',
            'The conversation message is invalid.',
          )
        }
        const launch = await options.conversation_service.launch(
          messageMatch[1]!,
          parsed.data,
        )
        return json({ data: browserConversationLaunchSchema.parse(launch) }, 202)
      }
      if (request.method === 'POST' && workflowMatch) {
        if (!options.workflow_service) {
          return apiError(503, 'workflow_service_unavailable', 'The full AZ Core workflow coordinator is not configured.')
        }
        const input = await readRequestJson(request)
        if (input instanceof Response) return input
        const action = workflowMatch[2]!
        const { eventStore, projection } = await servicesForRun(workflowMatch[1]!)
        const identityEvent = (await eventStore.read()).find(event =>
          event.event_type === 'run.created' && event.run_id === workflowMatch[1])
        if (!identityEvent?.correlation_id) {
          return apiError(409, 'run_identity_incomplete', 'The run is missing a correlation identity for workflow coordination.')
        }
        const identity = {
          project_id: identityEvent.project_id,
          run_id: identityEvent.run_id,
          conversation_id: identityEvent.conversation_id,
          correlation_id: identityEvent.correlation_id,
        }
        if (!(eventStore instanceof FileEventStore)) {
          return apiError(503, 'workflow_event_store_unsupported', 'The full coordinator requires a durable native file event store.')
        }
        if (action === 'start') {
          const parsed = browserWorkflowStartRequestSchema.safeParse(input)
          if (!parsed.success) return apiError(422, 'validation_error', 'The workflow request is invalid.')
          const started = await options.workflow_service.start(eventStore, identity, parsed.data)
          if (parsed.data.execution_policy === 'full_auto') {
            await options.workflow_service.runUntilPause(eventStore, identity, started.workflow_id)
          }
        } else {
          const parsed = browserWorkflowControlRequestSchema.safeParse(input)
          if (!parsed.success) return apiError(422, 'validation_error', 'The workflow request is invalid.')
          if (action === 'advance') {
            await options.workflow_service.advance(eventStore, identity, parsed.data.workflow_id)
          } else if (action === 'pause') {
            await options.workflow_service.pause(eventStore, identity, parsed.data.workflow_id, parsed.data.reason ?? 'Paused by the operator.')
          } else if (action === 'resume') {
            await options.workflow_service.resume(eventStore, identity, parsed.data.workflow_id)
          } else if (action === 'cancel') {
            await options.workflow_service.cancel(eventStore, identity, parsed.data.workflow_id, parsed.data.reason ?? 'Cancelled by the operator.')
          } else if (action === 'retry') {
            if (!parsed.data.core_id || !parsed.data.rationale) return apiError(422, 'validation_error', 'Retry requires core_id and rationale.')
            await options.workflow_service.retry(eventStore, identity, parsed.data.workflow_id, parsed.data.core_id, parsed.data.rationale)
          }
        }
        return json({ data: await projection.getWorkbench(workflowMatch[1]!) }, 202)
      }
      if (request.method === 'POST' && branchMatch) {
        if (!options.project_service) return projectServiceUnavailable()
        let input: unknown = undefined
        if (request.headers.get('content-type')?.includes('application/json')) {
          input = await readRequestJson(request)
          if (input instanceof Response) return input
        }
        const objective = typeof input === 'object' && input !== null &&
          'objective' in input && typeof input.objective === 'string'
          ? input.objective
          : undefined
        const branch = await options.project_service.createBranch(
          branchMatch[1]!,
          objective,
        )
        return json({ data: browserBranchSchema.parse({
          schema_version: 1,
          ...branch,
        }) }, 201)
      }
      if (request.method === 'POST' && branchMergeMatch) {
        if (!options.project_service) return projectServiceUnavailable()
        const input = await readRequestJson(request)
        if (input instanceof Response) return input
        const parsed = browserBranchMergeRequestSchema.safeParse(input)
        if (!parsed.success) {
          return apiError(422, 'validation_error', 'The branch merge request is invalid.')
        }
        const merged = await options.project_service.mergeBranch(
          branchMergeMatch[1]!,
          branchMergeMatch[2]!,
          parsed.data,
        )
        return json({ data: browserBranchMergeSchema.parse(merged) }, 200)
      }
      if (request.method === 'GET' && artifactContentMatch) {
        if (!options.project_service) return projectServiceUnavailable()
        const served = await options.project_service.readArtifact(
          artifactContentMatch[1]!,
          artifactContentMatch[2]!,
        )
        if (!served) {
          return apiError(
            404,
            'artifact_not_found',
            'The requested artifact is unavailable.',
          )
        }
        return new Response(new Uint8Array(served.bytes), {
          status: 200,
          headers: {
            'content-type': served.media_type,
            'cache-control': 'no-store',
          },
        })
      }
      if (request.method === 'GET' && workbenchMatch) {
        const { projection } = await servicesForRun(workbenchMatch[1]!)
        const data = await projection.getWorkbench(workbenchMatch[1]!)
        return json(browserWorkbenchResponseSchema.parse({ data }), 200)
      }
      if (request.method === 'GET' && eventsMatch) {
        const afterValue = url.searchParams.get('after') ?? '0'
        if (!/^\d+$/.test(afterValue)) {
          return apiError(400, 'invalid_cursor', 'The replay cursor is invalid.')
        }
        const { projection } = await servicesForRun(eventsMatch[1]!)
        const events = await projection.replay(
          eventsMatch[1]!,
          Number.parseInt(afterValue, 10),
        )
        const body = events.map(event => [
          `id: ${event.cursor.stream_position}`,
          `event: ${event.event_type}`,
          `data: ${JSON.stringify(event)}`,
          '',
        ].join('\n')).join('\n')
        return new Response(body, {
          status: 200,
          headers: {
            'content-type': 'text/event-stream; charset=utf-8',
            'cache-control': 'no-store',
          },
        })
      }
      if (request.method === 'GET' && conversationStreamMatch) {
        if (!options.conversation_stream_hub) {
          return apiError(503, 'conversation_stream_unavailable', 'Live answer streaming is not configured.')
        }
        const afterValue = url.searchParams.get('after') ?? '0'
        if (!/^\d+$/.test(afterValue)) {
          return apiError(400, 'invalid_cursor', 'The conversation stream cursor is invalid.')
        }
        return options.conversation_stream_hub.openSse(
          conversationStreamMatch[1]!,
          Number.parseInt(afterValue, 10),
        )
      }
      if (request.method === 'POST' && gateMatch) {
        let input: unknown
        try {
          input = await request.json()
        } catch {
          return apiError(400, 'invalid_json', 'The request body is invalid JSON.')
        }
        const parsed = gateDecisionRequestSchema.safeParse(input)
        if (!parsed.success) {
          return apiError(422, 'validation_error', 'The gate decision is invalid.')
        }
        const { eventStore, processor, projection } = await servicesForRun(
          gateMatch[1]!,
        )
        const workbench = await projection.getWorkbench(gateMatch[1]!)
        const gate = workbench.gates.find(item => item.gate_id === gateMatch[2])
        if (!gate) {
          return apiError(404, 'gate_not_found', 'The requested gate does not exist.')
        }
        const priorEvents = await eventStore.read()
        const priorCommandEvent = priorEvents.find(event =>
          event.command?.idempotency_key === parsed.data.idempotency_key)
        const retriesThisGate = priorCommandEvent?.event_type === 'gate.resolved'
          && priorCommandEvent.payload.gate_id === gate.gate_id
        if (priorCommandEvent && !retriesThisGate) {
          return apiError(
            409,
            'idempotency_conflict',
            'The idempotency key was already used for another operation.',
          )
        }
        if (gate.status === 'resolved' && !retriesThisGate) {
          return apiError(
            409,
            'gate_already_resolved',
            'The gate already has a durable decision.',
          )
        }
        if (parsed.data.selected_option_id) {
          const selected = gate.options?.find(option =>
            option.option_id === parsed.data.selected_option_id)
          if (!selected || selected.decision !== parsed.data.decision) {
            return apiError(
              422,
              'invalid_gate_option',
              'The selected Gate option is not registered for this Gate or does not match its decision.',
            )
          }
        }
        const identity = priorEvents.find(
          event => event.run_id === gateMatch[1],
        )!
        if (!identity.correlation_id) {
          return apiError(
            409,
            'run_identity_incomplete',
            'The run is missing a correlation identity for the Gate decision.',
          )
        }
        const workflowCore1Gate = gate.workflow_id
          ? findAzCore1Gate(gate.gate_code)
          : undefined
        if (gate.workflow_id && !workflowCore1Gate) {
          return apiError(
            409,
            'unknown_workflow_gate',
            'The durable workflow Gate is not part of the frozen Core 1 Gate registry.',
          )
        }
        if (workflowCore1Gate) {
          if (!options.gate_decision_recorder) {
            return apiError(
              503,
              'az_gate_recorder_unavailable',
              'The authoritative AZ Gate recorder is not configured.',
            )
          }
          if (!(eventStore instanceof FileEventStore)) {
            return apiError(
              503,
              'az_gate_event_store_unsupported',
              'The authoritative AZ Gate recorder requires a native run.',
            )
          }
          if (!parsed.data.selected_option_id) {
            return apiError(
              422,
              'gate_option_required',
              'A registered option is required for this AZ Core 1 Gate.',
            )
          }
          await options.gate_decision_recorder.record({
            native_run_root: eventStore.rootDirectory,
            workflow_id: gate.workflow_id!,
            gate_id: workflowCore1Gate.gate_id,
            option_id: parsed.data.selected_option_id,
            rationale: parsed.data.rationale,
          })
        }
        const digest = createHash('sha256')
          .update(parsed.data.idempotency_key)
          .digest('hex')
          .slice(0, 24)
        const resolved = await processor.execute({
          schema_version: 1,
          command_id: `cmd_browser_gate_${digest}`,
          command_type: 'gate.resolve',
          timestamp: clock(),
          project_id: identity.project_id,
          run_id: identity.run_id,
          conversation_id: identity.conversation_id,
          correlation_id: identity.correlation_id,
          idempotency_key: parsed.data.idempotency_key,
          visibility: 'internal',
          payload: {
            gate_id: gate.gate_id,
            decision: parsed.data.decision,
            rationale: parsed.data.rationale,
            decided_by: parsed.data.decided_by,
            ...(parsed.data.selected_option_id
              ? { selected_option_id: parsed.data.selected_option_id }
              : {}),
          },
        })
        const contextManager = new RuntimeContextManager(eventStore, {
          clock,
        })
        await contextManager.record({
          project_id: identity.project_id,
          run_id: identity.run_id,
          conversation_id: identity.conversation_id,
          correlation_id: identity.correlation_id,
          timestamp: clock(),
          visibility: 'conversation',
        }, {
          context_id: `ctx_gate_${digest}`,
          scope: 'run',
          kind: 'decision',
          title: `Gate decision · ${gate.gate_code}`,
          content: `${parsed.data.decision}: ${parsed.data.rationale}`,
          source: 'gate_decision',
          visible_to_roles: ['worker', 'orchestrator', 'data_auditor', 'reviewer'],
          source_event_ids: [resolved.event.event_id],
          artifact_ids: [],
          gate_ids: [gate.gate_id],
          tags: ['gate', gate.gate_code.toLowerCase()],
        })
        const updated = await projection.getWorkbench(gateMatch[1]!)
        if (
          !resolved.deduplicated
          && gate.workflow_id
          && gate.blocking
          && eventStore instanceof FileEventStore
          && !updated.gates.some(candidate =>
            candidate.workflow_id === gate.workflow_id
            && candidate.blocking
            && candidate.status === 'pending')
        ) {
          schedulePostGateContinuation(options.post_gate_continuation, {
            event_store: eventStore,
            identity: {
              project_id: identity.project_id,
              run_id: identity.run_id,
              conversation_id: identity.conversation_id,
              correlation_id: identity.correlation_id,
            },
            workflow_id: gate.workflow_id,
            gate_id: gate.gate_id,
            gate_code: gate.gate_code,
            decision: parsed.data.decision,
            resolution_event_id: resolved.event.event_id,
            idempotency_key: parsed.data.idempotency_key,
          })
        }
        return json({
          data: browserGateSchema.parse(
            updated.gates.find(item => item.gate_id === gate.gate_id),
          ),
        }, 200)
      }
      return apiError(404, 'route_not_found', 'The requested API route does not exist.')
    } catch (error) {
      if (error instanceof BrowserRunNotFoundError) {
        return apiError(404, 'run_not_found', 'The requested run does not exist.')
      }
      if (error instanceof BrowserNativeRunNotFoundError) {
        return apiError(404, 'run_not_found', 'The requested run does not exist.')
      }
      if (error instanceof BrowserBranchNotFoundError) {
        return apiError(404, 'branch_not_found', 'The requested branch does not exist.')
      }
      if (error instanceof BrowserBranchMergeConflictError) {
        return apiError(409, 'branch_merge_conflict', error.message)
      }
      if (error instanceof Core12ConversationError) {
        const status = error.code === 'unknown_study' ? 400 : 409
        return apiError(status, error.code, conversationErrorMessage(error.code))
      }
      if (error instanceof IdempotencyConflictError) {
        return apiError(
          409,
          'idempotency_conflict',
          'The idempotency key was already used for a different Gate decision.',
        )
      }
      if (error instanceof AzGateDecisionRecorderError) {
        const conflict = error.code === 'conflicting_decision'
          || error.code === 'ambiguous_decision'
        return apiError(
          conflict ? 409 : error.code === 'invalid_input' ? 422 : 502,
          conflict ? 'az_gate_decision_conflict' : 'az_gate_recording_failed',
          conflict
            ? 'A different authoritative AZ Gate decision already exists.'
            : 'The authoritative AZ Gate decision could not be verified.',
        )
      }
      throw error
    }
  }
}

function schedulePostGateContinuation(
  continuation: PostGateContinuation | undefined,
  input: PostGateContinuationInput,
): void {
  if (!continuation) return
  queueMicrotask(() => {
    void Promise.resolve()
      .then(() => continuation(input))
      // The Gate response must remain independent of the downstream Core run.
      // Continuation implementations own their durable failure/status signal.
      .catch(() => undefined)
  })
}

async function readRequestJson(request: Request): Promise<unknown | Response> {
  try {
    return await request.json()
  } catch {
    return apiError(400, 'invalid_json', 'The request body is invalid JSON.')
  }
}

function projectServiceUnavailable(): Response {
  return apiError(
    503,
    'project_service_unavailable',
    'The native project service is not configured.',
  )
}

function conversationServiceUnavailable(): Response {
  return apiError(
    503,
    'conversation_service_unavailable',
    'The governed Core 1-to-2 conversation service is not configured.',
  )
}

function conversationErrorMessage(
  code: Core12ConversationError['code'],
): string {
  if (code === 'unknown_study') return 'The selected study is unavailable.'
  if (code === 'evaluation_mode_required') {
    return 'Core 1-to-2 scaffold execution requires an evaluation-mode run.'
  }
  if (code === 'run_blocked_by_gate') {
    return 'Resolve the pending blocking gate before starting another task.'
  }
  if (code === 'run_already_has_workflow') {
    return 'This run already contains a governed Core workflow. Create a new analysis run instead of starting a second workflow in the same evidence history.'
  }
  return 'This run already has an active task.'
}

function json(value: unknown, status: number): Response {
  return Response.json(value, {
    status,
    headers: { 'cache-control': 'no-store' },
  })
}

function apiError(status: number, code: string, message: string): Response {
  return json({ error: { code, message } }, status)
}
