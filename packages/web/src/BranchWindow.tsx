import { useEffect, useMemo, useRef, useState } from 'react'
import {
  ArrowUp,
  Check,
  GitBranch,
  LoaderCircle,
  Merge,
  X,
} from 'lucide-react'
import type {
  BrowserBranch,
  BrowserBranchMerge,
  BrowserBranchMergeRequest,
} from '@er-agent/protocol'
import { toWorkbenchView, type BrowserClient } from './browserClient.js'
import type { ActivityView, WorkbenchView } from './viewModel.js'

type BranchWindowProps = {
  client: BrowserClient
  branch: BrowserBranch
  studyKey: string
  onClose: () => void
  onMerged: (result: BrowserBranchMerge) => void
}

type BranchSendState = 'idle' | 'sending' | 'sent' | 'failed'
type BranchMergeState = 'idle' | 'submitting' | 'failed'

export function BranchWindow({
  client,
  branch,
  studyKey,
  onClose,
  onMerged,
}: BranchWindowProps) {
  const [view, setView] = useState<WorkbenchView | null>(null)
  const [loadState, setLoadState] = useState<'loading' | 'ready' | 'failed'>('loading')
  const [message, setMessage] = useState('')
  const [sendState, setSendState] = useState<BranchSendState>('idle')
  const [error, setError] = useState<string | null>(null)
  const [mergeState, setMergeState] = useState<BranchMergeState>('idle')
  const [branchStatus, setBranchStatus] = useState(branch.branch_status)
  const activityBodyRef = useRef<HTMLDivElement>(null)

  useEffect(() => {
    setBranchStatus(branch.branch_status)
  }, [branch.branch_status])

  useEffect(() => {
    let active = true
    let subscription: ReturnType<BrowserClient['subscribeEvents']> | undefined
    let refreshing = false
    let refreshAgain = false
    const refresh = async () => {
      if (refreshing) {
        refreshAgain = true
        return
      }
      refreshing = true
      do {
        refreshAgain = false
        try {
          const workbench = await client.loadWorkbench(branch.run_id)
          if (active) {
            setView(toWorkbenchView(workbench))
            setLoadState('ready')
          }
        } catch {
          if (active) setLoadState('failed')
        }
      } while (active && refreshAgain)
      refreshing = false
    }
    const start = async () => {
      try {
        const workbench = await client.loadWorkbench(branch.run_id)
        if (!active) return
        setView(toWorkbenchView(workbench))
        setLoadState('ready')
        subscription = client.subscribeEvents(
          branch.run_id,
          workbench.cursor.stream_position,
          () => { void refresh() },
          () => { if (active) setLoadState('failed') },
        )
      } catch {
        if (active) setLoadState('failed')
      }
    }
    void start()
    return () => {
      active = false
      subscription?.close()
    }
  }, [branch.run_id, client])

  const recentActivities = useMemo(
    () => view?.activities.slice(-14) ?? [],
    [view],
  )
  useEffect(() => {
    const body = activityBodyRef.current
    if (body) body.scrollTop = body.scrollHeight
  }, [recentActivities.length, sendState])
  const isOpen = branchStatus === 'exploratory'
  const canMergeArtifacts = Boolean(view && view.activities.some(
    activity => activity.kind === 'artifact',
  ))

  async function sendMessage() {
    const normalized = message.trim()
    if (!client.sendMessage || !normalized || !studyKey || !isOpen ||
      sendState === 'sending') return
    const submittedMessage = normalized
    setMessage('')
    setSendState('sending')
    setError(null)
    try {
      const launch = await client.sendMessage(branch.run_id, {
        message: normalized,
        study_key: studyKey,
      })
      if (launch.status === 'branched') {
        setMessage(submittedMessage)
        setSendState('failed')
        setError('A nested branch was requested. Close this branch and continue from its parent.')
      } else {
        setSendState('sent')
      }
    } catch (cause) {
      setMessage(submittedMessage)
      setSendState('failed')
      setError(cause instanceof Error ? cause.message : 'The branch message could not be sent.')
    }
  }

  async function merge(action: BrowserBranchMergeRequest['action']) {
    if (!client.mergeBranch || !isOpen || mergeState === 'submitting') return
    if (action === 'merge_context_artifacts' && !canMergeArtifacts) {
      setError('This branch has no candidate artifacts to merge.')
      return
    }
    setMergeState('submitting')
    setError(null)
    try {
      const result = await client.mergeBranch(branch.parent_run_id, branch.branch_id, {
        action,
        rationale: action === 'discard'
          ? 'The exploratory branch was discarded from the Branch window.'
          : action === 'merge_context'
            ? 'The branch context was accepted without changing parent outputs.'
            : 'The branch context and artifacts were accepted as candidate evidence; parent outputs remain unchanged.',
        idempotency_key: `branch-${branch.branch_id}-${action}`,
        candidate_artifact_ids: action === 'merge_context_artifacts'
          ? (view?.activities
            .filter((activity): activity is Extract<ActivityView, { kind: 'artifact' }> =>
              activity.kind === 'artifact')
            .map(activity => activity.artifactId) ?? [])
          : [],
      })
      setBranchStatus(result.status)
      setMergeState('idle')
      onMerged(result)
    } catch (cause) {
      setMergeState('failed')
      setError(cause instanceof Error ? cause.message : 'The branch decision could not be recorded.')
    }
  }

  return (
    <aside className="branch-window" role="dialog" aria-label="Branch window" data-testid="branch-window">
      <header className="branch-window-header">
        <div className="branch-window-title">
          <span className="branch-window-icon" aria-hidden="true"><GitBranch size={16} /></span>
          <div>
            <span className="eyebrow-label">Branch window</span>
            <h2>Branch: {branch.branch_id}</h2>
          </div>
        </div>
        <button className="icon-button small" type="button" aria-label="Close branch window" onClick={onClose}>
          <X size={15} />
        </button>
      </header>

      <div className="branch-window-lineage">
        <span>Parent run</span><code>{branch.parent_run_id}</code>
        <span className={`branch-window-status is-${branchStatus}`}>
          {branchStatus === 'exploratory' ? 'Exploratory overlay' : branchStatus}
        </span>
      </div>

      <div className="branch-window-body" ref={activityBodyRef}>
        {loadState === 'loading' && (
          <div className="branch-window-empty" role="status">
            <LoaderCircle className="spin" size={16} /> Loading branch evidence…
          </div>
        )}
        {loadState === 'failed' && (
          <div className="branch-window-empty is-error" role="alert">
            Branch evidence is unavailable. Refresh the parent run and reopen this window.
          </div>
        )}
        {loadState === 'ready' && recentActivities.length === 0 && (
          <div className="branch-window-empty">
            <GitBranch size={16} /> Branch is ready. Ask a question or run an exploratory analysis here.
          </div>
        )}
        {recentActivities.map(activity => (
          <BranchActivity key={activity.id} activity={activity} />
        ))}
      </div>

      {isOpen && (
        <form
          className="branch-window-composer"
          onSubmit={event => { event.preventDefault(); void sendMessage() }}
        >
          <textarea
            aria-label="Branch conversation message"
            placeholder="Talk to this branch…"
            value={message}
            disabled={sendState === 'sending'}
            onChange={event => {
              setMessage(event.target.value)
              if (sendState !== 'sending') setSendState('idle')
              setError(null)
            }}
            onKeyDown={event => {
              if (event.key !== 'Enter' || (!event.ctrlKey && !event.metaKey)) return
              event.preventDefault()
              void sendMessage()
            }}
          />
          <div className="branch-window-composer-footer">
            <small>Enter adds a line · Ctrl+Enter sends</small>
            <button
              className="send-button small"
              type="submit"
              aria-label="Send branch message"
              disabled={!studyKey || !message.trim() || sendState === 'sending'}
            >
              {sendState === 'sending' ? <LoaderCircle className="spin" size={15} /> : <ArrowUp size={15} />}
            </button>
          </div>
        </form>
      )}

      {error && <p className="branch-window-error" role="alert">{error}</p>}
      {sendState === 'sending' && (
        <p className="branch-window-progress" role="status">
          <LoaderCircle className="spin" size={14} /> Sending branch message…
        </p>
      )}
      {sendState === 'sent' && !error && <p className="branch-window-success" role="status"><Check size={14} /> Branch message recorded.</p>}

      <footer className="branch-window-footer">
        {isOpen ? (
          <>
            <span className="eyebrow-label">Close branch</span>
            <div className="branch-window-actions">
              <button type="button" className="branch-merge-button is-discard" disabled={mergeState === 'submitting'} onClick={() => { void merge('discard') }}>
                Discard
              </button>
              <button type="button" className="branch-merge-button" disabled={mergeState === 'submitting'} onClick={() => { void merge('merge_context') }}>
                <Merge size={14} /> Merge context
              </button>
              <button type="button" className="branch-merge-button is-candidate" disabled={mergeState === 'submitting' || !canMergeArtifacts} onClick={() => { void merge('merge_context_artifacts') }}>
                {mergeState === 'submitting' ? <LoaderCircle className="spin" size={14} /> : <Merge size={14} />}
                Merge + candidates
              </button>
            </div>
            <small className="branch-window-footnote">Merging does not approve clinical or statistical use.</small>
          </>
        ) : (
          <div className="branch-window-closed" role="status">
            <Check size={14} /> Branch {branchStatus} · parent outputs unchanged
          </div>
        )}
      </footer>
    </aside>
  )
}

function BranchActivity({ activity }: { activity: ActivityView }) {
  if (activity.kind === 'artifact') {
    return (
      <div className="branch-activity is-artifact">
        <span className="branch-activity-label">Output</span>
        <div><strong>{activity.artifactId}</strong><p>{activity.body}</p></div>
      </div>
    )
  }
  return (
    <div className={`branch-activity is-${activity.kind}`}>
      <span className="branch-activity-label">{activity.kind === 'user' ? 'You' : activity.agent}</span>
      <p>{activity.body}</p>
    </div>
  )
}
