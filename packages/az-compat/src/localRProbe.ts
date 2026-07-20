import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import type { RRuntimeProbe } from './core1Preflight.js'

type CommandResult = { stdout: string; stderr?: string }
type CommandRunner = (
  command: string,
  args: readonly string[],
) => Promise<CommandResult>

const execFileAsync = promisify(execFile)

export function createLocalRRuntimeProbe(options: {
  run?: CommandRunner
} = {}): RRuntimeProbe {
  const run = options.run ?? (async (command, args) => {
    const result = await execFileAsync(command, [...args], {
      encoding: 'utf8',
      timeout: 10_000,
      windowsHide: true,
    })
    return { stdout: result.stdout, stderr: result.stderr }
  })
  return {
    async inspect(packageNames) {
      let versionResult: CommandResult
      try {
        versionResult = await run('Rscript', ['--version'])
      } catch {
        return {
          runtime: { status: 'unavailable' },
          packages: packageNames.map(name => ({
            name,
            status: 'unknown' as const,
          })),
        }
      }
      const versionText = `${versionResult.stdout}\n${versionResult.stderr ?? ''}`
      const version = /version\s+(\d+\.\d+\.\d+)/i.exec(versionText)?.[1]
      if (!version) {
        return {
          runtime: { status: 'unavailable' },
          packages: packageNames.map(name => ({
            name,
            status: 'unknown' as const,
          })),
        }
      }
      const safeNames = packageNames.filter(name => /^[A-Za-z][A-Za-z0-9.]*$/.test(name))
      if (safeNames.length !== packageNames.length) {
        throw new Error('R package probe received an invalid package name')
      }
      const expression = [
        `packages <- c(${safeNames.map(name => JSON.stringify(name)).join(',')})`,
        'for (package in packages) {',
        '  cat(package, if (requireNamespace(package, quietly=TRUE)) "1" else "0", sep="\\t")',
        '  cat("\\n")',
        '}',
      ].join('\n')
      let packageOutput = ''
      try {
        packageOutput = (await run('Rscript', ['-e', expression])).stdout
      } catch {
        // A usable runtime with an unreadable library fails closed to unknown.
      }
      const status = new Map<string, 'ready' | 'missing'>()
      for (const line of packageOutput.split(/\r?\n/)) {
        const match = /^([^\t]+)\t([01])$/.exec(line)
        if (match?.[1] && match[2]) {
          status.set(match[1], match[2] === '1' ? 'ready' : 'missing')
        }
      }
      return {
        runtime: { status: 'ready', version },
        packages: packageNames.map(name => ({
          name,
          status: status.get(name) ?? 'unknown',
        })),
      }
    },
  }
}
