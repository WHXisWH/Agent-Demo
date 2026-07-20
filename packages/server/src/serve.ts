import { randomUUID } from 'node:crypto'
import { resolve } from 'node:path'
import { FileEventStore, FileNativeWorkspace } from '@er-agent/runtime'
import {
  createLocalRRuntimeProbe,
  inspectAzCore1Prerequisites,
} from '@er-agent/az-compat'
import { loadOpenAiCompatibleEnvironment } from '@er-agent/model-gateway'
import { createBrowserApiHandler } from './browserApi.js'
import { BrowserProjectService } from './browserProjectService.js'
import { Core12ConversationService } from './core12ConversationService.js'
import { startLocalHttpServer } from './httpServer.js'
import { createPipelineApiHandler } from './pipelineApi.js'
import { PipelineRunService } from './pipelineRunService.js'
import {
  buildStudyCatalog,
  createRealPipelineRunner,
  resolvePinnedAzRuntimeRoot,
} from './pipelineSetup.js'
import { AzWorkflowService } from './workflowService.js'
import { ConversationStreamHub } from './conversationStreamHub.js'
import { AzGateDecisionRecorder } from './azGateDecisionRecorder.js'
import { WorkflowContinuationService } from './workflowContinuationService.js'

const runRoot = process.env.ER_AGENT_RUN_ROOT
const projectRoot = process.env.ER_AGENT_PROJECT_ROOT
if ((runRoot ? 1 : 0) + (projectRoot ? 1 : 0) !== 1) {
  throw new Error(
    'Set exactly one of ER_AGENT_PROJECT_ROOT or ER_AGENT_RUN_ROOT.',
  )
}
const azPackRoot = process.env.ER_AGENT_AZ_PACK_ROOT
const rProbe = createLocalRRuntimeProbe()
let projectService: BrowserProjectService | undefined
if (projectRoot) {
  const resolvedProjectRoot = resolve(projectRoot)
  const workspace = new FileNativeWorkspace({
    project_root: resolvedProjectRoot,
  })
  const projectId = process.env.ER_AGENT_PROJECT_ID
  if (projectId) {
    await workspace.initializeProject(projectId)
  } else {
    await workspace.openProject()
  }
  projectService = new BrowserProjectService({
    project_root: resolvedProjectRoot,
    identity_factory: () => ({
      run_id: `run_${randomUUID()}`,
      conversation_id: `con_${randomUUID()}`,
      correlation_id: `cor_${randomUUID()}`,
    }),
  })
}

const pipelineRuntime = await createPipelineRuntime()
const preflightAzRoot = pipelineRuntime?.az_root ??
  (azPackRoot ? resolve(azPackRoot) : undefined)
const conversationStreamHub = new ConversationStreamHub()
const conversationService = createConversationService(pipelineRuntime, conversationStreamHub)
const gateDecisionRecorder = pipelineRuntime
  ? new AzGateDecisionRecorder({
      az_root: pipelineRuntime.az_root,
      ...(process.env.ER_AGENT_PYTHON
        ? { python_executable: process.env.ER_AGENT_PYTHON }
        : {}),
    })
  : undefined
const workflowContinuation = pipelineRuntime
  ? new WorkflowContinuationService({
      workflow_service: pipelineRuntime.workflow_service,
      stream_hub: conversationStreamHub,
    })
  : undefined

const browserHandler = createBrowserApiHandler({
  ...(runRoot
    ? { event_store: new FileEventStore(resolve(runRoot)) }
    : {}),
  ...(projectService
    ? {
        project_service: projectService,
        event_store_for_run: (runId: string) =>
          projectService.openEventStore(runId),
      }
    : {}),
  ...(conversationService ? { conversation_service: conversationService } : {}),
  conversation_stream_hub: conversationStreamHub,
  ...(pipelineRuntime ? { workflow_service: pipelineRuntime.workflow_service } : {}),
  ...(gateDecisionRecorder
    ? { gate_decision_recorder: gateDecisionRecorder }
    : {}),
  ...(workflowContinuation
    ? {
        post_gate_continuation: async (input: Parameters<WorkflowContinuationService['continueAfterGate']>[0]) => {
          await workflowContinuation.continueAfterGate(input)
        },
      }
    : {}),
  ...(preflightAzRoot
    ? {
        core1_preflight: () => inspectAzCore1Prerequisites(
          preflightAzRoot,
          rProbe,
        ),
      }
    : {}),
})

const pipelineHandler = pipelineRuntime?.handler

const server = await startLocalHttpServer({
  handler: (request: Request) => {
    const pathname = new URL(request.url).pathname
    if (pipelineHandler && pathname.startsWith('/api/v1/pipeline')) {
      return pipelineHandler(request)
    }
    return browserHandler(request)
  },
  host: process.env.ER_AGENT_API_HOST ?? '127.0.0.1',
  port: Number.parseInt(process.env.ER_AGENT_API_PORT ?? '4318', 10),
})

async function createPipelineRuntime() {
  const azRoot = process.env.ER_AGENT_AZ_ROOT
  const rscriptPath = process.env.ER_AGENT_RSCRIPT
  if (!azRoot || !rscriptPath) return undefined
  const datasetsRoot = process.env.ER_AGENT_DATASETS_ROOT ?? resolve('datasets')
  const studies = await buildStudyCatalog(datasetsRoot)
  if (studies.length === 0) return undefined
  const pinnedAzRoot = await resolvePinnedAzRuntimeRoot(azRoot)
  const runsRoot =
    process.env.ER_AGENT_PIPELINE_RUNS_ROOT ??
    resolve(projectRoot ?? '.', '.keiji', 'pipeline_runs')
  const service = new PipelineRunService({
    runs_root: runsRoot,
    az_root: pinnedAzRoot,
    studies,
    runner: createRealPipelineRunner({ rscript_path: resolve(rscriptPath) }),
  })
  await service.rehydrate()
  const runner = createRealPipelineRunner({ rscript_path: resolve(rscriptPath) })
  return {
    handler: createPipelineApiHandler({ service }),
    studies,
    az_root: pinnedAzRoot,
    rscript_path: resolve(rscriptPath),
    workflow_service: new AzWorkflowService({
      az_root: pinnedAzRoot,
      studies,
      runner,
    }),
  }
}

function createConversationService(
  pipeline: Awaited<ReturnType<typeof createPipelineRuntime>>,
  conversationStreamHub: ConversationStreamHub,
) {
  if (!pipeline || !projectService || !process.env.ER_AGENT_MODEL_ENDPOINT) {
    return undefined
  }
  const loaded = loadOpenAiCompatibleEnvironment(process.env)
  return new Core12ConversationService({
    project_service: projectService,
    studies: pipeline.studies,
    az_root: pipeline.az_root,
    model_adapter: loaded.adapter,
    workflow_service: pipeline.workflow_service,
    ...(process.env.ER_AGENT_MODEL_API_KEY
      ? { explicit_secrets: [process.env.ER_AGENT_MODEL_API_KEY] }
      : {}),
    stream_hub: conversationStreamHub,
  })
}

process.stdout.write(`ER Agent local API listening at ${server.origin}\n`)

if (workflowContinuation) {
  void recoverEligibleWorkflows(workflowContinuation).catch(error => {
    process.stderr.write(
      `Workflow continuation recovery failed: ${safeStartupError(error)}\n`,
    )
  })
}

async function recoverEligibleWorkflows(
  continuation: WorkflowContinuationService,
): Promise<void> {
  const stores: FileEventStore[] = []
  if (runRoot) stores.push(new FileEventStore(resolve(runRoot)))
  if (projectService) {
    const project = await projectService.getProject()
    for (const run of project.runs) {
      stores.push(await projectService.openEventStore(run.run_id))
    }
  }
  for (const store of stores) {
    const identityEvent = (await store.read()).find(event =>
      event.event_type === 'run.created')
    if (!identityEvent?.correlation_id) continue
    await continuation.recoverEligible(store, {
      project_id: identityEvent.project_id,
      run_id: identityEvent.run_id,
      conversation_id: identityEvent.conversation_id,
      correlation_id: identityEvent.correlation_id,
    })
  }
}

function safeStartupError(error: unknown): string {
  return (error instanceof Error ? error.message : String(error))
    .replace(/(?:[A-Za-z]:[\\/]|\/)(?:[^\s"'<>]+[\\/])*[^\s"'<>]*/g, '[local path withheld]')
    .replace(/\s+/g, ' ')
    .slice(0, 512)
}

for (const signal of ['SIGINT', 'SIGTERM'] as const) {
  process.once(signal, async () => {
    await server.close()
    process.exit(0)
  })
}
