# Web Package

Reserved for the browser workbench: conversation stream, Core workflow map,
agent timeline, gates, artifact exploration, figure and table review, metrics,
and recovery controls.

Durable state remains server-owned.

## Implemented Foundation

The package now contains a React/Vite workbench with:

- responsive project navigation, central evidence activity, and workflow
  inspector panels;
- native project loading, honest empty-project state, durable run creation,
  formal/evaluation mode selection, and active-run switching;
- a strict browser client that rehydrates server-owned task, gate, artifact,
  provider-issue, and cursor evidence;
- an explicit browser-safe D1 fixture used only as a visibly labeled fallback,
  plus a `?fixture` URL parameter that renders the labeled fixture workbench
  without a server client for interaction preview and visual QA;
- durable Gate option cards with explicit selection and submit, plus responsive
  navigation controls;
- a token-based design system (`styles.css`) under the clinical-instrument
  direction: 11px minimum type, semantic state colors, a shared focus ring,
  and a three-duration motion vocabulary honoring `prefers-reduced-motion`;
- client-side evidence search over the loaded activity stream with a result
  count and Escape dismissal;
- an artifact inspection dialog with a reusable true magnifier
  (`magnifierGeometry.ts` coordinate math plus `Magnifier.tsx`): the lens re-renders
  the actual source SVG with 2x-4x zoom, edge clamping, click/Enter pin,
  Escape release, reset, arrow-key movement, and touch follow with
  pin-on-release;
- shared `ModalDialog` focus containment with document-level Escape and focus
  restoration to the opener;
- honest boundaries throughout: a study-scoped conversation composer that
  keeps drafts editable while a formal run or blocking gate is active but
  disables sending, sends only on the button or Ctrl/Cmd+Enter (Enter inserts a
  newline), a no-pending-gate card, an unreachable-API project state, and an
  eventless-run evidence note;
- a durable processing trace that shows input, planning, model authorization,
  tool execution, output, and Gate stages without exposing private chain of
  thought or provider stream internals;
- a durable context-memory inspector that shows the active run's bounded
  checkpoint and selected provenance labels, while clearly treating validator
  and Gate evidence as authoritative over model summaries;
- an `exp · branch` action that creates an isolated evaluation run with parent
  lineage and opens it in a new window using the `?run=` route;
- explicit separation between the visual interaction sandbox and durable
  analytical evidence;
- deterministic component and interaction tests;
- a Core 1 prerequisite surface showing the pinned AZ revision, verified asset
  count, exact gates, expected artifacts, package state, and explicit R
  blocker without server filesystem details;
- the existing default A2UI wired to prepared-study catalog, conversation
  launch, durable Core 1/Core 2 progress, gate prompts, and registered
  CSV/PNG/text/JSON/PDF artifact content; the separate `?pipeline` workbench
  remains a diagnostics-only direct evaluation surface.

The optional in-app browser connector is unavailable in this environment, but
the repository-level Playwright + Chromium path is verified through
`scripts/e2e_a2ui.mjs` and `scripts/e2e_pipeline.mjs`. The acceptance scripts
cover the default A2UI conversation and diagnostics canvas at desktop and
mobile widths. Evidence search is unavailable below the 900px breakpoint
because the topbar is hidden there.

Run `npm run web:dev` from the repository root for local development, or
`npm run web:build` for the production bundle. Vite proxies `/api` to the local
API at `127.0.0.1:4318`.

HTTP workbench queries, runtime-backed gate decisions, a reconnecting
SSE-format replay loop, conversation launch, and run-scoped artifact delivery
are implemented. The browser resumes from its last accepted event position,
ignores duplicate or older summaries, refreshes from the authoritative
workbench projection after new evidence, and shows a reconnecting state after
transient failures. Each selected run is routed to its own durable stream. The
server response remains bounded rather than holding one socket open. The live
conversation run registers real scaffold artifacts, but it remains
evaluation-mode: validation, promotion, formal release, and Core 2 handoff
are not claimed.

## Phase-One Demo

The initial workbench follows
[`PHASE_ONE_DEMO.md`](../../docs/planning/PHASE_ONE_DEMO.md). Its minimum
three-panel path shows project/run selection, conversation and activity,
distinct coordinator/worker/auditor state, Core 1-2 progress, one durable gate,
artifact review, validation, provenance, and restart status over HTTP and SSE.

The UI renders only durable real evidence. It never fills missing model usage,
analysis metrics, tables, figures, or validation results with demo data. Large
table optimization, comparison views, and the complete renderer catalog are
deferred. The in-app browser connector remains optional; visual QA is backed by
the repository Playwright/Chromium acceptance scripts plus deterministic
component tests and live HTTP checks.
