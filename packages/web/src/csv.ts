/** Minimal RFC 4180 CSV reader for rendering server-produced tables. */

export type CsvTable = {
  columns: string[]
  rows: string[][]
}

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

/** Parse CSV text into a header + data-row table view. */
export function toCsvTable(content: string): CsvTable {
  const rows = parseCsv(content)
  if (rows.length === 0) return { columns: [], rows: [] }
  return { columns: rows[0] ?? [], rows: rows.slice(1) }
}
