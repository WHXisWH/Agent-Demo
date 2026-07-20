import { execFile } from 'node:child_process'
import { lstat, readFile, realpath } from 'node:fs/promises'
import { isAbsolute, join, relative, resolve, sep } from 'node:path'
import { promisify } from 'node:util'
import {
  azCore1GateRegistry,
  findAzCore1Gate,
  parseCsv,
  type AzCore1GateDefinition,
} from '@er-agent/az-compat'
import { workflowIdSchema } from '@er-agent/protocol'
import { restoreGateDecisionEvidence } from './gateEvidenceAuthority.js'

const execFileAsync = promisify(execFile)
const DEFAULT_TIMEOUT_MS = 30_000
const MAX_PROCESS_OUTPUT_BYTES = 1_048_576

export type Core1GateId = AzCore1GateDefinition['gate_id']

export type AzGateDecisionProcessRequest = {
  executable: string
  args: readonly string[]
  cwd: string
  timeout_ms: number
}

export type AzGateDecisionProcessResult = {
  exit_code: number | null
  stdout: string
  stderr: string
}

export type AzGateDecisionProcessExecutor = (
  request: AzGateDecisionProcessRequest,
) => Promise<AzGateDecisionProcessResult>

export type AzGateDecisionRecorderOptions = {
  az_root: string
  python_executable?: string
  timeout_ms?: number
  execute_process?: AzGateDecisionProcessExecutor
}

export type AzGateDecisionRecordInput = {
  native_run_root: string
  workflow_id: string
  gate_id: Core1GateId
  option_id: string
  rationale: string
  evidence_note?: string
  audit_id?: string
  resolution_status?:
  | 'accepted_exclusion'
  | 'accepted_risk'
  | 'corrected'
  | 'false_positive'
  | 'not_applicable'
  resolution_note?: string
}

export type AzGateDecisionRecordResult = {
  status: 'recorded' | 'already_recorded'
  gate_id: Core1GateId
  option_id: string
  az_option_id: string
  decision_id: string
  evidence: {
    decision_log: 'decisions/decision_log.csv'
    review_gates: 'decisions/review_gates.csv'
    spec_patch: 'decisions/er_workflow_spec.patch.yaml'
  }
}

export type AzGateDecisionRecorderErrorCode =
  | 'invalid_input'
  | 'invalid_az_installation'
  | 'invalid_pipeline_root'
  | 'process_failed'
  | 'conflicting_decision'
  | 'ambiguous_decision'
  | 'incomplete_evidence'

export class AzGateDecisionRecorderError extends Error {
  constructor(
    readonly code: AzGateDecisionRecorderErrorCode,
    message: string,
  ) {
    super(message)
    this.name = 'AzGateDecisionRecorderError'
  }
}

type CsvRecord = Readonly<Record<string, string>>

type VerifiedDecisionEvidence = {
  decision_id: string
}

/**
 * Translate a checked-in ER Agent option ID to the letter consumed by the
 * parent AZ interaction-gate registry. The checked-in label and array order
 * must agree, so accidental registry reordering fails before any side effect.
 */
export function azOptionLetterForCore1GateOption(
  gateId: Core1GateId,
  optionId: string,
): string {
  const gate = findAzCore1Gate(gateId)
  if (!gate) {
    throw new AzGateDecisionRecorderError(
      'invalid_input',
      `Unknown AZ Core 1 Gate: ${gateId}`,
    )
  }
  const index = gate.options.findIndex(option => option.option_id === optionId)
  if (index < 0) {
    throw new AzGateDecisionRecorderError(
      'invalid_input',
      `Unknown AZ Core 1 Gate option: ${gateId}/${optionId}`,
    )
  }
  const letter = String.fromCharCode('A'.charCodeAt(0) + index)
  const labelPrefix = gate.options[index]?.label.match(/^([A-Z])\.\s/u)?.[1]
  if (labelPrefix !== letter) {
    throw new AzGateDecisionRecorderError(
      'invalid_input',
      `Checked-in AZ option order is inconsistent for ${gateId}/${optionId}`,
    )
  }
  return letter
}

/**
 * Records one Core 1 Gate choice through AZ's authoritative Python recorder.
 * All filesystem access is pinned to `<native run>/workflow/<id>/pipeline`.
 */
export class AzGateDecisionRecorder {
  private readonly azRoot: string
  private readonly pythonExecutable: string
  private readonly timeoutMs: number
  private readonly executeProcess: AzGateDecisionProcessExecutor
  private readonly operationTails = new Map<string, Promise<void>>()

  constructor(options: AzGateDecisionRecorderOptions) {
    if (!isAbsolute(options.az_root)) {
      throw new AzGateDecisionRecorderError(
        'invalid_az_installation',
        'AZ root must be an absolute path',
      )
    }
    this.azRoot = resolve(options.az_root)
    this.pythonExecutable = options.python_executable ?? 'python3'
    this.timeoutMs = options.timeout_ms ?? DEFAULT_TIMEOUT_MS
    if (!Number.isInteger(this.timeoutMs) || this.timeoutMs < 1) {
      throw new AzGateDecisionRecorderError(
        'invalid_input',
        'Gate recorder timeout must be a positive integer',
      )
    }
    this.executeProcess = options.execute_process ?? executeProcess
  }

  async record(
    input: AzGateDecisionRecordInput,
  ): Promise<AzGateDecisionRecordResult> {
    const parsedWorkflowId = workflowIdSchema.safeParse(input.workflow_id)
    if (!parsedWorkflowId.success) {
      throw new AzGateDecisionRecorderError(
        'invalid_input',
        `Invalid workflow ID: ${input.workflow_id}`,
      )
    }
    const rationale = requireBoundedText(input.rationale, 'rationale')
    const azOptionId = azOptionLetterForCore1GateOption(
      input.gate_id,
      input.option_id,
    )
    const pipelineRoot = await fixedPipelineRoot(
      input.native_run_root,
      parsedWorkflowId.data,
    )
    await restoreGateDecisionEvidence(
      input.native_run_root,
      parsedWorkflowId.data,
    )
    const operationKey = `${pipelineRoot}\u0000${input.gate_id}`
    return this.enqueue(operationKey, () => this.recordLocked({
      ...input,
      workflow_id: parsedWorkflowId.data,
      rationale,
      pipelineRoot,
      azOptionId,
    }))
  }

  private async recordLocked(
    input: AzGateDecisionRecordInput & {
      pipelineRoot: string
      azOptionId: string
    },
  ): Promise<AzGateDecisionRecordResult> {
    const existing = await inspectDecisionEvidence(
      input.pipelineRoot,
      input.gate_id,
      input.azOptionId,
      input.rationale,
      false,
    )
    if (existing) {
      return resultFor(input, existing, 'already_recorded')
    }

    const scriptPath = await fixedRecorderScript(this.azRoot)
    const args = [
      scriptPath,
      'record',
      '--gate-id',
      input.gate_id,
      '--run-root',
      input.pipelineRoot,
      '--option',
      input.azOptionId,
      '--rationale',
      input.rationale,
    ]
    appendOptionalArgument(args, '--evidence-note', input.evidence_note)
    appendOptionalArgument(args, '--audit-id', input.audit_id)
    appendOptionalArgument(args, '--resolution-status', input.resolution_status)
    appendOptionalArgument(args, '--resolution-note', input.resolution_note)
    args.push('--json')

    const processResult = await this.executeProcess({
      executable: this.pythonExecutable,
      args,
      cwd: this.azRoot,
      timeout_ms: this.timeoutMs,
    })
    if (processResult.exit_code !== 0) {
      throw new AzGateDecisionRecorderError(
        'process_failed',
        `AZ Gate recorder failed with exit code ${String(processResult.exit_code)}: ${safeTail(processResult.stderr)}`,
      )
    }

    const verified = await inspectDecisionEvidence(
      input.pipelineRoot,
      input.gate_id,
      input.azOptionId,
      input.rationale,
      true,
    )
    if (!verified) {
      throw new AzGateDecisionRecorderError(
        'incomplete_evidence',
        `AZ Gate recorder did not persist evidence for ${input.gate_id}`,
      )
    }
    return resultFor(input, verified, 'recorded')
  }

  private enqueue<Result>(
    key: string,
    operation: () => Promise<Result>,
  ): Promise<Result> {
    const prior = this.operationTails.get(key) ?? Promise.resolve()
    const result = prior.then(operation)
    const tail = result.then(
      () => undefined,
      () => undefined,
    )
    this.operationTails.set(key, tail)
    return result.finally(() => {
      if (this.operationTails.get(key) === tail) this.operationTails.delete(key)
    })
  }
}

function resultFor(
  input: AzGateDecisionRecordInput & { azOptionId: string },
  verified: VerifiedDecisionEvidence,
  status: AzGateDecisionRecordResult['status'],
): AzGateDecisionRecordResult {
  return {
    status,
    gate_id: input.gate_id,
    option_id: input.option_id,
    az_option_id: input.azOptionId,
    decision_id: verified.decision_id,
    evidence: {
      decision_log: 'decisions/decision_log.csv',
      review_gates: 'decisions/review_gates.csv',
      spec_patch: 'decisions/er_workflow_spec.patch.yaml',
    },
  }
}

async function inspectDecisionEvidence(
  pipelineRoot: string,
  gateId: Core1GateId,
  azOptionId: string,
  rationale: string,
  requireDecision: boolean,
): Promise<VerifiedDecisionEvidence | undefined> {
  const decisionLog = await readOptionalFile(join(
    pipelineRoot,
    'decisions',
    'decision_log.csv',
  ))
  const reviewGates = await readOptionalFile(join(
    pipelineRoot,
    'decisions',
    'review_gates.csv',
  ))
  const specPatch = await readOptionalFile(join(
    pipelineRoot,
    'decisions',
    'er_workflow_spec.patch.yaml',
  ))
  const decisions = csvRecords(decisionLog).filter(row => row.gate_id === gateId)
  const reviews = csvRecords(reviewGates).filter(row => row.gate_id === gateId)
  const patches = patchGateEntries(specPatch).filter(entry => entry.gate_id === gateId)

  if (decisions.length === 0) {
    const confirmedReview = reviews.some(row => row.status === 'confirmed')
    if (confirmedReview || patches.length > 0) {
      throw new AzGateDecisionRecorderError(
        'incomplete_evidence',
        `Partial AZ Gate evidence exists without a decision-log row for ${gateId}`,
      )
    }
    if (requireDecision) {
      throw new AzGateDecisionRecorderError(
        'incomplete_evidence',
        `Decision log has no row for ${gateId}`,
      )
    }
    return undefined
  }
  if (decisions.length !== 1) {
    throw new AzGateDecisionRecorderError(
      'ambiguous_decision',
      `Decision log contains ${decisions.length} rows for ${gateId}`,
    )
  }
  const decision = decisions[0]
  if (
    decision?.status !== 'confirmed'
    || decision.selected_option_id !== azOptionId
    || decision.selected_options !== azOptionId
    || decision.rationale !== rationale
  ) {
    throw new AzGateDecisionRecorderError(
      'conflicting_decision',
      `A different AZ Gate decision already exists for ${gateId}`,
    )
  }
  if (!decision.decision_id || !decision.selected_option_text) {
    throw new AzGateDecisionRecorderError(
      'incomplete_evidence',
      `Decision-log evidence is incomplete for ${gateId}`,
    )
  }
  if (reviews.length !== 1) {
    throw new AzGateDecisionRecorderError(
      'incomplete_evidence',
      `Review-gate evidence count is ${reviews.length} for ${gateId}`,
    )
  }
  const review = reviews[0]
  if (review?.status !== 'confirmed' || review.selected_options !== azOptionId) {
    throw new AzGateDecisionRecorderError(
      'incomplete_evidence',
      `Review-gate evidence does not confirm ${gateId}/${azOptionId}`,
    )
  }
  if (patches.length !== 1) {
    throw new AzGateDecisionRecorderError(
      'incomplete_evidence',
      `Spec-patch evidence count is ${patches.length} for ${gateId}`,
    )
  }
  const patch = patches[0]
  if (
    patch?.status !== 'confirmed'
    || patch.selected_options !== azOptionId
    || patch.rationale !== rationale
  ) {
    throw new AzGateDecisionRecorderError(
      'incomplete_evidence',
      `Spec-patch evidence does not match ${gateId}/${azOptionId}`,
    )
  }
  return { decision_id: decision.decision_id }
}

function csvRecords(content: string | undefined): CsvRecord[] {
  if (!content) return []
  const rows = parseCsv(content)
  const header = (rows[0] ?? []).map((cell, index) =>
    index === 0 ? cell.replace(/^\uFEFF/u, '') : cell)
  return rows.slice(1)
    .filter(row => row.some(cell => cell.length > 0))
    .map(row => Object.fromEntries(
      header.map((column, index) => [column, row[index] ?? '']),
    ))
}

type PatchGateEntry = {
  gate_id: string
  status: string
  selected_options: string
  rationale: string
}

function patchGateEntries(content: string | undefined): PatchGateEntry[] {
  if (!content) return []
  const lines = content.split(/\r?\n/u)
  const starts = lines
    .map((line, index) => line.startsWith('  - gate_id:') ? index : -1)
    .filter(index => index >= 0)
  return starts.map((start, index) => {
    const end = starts[index + 1] ?? lines.length
    const block = lines.slice(start, end)
    return {
      gate_id: parseJsonScalar(
        block[0]?.slice('  - gate_id:'.length).trim() ?? '',
      ),
      status: patchField(block, 'status'),
      selected_options: patchField(block, 'selected_options'),
      rationale: patchField(block, 'rationale'),
    }
  })
}

function patchField(block: readonly string[], name: string): string {
  const fieldIndex = block.findIndex(line => line === `    ${name}:`)
  if (fieldIndex < 0) return ''
  const valueLine = block[fieldIndex + 1]?.trim() ?? ''
  if (valueLine !== '|-') return parseJsonScalar(valueLine)
  const values: string[] = []
  for (let index = fieldIndex + 2; index < block.length; index += 1) {
    const line = block[index] ?? ''
    if (!line.startsWith('        ')) break
    values.push(line.slice(8))
  }
  return values.join('\n')
}

function parseJsonScalar(value: string): string {
  try {
    const parsed: unknown = JSON.parse(value)
    return typeof parsed === 'string' ? parsed : ''
  } catch {
    return ''
  }
}

async function fixedPipelineRoot(
  nativeRunRoot: string,
  workflowId: string,
): Promise<string> {
  if (!isAbsolute(nativeRunRoot)) {
    throw new AzGateDecisionRecorderError(
      'invalid_pipeline_root',
      'Native run root must be an absolute path',
    )
  }
  const requestedRunRoot = resolve(nativeRunRoot)
  const physicalRunRoot = await physicalDirectory(
    requestedRunRoot,
    'native run root',
    'invalid_pipeline_root',
  )
  if (physicalRunRoot !== requestedRunRoot) {
    throw new AzGateDecisionRecorderError(
      'invalid_pipeline_root',
      'Native run root must not be a symbolic-link alias',
    )
  }
  const requestedPipelineRoot = resolve(
    physicalRunRoot,
    'workflow',
    workflowId,
    'pipeline',
  )
  if (!isDescendant(physicalRunRoot, requestedPipelineRoot)) {
    throw new AzGateDecisionRecorderError(
      'invalid_pipeline_root',
      'Workflow pipeline root escapes the native run',
    )
  }
  const physicalPipelineRoot = await physicalDirectory(
    requestedPipelineRoot,
    'workflow pipeline root',
    'invalid_pipeline_root',
  )
  if (physicalPipelineRoot !== requestedPipelineRoot) {
    throw new AzGateDecisionRecorderError(
      'invalid_pipeline_root',
      'Workflow pipeline root must be a physical directory under the native run',
    )
  }
  return physicalPipelineRoot
}

async function fixedRecorderScript(azRoot: string): Promise<string> {
  const physicalAzRoot = await physicalDirectory(
    azRoot,
    'AZ root',
    'invalid_az_installation',
  )
  if (physicalAzRoot !== azRoot) {
    throw new AzGateDecisionRecorderError(
      'invalid_az_installation',
      'AZ root must not be a symbolic-link alias',
    )
  }
  const requestedScript = resolve(physicalAzRoot, 'scripts', 'gate_decision.py')
  const physicalScript = await realpath(requestedScript).catch(() => undefined)
  const stat = await lstat(requestedScript).catch(() => undefined)
  if (
    physicalScript !== requestedScript
    || !stat?.isFile()
    || stat.isSymbolicLink()
    || !isDescendant(physicalAzRoot, requestedScript)
  ) {
    throw new AzGateDecisionRecorderError(
      'invalid_az_installation',
      'Trusted AZ scripts/gate_decision.py is unavailable',
    )
  }
  return requestedScript
}

async function physicalDirectory(
  path: string,
  label: string,
  code: 'invalid_az_installation' | 'invalid_pipeline_root',
): Promise<string> {
  const [stat, physical] = await Promise.all([
    lstat(path).catch(() => undefined),
    realpath(path).catch(() => undefined),
  ])
  if (!stat?.isDirectory() || stat.isSymbolicLink() || !physical) {
    throw new AzGateDecisionRecorderError(code, `${label} is not a physical directory`)
  }
  return physical
}

function isDescendant(root: string, candidate: string): boolean {
  const child = relative(root, candidate)
  return child !== ''
    && child !== '..'
    && !child.startsWith(`..${sep}`)
    && !isAbsolute(child)
}

function requireBoundedText(value: string, label: string): string {
  const normalized = value.trim()
  if (!normalized || normalized.length > 4096 || normalized.includes('\u0000')) {
    throw new AzGateDecisionRecorderError(
      'invalid_input',
      `${label} must contain 1-4096 safe characters`,
    )
  }
  return normalized
}

function appendOptionalArgument(
  args: string[],
  flag: string,
  value: string | undefined,
): void {
  if (value === undefined || value.length === 0) return
  args.push(flag, requireBoundedText(value, flag.slice(2)))
}

async function readOptionalFile(path: string): Promise<string | undefined> {
  try {
    return await readFile(path, 'utf8')
  } catch (error) {
    if (isNodeError(error) && error.code === 'ENOENT') return undefined
    throw error
  }
}

async function executeProcess(
  request: AzGateDecisionProcessRequest,
): Promise<AzGateDecisionProcessResult> {
  try {
    const result = await execFileAsync(
      request.executable,
      [...request.args],
      {
        cwd: request.cwd,
        timeout: request.timeout_ms,
        maxBuffer: MAX_PROCESS_OUTPUT_BYTES,
        encoding: 'utf8',
      },
    )
    return { exit_code: 0, stdout: result.stdout, stderr: result.stderr }
  } catch (error) {
    if (!isExecFileError(error)) throw error
    return {
      exit_code: typeof error.code === 'number' ? error.code : null,
      stdout: typeof error.stdout === 'string' ? error.stdout : '',
      stderr: typeof error.stderr === 'string' ? error.stderr : error.message,
    }
  }
}

function safeTail(value: string): string {
  return value.replace(/[\r\n]+/gu, ' ').trim().slice(-512) || 'no stderr'
}

function isNodeError(error: unknown): error is NodeJS.ErrnoException {
  return error instanceof Error && 'code' in error
}

type ExecFileError = Error & {
  code?: number | string
  stdout?: string
  stderr?: string
}

function isExecFileError(error: unknown): error is ExecFileError {
  return error instanceof Error
}

// Guard the checked-in registry shape at module load so every mapping remains
// a one-to-one option ID -> AZ letter binding.
for (const gate of azCore1GateRegistry) {
  const letters = new Set(gate.options.map(option =>
    azOptionLetterForCore1GateOption(gate.gate_id, option.option_id)))
  if (letters.size !== gate.options.length) {
    throw new AzGateDecisionRecorderError(
      'invalid_input',
      `Duplicate checked-in AZ option binding for ${gate.gate_id}`,
    )
  }
}
