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

export const azCore12EvaluationV1Definition:
CanonicalModelRequest['tools'][number] = {
  name: 'az_core12_evaluation',
  version: '1',
  description:
    'Run the pinned AZ Core 1-to-2 scaffold as evaluation evidence against the locally bound prepared synthetic study.',
  input_schema: {
    type: 'object',
    properties: {
      stage: { type: 'string', enum: ['core1_to_core2'] },
    },
    required: ['stage'],
    additionalProperties: false,
  },
}

type RunAzPipeline = (
  executor: AzPipelineExecutor,
  request: AzPipelineRunRequest,
) => Promise<AzPipelineRunResult>

export type AzCore12EvaluationToolRuntimeOptions = {
  executor: AzPipelineExecutor
  az_root: string
  study_root: string
  run_root: string
  fixture: AzPipelineFixture
  timeout_ms: number
  run_pipeline?: RunAzPipeline
}

export type AzCore12EvaluationToolExecution = {
  observation: ToolExecutionObservation
  pipeline_result?: AzPipelineRunResult
}

export class AzCore12EvaluationToolRuntime {
  private readonly runPipeline: RunAzPipeline

  constructor(private readonly options: AzCore12EvaluationToolRuntimeOptions) {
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
  ): Promise<AzCore12EvaluationToolExecution> {
    if (options.signal.aborted) {
      return { observation: errorObservation(call, 'tool_cancelled') }
    }
    if (
      call.tool_name !== azCore12EvaluationV1Definition.name ||
      call.tool_version !== azCore12EvaluationV1Definition.version
    ) {
      return { observation: errorObservation(call, 'tool_not_allowed') }
    }
    if (
      Object.keys(call.arguments).length !== 1 ||
      call.arguments.stage !== 'core1_to_core2'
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
        stop_after_core: 2,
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
            code: 'az_core12_evaluation_failed',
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
    const core1Audit = pipelineResult.pipeline_status.find(
      row => row.core === 'core1_data_auditor',
    )
    const core1Release = core1Audit?.status.toLowerCase().includes('blocked')
      ? 'blocked'
      : 'unresolved'
    return {
      observation: observation(call, JSON.stringify({
        status: 'completed',
        execution_mode: 'evaluation',
        stage: 'core1_to_core2',
        core1_release: core1Release,
        core2_evidence: core1Release === 'blocked'
          ? 'scaffold_evaluation_after_core1_block'
          : 'scaffold_evaluation',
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
