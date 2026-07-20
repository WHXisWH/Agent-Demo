/**
 * Minimal RFC 4180 CSV reader plus a typed view over the AZ scaffold's
 * `pipeline_status.csv`. The scaffold is the source of truth for per-core
 * execution status; this module only reads what it wrote.
 */

export type PipelineStatusRow = {
  core: string
  status: string
  reason: string
  artifacts: string[]
}

const CORE_COLUMN = 'core'
const STATUS_COLUMN = 'status'
const REASON_COLUMN = 'reason'
const ARTIFACTS_COLUMN = 'artifacts'
const ARTIFACT_SEPARATOR = ';'

/**
 * Parse CSV text into rows of string cells. Handles quoted fields, escaped
 * quotes (`""`), and both `\n` and `\r\n` record separators. A trailing
 * newline does not produce a spurious empty record.
 */
export function parseCsv(content: string): string[][] {
  const rows: string[][] = []
  let row: string[] = []
  let field = ''
  let inQuotes = false
  let sawAnyCell = false

  for (let index = 0; index < content.length; index += 1) {
    const char = content[index]
    if (inQuotes) {
      if (char === '"') {
        if (content[index + 1] === '"') {
          field += '"'
          index += 1
        } else {
          inQuotes = false
        }
      } else {
        field += char
      }
      continue
    }
    if (char === '"') {
      inQuotes = true
      sawAnyCell = true
      continue
    }
    if (char === ',') {
      row.push(field)
      field = ''
      sawAnyCell = true
      continue
    }
    if (char === '\n' || char === '\r') {
      if (char === '\r' && content[index + 1] === '\n') index += 1
      row.push(field)
      rows.push(row)
      row = []
      field = ''
      sawAnyCell = false
      continue
    }
    field += char
    sawAnyCell = true
  }
  if (sawAnyCell || field.length > 0 || row.length > 0) {
    row.push(field)
    rows.push(row)
  }
  return rows
}

/**
 * Read `pipeline_status.csv` into typed rows. Returns an empty list when the
 * file has no data rows. Missing columns fail closed to empty strings so a
 * malformed status file never throws mid-run.
 */
export function parsePipelineStatus(content: string): PipelineStatusRow[] {
  const rows = parseCsv(content)
  if (rows.length < 2) return []
  const header = rows[0] ?? []
  const coreIndex = header.indexOf(CORE_COLUMN)
  const statusIndex = header.indexOf(STATUS_COLUMN)
  const reasonIndex = header.indexOf(REASON_COLUMN)
  const artifactsIndex = header.indexOf(ARTIFACTS_COLUMN)
  return rows.slice(1).map(cells => ({
    core: cellAt(cells, coreIndex),
    status: cellAt(cells, statusIndex),
    reason: cellAt(cells, reasonIndex),
    artifacts: splitArtifacts(cellAt(cells, artifactsIndex)),
  }))
}

function cellAt(cells: readonly string[], index: number): string {
  if (index < 0 || index >= cells.length) return ''
  return cells[index] ?? ''
}

function splitArtifacts(value: string): string[] {
  if (value.length === 0) return []
  return value
    .split(ARTIFACT_SEPARATOR)
    .map(entry => entry.trim())
    .filter(entry => entry.length > 0)
}
