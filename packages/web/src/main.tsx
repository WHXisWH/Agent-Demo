import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import { App } from './App.js'
import { PipelineWorkbench } from './PipelineWorkbench.js'
import { createBrowserClient } from './browserClient.js'
import { createPipelineClient } from './pipelineClient.js'
import { applyDocumentTheme, readStoredWorkbenchTheme } from './theme.js'

const root = document.getElementById('root')
if (!root) throw new Error('ER Agent web root is missing')

const params = new URLSearchParams(window.location.search)
// `?fixture` renders the visibly labeled local fixture without a server client.
// The default route is the event-sourced A2UI workbench. `?pipeline` retains
// the lower-level pipeline diagnostics surface for development inspection.
const isFixturePreview = params.has('fixture')
const isPipelineDiagnostics = params.has('pipeline')
const selectedRunId = params.get('run') ?? undefined

applyDocumentTheme(readStoredWorkbenchTheme())

createRoot(root).render(
  <StrictMode>
    {isFixturePreview ? (
      <App />
    ) : isPipelineDiagnostics ? (
      <PipelineWorkbench client={createPipelineClient()} />
    ) : (
      <App client={createBrowserClient()} runId={selectedRunId} />
    )}
  </StrictMode>,
)
