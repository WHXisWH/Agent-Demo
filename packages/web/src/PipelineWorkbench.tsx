import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import {
  Activity,
  AlertTriangle,
  BarChart3,
  FlaskConical,
  Play,
  Table as TableIcon,
} from 'lucide-react'
import { Magnifier } from './Magnifier.js'
import type {
  CsvTable,
} from './csv.js'
import type {
  PipelineArtifact,
  PipelineClient,
  PipelineRunRecord,
  PipelineStatusRow,
  PipelineStudy,
} from './pipelineClient.js'

const RUNNING_POLL_MS = 1_500
const CORE_CHOICES = [1, 2, 3, 4, 5, 6]
const TABLE_ROW_LIMIT = 200

type SelectedArtifact =
  | { kind: 'figure'; artifact: PipelineArtifact }
  | { kind: 'table'; artifact: PipelineArtifact }
  | undefined

export function PipelineWorkbench({ client }: { client: PipelineClient }) {
  const [studies, setStudies] = useState<PipelineStudy[]>([])
  const [studyKey, setStudyKey] = useState<string>('')
  const [stopAfterCore, setStopAfterCore] = useState(2)
  const [runs, setRuns] = useState<PipelineRunRecord[]>([])
  const [selectedRunId, setSelectedRunId] = useState<string | undefined>()
  const [run, setRun] = useState<PipelineRunRecord | undefined>()
  const [selected, setSelected] = useState<SelectedArtifact>(undefined)
  const [table, setTable] = useState<CsvTable | undefined>()
  const [tableError, setTableError] = useState<string | undefined>()
  const [launching, setLaunching] = useState(false)
  const [error, setError] = useState<string | undefined>()
  const pollTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)

  useEffect(() => {
    let active = true
    void (async () => {
      try {
        const [loadedStudies, loadedRuns] = await Promise.all([
          client.listStudies(),
          client.listRuns(),
        ])
        if (!active) return
        setStudies(loadedStudies)
        setStudyKey(current => current || loadedStudies[0]?.study_key || '')
        setRuns(loadedRuns)
      } catch {
        if (active) setError('The pipeline API is unavailable.')
      }
    })()
    return () => {
      active = false
    }
  }, [client])

  const refreshRun = useCallback(
    async (runId: string) => {
      try {
        const next = await client.getRun(runId)
        setRun(current => (current?.run_id === runId ? next : current))
        setRuns(list => list.map(item => (item.run_id === runId ? next : item)))
        return next
      } catch {
        return undefined
      }
    },
    [client],
  )

  // Poll the selected run while it is still executing.
  useEffect(() => {
    if (pollTimer.current) clearTimeout(pollTimer.current)
    if (!run || run.status !== 'running') return
    pollTimer.current = setTimeout(() => {
      void refreshRun(run.run_id)
    }, RUNNING_POLL_MS)
    return () => {
      if (pollTimer.current) clearTimeout(pollTimer.current)
    }
  }, [run, refreshRun])

  const selectRun = useCallback(
    async (runId: string) => {
      setSelectedRunId(runId)
      setSelected(undefined)
      setTable(undefined)
      const next = await refreshRun(runId)
      if (next) setRun(next)
    },
    [refreshRun],
  )

  const launch = useCallback(async () => {
    if (!studyKey) return
    setLaunching(true)
    setError(undefined)
    try {
      const record = await client.launchRun({
        study_key: studyKey,
        stop_after_core: stopAfterCore,
      })
      setRuns(list => [record, ...list])
      setSelectedRunId(record.run_id)
      setRun(record)
      setSelected(undefined)
      setTable(undefined)
    } catch (caught) {
      setError(
        caught instanceof Error ? launchMessage(caught) : 'The run could not start.',
      )
    } finally {
      setLaunching(false)
    }
  }, [client, studyKey, stopAfterCore])

  const selectArtifact = useCallback(
    async (artifact: PipelineArtifact) => {
      if (!selectedRunId) return
      if (artifact.kind === 'figure') {
        setSelected({ kind: 'figure', artifact })
        setTable(undefined)
        setTableError(undefined)
        return
      }
      setSelected({ kind: 'table', artifact })
      setTable(undefined)
      setTableError(undefined)
      try {
        setTable(await client.loadTable(selectedRunId, artifact.relative_path))
      } catch {
        setTableError('This table could not be loaded.')
      }
    },
    [client, selectedRunId],
  )

  const figures = useMemo(
    () => (run?.artifacts ?? []).filter(a => a.kind === 'figure'),
    [run],
  )
  const tables = useMemo(
    () => (run?.artifacts ?? []).filter(a => a.kind === 'table'),
    [run],
  )

  return (
    <div className="pipeline-shell">
      <header className="pipeline-topbar">
        <div className="pipeline-brand">
          <FlaskConical size={18} aria-hidden="true" />
          <div>
            <h1>ER Analysis Pipeline</h1>
            <p>Core 1–2 exposure-response analysis on governed mock studies.</p>
          </div>
        </div>
        <div className="pipeline-launch" role="group" aria-label="Launch an analysis run">
          <label className="pipeline-field">
            <span>Study</span>
            <select
              value={studyKey}
              onChange={event => setStudyKey(event.target.value)}
              disabled={studies.length === 0}
            >
              {studies.map(study => (
                <option key={study.study_key} value={study.study_key}>
                  {study.label}
                </option>
              ))}
            </select>
          </label>
          <label className="pipeline-field">
            <span>Through core</span>
            <select
              value={stopAfterCore}
              onChange={event => setStopAfterCore(Number(event.target.value))}
            >
              {CORE_CHOICES.map(core => (
                <option key={core} value={core}>
                  Core {core}
                </option>
              ))}
            </select>
          </label>
          <button
            type="button"
            className="pipeline-run-button"
            onClick={() => void launch()}
            disabled={launching || !studyKey}
          >
            <Play size={14} aria-hidden="true" />
            {launching ? 'Starting…' : 'Run analysis'}
          </button>
        </div>
      </header>

      {error && (
        <p className="pipeline-error" role="alert">
          <AlertTriangle size={14} aria-hidden="true" /> {error}
        </p>
      )}

      <div className="pipeline-body">
        <nav className="pipeline-runs" aria-label="Run history">
          <h2>Runs</h2>
          {runs.length === 0 ? (
            <p className="pipeline-empty">No analysis runs yet. Launch one above.</p>
          ) : (
            <ul>
              {runs.map(item => (
                <li key={item.run_id}>
                  <button
                    type="button"
                    className="pipeline-run-item"
                    data-selected={item.run_id === selectedRunId}
                    onClick={() => void selectRun(item.run_id)}
                  >
                    <span className="pipeline-run-study">{studyLabel(studies, item.study_key)}</span>
                    <span className="pipeline-run-meta">
                      <RunStatusBadge status={item.status} />
                      <span className="pipeline-run-core">→ Core {item.stop_after_core}</span>
                    </span>
                  </button>
                </li>
              ))}
            </ul>
          )}
        </nav>

        <main className="pipeline-detail">
          {!run ? (
            <div className="pipeline-placeholder">
              <Activity size={22} aria-hidden="true" />
              <p>Select or launch a run to see its cores, tables, and figures.</p>
            </div>
          ) : (
            <>
              <section className="pipeline-status" aria-label="Core status">
                <h2>Pipeline status</h2>
                {run.status === 'running' && (
                  <p className="pipeline-running-note">
                    <Activity size={13} aria-hidden="true" /> Running the R analysis — this
                    updates automatically.
                  </p>
                )}
                {run.status === 'failed' && run.error && (
                  <pre className="pipeline-failure">{run.error.code}: {run.error.detail}</pre>
                )}
                <ul className="pipeline-cores">
                  {run.pipeline_status.map(row => (
                    <CoreStatusItem key={row.core} row={row} />
                  ))}
                  {run.pipeline_status.length === 0 && run.status === 'running' && (
                    <li className="pipeline-core-pending">Initializing…</li>
                  )}
                </ul>
              </section>

              <section className="pipeline-artifacts" aria-label="Figures and tables">
                <div className="pipeline-figures">
                  <h3><BarChart3 size={14} aria-hidden="true" /> Figures ({figures.length})</h3>
                  {figures.length === 0 ? (
                    <p className="pipeline-empty">No figures produced for this run.</p>
                  ) : (
                    <ul className="pipeline-figure-grid">
                      {figures.map(figure => (
                        <li key={figure.relative_path}>
                          <button
                            type="button"
                            className="pipeline-figure-card"
                            data-selected={selectedFigure(selected) === figure.relative_path}
                            onClick={() => void selectArtifact(figure)}
                          >
                            <img
                              src={selectedRunId ? client.artifactUrl(selectedRunId, figure.relative_path) : ''}
                              alt={figureName(figure.relative_path)}
                              loading="lazy"
                            />
                            <span>{figureName(figure.relative_path)}</span>
                          </button>
                        </li>
                      ))}
                    </ul>
                  )}
                </div>

                <div className="pipeline-tables">
                  <h3><TableIcon size={14} aria-hidden="true" /> Tables ({tables.length})</h3>
                  {tables.length === 0 ? (
                    <p className="pipeline-empty">No tables produced for this run.</p>
                  ) : (
                    <ul className="pipeline-table-list">
                      {tables.map(item => (
                        <li key={item.relative_path}>
                          <button
                            type="button"
                            className="pipeline-table-item"
                            data-selected={selectedTable(selected) === item.relative_path}
                            onClick={() => void selectArtifact(item)}
                          >
                            {figureName(item.relative_path)}
                          </button>
                        </li>
                      ))}
                    </ul>
                  )}
                </div>
              </section>
            </>
          )}
        </main>

        <aside className="pipeline-viewer" aria-label="Artifact viewer">
          {!selected && <p className="pipeline-empty">Choose a figure or table to inspect it.</p>}
          {selected?.kind === 'figure' && selectedRunId && (
            <FigureViewer
              url={client.artifactUrl(selectedRunId, selected.artifact.relative_path)}
              name={figureName(selected.artifact.relative_path)}
            />
          )}
          {selected?.kind === 'table' && (
            <TableViewer
              name={figureName(selected.artifact.relative_path)}
              table={table}
              error={tableError}
            />
          )}
        </aside>
      </div>
    </div>
  )
}

function FigureViewer({ url, name }: { url: string; name: string }) {
  const [dimensions, setDimensions] = useState({ width: 1200, height: 720 })
  return (
    <div className="pipeline-figure-viewer">
      <h3>{name}</h3>
      <Magnifier label={`Figure: ${name}`} contentWidth={dimensions.width} contentHeight={dimensions.height}>
        <img
          className="pipeline-figure-full"
          src={url}
          alt={name}
          onLoad={event => {
            const image = event.currentTarget
            if (image.naturalWidth > 0 && image.naturalHeight > 0) {
              setDimensions({ width: image.naturalWidth, height: image.naturalHeight })
            }
          }}
        />
      </Magnifier>
    </div>
  )
}

function TableViewer({
  name,
  table,
  error,
}: {
  name: string
  table: CsvTable | undefined
  error: string | undefined
}) {
  if (error) return <p className="pipeline-error" role="alert">{error}</p>
  if (!table) return <p className="pipeline-empty">Loading table…</p>
  const rows = table.rows.slice(0, TABLE_ROW_LIMIT)
  return (
    <div className="pipeline-table-viewer">
      <h3>{name}</h3>
      <p className="pipeline-table-meta">
        {table.columns.length} columns · {table.rows.length} rows
        {table.rows.length > TABLE_ROW_LIMIT ? ` (showing first ${TABLE_ROW_LIMIT})` : ''}
      </p>
      <div className="pipeline-table-scroll">
        <table>
          <thead>
            <tr>{table.columns.map((column, index) => <th key={index}>{column}</th>)}</tr>
          </thead>
          <tbody>
            {rows.map((row, rowIndex) => (
              <tr key={rowIndex}>
                {row.map((cell, cellIndex) => <td key={cellIndex}>{cell}</td>)}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  )
}

function CoreStatusItem({ row }: { row: PipelineStatusRow }) {
  return (
    <li className="pipeline-core" data-tone={statusTone(row.status)}>
      <span className="pipeline-core-name">{coreLabel(row.core)}</span>
      <span className="pipeline-core-status">{row.status}</span>
      {row.reason && <span className="pipeline-core-reason">{row.reason}</span>}
    </li>
  )
}

function RunStatusBadge({ status }: { status: PipelineRunRecord['status'] }) {
  return (
    <span className="pipeline-badge" data-tone={runTone(status)}>
      {status}
    </span>
  )
}

function studyLabel(studies: PipelineStudy[], key: string): string {
  return studies.find(study => study.study_key === key)?.label ?? key
}

function figureName(relativePath: string): string {
  return relativePath.split('/').pop() ?? relativePath
}

function coreLabel(core: string): string {
  return core.replace(/_/g, ' ')
}

function selectedFigure(selected: SelectedArtifact): string | undefined {
  return selected?.kind === 'figure' ? selected.artifact.relative_path : undefined
}

function selectedTable(selected: SelectedArtifact): string | undefined {
  return selected?.kind === 'table' ? selected.artifact.relative_path : undefined
}

function statusTone(status: string): 'ran' | 'blocked' | 'failed' | 'other' {
  if (status.startsWith('ran')) return 'ran'
  if (status.includes('blocked')) return 'blocked'
  if (status.includes('fail')) return 'failed'
  return 'other'
}

function runTone(status: PipelineRunRecord['status']): string {
  if (status === 'completed') return 'ran'
  if (status === 'running') return 'running'
  if (status === 'failed') return 'failed'
  return 'blocked'
}

function launchMessage(error: Error): string {
  if ('code' in error && (error as { code?: string }).code === 'unknown_study') {
    return 'That study is not available on the server.'
  }
  return 'The run could not start.'
}
