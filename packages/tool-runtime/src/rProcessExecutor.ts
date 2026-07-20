import { spawn } from 'node:child_process'
import { lstat, realpath } from 'node:fs/promises'
import { isAbsolute, relative, resolve, sep } from 'node:path'

export type RProcessResult =
  | {
      status: 'completed'
      exit_code: 0
      stdout: string
      stderr: string
    }
  | {
      status: 'failed'
      code: 'nonzero_exit' | 'output_limit_exceeded' | 'spawn_failed'
      exit_code: number | null
      stdout: string
      stderr: string
    }
  | {
      status: 'cancelled'
      reason: 'caller_abort' | 'timeout'
      stdout: string
      stderr: string
    }

export class RProcessBoundaryError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'RProcessBoundaryError'
  }
}

export type BoundedRProcessExecutorOptions = {
  executable: string
  allowed_roots: readonly string[]
  environment?: Readonly<Record<string, string>>
  max_output_bytes?: number
}

export class BoundedRProcessExecutor {
  private readonly executable: string
  private readonly allowedRoots: string[]
  private readonly environment: Record<string, string>
  readonly outputLimitBytes: number

  constructor(options: BoundedRProcessExecutorOptions) {
    if (!isAbsolute(options.executable)) {
      throw new RProcessBoundaryError('R executable must be an absolute path')
    }
    if (
      options.allowed_roots.length === 0 ||
      options.allowed_roots.some(root => !isAbsolute(root))
    ) {
      throw new RProcessBoundaryError(
        'R process roots must be a non-empty list of absolute paths',
      )
    }
    const maxOutputBytes = options.max_output_bytes ?? 1_048_576
    if (
      !Number.isSafeInteger(maxOutputBytes) ||
      maxOutputBytes < 1 ||
      maxOutputBytes > 16_777_216
    ) {
      throw new RProcessBoundaryError('R process output limit is invalid')
    }
    this.executable = resolve(options.executable)
    this.allowedRoots = options.allowed_roots.map(root => resolve(root))
    this.environment = validateEnvironment(options.environment ?? {})
    this.outputLimitBytes = maxOutputBytes
  }

  async execute(input: {
    cwd: string
    args: readonly string[]
    timeout_ms: number
    signal?: AbortSignal
  }): Promise<RProcessResult> {
    validateRequest(input)
    const cwd = await this.approvedWorkingDirectory(input.cwd)
    if (input.signal?.aborted) {
      return {
        status: 'cancelled',
        reason: 'caller_abort',
        stdout: '',
        stderr: '',
      }
    }
    return new Promise<RProcessResult>(resolveResult => {
      let stdout = Buffer.alloc(0)
      let stderr = Buffer.alloc(0)
      let terminal:
        | { kind: 'cancelled'; reason: 'caller_abort' | 'timeout' }
        | { kind: 'output_limit_exceeded' }
        | undefined
      let settled = false
      let forceKillTimer: ReturnType<typeof setTimeout> | undefined
      const child = spawn(this.executable, [...input.args], {
        cwd,
        env: this.environment,
        shell: false,
        stdio: ['ignore', 'pipe', 'pipe'],
        windowsHide: true,
      })

      const finish = (result: RProcessResult) => {
        if (settled) return
        settled = true
        clearTimeout(timeoutTimer)
        if (forceKillTimer) clearTimeout(forceKillTimer)
        input.signal?.removeEventListener('abort', abort)
        resolveResult(result)
      }
      const stop = () => {
        if (child.exitCode !== null || child.signalCode !== null) return
        child.kill('SIGTERM')
        forceKillTimer = setTimeout(() => {
          if (child.exitCode === null && child.signalCode === null) {
            child.kill('SIGKILL')
          }
        }, 250)
        forceKillTimer.unref?.()
      }
      const abort = () => {
        if (!terminal) terminal = { kind: 'cancelled', reason: 'caller_abort' }
        stop()
      }
      const capture = (target: 'stdout' | 'stderr', chunk: Buffer) => {
        const used = stdout.length + stderr.length
        const remaining = Math.max(0, this.outputLimitBytes - used)
        const bounded = chunk.subarray(0, remaining)
        if (target === 'stdout') stdout = Buffer.concat([stdout, bounded])
        else stderr = Buffer.concat([stderr, bounded])
        if (chunk.length > remaining && !terminal) {
          terminal = { kind: 'output_limit_exceeded' }
          stop()
        }
      }

      child.stdout.on('data', chunk => capture('stdout', Buffer.from(chunk)))
      child.stderr.on('data', chunk => capture('stderr', Buffer.from(chunk)))
      child.once('error', () => {
        finish({
          status: 'failed',
          code: 'spawn_failed',
          exit_code: null,
          stdout: stdout.toString('utf8'),
          stderr: stderr.toString('utf8'),
        })
      })
      child.once('close', exitCode => {
        const observation = {
          stdout: stdout.toString('utf8'),
          stderr: stderr.toString('utf8'),
        }
        if (terminal?.kind === 'cancelled') {
          finish({
            status: 'cancelled',
            reason: terminal.reason,
            ...observation,
          })
        } else if (terminal?.kind === 'output_limit_exceeded') {
          finish({
            status: 'failed',
            code: 'output_limit_exceeded',
            exit_code: exitCode,
            ...observation,
          })
        } else if (exitCode === 0) {
          finish({ status: 'completed', exit_code: 0, ...observation })
        } else {
          finish({
            status: 'failed',
            code: 'nonzero_exit',
            exit_code: exitCode,
            ...observation,
          })
        }
      })

      input.signal?.addEventListener('abort', abort, { once: true })
      const timeoutTimer = setTimeout(() => {
        if (!terminal) terminal = { kind: 'cancelled', reason: 'timeout' }
        stop()
      }, input.timeout_ms)
      timeoutTimer.unref?.()
    })
  }

  private async approvedWorkingDirectory(input: string): Promise<string> {
    if (!isAbsolute(input)) {
      throw new RProcessBoundaryError('R working directory must be absolute')
    }
    let inputStat
    try {
      inputStat = await lstat(input)
    } catch {
      throw new RProcessBoundaryError('R working directory is unavailable')
    }
    if (!inputStat.isDirectory() || inputStat.isSymbolicLink()) {
      throw new RProcessBoundaryError(
        'R working directory must be a physical directory',
      )
    }
    const physicalInput = await realpath(input)
    for (const root of this.allowedRoots) {
      let rootStat
      try {
        rootStat = await lstat(root)
      } catch {
        continue
      }
      if (!rootStat.isDirectory() || rootStat.isSymbolicLink()) continue
      const physicalRoot = await realpath(root)
      const inside = relative(physicalRoot, physicalInput)
      if (
        inside === '' ||
        (inside !== '..' && !inside.startsWith(`..${sep}`) && !isAbsolute(inside))
      ) return physicalInput
    }
    throw new RProcessBoundaryError(
      'R working directory is outside approved roots',
    )
  }
}

function validateRequest(input: {
  args: readonly string[]
  timeout_ms: number
}): void {
  if (
    input.args.length > 64 ||
    input.args.some(arg => arg.length > 8_192 || arg.includes('\0'))
  ) {
    throw new RProcessBoundaryError('R process arguments are invalid')
  }
  if (
    !Number.isSafeInteger(input.timeout_ms) ||
    input.timeout_ms < 1 ||
    input.timeout_ms > 3_600_000
  ) {
    throw new RProcessBoundaryError('R process timeout is invalid')
  }
}

function validateEnvironment(
  input: Readonly<Record<string, string>>,
): Record<string, string> {
  const output: Record<string, string> = {}
  for (const [name, value] of Object.entries(input)) {
    if (
      !/^[A-Z_][A-Z0-9_]{0,127}$/.test(name) ||
      value.length > 8_192 ||
      value.includes('\0')
    ) {
      throw new RProcessBoundaryError('R process environment is invalid')
    }
    output[name] = value
  }
  return output
}
