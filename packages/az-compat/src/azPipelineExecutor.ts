/**
 * Builds the bounded R process executor used to launch the AZ pipeline scaffold.
 * Keeps the process-boundary policy (approved roots, no shell, output ceiling)
 * in one place so callers only supply paths, not raw spawn options.
 */

import { BoundedRProcessExecutor } from '@er-agent/tool-runtime'
import type { AzPipelineExecutor } from './azPipelineRunner.js'

const DEFAULT_OUTPUT_BYTES = 1_048_576

export type AzPipelineExecutorOptions = {
  rscript_path: string
  az_root: string
  study_root: string
  run_root: string
  environment?: Readonly<Record<string, string>>
  max_output_bytes?: number
}

export function createAzPipelineExecutor(
  options: AzPipelineExecutorOptions,
): AzPipelineExecutor {
  return new BoundedRProcessExecutor({
    executable: options.rscript_path,
    allowed_roots: [options.az_root, options.study_root, options.run_root],
    environment: options.environment ?? {},
    max_output_bytes: options.max_output_bytes ?? DEFAULT_OUTPUT_BYTES,
  })
}
