import {
  modelToolResultMessageSchema,
  type CanonicalModelRequest,
  type ModelToolCall,
} from '@er-agent/protocol'
import type {
  ToolExecutionObservation,
  ToolExecutionOptions,
} from '@er-agent/tool-runtime'
import {
  runAzPipeline,
  type AzPipelineExecutor,
  type AzPipelineFixture,
  type AzPipelineRunRequest,
  type AzPipelineRunResult,
} from './azPipelineRunner.js'

export const azCore1BuilderV1Definition:
CanonicalModelRequest['tools'][number] = {
  name: 'az_core1_builder',
  version: '1',
  description:
    'Run the governed AZ Core 1 builder against the locally bound prepared study.',
  input_schema: {
    type: 'object',
    properties: {
      stage: { type: 'string', enum: ['core1'] },
    },
    required: ['stage'],
    additionalProperties: false,
  },
}

type RunAzPipeline = (
  executor: AzPipelineExecutor,
  request: AzPipelineRunRequest,
) => Promise<AzPipelineRunResult>

export type AzCore1BuilderToolRuntimeOptions = {
  executor: AzPipelineExecutor
  az_root: string
  study_root: string
  run_root: string
  fixture: AzPipelineFixture
  timeout_ms: number
  run_pipeline?: RunAzPipeline
}

export type AzCore1BuilderToolExecution = {
  observation: ToolExecutionObservation
  pipeline_result?: AzPipelineRunResult
}

export class AzCore1BuilderToolRuntime {
  private readonly runPipeline: RunAzPipeline

  constructor(private readonly options: AzCore1BuilderToolRuntimeOptions) {
    this.runPipeline = options.run_pipeline ?? runAzPipeline
  }

  async execute(
    call: ModelToolCall,
    options: ToolExecutionOptions,
  ): Promise<ToolExecutionObservation> {
    return (await this.executeDetailed(call, options)).observation
  }

  async executeDetailed(
    call: ModelToolCall,
    options: ToolExecutionOptions,
  ): Promise<AzCore1BuilderToolExecution> {
    if (options.signal.aborted) {
      return { observation: errorObservation(call, 'tool_cancelled') }
    }
    if (
      call.tool_name !== azCore1BuilderV1Definition.name ||
      call.tool_version !== azCore1BuilderV1Definition.version
    ) {
      return { observation: errorObservation(call, 'tool_not_allowed') }
    }
    if (
      Object.keys(call.arguments).length !== 1 ||
      call.arguments.stage !== 'core1'
    ) {
      return { observation: errorObservation(call, 'invalid_tool_arguments') }
    }

    let pipelineResult: AzPipelineRunResult
    try {
      pipelineResult = await this.runPipeline(this.options.executor, {
        az_root: this.options.az_root,
        study_root: this.options.study_root,
        run_root: this.options.run_root,
        fixture: this.options.fixture,
        stop_after_core: 1,
        timeout_ms: this.options.timeout_ms,
        signal: options.signal,
      })
    } catch {
      return { observation: errorObservation(call, 'tool_execution_failed') }
    }

    if (pipelineResult.status === 'cancelled') {
      return {
        observation: errorObservation(call, 'tool_cancelled'),
        pipeline_result: pipelineResult,
      }
    }
    if (pipelineResult.status === 'failed') {
      return {
        observation: observation(call, JSON.stringify({
          error: {
            code: 'az_core1_execution_failed',
            process_code: safeToken(pipelineResult.code),
            exit_code: pipelineResult.exit_code,
          },
        }), true),
        pipeline_result: pipelineResult,
      }
    }

    const artifactCounts: Record<string, number> = {
      total: pipelineResult.artifacts.length,
    }
    for (const artifact of pipelineResult.artifacts) {
      artifactCounts[artifact.kind] = (artifactCounts[artifact.kind] ?? 0) + 1
    }
    return {
      observation: observation(call, JSON.stringify({
        status: 'completed',
        stage: 'core1',
        pipeline_status: pipelineResult.pipeline_status.map(row => ({
          core: safeToken(row.core),
          status: safeToken(row.status),
        })),
        artifact_counts: artifactCounts,
      }), false),
      pipeline_result: pipelineResult,
    }
  }
}

function errorObservation(
  call: ModelToolCall,
  code:
    | 'tool_not_allowed'
    | 'invalid_tool_arguments'
    | 'tool_cancelled'
    | 'tool_execution_failed',
): ToolExecutionObservation {
  return observation(call, JSON.stringify({ error: { code } }), true)
}

function observation(
  call: ModelToolCall,
  content: string,
  isError: boolean,
): ToolExecutionObservation {
  return modelToolResultMessageSchema.parse({
    role: 'tool',
    tool_call_id: call.tool_call_id,
    content,
    is_error: isError,
  })
}

function safeToken(value: string): string {
  return /^[A-Za-z0-9][A-Za-z0-9_.-]{0,127}$/.test(value)
    ? value
    : 'unrecognized'
}
