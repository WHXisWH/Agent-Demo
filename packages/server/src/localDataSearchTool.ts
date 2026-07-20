import { open, readdir, realpath } from 'node:fs/promises'
import { join, relative, sep } from 'node:path'
import {
  maxToolResultBytes,
  modelToolResultMessageSchema,
  type ModelToolCall,
} from '@er-agent/protocol'
import { localDataSearchV1Definition } from '@er-agent/az-compat'
import type {
  ToolExecutionObservation,
  ToolExecutionOptions,
} from '@er-agent/tool-runtime'

const DEFAULT_MAX_FILES = 200
const DEFAULT_MAX_DEPTH = 6
const DEFAULT_PREVIEW_BYTES = 800
const DEFAULT_MAX_MATCHES = 16
const SKIP_DIRECTORIES = new Set(['.git', 'node_modules', '.keiji', '.DS_Store'])
const TEXT_EXTENSIONS = new Set([
  'csv', 'tsv', 'txt', 'json', 'md', 'r', 'log', 'yaml', 'yml',
  'toml', 'ini', 'tab', 'dat',
])
const GENERAL_TERMS = new Set([
  'everything', 'all', 'anything', 'list', 'data', 'dataset', 'datasets',
  'files', 'file', 'study', 'workspace', 'what', 'where', 'show', 'the', 'is',
  'are', 'in', 'my', 'this', 'a', 'an', 'of',
])

export type LocalDataSearchToolRuntimeOptions = {
  /** Server-owned absolute root. Never a caller argument. */
  search_root: string
  max_files?: number
  max_depth?: number
  preview_bytes?: number
  max_matches?: number
}

type ToolFailureCode =
  | 'tool_not_allowed'
  | 'invalid_tool_arguments'
  | 'tool_cancelled'
  | 'search_failed'

type SearchFile = {
  path: string
  size_bytes: number
  kind: 'text' | 'binary'
}

/**
 * Read-only governed file discovery over a server-bound data workspace.
 *
 * The model never supplies a path: the workspace root is bound at construction
 * and only a semantic `query` is accepted. Output exposes relative paths and
 * bounded structural previews, never absolute paths, and is capped to the
 * canonical tool-result byte budget. Symlinks are not followed so a search
 * cannot escape the bound root.
 */
export class LocalDataSearchToolRuntime {
  constructor(private readonly options: LocalDataSearchToolRuntimeOptions) {}

  async execute(
    call: ModelToolCall,
    executionOptions: ToolExecutionOptions,
  ): Promise<ToolExecutionObservation> {
    if (executionOptions.signal.aborted) {
      return errorObservation(call, 'tool_cancelled')
    }
    if (
      call.tool_name !== localDataSearchV1Definition.name ||
      call.tool_version !== localDataSearchV1Definition.version
    ) {
      return errorObservation(call, 'tool_not_allowed')
    }
    const query = call.arguments.query
    if (
      Object.keys(call.arguments).length !== 1 ||
      typeof query !== 'string'
    ) {
      return errorObservation(call, 'invalid_tool_arguments')
    }

    try {
      const root = await realpath(this.options.search_root)
      const maxFiles = this.options.max_files ?? DEFAULT_MAX_FILES
      const files = await walk(root, {
        maxFiles,
        maxDepth: this.options.max_depth ?? DEFAULT_MAX_DEPTH,
        signal: executionOptions.signal,
      })
      const tokens = tokenize(query)
      const general = tokens.length === 0
      const matches = general
        ? files
        : files.filter(file =>
            tokens.some(token => file.path.toLowerCase().includes(token)))
      const selected = (matches.length > 0 ? matches : files)
        .slice(0, this.options.max_matches ?? DEFAULT_MAX_MATCHES)
      const previewBytes = this.options.preview_bytes ?? DEFAULT_PREVIEW_BYTES
      const previews = []
      for (const file of selected) {
        previews.push({
          path: file.path,
          size_bytes: file.size_bytes,
          kind: file.kind,
          ...(file.kind === 'text'
            ? { preview: await previewText(join(root, file.path), previewBytes) }
            : {}),
        })
      }
      const result = {
        status: 'ok' as const,
        data_workspace: 'prepared local study workspace',
        total_files: files.length,
        matched_count: general ? files.length : matches.length,
        files: previews,
        listing: files.map(file => file.path),
        note:
          'Paths are relative to the prepared study workspace; the absolute location is server-bound. Previews are truncated and read-only.',
      }
      return boundedObservation(call, result)
    } catch {
      return errorObservation(call, 'search_failed')
    }
  }
}

async function walk(
  root: string,
  bounds: { maxFiles: number; maxDepth: number; signal: AbortSignal },
): Promise<SearchFile[]> {
  const files: SearchFile[] = []
  const stack: Array<{ dir: string; depth: number }> = [{ dir: root, depth: 0 }]
  while (stack.length > 0 && files.length < bounds.maxFiles) {
    if (bounds.signal.aborted) break
    const { dir, depth } = stack.pop()!
    let entries
    try {
      entries = await readdir(dir, { withFileTypes: true })
    } catch {
      continue
    }
    for (const entry of entries) {
      if (files.length >= bounds.maxFiles) break
      // Never follow symlinks: a symlink could point outside the bound root.
      if (entry.isSymbolicLink()) continue
      if (entry.isDirectory()) {
        if (SKIP_DIRECTORIES.has(entry.name)) continue
        if (depth + 1 <= bounds.maxDepth) {
          stack.push({ dir: join(dir, entry.name), depth: depth + 1 })
        }
        continue
      }
      if (!entry.isFile()) continue
      const absolute = join(dir, entry.name)
      const relativePath = relative(root, absolute)
      // Defensive containment check on top of the no-symlink policy.
      if (relativePath.startsWith('..') || relativePath.includes(`..${sep}`)) {
        continue
      }
      let size = 0
      try {
        const handle = await open(absolute, 'r')
        try {
          size = (await handle.stat()).size
        } finally {
          await handle.close()
        }
      } catch {
        continue
      }
      files.push({
        path: toPosix(relativePath),
        size_bytes: size,
        kind: isTextName(entry.name) ? 'text' : 'binary',
      })
    }
  }
  files.sort((left, right) => left.path.localeCompare(right.path))
  return files
}

async function previewText(absolute: string, maxBytes: number): Promise<string> {
  let handle
  try {
    handle = await open(absolute, 'r')
    const buffer = Buffer.alloc(maxBytes)
    const { bytesRead } = await handle.read(buffer, 0, maxBytes, 0)
    const text = buffer.subarray(0, bytesRead).toString('utf8')
    return text.replace(/\s+$/g, '').slice(0, maxBytes)
  } catch {
    return ''
  } finally {
    await handle?.close()
  }
}

function isTextName(name: string): boolean {
  const dot = name.lastIndexOf('.')
  if (dot < 0) return false
  return TEXT_EXTENSIONS.has(name.slice(dot + 1).toLowerCase())
}

function toPosix(value: string): string {
  return value.split(sep).join('/')
}

function tokenize(query: string): string[] {
  return Array.from(new Set(
    query
      .toLowerCase()
      .split(/[^a-z0-9]+/)
      .filter(token => token.length >= 2 && !GENERAL_TERMS.has(token)),
  ))
}

function boundedObservation(
  call: ModelToolCall,
  result: {
    status: 'ok'
    data_workspace: string
    total_files: number
    matched_count: number
    files: Array<{ path: string; size_bytes: number; kind: string; preview?: string }>
    listing: string[]
    note: string
  },
): ToolExecutionObservation {
  // Trim progressively until the JSON fits the canonical tool-result budget:
  // drop the flat listing first, then shed file previews, then whole entries.
  const working = { ...result, listing: [...result.listing], files: [...result.files] }
  if (byteLength(working) > maxToolResultBytes) {
    working.listing = working.listing.slice(0, 40)
  }
  while (byteLength(working) > maxToolResultBytes && working.listing.length > 0) {
    working.listing = working.listing.slice(0, Math.floor(working.listing.length / 2))
  }
  while (byteLength(working) > maxToolResultBytes && working.files.some(file => file.preview)) {
    working.files = working.files.map(file => {
      if (!file.preview) return file
      const { preview: _preview, ...rest } = file
      return rest
    })
  }
  while (byteLength(working) > maxToolResultBytes && working.files.length > 1) {
    working.files = working.files.slice(0, working.files.length - 1)
  }
  return observation(call, working, false)
}

function byteLength(value: unknown): number {
  return Buffer.byteLength(JSON.stringify(value), 'utf8')
}

function errorObservation(
  call: ModelToolCall,
  code: ToolFailureCode,
): ToolExecutionObservation {
  return observation(call, { status: 'error', code }, true)
}

function observation(
  call: ModelToolCall,
  content: unknown,
  isError: boolean,
): ToolExecutionObservation {
  return modelToolResultMessageSchema.parse({
    role: 'tool',
    tool_call_id: call.tool_call_id,
    content: JSON.stringify(content),
    is_error: isError,
  })
}
