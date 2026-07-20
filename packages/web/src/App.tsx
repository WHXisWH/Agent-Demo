import { useCallback, useEffect, useId, useMemo, useRef, useState, type Dispatch, type SetStateAction } from 'react'
import type {
  BrowserBranch,
  BrowserBranchMerge,
  BrowserConversationStudy,
  BrowserConversationStreamEvent,
  BrowserCore1Preflight,
  BrowserGate,
  BrowserProject,
  BrowserWorkflow,
  CreateBrowserRunRequest,
} from '@er-agent/protocol'
import {
  Activity,
  ArrowDown,
  ArrowUp,
  Bot,
  Check,
  ChevronRight,
  CircleAlert,
  Database,
  FileText,
  FlaskConical,
  Focus,
  GitBranch,
  Layers3,
  Maximize2,
  Menu,
  PanelRightClose,
  PanelRightOpen,
  Palette,
  RotateCcw,
  Search,
  ShieldCheck,
  Sparkles,
  X,
} from 'lucide-react'
import {
  d1WorkbenchFixture,
  type ActivityView,
  type ContextView,
  type TimelineView,
} from './viewModel.js'
import {
  type BrowserClient,
  toWorkbenchView,
} from './browserClient.js'
import { Magnifier } from './Magnifier.js'
import { ModalDialog } from './ModalDialog.js'
import { BranchWindow } from './BranchWindow.js'
import { toCsvTable, type CsvTable } from './csv.js'
import {
  applyDocumentTheme,
  persistWorkbenchTheme,
  readStoredWorkbenchTheme,
  type WorkbenchTheme,
} from './theme.js'
import './styles.css'

type LiveConversationView = {
  streamId: string
  status: 'queued' | 'thinking' | 'running_tool' | 'writing' | 'completed' | 'failed'
  label: string
  detail?: string
  text: string
}

const BRANCH_WINDOW_STORAGE_PREFIX = 'er-agent.branch-window.'

export function App({
  client,
  runId,
}: {
  client?: BrowserClient
  runId?: string
}) {
  const [inspectorVisible, setInspectorVisible] = useState(
    () => !(typeof window !== 'undefined' &&
      window.matchMedia?.('(max-width: 900px)').matches),
  )
  const [navVisible, setNavVisible] = useState(false)
  const [theme, setTheme] = useState<WorkbenchTheme>(readStoredWorkbenchTheme)
  const [selectedArtifact, setSelectedArtifact] = useState<
    Extract<ActivityView, { kind: 'artifact' }> | null
  >(null)
  const [evidenceBrowserOpen, setEvidenceBrowserOpen] = useState(false)
  const [view, setView] = useState(d1WorkbenchFixture)
  const [sourceState, setSourceState] = useState<
    'fixture' | 'loading' | 'durable' | 'fallback'
  >(client ? 'loading' : 'fixture')
  const [streamState, setStreamState] = useState<
    'idle' | 'connected' | 'reconnecting'
  >('idle')
  const [pendingGates, setPendingGates] = useState<BrowserGate[]>([])
  const [selectedGateOptionId, setSelectedGateOptionId] = useState<string | null>(null)
  const [gateRationale, setGateRationale] = useState('')
  const [gateError, setGateError] = useState<string | null>(null)
  const [gateSubmitState, setGateSubmitState] = useState<'idle' | 'submitting'>('idle')
  const gateSubmitLockRef = useRef(false)
  const locallyResolvedGateIdsRef = useRef(new Set<string>())
  const [project, setProject] = useState<BrowserProject | null>(null)
  const [projectState, setProjectState] = useState<
    'fixture' | 'loading' | 'ready' | 'unavailable'
  >(client ? 'loading' : 'fixture')
  const [selectedRunId, setSelectedRunId] = useState<string | null>(
    runId ?? (client ? null : 'run_d1_synthetic_001'),
  )
  const [createRunVisible, setCreateRunVisible] = useState(false)
  const [createRunState, setCreateRunState] = useState<
    'idle' | 'creating' | 'failed'
  >('idle')
  const [core1Preflight, setCore1Preflight] = useState<
    BrowserCore1Preflight | null
  >(null)
  const [core1PreflightState, setCore1PreflightState] = useState<
    'idle' | 'loading' | 'ready' | 'unavailable'
  >(client ? 'loading' : 'idle')
  const [searchVisible, setSearchVisible] = useState(false)
  const [searchQuery, setSearchQuery] = useState('')
  const [conversationStudies, setConversationStudies] = useState<
    BrowserConversationStudy[]
  >([])
  const [selectedStudyKey, setSelectedStudyKey] = useState('')
  const [message, setMessage] = useState('')
  const [sendState, setSendState] = useState<
    'idle' | 'sending' | 'accepted' | 'failed'
  >('idle')
  const [sendError, setSendError] = useState<string | null>(null)
  const [branchState, setBranchState] = useState<'idle' | 'creating' | 'failed'>('idle')
  const [branchError, setBranchError] = useState<string | null>(null)
  const [branchWindow, setBranchWindow] = useState<BrowserBranch | null>(null)
  const [branchWindowOpen, setBranchWindowOpen] = useState(false)
  const [workflowActionState, setWorkflowActionState] = useState<'idle' | 'running' | 'failed'>('idle')
  const [liveConversation, setLiveConversation] = useState<LiveConversationView | null>(null)
  const [followTail, setFollowTail] = useState(true)
  const activityStreamRef = useRef<HTMLDivElement>(null)
  const durableGate = pendingGates[0] ?? null
  const durableGateId = durableGate?.gate_id ?? null

  useEffect(() => {
    applyDocumentTheme(theme)
    persistWorkbenchTheme(theme)
  }, [theme])

  useEffect(() => {
    setGateRationale('')
  }, [durableGateId])

  const scrollActivityToLatest = useCallback(() => {
    const stream = activityStreamRef.current
    if (!stream) return
    stream.scrollTop = stream.scrollHeight
    setFollowTail(true)
  }, [])

  useEffect(() => {
    if (!client) return
    let active = true
    client.loadCore1Preflight().then(preflight => {
      if (!active) return
      setCore1Preflight(preflight)
      setCore1PreflightState('ready')
    }).catch(() => {
      if (active) setCore1PreflightState('unavailable')
    })

    client.loadProject().then(loadedProject => {
      if (!active) return
      setProject(loadedProject)
      setProjectState('ready')
      const preferredRun = runId && loadedProject.runs.some(
        run => run.run_id === runId,
      )
        ? runId
        : loadedProject.active_run_id ?? loadedProject.runs[0]?.run_id ?? null
      setSelectedRunId(preferredRun)
      const restoredBranch = restoreBranchWindow(loadedProject, preferredRun)
      setBranchWindow(restoredBranch)
      setBranchWindowOpen(Boolean(restoredBranch))
      if (!preferredRun) setSourceState('durable')
    }).catch(() => {
      if (!active) return
      setProjectState('unavailable')
      if (!runId) setSourceState('fallback')
    })

    return () => { active = false }
  }, [client, runId])

  useEffect(() => {
    if (!client?.listConversationStudies) return
    let active = true
    client.listConversationStudies().then(studies => {
      if (!active) return
      setConversationStudies(studies)
      setSelectedStudyKey(current =>
        studies.some(study => study.study_key === current)
          ? current
          : studies[0]?.study_key ?? '')
    }).catch(() => {
      if (active) setConversationStudies([])
    })
    return () => { active = false }
  }, [client])

  useEffect(() => {
    if (!client || !selectedRunId) return
    let active = true
    let subscription: ReturnType<BrowserClient['subscribeEvents']> | undefined
    let conversationSubscription: ReturnType<NonNullable<BrowserClient['subscribeConversationStream']>> | undefined
    let refreshing = false
    let refreshAgain = false
    setSourceState('loading')
    setStreamState('idle')
    setGateError(null)
    setGateSubmitState('idle')
    gateSubmitLockRef.current = false
    locallyResolvedGateIdsRef.current.clear()
    setPendingGates([])
    setSelectedGateOptionId(null)
    setGateRationale('')
    setSendState('idle')
    setSendError(null)
    setLiveConversation(null)

    const applyWorkbench = (workbench: Awaited<ReturnType<BrowserClient['loadWorkbench']>>) => {
      setView(toWorkbenchView(workbench))
      for (const gateId of locallyResolvedGateIdsRef.current) {
        if (workbench.gates.some(gate =>
          gate.gate_id === gateId && gate.status === 'resolved')) {
          locallyResolvedGateIdsRef.current.delete(gateId)
        }
      }
      const nextPendingGates = workbench.gates.filter(gate =>
        gate.status === 'pending' &&
        !locallyResolvedGateIdsRef.current.has(gate.gate_id))
      const pendingGate = nextPendingGates[0] ?? null
      setPendingGates(nextPendingGates)
      setSelectedGateOptionId(current =>
        current && gateOptions(pendingGate).some(option => option.option_id === current)
          ? current
          : null)
      setSourceState('durable')
      setStreamState('connected')
      setLiveConversation(current => {
        if (!current || current.status !== 'completed' || !current.text) return current
        const marker = current.text.trim().slice(0, 48)
        const durableAnswer = workbench.activities.some(activity =>
          activity.kind === 'agent' && marker.length > 0 && activity.body.includes(marker))
        return durableAnswer ? null : current
      })
    }

    const refresh = async () => {
      if (refreshing) {
        refreshAgain = true
        return
      }
      refreshing = true
      do {
        refreshAgain = false
        try {
          const workbench = await client.loadWorkbench(selectedRunId)
          if (active) applyWorkbench(workbench)
        } catch {
          if (active) setStreamState('reconnecting')
        }
      } while (active && refreshAgain)
      refreshing = false
    }

    client.loadWorkbench(selectedRunId).then(workbench => {
      if (!active) return
      applyWorkbench(workbench)
      subscription = client.subscribeEvents(
        selectedRunId,
        workbench.cursor.stream_position,
        () => { void refresh() },
        () => {
          if (active) setStreamState('reconnecting')
        },
      )
      if (client.subscribeConversationStream) {
        conversationSubscription = client.subscribeConversationStream(
          selectedRunId,
          0,
          event => applyConversationStreamEvent(event, setLiveConversation),
          () => undefined,
        )
      }
    }).catch(() => {
      if (active) setSourceState('fallback')
    })
    return () => {
      active = false
      subscription?.close()
      conversationSubscription?.close()
    }
  }, [client, selectedRunId])

  useEffect(() => {
    setFollowTail(true)
  }, [selectedRunId])

  useEffect(() => {
    if (!followTail) return
    scrollActivityToLatest()
  }, [
    followTail,
    scrollActivityToLatest,
    selectedRunId,
    view.activities.length,
    view.activities[view.activities.length - 1]?.id,
    view.activities[view.activities.length - 1]?.body.length,
    view.timeline.length,
    view.timeline[view.timeline.length - 1]?.status,
    liveConversation?.status,
    liveConversation?.label,
    liveConversation?.detail,
    liveConversation?.text.length,
    durableGateId,
    sendState,
    workflowActionState,
  ])

  const providerIssue = view.activities.find(
    activity => activity.kind === 'agent' && activity.agent === 'Provider gateway',
  )
  const hasActiveRun = !client || selectedRunId !== null
  const selectedRun = project?.runs.find(run => run.run_id === selectedRunId)
  const conversationTask = view.agents.find(agent =>
    agent.id.startsWith('tsk_core12_conversation_'))
  const core1Stage = view.workflow?.stages.find(stage => stage.core_id === 'core1')
  const core2Stage = view.workflow?.stages.find(stage => stage.core_id === 'core2')
  const core1Observed = Boolean(core1Stage && core1Stage.attempt > 0 &&
    !['pending', 'ready', 'running'].includes(core1Stage.status))
  const core2Started = Boolean(core2Stage && core2Stage.attempt > 0)
  const core2Observed = Boolean(core2Stage && core2Stage.attempt > 0 &&
    !['pending', 'ready', 'running'].includes(core2Stage.status))
  const core1Blocked = core1Stage
    ? core1Stage.auditor_status === 'blocked' || core1Stage.formal_release === 'blocked'
    : view.activities.some(activity =>
        activity.kind === 'agent' && activity.body.includes('Data Auditor blocked'))
  const auditBlockSummary = view.activities
    .filter((activity): activity is Extract<ActivityView, { kind: 'agent' }> =>
      activity.kind === 'agent')
    .map(activity => extractAuditBlockSummary(activity.body))
    .find((summary): summary is string => Boolean(summary))
    ?? 'A Data Auditor finding blocks formal downstream release. Core 2 outputs remain evaluation-only until the finding is resolved.'
  const normalizedQuery = searchQuery.trim().toLowerCase()
  const narrativeActivities = view.activities.filter(activity =>
    activity.kind !== 'artifact')
  const visibleActivities = normalizedQuery
    ? narrativeActivities.filter(activity => activityMatches(activity, normalizedQuery))
    : narrativeActivities
  const artifactCount = view.activities.filter(activity => activity.kind === 'artifact').length
  const resultCount = view.activities.filter(activity => activity.kind === 'agent').length
  const contextCount = view.context?.entries.length ?? 0
  const registeredGates = view.gates ?? []
  const pendingGateCount = registeredGates.filter(gate => gate.status === 'pending').length
  const workflowProgress = view.workflow
    ? describeWorkflowProgress(view.workflow, view.timeline, registeredGates)
    : null

  function revealConversationTarget(selector: string, last = false) {
    const targets = document.querySelectorAll<HTMLElement>(selector)
    const target = last ? targets.item(targets.length - 1) : targets.item(0)
    target?.scrollIntoView?.({ behavior: 'smooth', block: 'center' })
  }

  function revealInspectorTarget(selector: string) {
    setInspectorVisible(true)
    window.setTimeout(() => {
      const target = document.querySelector<HTMLElement>(selector)
      if (target instanceof HTMLDetailsElement) target.open = true
      target?.scrollIntoView?.({ behavior: 'smooth', block: 'start' })
    }, 0)
  }

  function revealGateTarget() {
    if (durableGateId) {
      revealConversationTarget('[data-testid="composer-gate"]')
      return
    }
    revealInspectorTarget('.gate-history')
  }

  async function decideGate(
    decision: 'approved' | 'rejected' | 'superseded',
    optionId?: string,
  ) {
    if (gateSubmitLockRef.current || !durableGateId) return
    const option = gateOptions(durableGate).find(candidate =>
      candidate.option_id === optionId)
    const customChoice = option?.option_id.startsWith('custom_') ?? false
    const rationale = customChoice
      ? gateRationale.trim()
      : option
        ? `Selected ${option.label}. ${option.description}`
        : decision === 'approved'
          ? 'The bounded evidence was reviewed in the local workbench.'
          : 'The bounded evidence was rejected in the local workbench.'
    if (customChoice && !rationale) {
      setGateError('Describe the custom rule before submitting this decision.')
      return
    }
    const submittedGateId = durableGateId
    gateSubmitLockRef.current = true
    setGateError(null)
    setGateSubmitState('submitting')
    if (client && selectedRunId && sourceState === 'durable') {
      try {
        await client.decideGate(selectedRunId, submittedGateId, {
          decision,
          rationale,
          decided_by: 'local_reviewer',
          idempotency_key:
            `browser-${submittedGateId}-${optionId ?? decision}`,
          ...(optionId ? { selected_option_id: optionId } : {}),
        })
      } catch {
        setGateError('The durable decision could not be recorded.')
        gateSubmitLockRef.current = false
        setGateSubmitState('idle')
        return
      }
    }
    locallyResolvedGateIdsRef.current.add(submittedGateId)
    setPendingGates(current => current.filter(gate =>
      gate.gate_id !== submittedGateId))
    setView(current => ({
      ...current,
      gates: (current.gates ?? []).map(gate => gate.gate_id === submittedGateId
        ? {
            ...gate,
            status: 'resolved' as const,
            ...(optionId ? { selected_option_id: optionId } : {}),
            decision,
            decided_by: 'local_reviewer',
            rationale,
          }
        : gate),
    }))
    setSelectedGateOptionId(null)
    setGateRationale('')
    gateSubmitLockRef.current = false
    setGateSubmitState('idle')
  }

  async function createBranch() {
    if (!client?.createBranch || !selectedRunId || branchState === 'creating') return
    setBranchState('creating')
    setBranchError(null)
    try {
      const branch = await client.createBranch(selectedRunId)
      rememberBranchWindow(branch)
      setProject(branch.project)
      setBranchWindow(branch)
      setBranchWindowOpen(true)
      setBranchState('idle')
    } catch (error) {
      setBranchState('failed')
      setBranchError(error instanceof Error ? error.message : 'The exploratory branch could not be created.')
    }
  }

  async function createRun(input: CreateBrowserRunRequest) {
    if (!client) return
    setCreateRunState('creating')
    try {
      const updatedProject = await client.createRun(input)
      setProject(updatedProject)
      setProjectState('ready')
      setSelectedRunId(updatedProject.active_run_id)
      setCreateRunVisible(false)
      setCreateRunState('idle')
      setNavVisible(false)
    } catch {
      setCreateRunState('failed')
    }
  }

  async function selectRun(nextRunId: string) {
    if (!client || nextRunId === selectedRunId) return
    try {
      const updatedProject = await client.selectRun(nextRunId)
      setProject(updatedProject)
      setSelectedRunId(nextRunId)
      const restoredBranch = restoreBranchWindow(updatedProject, nextRunId)
      setBranchWindow(restoredBranch)
      setBranchWindowOpen(Boolean(restoredBranch))
      setNavVisible(false)
    } catch {
      setProjectState('unavailable')
    }
  }

  async function sendMessage() {
    const normalized = message.trim()
    if (
      !client?.sendMessage || !selectedRunId || !selectedStudyKey ||
      !normalized || sendState === 'sending' ||
      selectedRun?.mode !== 'evaluation'
    ) return
    const submittedMessage = normalized
    setMessage('')
    setSendState('sending')
    setSendError(null)
    try {
      const launch = await client.sendMessage(selectedRunId, {
        message: normalized,
        study_key: selectedStudyKey,
      })
      setSendState('accepted')
      if (launch.status === 'branched') {
        const branch = {
          schema_version: 1 as const,
          branch_id: launch.branch_id,
          parent_run_id: launch.parent_run_id,
          run_id: launch.run_id,
          branch_status: launch.branch_status,
          project: launch.project,
        }
        rememberBranchWindow(branch)
        setProject(launch.project)
        setBranchWindow(branch)
        setBranchWindowOpen(true)
      }
    } catch (error) {
      setMessage(current => current || submittedMessage)
      setSendState('failed')
      setSendError(error instanceof Error
        ? error.message
        : 'The governed conversation task could not be started.')
    }
  }

  async function advanceCurrentWorkflow() {
    if (
      !client?.advanceWorkflow || !selectedRunId || !view.workflow ||
      workflowActionState === 'running'
    ) return
    setWorkflowActionState('running')
    try {
      const workbench = await client.advanceWorkflow(selectedRunId, {
        workflow_id: view.workflow.workflow_id,
      })
      if (workbench) setView(toWorkbenchView(workbench))
      setSourceState('durable')
      setWorkflowActionState('idle')
    } catch {
      setWorkflowActionState('failed')
    }
  }

  return (
    <div
      className="app-shell"
      data-inspector={inspectorVisible ? 'open' : 'closed'}
      data-theme={theme}
    >
      <header className="mobile-header">
        <button className="icon-button" aria-label="Open project navigation" onClick={() => setNavVisible(true)}>
          <Menu size={18} />
        </button>
        <Brand compact />
        <div className="mobile-header-actions">
          <ThemeToggle
            compact
            theme={theme}
            onToggle={() => setTheme(current => current === 'az' ? 'indigo' : 'az')}
          />
          <button
            className="icon-button"
            aria-label={inspectorVisible ? 'Hide workflow inspector' : 'Show workflow inspector'}
            onClick={() => setInspectorVisible(value => !value)}
          >
            <Layers3 size={18} />
          </button>
        </div>
      </header>

      <nav className={`project-rail ${navVisible ? 'is-mobile-open' : ''}`} aria-label="Project navigation">
        <button className="mobile-close icon-button" aria-label="Close project navigation" onClick={() => setNavVisible(false)}>
          <X size={18} />
        </button>
        <Brand />
        <button
          className="new-analysis"
          disabled={!client}
          title={client ? undefined : 'Run creation requires the local ER Agent server.'}
          onClick={() => {
            setCreateRunState('idle')
            setCreateRunVisible(true)
          }}
        >
          <Sparkles size={15} /> New analysis
        </button>
        {!client && (
          <p className="rail-note">
            Run creation requires the local ER Agent server. This preview shows
            the fixture workbench only.
          </p>
        )}

        <RailSection title="Workspace">
          <RailStatus
            icon={<Activity size={15} />}
            label="Project status"
            meta={projectStatusLabel(projectState, project)}
          />
          <RailStatus
            icon={<Bot size={15} />}
            label="Agent activity"
            meta={`${selectedRunId ? view.agents.length : 0} agents`}
          />
          <RailStatus
            icon={<ShieldCheck size={15} />}
            label="Decision gates"
            meta={pendingGateCount > 0
              ? `${pendingGateCount} pending`
              : 'Clear'}
          />
        </RailSection>

        <RailSection title="Runs">
          {projectState === 'loading' && (
            <p className="rail-empty">Loading native project...</p>
          )}
          {projectState === 'unavailable' && (
            <p className="rail-empty">Native project unavailable</p>
          )}
          {projectState === 'ready' && project?.runs.length === 0 && (
            <p className="rail-empty">No durable runs yet</p>
          )}
          {project?.runs.map(run => (
            <button
              className={`run-item ${run.run_id === selectedRunId ? 'active' : ''}`}
              aria-label={`Open run ${run.run_id}`}
              aria-current={run.run_id === selectedRunId ? 'true' : undefined}
              key={run.run_id}
              onClick={() => { void selectRun(run.run_id) }}
            >
              <span className="run-mode">{run.branch_id ? 'X' : run.mode === 'formal' ? 'F' : 'E'}</span>
              <span className="run-item-copy">
                <strong>{run.branch_id ? `exp · ${run.run_id}` : run.run_id}</strong>
                <small>
                  {run.counts.tasks} tasks · {run.counts.artifacts} artifacts
                </small>
              </span>
              <i data-status={run.runtime_status ?? run.projection_state} />
            </button>
          ))}
        </RailSection>

        <RailSection title="Datasets">
          {view.datasets.map(dataset => (
            <div className="dataset-item" key={dataset.name}>
              <Database size={14} />
              <div><span>{dataset.name}</span><small>{dataset.detail}</small></div>
            </div>
          ))}
        </RailSection>

        <div className="rail-spacer" />
        <div className="storage-panel">
          <div><span>Data location</span><strong>Local</strong></div>
        </div>
        <div className="researcher-card">
          <span className="researcher-avatar">DR</span>
          <div><strong>Local reviewer</strong><small>Decision role</small></div>
        </div>
      </nav>

      <main className="workbench">
        <div className="topbar">
          <div className="crumb"><span>{view.project.name}</span><ChevronRight size={13} /><strong>Core 1 preparation</strong></div>
          <div className="top-actions">
            <ThemeToggle
              theme={theme}
              onToggle={() => setTheme(current => current === 'az' ? 'indigo' : 'az')}
            />
            <div
              className="status-chip"
              role="status"
              data-state={statusState(sourceState, streamState)}
            >
              <span className="pulse-dot" /> {sourceLabel(sourceState, streamState, hasActiveRun)}
            </div>
            {branchWindow && (
              <button
                className={`branch-active-chip ${branchWindowOpen ? 'is-open' : ''}`}
                type="button"
                aria-label={branchWindowOpen ? 'Branch window active' : 'Open branch window'}
                onClick={() => {
                  rememberBranchWindow(branchWindow)
                  setBranchWindowOpen(true)
                }}
              >
                <GitBranch size={14} /> {branchWindowOpen ? 'Branch window active' : 'Open branch window'}
              </button>
            )}
            <button
              className={`icon-button ${searchVisible ? 'is-active' : ''}`}
              aria-label="Search run evidence"
              aria-expanded={searchVisible}
              onClick={() => {
                setSearchVisible(visible => {
                  if (visible) setSearchQuery('')
                  return !visible
                })
              }}
            >
              <Search size={16} />
            </button>
            <button
              className="icon-button desktop-inspector-toggle"
              aria-label={inspectorVisible ? 'Hide workflow inspector' : 'Show workflow inspector'}
              onClick={() => setInspectorVisible(value => !value)}
            >
              {inspectorVisible ? <PanelRightClose size={17} /> : <PanelRightOpen size={17} />}
            </button>
          </div>
        </div>

        {searchVisible && hasActiveRun && (
          <div className="search-strip">
            <Search size={14} aria-hidden="true" />
            <input
              type="search"
              aria-label="Filter loaded run evidence"
              placeholder="Filter conversation and agent activity"
              value={searchQuery}
              autoFocus
              onChange={event => setSearchQuery(event.target.value)}
              onKeyDown={event => {
                if (event.key !== 'Escape') return
                event.stopPropagation()
                setSearchQuery('')
                setSearchVisible(false)
              }}
            />
            <span className="search-count" role="status">
              {normalizedQuery
                ? `${visibleActivities.length} of ${view.activities.length} entries`
                : 'Filters already-loaded evidence only'}
            </span>
            <button
              className="icon-button small"
              aria-label="Close evidence search"
              onClick={() => {
                setSearchQuery('')
                setSearchVisible(false)
              }}
            >
              <X size={14} />
            </button>
          </div>
        )}

        <section className="conversation" aria-label="Run conversation and activity">
          {hasActiveRun ? (
            <div className="conversation-inner" key={selectedRunId ?? 'fixture'}>
              <h1 className="visually-hidden">{view.run.title}</h1>
              <details className="run-info-disclosure" aria-label="Active run identity" data-layout="compact">
                <summary>
                  <span className="run-info-label">Run info</span>
                  <strong>{view.run.branchId ? 'Exploratory branch' : 'Active analysis'}</strong>
                  <ChevronRight className="disclosure-chevron" size={14} aria-hidden="true" />
                </summary>
                <div className="run-info-panel">
                  <div><span>Run ID</span><code>{view.run.id}</code></div>
                  <div><span>Objective</span><strong>{view.run.title}</strong></div>
                  <div><span>Data boundary</span><strong>Prepared study · local runtime</strong></div>
                  {view.run.parentRunId && (
                    <div><span>Branch parent</span><code>{view.run.parentRunId}</code></div>
                  )}
                </div>
              </details>

              <div className="activity-region">
                <div
                  className="activity-stream"
                  ref={activityStreamRef}
                  data-testid="activity-scroll-region"
                  data-follow-tail={followTail ? 'true' : 'false'}
                  aria-label="Run activity feed"
                  onScroll={event => {
                    const stream = event.currentTarget
                    const distanceFromTail = stream.scrollHeight - stream.scrollTop - stream.clientHeight
                    setFollowTail(distanceFromTail <= 48)
                  }}
                >
                {visibleActivities.map(activity => (
                  <ActivityCard activity={activity} key={activity.id} onInspect={setSelectedArtifact} />
                ))}
                {(sendState === 'sending' || sendState === 'accepted' || workflowActionState === 'running') && !liveConversation && (
                  <div className="run-progress-banner" role="status" aria-live="polite">
                    <span className="progress-spinner" aria-hidden="true" />
                    <span><strong>{workflowActionState === 'running'
                      ? 'Coordinator is running'
                      : sendState === 'sending' ? 'Sending request' : 'Task is running'}</strong> · live progress updates here.</span>
                  </div>
                )}
                {liveConversation && liveConversation.status !== 'completed' && (
                  <LiveProgressCard progress={liveConversation} />
                )}
                {liveConversation && (liveConversation.text || liveConversation.status === 'completed') && (
                  <LiveAssistantReply progress={liveConversation} />
                )}
                {normalizedQuery && visibleActivities.length === 0 && (
                  <p className="search-empty" role="status">
                    No loaded evidence matches this filter.
                  </p>
                )}
                {!normalizedQuery && view.activities.length === 0 && (
                  <div className="stream-empty">
                    <Activity size={18} aria-hidden="true" />
                    <p>
                      No processing recorded yet. The current stage and result will appear here when the task starts.
                    </p>
                  </div>
                )}
                </div>
                {!followTail && (
                  <button
                    type="button"
                    className="jump-to-latest"
                    aria-label="Jump to latest activity"
                    onClick={scrollActivityToLatest}
                  >
                    <ArrowDown size={14} /> Latest
                  </button>
                )}
              </div>

              <div className="composer-wrap" data-testid="persistent-composer">
                {workflowProgress && <WorkflowProgressCard progress={workflowProgress} />}
                {durableGate && durableGateId && (
                  <GateComposerBanner
                    gate={durableGate}
                    selectedOptionId={selectedGateOptionId}
                    onSelect={setSelectedGateOptionId}
                    rationale={gateRationale}
                    onRationaleChange={setGateRationale}
                    onSubmit={option => { void decideGate(option.decision, option.option_id) }}
                    error={gateError}
                    submitting={gateSubmitState === 'submitting'}
                  />
                )}
                <RunCommandShelf
                  resultCount={resultCount}
                  artifactCount={artifactCount}
                  gateCount={pendingGateCount || view.gates?.length || 0}
                  pendingGateCount={pendingGateCount}
                  contextCount={contextCount}
                  branchState={branchState}
                  branchOpen={Boolean(branchWindow && branchWindowOpen)}
                  branchAvailable={Boolean(client?.createBranch)}
                  onResults={() => revealConversationTarget('.agent-activity, .live-assistant-reply', true)}
                  onEvidence={() => setEvidenceBrowserOpen(true)}
                  onGates={revealGateTarget}
                  onContext={() => revealInspectorTarget('.context-memory-card')}
                  onBranch={() => {
                    if (branchWindow) {
                      rememberBranchWindow(branchWindow)
                      setBranchWindowOpen(true)
                    } else void createBranch()
                  }}
                />
                {branchError && <p className="run-command-error" role="alert">{branchError}</p>}
                {client?.sendMessage ? (
                  <form className="composer active" onSubmit={event => {
                    event.preventDefault()
                    void sendMessage()
                  }}>
                    <span className="composer-icon" aria-hidden="true"><FileText size={17} /></span>
                    <div className="composer-fields">
                      <div className="composer-context">
                        <label>
                          <span>Prepared study</span>
                          <select
                            aria-label="Prepared synthetic study"
                            value={selectedStudyKey}
                            onChange={event => setSelectedStudyKey(event.target.value)}
                            disabled={sendState === 'sending'}
                          >
                            {conversationStudies.map(study => (
                              <option value={study.study_key} key={study.study_key}>
                                {study.label}
                              </option>
                            ))}
                          </select>
                        </label>
                      </div>
                      <textarea
                        aria-label="Conversation message"
                        placeholder="Ask a question or describe a task…"
                        value={message}
                        maxLength={4096}
                        rows={2}
                        // A pending Gate pauses downstream execution, not
                        // evidence-grounded conversation about the run.
                        disabled={sendState === 'sending'}
                        onChange={event => {
                          setMessage(event.target.value)
                          if (sendState !== 'sending') setSendState('idle')
                          setSendError(null)
                        }}
                        onKeyDown={event => {
                          if (
                            event.key !== 'Enter' ||
                            (!event.ctrlKey && !event.metaKey)
                          ) return
                          event.preventDefault()
                          void sendMessage()
                        }}
                        />
                      <small className="composer-hint">Enter adds a line · Ctrl+Enter sends</small>
                      {durableGateId ? (
                        <small className="composer-feedback warning" role="status">
                          Gate review is waiting. You can keep asking questions about this run; downstream execution remains paused.
                        </small>
                      ) : selectedRun?.mode !== 'evaluation' ? (
                        <small className="composer-feedback warning" role="status">
                          Create or select an evaluation run for the Core 1–2 scaffold path.
                        </small>
                      ) : sendError ? (
                        <small className="composer-feedback error" role="alert">{sendError}</small>
                      ) : sendState === 'sending' ? (
                        <small className="composer-feedback pending" role="status">AI is preparing the request…</small>
                      ) : sendState === 'accepted' ? (
                        <small className="composer-feedback success" role="status">
                          Task accepted. The current stage is shown above.
                        </small>
                      ) : null}
                    </div>
                    <button
                      className="send-button"
                      aria-label="Send governed Core 1-to-2 message"
                      disabled={
                        selectedRun?.mode !== 'evaluation' ||
                        conversationStudies.length === 0 ||
                        message.trim().length === 0 ||
                        sendState === 'sending'
                      }
                    >
                      <ArrowUp size={18} />
                    </button>
                  </form>
                ) : (
                  <div className="composer" role="note" aria-label="Conversation composer unavailable">
                    <span className="composer-icon" aria-hidden="true"><FileText size={17} /></span>
                    <div>
                      <span>Conversation commands are not connected yet</span>
                      <small>
                        Connect the local service to send a request.
                      </small>
                    </div>
                    <button
                      className="send-button"
                      aria-label="Send message (unavailable until the execution controller is connected)"
                      disabled
                    >
                      <ArrowUp size={18} />
                    </button>
                  </div>
                )}
              </div>
            </div>
          ) : projectState === 'unavailable' ? (
            <div className="empty-project-state" data-state="unavailable">
              <span className="state-mark warning"><CircleAlert size={24} /></span>
              <p className="eyebrow-label">Local API unreachable</p>
              <h1>Native project unavailable</h1>
              <p>The local ER Agent server did not respond, so no durable project or run evidence can be shown. Start the local server and reload this page.</p>
            </div>
          ) : (
            <div className="empty-project-state">
              <span className="state-mark"><FlaskConical size={24} /></span>
              <p className="eyebrow-label">Native project ready</p>
              <h1>Create your first run</h1>
              <p>Choose an objective and an execution mode.</p>
              <button className="new-analysis" onClick={() => setCreateRunVisible(true)}>
                <Sparkles size={15} /> New analysis
              </button>
            </div>
          )}
        </section>
      </main>

      {branchWindow && branchWindowOpen && client && (
        <BranchWindow
          client={client}
          branch={branchWindow}
          studyKey={selectedStudyKey}
          onClose={() => {
            forgetBranchWindow(branchWindow.parent_run_id)
            setBranchWindowOpen(false)
          }}
          onMerged={(result: BrowserBranchMerge) => {
            forgetBranchWindow(result.parent_run_id)
            setProject(result.project)
            setBranchWindow(current => current
              ? { ...current, branch_status: result.status, project: result.project }
              : current)
          }}
        />
      )}

      {inspectorVisible ? (
        <aside className="workflow-inspector" aria-label="Workflow inspector">
          <div className="inspector-header">
            <div><span className="eyebrow-label">Workflow</span><h2>Run evidence</h2></div>
            <button className="icon-button mobile-only" aria-label="Hide workflow inspector" onClick={() => setInspectorVisible(false)}><X size={17} /></button>
          </div>

          {!hasActiveRun ? (
            <section className="provider-alert evidence-loaded">
              <div className="alert-icon"><Database size={17} /></div>
              <div><strong>No active run</strong><p>Create or select a durable run to inspect runtime evidence.</p></div>
            </section>
          ) : providerIssue ? (
            <section className="provider-alert">
              <div className="alert-icon"><CircleAlert size={17} /></div>
              <div><strong>Provider visibility blocked</strong><p>{providerIssue.body}</p></div>
            </section>
          ) : (
            <section className="provider-alert evidence-loaded">
              <div className="alert-icon"><ShieldCheck size={17} /></div>
              <div><strong>Run connected</strong><p>No provider error is recorded.</p></div>
            </section>
          )}

          {hasActiveRun && core1Blocked && (
            <AuditNotice summary={auditBlockSummary} />
          )}

          {hasActiveRun && view.context && view.context.entries.length > 0 && (
            <ContextMemoryCard context={view.context} />
          )}

          {hasActiveRun && <GateHistory gates={registeredGates} />}

          <section className="core1-readiness-card" data-state={core1PreflightState}>
            <div className="readiness-heading">
              <span className="readiness-mark"><FlaskConical size={16} /></span>
              <div>
                <strong>{core1Preflight ? 'Core 1 pack verified' : 'Core 1 prerequisite check'}</strong>
                <p>{core1StatusCopy(core1PreflightState, core1Preflight)}</p>
              </div>
            </div>
            {core1Preflight && (
              <>
                <div className="readiness-facts">
                  <span>{core1Preflight.domain_pack.asset_count} verified assets</span>
                  <span>{core1Preflight.core.gate_count} gates</span>
                  <span>{core1Preflight.core.expected_artifact_count} expected artifacts</span>
                </div>
                <details className="core1-contract-details">
                  <summary>Inspect authority contract</summary>
                  <div className="contract-group">
                    <strong>Governed gates</strong>
                    {core1Preflight.core.gates.map(gate => (
                      <div className="contract-row" key={gate.gate_code}>
                        <code>{gate.gate_code}</code>
                        <span>{gate.owner}</span>
                      </div>
                    ))}
                  </div>
                  <div className="contract-group artifact-contract-list">
                    <strong>Expected artifacts</strong>
                    {core1Preflight.core.expected_artifacts.map(artifact => (
                      <code key={artifact}>{artifact}</code>
                    ))}
                  </div>
                </details>
              </>
            )}
          </section>

          {hasActiveRun && (
            <ExecutionDetails
              preflight={core1Preflight}
              preflightState={core1PreflightState}
              workflow={view.workflow}
              studyLabel={conversationStudies.find(study =>
                study.study_key === selectedStudyKey)?.label ?? selectedStudyKey}
            />
          )}

          <section className="inspector-section">
            <SectionTitle
              title="Agents"
              meta={hasActiveRun ? `${view.agents.length} visible` : 'No active run'}
            />
            <div className="agent-list">
              {(hasActiveRun ? view.agents : []).map((agent, index) => (
                <div className="agent-row" key={agent.id}>
                  <span className={`agent-orb orb-${index}`}><Bot size={15} /></span>
                  <div><strong>{agent.name}</strong><small>{agent.role}</small></div>
                  <span className="complete-mark"><Check size={12} /></span>
                </div>
              ))}
            </div>
          </section>

          <section className="inspector-section">
            <SectionTitle
              title="Core workflow"
              meta={view.workflow
                ? `${view.workflow.status} · target Core ${view.workflow.target_core}`
                : 'Governed path'}
            />
            {view.workflow && (
              <div className="coordinator-card" aria-label="AZ Core coordinator status">
                <div className="coordinator-summary">
                  <span className="readiness-mark"><Layers3 size={15} /></span>
                  <div><strong>Builder · Validator · Data Auditor</strong><small>{view.workflow.mode === 'formal' ? 'Formal release' : 'Evaluation'} · {view.workflow.execution_policy}{view.workflow.current_core ? ` · current ${view.workflow.current_core.toUpperCase()}` : ''}</small></div>
                </div>
                {view.workflow.blocking_reason && <p className="coordinator-reason">{view.workflow.blocking_reason}</p>}
                {client?.advanceWorkflow && selectedRunId && selectedRun?.mode === 'evaluation' && (
                  <div className="coordinator-actions">
                    <button
                      type="button"
                      className="secondary-button"
                      onClick={() => { void advanceCurrentWorkflow() }}
                      disabled={
                        workflowActionState === 'running' ||
                        pendingGateCount > 0 ||
                        view.workflow.status === 'completed' ||
                        view.workflow.status === 'blocked'
                      }
                    >
                      {workflowActionState === 'running'
                        ? 'Coordinator running…'
                        : pendingGateCount > 0
                          ? 'Waiting for Gate decision'
                          : view.workflow.status === 'blocked'
                            ? 'Blocked · resolve finding first'
                            : 'Advance next Core'}
                    </button>
                    {workflowActionState === 'failed' && <span role="alert">Coordinator action failed.</span>}
                  </div>
                )}
                <div className="coordinator-stages">
                  {view.workflow.stages.map(stage => (
                    <div className="coordinator-stage" key={stage.core_id} data-status={stage.status}>
                      <span className="coordinator-dot" />
                      <div><strong>{stage.core_id.toUpperCase()} · {stage.label}</strong><small>{stage.status} · {stage.auditor_status} audit · {stage.validator_status} validator</small></div>
                      {stage.artifact_names.length > 0 && <span className="coordinator-artifacts">{stage.artifact_names.length} outputs</span>}
                    </div>
                  ))}
                </div>
              </div>
            )}
            <div className="core-map">
              <CoreStep
                index="01"
                title="AZ Core 1"
                status={core1Observed
                  ? core1Blocked ? 'Ran · auditor blocked' : 'Evaluation completed'
                  : conversationTask
                    ? 'Running locally'
                    : core1StepStatus(core1PreflightState, core1Preflight)}
                complete={core1Observed}
                muted={!core1Preflight && !conversationTask}
                alertSummary={core1Blocked ? auditBlockSummary : undefined}
              />
              <CoreStep
                index="02"
                title="AZ Core 2"
                status={core2Observed
                  ? core1Blocked
                    ? 'Evaluation after Core 1 block'
                    : 'Evaluation completed'
                  : core2Started
                    ? 'Running locally'
                    : core1Observed && pendingGateCount > 0
                      ? `Not started · ${pendingGateCount} Gate${pendingGateCount === 1 ? '' : 's'} pending`
                      : core1Observed
                        ? 'Not started · waiting for coordinator'
                        : 'Not started'}
                complete={core2Observed}
                muted={!core2Started}
                alertSummary={core2Observed && core1Blocked ? auditBlockSummary : undefined}
              />
            </div>
          </section>

          {hasActiveRun && view.timeline.length > 0 && (
            <section className="inspector-section">
              <details className="inspector-timeline-details">
                <summary>Processing history</summary>
                <ProcessingTimeline timeline={view.timeline} />
              </details>
            </section>
          )}

          {hasActiveRun && <section className="recovery-card">
            <RotateCcw size={16} />
            <div><strong>Recovery point available</strong><small>{view.run.lastDurableEvent}</small></div>
          </section>}
        </aside>
      ) : (
        <button className="floating-inspector" aria-label="Show workflow inspector" onClick={() => setInspectorVisible(true)}><PanelRightOpen size={18} /></button>
      )}

      {evidenceBrowserOpen && (
        <EvidenceBrowser
          activities={view.activities}
          artifactUrl={client?.artifactUrl && selectedRunId
            ? artifactId => client.artifactUrl!(selectedRunId, artifactId)
            : undefined}
          onInspect={artifact => {
            setEvidenceBrowserOpen(false)
            setSelectedArtifact(artifact)
          }}
          onClose={() => setEvidenceBrowserOpen(false)}
        />
      )}

      {selectedArtifact && (
        <ArtifactDialog
          artifact={selectedArtifact}
          artifactUrl={
            client?.artifactUrl && selectedRunId
              ? client.artifactUrl(selectedRunId, selectedArtifact.artifactId)
              : undefined
          }
          loadText={
            client?.loadArtifactText && selectedRunId
              ? () => client.loadArtifactText!(
                  selectedRunId,
                  selectedArtifact.artifactId,
                )
              : undefined
          }
          onClose={() => setSelectedArtifact(null)}
        />
      )}
      {createRunVisible && (
        <CreateRunDialog
          state={createRunState}
          onClose={() => setCreateRunVisible(false)}
          onCreate={input => { void createRun(input) }}
        />
      )}
      {navVisible && <button className="nav-scrim" aria-label="Close navigation overlay" onClick={() => setNavVisible(false)} />}
    </div>
  )
}

function ThemeToggle({
  theme,
  compact = false,
  onToggle,
}: {
  theme: WorkbenchTheme
  compact?: boolean
  onToggle: () => void
}) {
  const isAz = theme === 'az'
  const destination = isAz ? 'Indigo' : 'AZ'
  return (
    <button
      className={`theme-toggle ${compact ? 'is-compact' : ''}`}
      type="button"
      aria-label={`Switch to ${destination} theme`}
      title={`Current theme: ${isAz ? 'AZ-inspired' : 'Indigo'}`}
      onClick={onToggle}
    >
      <Palette size={compact ? 15 : 14} aria-hidden="true" />
      {!compact && <span>{isAz ? 'AZ' : 'Indigo'}</span>}
      <span className="theme-swatches" aria-hidden="true">
        <i />
        <i />
      </span>
    </button>
  )
}

function Brand({ compact = false }: { compact?: boolean }) {
  return <div className={`brand ${compact ? 'compact' : ''}`}><span className="brand-mark"><FlaskConical size={17} /></span><div><strong>ER Agent</strong></div></div>
}

function RailSection({ title, children }: { title: string; children: React.ReactNode }) {
  return <section className="rail-section"><h2>{title}</h2>{children}</section>
}

function RailStatus({ icon, label, meta }: { icon: React.ReactNode; label: string; meta: string }) {
  return (
    <div className="rail-item">
      {icon}
      <span>{label}</span>
      <small>{meta}</small>
    </div>
  )
}

function ActivityCard({
  activity,
  onInspect,
}: {
  activity: ActivityView
  onInspect: (artifact: Extract<ActivityView, { kind: 'artifact' }>) => void
}) {
  if (activity.kind === 'user') {
    return <article className="user-activity"><div className="activity-meta"><span>Input · You</span><time>{activity.timestamp}</time></div><p>{activity.body}</p></article>
  }
  if (activity.kind === 'artifact') {
    const displayName = artifactDisplayName(activity)
    return (
      <article className="artifact-card">
        <div className="artifact-icon"><FileText size={20} /></div>
        <div className="artifact-copy"><div className="activity-meta"><span>Output</span><time>{activity.timestamp}</time></div><h3 title={activity.displayName ?? activity.artifactId}>{displayName}</h3><pre>{activity.body}</pre><div className="artifact-footer"><span>{activity.mediaType}</span><span>{activity.displayName ?? activity.artifactId}</span></div></div>
        <button className="inspect-button" aria-label="Inspect artifact" onClick={() => onInspect(activity)}><Maximize2 size={15} /></button>
      </article>
    )
  }
  const auditSummary = extractAuditBlockSummary(activity.body)
  return (
    <article
      className={`agent-activity ${activity.tone}`}
      data-role={agentRoleKey(activity.agent)}
    >
      <div className="agent-avatar">{activity.agent === 'Provider gateway' ? <CircleAlert size={17} /> : <Bot size={17} />}</div>
      <div><div className="activity-meta"><span>{activity.agent === 'Provider gateway' ? 'System' : `Output · ${activity.agent}`}</span>{auditSummary && <AuditAlertBadge summary={auditSummary} compact />}{<time>{activity.timestamp}</time>}</div><p>{activity.body}</p></div>
    </article>
  )
}

function EvidenceBrowser({
  activities,
  artifactUrl,
  onInspect,
  onClose,
}: {
  activities: ActivityView[]
  artifactUrl?: (artifactId: string) => string
  onInspect: (artifact: Extract<ActivityView, { kind: 'artifact' }>) => void
  onClose: () => void
}) {
  const [viewMode, setViewMode] = useState<'grid' | 'list'>('grid')
  const [category, setCategory] = useState<'all' | 'figures' | 'tables' | 'other'>('all')
  const [query, setQuery] = useState('')
  const artifacts = useMemo(() => activities
    .filter((activity): activity is Extract<ActivityView, { kind: 'artifact' }> =>
      activity.kind === 'artifact'), [activities])
  const [selectedId, setSelectedId] = useState<string | null>(
    artifacts[0]?.id ?? null,
  )
  const normalizedQuery = query.trim().toLowerCase()
  const inCategory = (artifact: Extract<ActivityView, { kind: 'artifact' }>) => {
    if (category === 'figures') return artifact.mediaType.startsWith('image/')
    if (category === 'tables') return artifact.mediaType === 'text/csv'
    if (category === 'other') {
      return !artifact.mediaType.startsWith('image/') &&
        artifact.mediaType !== 'text/csv'
    }
    return true
  }
  const visibleArtifacts = artifacts.filter(artifact =>
    inCategory(artifact) && (!normalizedQuery ||
      `${artifactDisplayName(artifact)} ${artifact.mediaType}`
        .toLowerCase()
        .includes(normalizedQuery)))
  const selected = visibleArtifacts.find(artifact => artifact.id === selectedId) ??
    visibleArtifacts[0] ?? null
  const categoryCounts = {
    all: artifacts.length,
    figures: artifacts.filter(artifact => artifact.mediaType.startsWith('image/')).length,
    tables: artifacts.filter(artifact => artifact.mediaType === 'text/csv').length,
    other: artifacts.filter(artifact =>
      !artifact.mediaType.startsWith('image/') &&
      artifact.mediaType !== 'text/csv').length,
  }
  return (
    <ModalDialog
      label="Inputs and outputs"
      scrimLabel="Close inputs and outputs"
      className="evidence-browser-dialog"
      onClose={onClose}
    >
      <header className="evidence-browser-header">
        <div>
          <span className="eyebrow-label">Run evidence</span>
          <h2>Inputs &amp; outputs</h2>
        </div>
        <span className="evidence-browser-count">{artifacts.length} files</span>
        <button className="icon-button" aria-label="Close inputs and outputs" onClick={onClose}><X size={18} /></button>
      </header>
      <div className="evidence-browser-body" aria-label="Input and output evidence browser">
        <nav className="evidence-browser-sidebar" aria-label="Evidence categories">
          {([
            ['all', 'All files', Layers3],
            ['figures', 'Figures', Focus],
            ['tables', 'Tables', Database],
            ['other', 'Other', FileText],
          ] as const).map(([key, label, Icon]) => (
            <button
              type="button"
              key={key}
              aria-pressed={category === key}
              onClick={() => setCategory(key)}
            >
              <Icon size={14} /><span>{label}</span><small>{categoryCounts[key]}</small>
            </button>
          ))}
        </nav>
        <section className="evidence-browser-files">
          <div className="evidence-shelf-tools">
            <label className="evidence-shelf-search">
              <Search size={13} aria-hidden="true" />
              <input
                type="search"
                aria-label="Filter input and output files"
                placeholder="Find a file"
                value={query}
                onChange={event => setQuery(event.target.value)}
              />
            </label>
            <span className="evidence-filter-count">{visibleArtifacts.length} shown</span>
            <div className="evidence-view-toggle" role="group" aria-label="Evidence view">
              <button type="button" aria-label="Grid view" aria-pressed={viewMode === 'grid'} onClick={() => setViewMode('grid')}>
                <Layers3 size={14} />
              </button>
              <button type="button" aria-label="List view" aria-pressed={viewMode === 'list'} onClick={() => setViewMode('list')}>
                <FileText size={14} />
              </button>
            </div>
          </div>
          <div className="evidence-shelf-grid" data-view={viewMode}>
            {visibleArtifacts.map(artifact => {
              const name = artifactDisplayName(artifact)
              const url = artifactUrl?.(artifact.artifactId)
              return (
                <button
                  type="button"
                  className="evidence-tile"
                  data-selected={selected?.id === artifact.id}
                  key={artifact.id}
                  onClick={() => setSelectedId(artifact.id)}
                  onDoubleClick={() => onInspect(artifact)}
                  aria-label={`Select artifact ${name}`}
                  aria-pressed={selected?.id === artifact.id}
                  title={`${name} · ${artifact.mediaType}`}
                >
                  {url && artifact.mediaType === 'image/png'
                    ? <img src={url} alt={name} loading="lazy" />
                    : <span className="evidence-tile-icon"><FileText size={16} /></span>}
                  <span className="evidence-tile-copy"><strong>{name}</strong><small>{artifact.mediaType}</small></span>
                </button>
              )
            })}
            {visibleArtifacts.length === 0 && (
              <p className="evidence-shelf-empty" role="status">No files match this filter.</p>
            )}
          </div>
        </section>
        <aside className="evidence-browser-inspector" aria-label="Selected file details">
          {selected ? (
            <>
              {artifactUrl?.(selected.artifactId) && selected.mediaType === 'image/png' ? (
                <img src={artifactUrl(selected.artifactId)} alt={artifactDisplayName(selected)} />
              ) : (
                <span className="evidence-selection-icon"><FileText size={24} /></span>
              )}
              <h3>{artifactDisplayName(selected)}</h3>
              <dl>
                <div><dt>Type</dt><dd>{selected.mediaType}</dd></div>
                <div><dt>Validation</dt><dd>{selected.validationStatus?.replaceAll('_', ' ') ?? 'Not reported'}</dd></div>
                <div><dt>Producer</dt><dd>{selected.producerTaskId ?? 'Durable task'}</dd></div>
              </dl>
              <button type="button" className="open-evidence-button" onClick={() => onInspect(selected)}>
                <Maximize2 size={14} /> Open preview
              </button>
            </>
          ) : (
            <p>Select a file to inspect its provenance.</p>
          )}
        </aside>
      </div>
    </ModalDialog>
  )
}

function branchWindowStorageKey(parentRunId: string): string {
  return `${BRANCH_WINDOW_STORAGE_PREFIX}${parentRunId}`
}

function rememberBranchWindow(branch: Pick<BrowserBranch, 'parent_run_id' | 'branch_id'>): void {
  try {
    window.sessionStorage.setItem(
      branchWindowStorageKey(branch.parent_run_id),
      branch.branch_id,
    )
  } catch {
    // A blocked session store must not prevent branch creation or interaction.
  }
}

function forgetBranchWindow(parentRunId: string): void {
  try {
    window.sessionStorage.removeItem(branchWindowStorageKey(parentRunId))
  } catch {
    // Closing the visible window remains authoritative for this render.
  }
}

function restoreBranchWindow(
  project: BrowserProject,
  parentRunId: string | null,
): BrowserBranch | null {
  if (!parentRunId) return null
  let branchId: string | null = null
  try {
    branchId = window.sessionStorage.getItem(
      branchWindowStorageKey(parentRunId),
    )
  } catch {
    return null
  }
  if (!branchId) return null
  const branch = project.runs.find(run =>
    run.parent_run_id === parentRunId && run.branch_id === branchId)
  if (!branch?.branch_id || !branch.parent_run_id) {
    forgetBranchWindow(parentRunId)
    return null
  }
  return {
    schema_version: 1,
    branch_id: branch.branch_id,
    parent_run_id: branch.parent_run_id,
    run_id: branch.run_id,
    branch_status: branch.branch_status ?? 'exploratory',
    project,
  }
}

function artifactDisplayName(
  artifact: Extract<ActivityView, { kind: 'artifact' }>,
): string {
  return artifact.displayName ?? artifact.artifactId
}

function GateComposerBanner({
  gate,
  selectedOptionId,
  onSelect,
  rationale,
  onRationaleChange,
  onSubmit,
  error,
  submitting,
}: {
  gate: BrowserGate
  selectedOptionId: string | null
  onSelect: (optionId: string) => void
  rationale: string
  onRationaleChange: (value: string) => void
  onSubmit: (option: GateOption) => void
  error: string | null
  submitting: boolean
}) {
  const options = gateOptions(gate)
  const selectedOption = options.find(option =>
    option.option_id === selectedOptionId)
  const customChoice = selectedOption?.option_id.startsWith('custom_') ?? false
  return (
    <section
      className="composer-gate"
      aria-label="Active AZ Gate"
      aria-busy={submitting}
      data-testid="composer-gate"
    >
      <div className="composer-gate-heading">
        <div><span className="eyebrow-label">Decision required</span><strong>{gate.gate_code}</strong></div>
        <span className="composer-gate-badge">{gate.blocking ? 'Blocking' : 'Review'}</span>
      </div>
      <p>{gate.prompt}</p>
      {gate.recommendation && <small className="composer-gate-recommendation"><strong>Recommendation:</strong> {gate.recommendation}</small>}
      <div className="gate-options" role="tablist" aria-label={`${gate.gate_code} choices`}>
        {options.map(option => (
          <button
            type="button"
            role="tab"
            aria-selected={selectedOptionId === option.option_id}
            className={`gate-option ${selectedOptionId === option.option_id ? 'selected' : ''}`}
            key={option.option_id}
            disabled={submitting}
            onClick={() => onSelect(option.option_id)}
          >
            <strong>{option.label}</strong>
            <small>{option.description}</small>
          </button>
        ))}
      </div>
      {customChoice && (
        <label className="gate-custom-rationale">
          <span>Custom rule rationale</span>
          <textarea
            aria-label="Custom Gate decision rationale"
            value={rationale}
            maxLength={2_048}
            rows={2}
            disabled={submitting}
            placeholder="Describe the population, analyte, endpoint, or normalization rule to record in AZ."
            onChange={event => onRationaleChange(event.target.value)}
          />
        </label>
      )}
      <div className="composer-gate-footer">
        <small>{gate.why_it_matters ?? 'The decision is recorded durably and controls the permitted downstream use.'}</small>
        <button
          type="button"
          className="approve-button"
          disabled={!selectedOptionId || submitting || (customChoice && !rationale.trim())}
          onClick={() => {
            const option = options.find(item => item.option_id === selectedOptionId)
            if (option) onSubmit(option)
          }}
        >{submitting ? 'Submitting…' : 'Submit decision'}</button>
      </div>
      {error && <p className="gate-error" role="alert">{error}</p>}
    </section>
  )
}

function ProcessingTimeline({ timeline }: { timeline: TimelineView[] }) {
  const visible = selectTimelineEntries(timeline)
  return (
    <section className="processing-timeline" aria-label="Processing trace">
      <div className="timeline-heading">
        <div><span className="eyebrow-label">Current progress</span><strong>Processing stages</strong></div>
        <small>Completed and current stages</small>
      </div>
      <ol>
        {visible.map(step => (
          <li key={step.id} data-status={step.status} data-phase={step.phase}>
            <span className="timeline-dot" aria-hidden="true" />
            <div><strong>{step.label}</strong>{step.detail && <small>{step.detail}</small>}</div>
          </li>
        ))}
      </ol>
    </section>
  )
}

type WorkflowProgressView = {
  state: 'active' | 'waiting' | 'complete' | 'stopped'
  label: string
  detail: string
  stage: string
  timestamp?: string
}

function WorkflowProgressCard({ progress }: { progress: WorkflowProgressView }) {
  const active = progress.state === 'active'
  const icon = progress.state === 'stopped'
    ? <CircleAlert size={15} />
    : progress.state === 'complete'
      ? <Check size={15} />
      : active
        ? <span className="progress-spinner" />
        : <ShieldCheck size={15} />
  return (
    <section
      className="workflow-progress-card"
      data-state={progress.state}
      role="status"
      aria-live="polite"
      aria-label="Current workflow progress"
    >
      <span className="workflow-progress-mark" aria-hidden="true">{icon}</span>
      <div className="workflow-progress-copy">
        <span className="eyebrow-label">Now</span>
        <strong>{progress.label}</strong>
        <small>{progress.detail}</small>
        {progress.timestamp && <time>Latest durable update · {progress.timestamp}</time>}
      </div>
      <span className="workflow-progress-stage">{progress.stage}</span>
      {active && <div className="workflow-progress-track" aria-hidden="true"><span /></div>}
    </section>
  )
}

function describeWorkflowProgress(
  workflow: BrowserWorkflow,
  timeline: TimelineView[],
  gates: BrowserGate[],
): WorkflowProgressView {
  const scopedGates = gates.filter(gate =>
    !gate.workflow_id || gate.workflow_id === workflow.workflow_id)
  const pending = scopedGates.filter(gate => gate.status === 'pending')
  const resolved = scopedGates.length - pending.length
  const latest = [...timeline].reverse().find(item =>
    /Core \d (Builder|Validator|Data Auditor)|Gate (waiting|recorded)|Workflow (paused|resumed)/.test(item.label))
    ?? timeline.at(-1)
  const currentStage = workflow.stages.find(stage =>
    stage.core_id === workflow.current_core)
    ?? [...workflow.stages].reverse().find(stage => stage.attempt > 0)
  const core = currentStage?.core_id.replace('core', 'Core ')

  if (pending.length > 0) {
    return {
      state: 'waiting',
      label: `Waiting for Gate decision · ${resolved}/${scopedGates.length} recorded`,
      detail: `${pending[0]!.gate_code} is ready above the message box. Downstream execution is paused until every blocking choice is recorded.`,
      stage: 'Gate review',
      ...(latest?.timestamp ? { timestamp: latest.timestamp } : {}),
    }
  }
  if (workflow.status === 'blocked' || workflow.status === 'failed' ||
    workflow.status === 'cancelled') {
    return {
      state: 'stopped',
      label: workflow.status === 'blocked' ? 'Workflow is blocked' : `Workflow ${workflow.status}`,
      detail: workflow.blocking_reason ?? currentStage?.reason ?? 'Execution stopped at the recorded durable boundary.',
      stage: core ?? 'Coordinator',
      ...(latest?.timestamp ? { timestamp: latest.timestamp } : {}),
    }
  }
  if (workflow.status === 'completed') {
    return {
      state: 'complete',
      label: `Core 1-to-${workflow.target_core} workflow completed`,
      detail: 'Builder, Validator, Data Auditor, and required Gate records reached the durable terminal state.',
      stage: 'Complete',
      ...(latest?.timestamp ? { timestamp: latest.timestamp } : {}),
    }
  }
  if (workflow.status === 'paused') {
    return {
      state: 'waiting',
      label: 'Workflow is paused',
      detail: workflow.blocking_reason ?? 'The coordinator is waiting at a durable review boundary.',
      stage: core ?? 'Coordinator',
      ...(latest?.timestamp ? { timestamp: latest.timestamp } : {}),
    }
  }
  const latestLabel = latest?.label &&
    /Core \d (Builder|Validator|Data Auditor)/.test(latest.label)
    ? latest.label
    : `${core ?? 'Current Core'} Builder is running`
  return {
    state: 'active',
    label: latestLabel,
    detail: latest?.detail ?? 'The pinned local AZ/R workflow is executing under the coordinator.',
    stage: core ?? 'Coordinator',
    ...(latest?.timestamp ? { timestamp: latest.timestamp } : {}),
  }
}

function LiveProgressCard({ progress }: { progress: LiveConversationView }) {
  const failed = progress.status === 'failed'
  const stage = liveProgressStage(progress.status)
  return (
    <section className={`live-progress-card ${failed ? 'is-failed' : ''}`} role="status" aria-live="polite">
      <div className="live-progress-heading">
        <span className={failed ? 'live-progress-mark failed' : 'live-progress-mark'} aria-hidden="true">
          {failed ? <CircleAlert size={15} /> : <span className="progress-spinner" />}
        </span>
        <div>
          <strong>{progress.label}</strong>
          <small>{progress.detail ?? 'The next update will appear here.'}</small>
        </div>
        <span className="live-progress-stage" data-status={progress.status}>{stage}</span>
      </div>
      {!failed && (
        <div className="live-progress-track" data-progress="indeterminate" aria-hidden="true">
          <span />
        </div>
      )}
    </section>
  )
}

function LiveAssistantReply({ progress }: { progress: LiveConversationView }) {
  return (
    <article className={`live-assistant-reply ${progress.status === 'completed' ? 'is-complete' : ''}`} aria-live="polite">
      <div className="agent-avatar"><Bot size={17} /></div>
      <div>
        <div className="activity-meta"><span>AI assistant</span>{progress.status !== 'completed' && <span className="live-cursor" aria-label="Generating" />}</div>
        {progress.text ? <p>{progress.text}</p> : <p className="live-reply-placeholder">{progress.label}</p>}
      </div>
    </article>
  )
}

export function applyConversationStreamEvent(
  event: BrowserConversationStreamEvent,
  setLiveConversation: Dispatch<SetStateAction<LiveConversationView | null>>,
): void {
  if (event.event_type === 'conversation.status') {
    setLiveConversation(current => ({
      streamId: event.stream_id,
      status: event.data.status,
      label: event.data.label,
      ...(event.data.detail ? { detail: event.data.detail } : {}),
      text: current?.streamId === event.stream_id ? current.text : '',
    }))
    return
  }
  if (event.event_type === 'conversation.delta') {
    setLiveConversation(current => ({
      streamId: event.stream_id,
      status: current?.streamId === event.stream_id ? current.status : 'writing',
      label: current?.streamId === event.stream_id ? current.label : 'AI is writing the answer',
      ...(current?.detail ? { detail: current.detail } : {}),
      text: current?.streamId === event.stream_id
        ? `${current.text}${event.data.delta}`
        : event.data.delta,
    }))
    return
  }
  if (event.event_type === 'conversation.completed') {
    setLiveConversation(current => ({
      streamId: event.stream_id,
      status: 'completed',
      label: 'Answer ready',
      detail: 'The complete answer is now recorded in the run.',
      text: event.data.text || current?.text || '',
    }))
    return
  }
  setLiveConversation(current => ({
    streamId: event.stream_id,
    status: 'failed',
    label: 'Task stopped',
    detail: event.data.message,
    text: current?.streamId === event.stream_id ? current.text : '',
  }))
}

function liveProgressStage(
  status: LiveConversationView['status'],
): string {
  if (status === 'queued') return 'Queued'
  if (status === 'thinking') return 'Analyzing'
  if (status === 'running_tool') return 'Running tool'
  if (status === 'writing') return 'Writing'
  return status === 'completed' ? 'Complete' : 'Stopped'
}

function selectTimelineEntries(timeline: TimelineView[]): TimelineView[] {
  if (timeline.length <= 8) return timeline
  const selected = new Set<TimelineView>()
  const requiredLabels = [
    'Model request authorized',
    'Governed tool selected',
    'Running pinned AZ/R tool',
    'AZ/R execution completed',
    'AI answer generated',
    'Review decision required',
  ]
  for (const label of requiredLabels) {
    const candidate = [...timeline].reverse().find(item => item.label === label)
    if (candidate) selected.add(candidate)
  }
  for (const phase of ['input', 'planning', 'model', 'tool', 'output', 'gate'] as const) {
    const candidate = [...timeline].reverse().find(item =>
      item.phase === phase && !/context/i.test(item.label))
    if (candidate) selected.add(candidate)
  }
  for (const item of timeline.slice(-4)) selected.add(item)
  return timeline.filter(item => selected.has(item))
}

type GateOption = {
  option_id: string
  label: string
  description: string
  decision: 'approved' | 'rejected' | 'superseded'
}

function gateOptions(gate: BrowserGate | null): GateOption[] {
  if (gate?.options?.length) return gate.options
  if (gate?.gate_code === 'CORE1_DATA_QUALITY_BLOCK') {
    return [
      {
        option_id: 'continue_evaluation',
        label: 'Continue as evaluation-only',
        description: 'Keep scaffold evidence visible without treating it as a formal release.',
        decision: 'approved',
      },
      {
        option_id: 'stop_and_fix',
        label: 'Stop and fix audit finding',
        description: 'Keep downstream work blocked until the Data Auditor finding is resolved.',
        decision: 'rejected',
      },
    ]
  }
  return [
    {
      option_id: 'accept_result',
      label: 'Approve result',
      description: 'Record that the bounded evidence was reviewed and accepted for this run.',
      decision: 'approved',
    },
    {
      option_id: 'reject_result',
      label: 'Reject result',
      description: 'Record that the bounded evidence should not be accepted.',
      decision: 'rejected',
    },
  ]
}

function SectionTitle({ title, meta }: { title: string; meta: string }) {
  return <div className="section-title"><h3>{title}</h3><span>{meta}</span></div>
}

function RunCommandShelf({
  resultCount,
  artifactCount,
  gateCount,
  pendingGateCount,
  contextCount,
  branchState,
  branchOpen,
  branchAvailable,
  onResults,
  onEvidence,
  onGates,
  onContext,
  onBranch,
}: {
  resultCount: number
  artifactCount: number
  gateCount: number
  pendingGateCount: number
  contextCount: number
  branchState: 'idle' | 'creating' | 'failed'
  branchOpen: boolean
  branchAvailable: boolean
  onResults: () => void
  onEvidence: () => void
  onGates: () => void
  onContext: () => void
  onBranch: () => void
}) {
  return (
    <nav className="run-command-shelf" aria-label="Persistent run actions">
      <span className="run-command-shelf-label">Run</span>
      <button type="button" className="run-command-button" disabled={resultCount === 0} onClick={onResults}>
        <Focus size={14} /><span data-short-label="Latest">Latest result</span><small>{resultCount}</small>
      </button>
      <button type="button" className="run-command-button" disabled={artifactCount === 0} onClick={onEvidence}>
        <FileText size={14} /><span data-short-label="I/O">Inputs &amp; outputs</span><small>{artifactCount}</small>
      </button>
      <button type="button" className="run-command-button" data-attention={pendingGateCount > 0} disabled={gateCount === 0} onClick={onGates}>
        <ShieldCheck size={14} /><span data-short-label="Gates">Gates</span><small>{pendingGateCount > 0 ? `${pendingGateCount} due` : gateCount}</small>
      </button>
      <button type="button" className="run-command-button" disabled={contextCount === 0} onClick={onContext}>
        <Database size={14} /><span data-short-label="Context">Context</span><small>{contextCount}</small>
      </button>
      <button
        type="button"
        className="run-command-button is-branch"
        disabled={!branchAvailable || branchState === 'creating'}
        aria-label={branchOpen ? 'Open active Branch window' : 'Open exp · branch window'}
        onClick={onBranch}
      >
        <GitBranch size={14} />
        <span data-short-label={branchState === 'creating' ? 'Opening' : 'Branch'}>{branchState === 'creating' ? 'Opening branch…' : branchOpen ? 'Branch active' : 'exp · branch'}</span>
      </button>
    </nav>
  )
}

function GateHistory({ gates }: { gates: BrowserGate[] }) {
  return (
    <details
      className="inspector-section gate-history inspector-disclosure"
      aria-label="Gate history"
      data-testid="gate-history"
    >
      <summary className="inspector-disclosure-summary">
        <span><ShieldCheck size={15} /><strong>Gate history</strong></span>
        <small>{gates.length} registered</small>
        <ChevronRight className="disclosure-chevron" size={15} aria-hidden="true" />
      </summary>
      <div className="inspector-disclosure-body">
        {gates.length > 0 ? (
          <div className="gate-history-list">
            {gates.map(gate => {
              const selected = gate.options?.find(option =>
                option.option_id === gate.selected_option_id)
              return (
                <div className="gate-history-row" key={gate.gate_id} data-status={gate.status}>
                  <span className="gate-history-mark"><ShieldCheck size={13} /></span>
                  <div>
                    <strong>{gate.gate_code}</strong>
                    {gate.status === 'resolved' ? (
                      <>
                        <span className="gate-history-choice">
                          {selected?.label ?? (gate.selected_option_id
                            ? gate.selected_option_id
                            : 'Legacy decision · selected option not recorded')}
                        </span>
                        <small>{gate.decision ?? 'resolved'} · {gate.decided_by ?? 'reviewer'}</small>
                        {gate.rationale && <p>{gate.rationale}</p>}
                      </>
                    ) : <small>Pending review · no option selected</small>}
                  </div>
                </div>
              )
            })}
          </div>
        ) : (
          <p className="gate-history-empty">No Gate decisions recorded.</p>
        )}
      </div>
    </details>
  )
}

function ExecutionDetails({
  preflight,
  preflightState,
  workflow,
  studyLabel,
}: {
  preflight: BrowserCore1Preflight | null
  preflightState: 'idle' | 'loading' | 'ready' | 'unavailable'
  workflow?: BrowserWorkflow
  studyLabel: string
}) {
  const currentStage = workflow?.stages.find(stage =>
    stage.core_id === workflow.current_core)
  const currentStageLabel = currentStage
    ? `${currentStage.core_id.toUpperCase()} · ${currentStage.label} · ${currentStage.status}`
    : workflow?.status === 'completed'
      ? `Workflow completed · target Core ${workflow.target_core}`
      : workflow?.status
        ? `Workflow ${workflow.status}`
        : 'Not started'
  return (
    <details
      className="inspector-section execution-details inspector-disclosure"
      aria-label="Execution details"
    >
      <summary className="inspector-disclosure-summary">
        <span><FileText size={15} /><strong>Execution details</strong></span>
        <small>{preflight ? 'Pinned AZ/R' : 'Verification unavailable'}</small>
        <ChevronRight className="disclosure-chevron" size={15} aria-hidden="true" />
      </summary>
      <div className="inspector-disclosure-body execution-detail-body">
        <p className="execution-boundary">
          The model selects the governed tool; it does not generate the R analysis code for this run.
        </p>
        {!preflight && (
          <p className="execution-verification-warning" role="status">
            {preflightState === 'loading'
              ? 'The AZ/R source verification is still loading.'
              : 'The configured AZ/R source did not produce a verified Core 1 preflight. Treat its revision and entrypoint as unverified.'}
          </p>
        )}
        <dl>
          <div><dt>Coordinator tool</dt><dd><code>az_core1_workflow_start@1</code></dd></div>
          <div><dt>Model tool input</dt><dd><code>{'{"stage":"core1"}'}</code></dd></div>
          <div><dt>Model data access</dt><dd>Run metadata and governed tool results only</dd></div>
          <div><dt>AZ skill route</dt><dd><code>er-understanding-data → er-individual-pk-pd-review</code></dd></div>
          <div><dt>AZ/R entrypoint</dt><dd>{preflight
            ? <code>{preflight.core.entrypoint}</code>
            : 'Not verified'}</dd></div>
          <div><dt>Bounded command</dt><dd><code>Rscript run_er_pipeline_scaffold.R --study-root=[prepared study] --run-root=[run workspace] --stop-after-core=1|2</code></dd></div>
          <div><dt>Analysis source</dt><dd>{preflight
            ? 'Repository-owned and pinned'
            : 'Configured source · verification unavailable'}</dd></div>
          <div><dt>Domain pack</dt><dd>{preflight?.domain_pack.name ?? 'Not verified'}</dd></div>
          <div><dt>Pack revision</dt><dd>{preflight
            ? <code>{preflight.domain_pack.revision}</code>
            : 'Not verified'}</dd></div>
          <div><dt>R runtime</dt><dd>{preflight?.r_runtime.status === 'ready'
            ? `R ${preflight.r_runtime.version}`
            : preflight ? 'Unavailable in the verified preflight' : 'Not verified'}</dd></div>
          <div><dt>Prepared study</dt><dd>{studyLabel || 'Not selected'}</dd></div>
          <div><dt>Mode</dt><dd>{workflow?.mode ?? 'Not started'}</dd></div>
          <div><dt>Current stage</dt><dd>{currentStageLabel}</dd></div>
        </dl>
      </div>
    </details>
  )
}

function ContextMemoryCard({ context }: { context: ContextView }) {
  return (
    <details
      className="context-memory-card inspector-disclosure"
      aria-label="Durable context memory"
      role="region"
    >
      <summary className="inspector-disclosure-summary">
        <span><Database size={15} /><strong>Context memory</strong></span>
        <small>v{context.version} · {context.entries.length} entries</small>
        <ChevronRight className="disclosure-chevron" size={15} aria-hidden="true" />
      </summary>
      <div className="inspector-disclosure-body">
        <p className="context-memory-note">
          Retrieved context is scoped to this run and role. Validator findings and
          Gate decisions remain authoritative over model summaries.
        </p>
        {context.summary && (
          <div className="context-summary">
            <span className="eyebrow-label">Checkpoint</span>
            <p>{context.summary.content}</p>
          </div>
        )}
        <div className="context-entry-list">
          {context.entries.slice(-8).map(entry => (
            <div className="context-entry" key={entry.id}>
              <div className="context-entry-meta">
                <strong>{entry.title}</strong>
                <span>{entry.source}</span>
              </div>
              <p>{entry.content}</p>
            </div>
          ))}
        </div>
      </div>
    </details>
  )
}

function CoreStep({ index, title, status, complete = false, muted = false, alertSummary }: { index: string; title: string; status: string; complete?: boolean; muted?: boolean; alertSummary?: string }) {
  return <div className={`core-step ${complete ? 'complete' : ''} ${muted ? 'muted' : ''}`}><span>{complete ? <Check size={13} /> : index}</span><div><div className="core-step-heading"><strong>{title}</strong>{alertSummary && <AuditAlertBadge summary={alertSummary} compact />}</div><small>{status}</small></div></div>
}

function AuditNotice({ summary }: { summary: string }) {
  return (
    <details className="audit-alert-card" role="alert" aria-label="Data Auditor block">
      <summary>
        <span className="audit-alert-icon"><CircleAlert size={17} /></span>
        <span className="audit-alert-summary-copy">
          <span className="audit-alert-heading"><strong>Formal release paused</strong><AuditAlertBadge summary={summary} /></span>
          <small>A Critical Data Auditor finding blocks formal downstream release.</small>
        </span>
        <ChevronRight className="disclosure-chevron" size={15} aria-hidden="true" />
      </summary>
      <div className="audit-alert-detail">
        <p>{summary}</p>
        <small>Core 2 outputs remain evaluation-only until this finding is resolved and the run is repeated.</small>
      </div>
    </details>
  )
}

function AuditAlertBadge({ summary, compact = false }: { summary: string; compact?: boolean }) {
  return (
    <span
      className={`audit-alert-badge ${compact ? 'compact' : ''}`}
      tabIndex={0}
      role="img"
      aria-label={`Data Auditor alert: ${summary}`}
      title={summary}
    >
      <CircleAlert size={compact ? 12 : 14} aria-hidden="true" />
      <span className="audit-alert-tooltip" role="tooltip">
        <strong>Why this is blocked</strong>
        <span>{summary}</span>
      </span>
    </span>
  )
}

function CreateRunDialog({
  state,
  onClose,
  onCreate,
}: {
  state: 'idle' | 'creating' | 'failed'
  onClose: () => void
  onCreate: (input: CreateBrowserRunRequest) => void
}) {
  const [objective, setObjective] = useState('')
  const [mode, setMode] = useState<'formal' | 'evaluation'>('evaluation')
  return (
    <ModalDialog
      label="Create analysis run"
      scrimLabel="Close run creation overlay"
      className="create-run-dialog"
      onClose={onClose}
    >
      <header>
        <div>
          <span className="eyebrow-label">Native project</span>
          <h2>Start an analysis</h2>
        </div>
        <button className="icon-button" aria-label="Close run creation" onClick={onClose}>
          <X size={18} />
        </button>
      </header>
      <form onSubmit={event => {
        event.preventDefault()
        const normalizedObjective = objective.trim()
        if (!normalizedObjective || state === 'creating') return
        onCreate({ objective: normalizedObjective, mode })
      }}>
        <label>
          <span>Analysis objective</span>
          <textarea
            aria-label="Analysis objective"
            value={objective}
            maxLength={8_192}
            onChange={event => setObjective(event.target.value)}
            placeholder="Describe the analysis objective."
            data-autofocus
          />
        </label>
        <fieldset>
          <legend>Run mode</legend>
          <label className={mode === 'formal' ? 'selected' : ''}>
            <input
              type="radio"
              name="run-mode"
              value="formal"
              checked={mode === 'formal'}
              onChange={() => setMode('formal')}
            />
            <span><strong>Formal</strong><small>Release path</small></span>
          </label>
          <label className={mode === 'evaluation' ? 'selected' : ''}>
            <input
              type="radio"
              name="run-mode"
              value="evaluation"
              checked={mode === 'evaluation'}
              onChange={() => setMode('evaluation')}
            />
            <span><strong>Evaluation</strong><small>Scaffold run</small></span>
          </label>
        </fieldset>
        <div className="create-run-note">
          <ShieldCheck size={15} />
          <p>Evaluation runs Core 1–2. Formal release requires validator and Gate approval.</p>
        </div>
        {state === 'failed' && (
          <p className="form-error" role="alert">The durable run could not be created.</p>
        )}
        <footer>
          <button type="button" className="secondary-button" onClick={onClose}>Cancel</button>
          <button
            type="submit"
            className="approve-button"
            disabled={!objective.trim() || state === 'creating'}
          >
            {state === 'creating' ? 'Creating...' : 'Create run'}
          </button>
        </footer>
      </form>
    </ModalDialog>
  )
}

function SandboxFigure() {
  // Each rendered instance needs its own gradient identifiers because the
  // magnifier renders the figure twice in the same document.
  const gradientId = useId().replace(/[^A-Za-z0-9_-]/g, '')
  const cloudA = `sandbox-${gradientId}-cloud-a`
  const cloudB = `sandbox-${gradientId}-cloud-b`
  return (
    <svg viewBox="0 0 720 430" aria-label="Abstract synthetic figure interaction preview">
      <defs><radialGradient id={cloudA}><stop offset="0" stopColor="#6f78e8" stopOpacity=".82"/><stop offset="1" stopColor="#6f78e8" stopOpacity="0"/></radialGradient><radialGradient id={cloudB}><stop offset="0" stopColor="#79c9c2" stopOpacity=".75"/><stop offset="1" stopColor="#79c9c2" stopOpacity="0"/></radialGradient></defs>
      <rect width="720" height="430" rx="22" fill="#f9faff" />
      <g fill="none" stroke="#dfe3ee" strokeWidth="1"><path d="M90 60V355H660"/><path d="M90 280H660M90 205H660M90 130H660" strokeDasharray="4 8"/></g>
      <ellipse cx="265" cy="235" rx="180" ry="145" fill={`url(#${cloudA})`}/><ellipse cx="465" cy="185" rx="160" ry="130" fill={`url(#${cloudB})`}/>
      <g fill="none" strokeLinecap="round"><path d="M135 278C175 162 292 121 390 221s173 53 228-63" stroke="#626bd5" strokeWidth="4"/><path d="M130 295C212 342 269 171 378 206s144-67 228-20" stroke="#77bfb9" strokeWidth="3"/><path d="M157 247C221 191 304 289 367 170s159 20 230-49" stroke="#d895bd" strokeWidth="2.5"/></g>
      <g fill="#ffffff" stroke="#7079de" strokeWidth="2"><circle cx="211" cy="213" r="6"/><circle cx="322" cy="244" r="6"/><circle cx="424" cy="189" r="6"/><circle cx="532" cy="168" r="6"/></g>
    </svg>
  )
}

function ArtifactDialog({
  artifact,
  artifactUrl,
  loadText,
  onClose,
}: {
  artifact: Extract<ActivityView, { kind: 'artifact' }>
  artifactUrl?: string
  loadText?: () => Promise<string>
  onClose: () => void
}) {
  const [table, setTable] = useState<CsvTable | null>(null)
  const [textPreview, setTextPreview] = useState<string | null>(null)
  const [previewState, setPreviewState] = useState<
    'fixture' | 'loading' | 'ready' | 'unavailable'
  >(artifactUrl ? 'loading' : 'fixture')
  const isText = artifact.mediaType.startsWith('text/') ||
    artifact.mediaType === 'application/json'

  useEffect(() => {
    if (!artifactUrl || !loadText || !isText) {
      if (artifactUrl) setPreviewState('ready')
      return
    }
    let active = true
    setPreviewState('loading')
    loadText().then(content => {
      if (!active) return
      if (artifact.mediaType === 'text/csv') setTable(toCsvTable(content))
      else setTextPreview(content.slice(0, 100_000))
      setPreviewState('ready')
    }).catch(() => {
      if (active) setPreviewState('unavailable')
    })
    return () => { active = false }
  }, [artifact.mediaType, artifactUrl, isText, loadText])

  const runtimeFigure = artifactUrl && artifact.mediaType === 'image/png'
  return (
    <ModalDialog
      label="Artifact inspection"
      scrimLabel="Close inspection overlay"
      className="artifact-dialog"
      onClose={onClose}
    >
      <header><div><span className="eyebrow-label">{artifactUrl ? 'Durable local evidence' : 'Interaction sandbox'}</span><h2>Artifact inspection</h2></div><button className="icon-button" aria-label="Close inspection" onClick={onClose}><X size={18} /></button></header>
      <div className="dialog-body">
        <div className="preview-stage">
          <div className={`preview-label ${artifactUrl ? 'runtime' : ''}`}>
            <Focus size={14} />
            {artifactUrl ? 'Runtime artifact · local only' : 'UI preview — not analysis evidence'}
          </div>
          {runtimeFigure ? (
            <Magnifier
              label="Runtime figure magnifier"
              contentWidth={1600}
              contentHeight={1000}
            >
              <img src={artifactUrl} alt={`Runtime artifact ${artifact.artifactId}`} />
            </Magnifier>
          ) : table ? (
            <div className="runtime-table" aria-label="Runtime CSV table">
              <div className="runtime-table-scroll">
                <table>
                  <thead><tr>{table.columns.map((column, index) => (
                    <th key={`${column}-${index}`}>{column}</th>
                  ))}</tr></thead>
                  <tbody>{table.rows.slice(0, 250).map((row, rowIndex) => (
                    <tr key={rowIndex}>{table.columns.map((_, cellIndex) => (
                      <td key={cellIndex}>{row[cellIndex] ?? ''}</td>
                    ))}</tr>
                  ))}</tbody>
                </table>
              </div>
              <small>{table.rows.length} rows · showing up to 250</small>
            </div>
          ) : textPreview !== null ? (
            <pre className="runtime-text-preview">{textPreview}</pre>
          ) : artifactUrl && artifact.mediaType === 'application/pdf' ? (
            <object
              className="runtime-pdf-preview"
              data={artifactUrl}
              type="application/pdf"
              aria-label={`Runtime PDF artifact ${artifact.artifactId}`}
            />
          ) : previewState === 'loading' ? (
            <div className="runtime-preview-state" role="status">Loading local artifact...</div>
          ) : previewState === 'unavailable' ? (
            <div className="runtime-preview-state" role="alert">Artifact preview unavailable.</div>
          ) : (
            <Magnifier
              label="Synthetic figure magnifier"
              contentWidth={720}
              contentHeight={430}
            >
              <SandboxFigure />
            </Magnifier>
          )}
        </div>
        <aside className="artifact-details">
          <div><span>Durable artifact</span><strong>{artifact.artifactId}</strong></div>
          <div><span>Actual media type</span><strong>{artifact.mediaType}</strong></div>
          <div><span>Safe summary</span><code>{artifact.body}</code></div>
          <div><span>Validation</span><strong>{artifact.validationStatus
            ? artifact.validationStatus.replaceAll('_', ' ')
            : 'Not reported'}</strong></div>
          <div><span>Provenance</span><strong>{artifactUrl
            ? `AZ workflow Builder · ${artifact.producerTaskId ?? 'durable task'}`
            : 'Preview fixture · not runtime evidence'}</strong></div>
          <div className="honesty-note"><CircleAlert size={15} /><p>{artifactUrl
            ? 'This is the registered local runtime artifact. Analytical acceptance remains with deterministic validators and review gates.'
            : 'The visual at left demonstrates the future figure-review interaction only. It is not a runtime artifact or analytical result.'}</p></div>
        </aside>
      </div>
    </ModalDialog>
  )
}

function activityMatches(activity: ActivityView, query: string): boolean {
  const haystack = activity.kind === 'artifact'
    ? `${activity.artifactId} ${activity.body} ${activity.mediaType}`
    : activity.kind === 'agent'
      ? `${activity.agent} ${activity.body}`
      : `you ${activity.body}`
  return haystack.toLowerCase().includes(query)
}

function agentRoleKey(agent: string): string {
  if (agent === 'Coordinator') return 'coordinator'
  if (agent === 'Worker') return 'worker'
  if (agent === 'Data Auditor') return 'auditor'
  if (agent === 'Reviewer') return 'reviewer'
  if (agent === 'Provider gateway') return 'provider'
  return 'agent'
}

function extractAuditBlockSummary(body: string): string | undefined {
  const marker = 'Audit detail:'
  const start = body.indexOf(marker)
  if (start < 0) return undefined
  const detailStart = start + marker.length
  const end = body.indexOf(' local artifacts were registered.', detailStart)
  return body.slice(detailStart, end >= 0 ? end : undefined).trim() || undefined
}

function statusState(
  state: 'fixture' | 'loading' | 'durable' | 'fallback',
  streamState: 'idle' | 'connected' | 'reconnecting',
): string {
  if (state === 'loading') return 'loading'
  if (state === 'durable' && streamState === 'reconnecting') return 'reconnecting'
  if (state === 'durable') return 'durable'
  if (state === 'fallback') return 'fallback'
  return 'fixture'
}

function sourceLabel(
  state: 'fixture' | 'loading' | 'durable' | 'fallback',
  streamState: 'idle' | 'connected' | 'reconnecting',
  hasActiveRun: boolean,
): string {
  if (state === 'loading') return 'Loading durable run'
  if (state === 'durable' && !hasActiveRun) return 'Native project ready'
  if (state === 'durable' && streamState === 'reconnecting') {
    return 'Reconnecting runtime'
  }
  if (state === 'durable') return 'Durable runtime'
  if (state === 'fallback') return 'Fixture fallback'
  return 'Local fixture'
}

function projectStatusLabel(
  state: 'fixture' | 'loading' | 'ready' | 'unavailable',
  project: BrowserProject | null,
): string {
  if (state === 'loading') return 'Loading'
  if (state === 'unavailable') return 'Unavailable'
  if (state === 'ready') return `${project?.runs.length ?? 0} runs`
  return 'Preview'
}

function core1StatusCopy(
  state: 'idle' | 'loading' | 'ready' | 'unavailable',
  preflight: BrowserCore1Preflight | null,
): string {
  if (state === 'loading') return 'Verifying the pinned AZ authority surface.'
  if (state === 'unavailable') return 'Core 1 prerequisite evidence is unavailable.'
  if (!preflight) return 'Connect the local API to inspect Core 1 readiness.'
  if (preflight.execution.status === 'ready') return 'Core 1 is ready to execute.'
  if (preflight.execution.blockers.includes('r_runtime_unavailable')) {
    return 'R runtime required'
  }
  return 'Required R packages are missing'
}

function core1StepStatus(
  state: 'idle' | 'loading' | 'ready' | 'unavailable',
  preflight: BrowserCore1Preflight | null,
): string {
  if (state === 'loading') return 'Verifying pack'
  if (!preflight) return 'Prerequisites unavailable'
  return preflight.execution.status === 'ready'
    ? 'Ready to execute'
    : 'Prepared · waiting for R'
}
