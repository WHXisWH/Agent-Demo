# Server Package

Reserved for local application services: conversations, runs, commands, event
subscriptions, gates, artifacts, project roots, and process supervision.

The server exposes versioned protocol objects and does not expose runtime
implementation classes.

## Phase-One Demo

The first server slice follows
[`PHASE_ONE_DEMO.md`](../../docs/planning/PHASE_ONE_DEMO.md). It provides
versioned native project/run discovery, run creation and selection, one
workbench query, one gate-decision command, browser-safe Core 1 prerequisite
inspection, and SSE-format event replay after a durable cursor. Each project
run resolves to its own event store. Provider secrets, raw model records, task
packets, AZ instructions, executable paths, and filesystem locators remain
server-side.

Start the loopback-only development server against an approved native project
root. `ER_AGENT_PROJECT_ID` initializes the root on first use; omit it after
initialization. The AZ checkout must be the exact pinned read-only repository
root:

```bash
ER_AGENT_PROJECT_ROOT=/absolute/path/to/project \
ER_AGENT_PROJECT_ID=prj_local_demo_001 \
ER_AGENT_AZ_PACK_ROOT=/absolute/path/to/pinned/AZ/checkout \
ER_AGENT_AZ_ROOT=/absolute/path/to/pinned/AZ/checkout \
ER_AGENT_RSCRIPT=/absolute/path/to/Rscript \
ER_AGENT_DATASETS_ROOT=/absolute/path/to/prepared/studies \
ER_AGENT_MODEL_ENDPOINT=https://provider.example/v1/chat/completions \
ER_AGENT_MODEL_NAME=qwen-or-glm-model-name \
ER_AGENT_MODEL_AUTH=bearer \
ER_AGENT_MODEL_API_KEY=... \
npm run server:dev
```

For compatibility inspection of one existing durable run, set
`ER_AGENT_RUN_ROOT` instead. Exactly one of `ER_AGENT_PROJECT_ROOT` and
`ER_AGENT_RUN_ROOT` is required. Single-run mode does not expose project run
creation or selection.

The default address is `127.0.0.1:4318`. `ER_AGENT_API_HOST` and
`ER_AGENT_API_PORT` may override it for controlled development, but this slice
has no authentication and is not a multi-user hosting boundary.

The current event response is a bounded replay and closes after delivering the
available summaries. Browser reconnect coordination is client-owned. When a
native project, pinned AZ/R/dataset roots, and an external OpenAI-compatible
model configuration are present, the server also exposes the governed
evaluation conversation routes:

- `GET /api/v1/conversation/studies` lists the prepared study keys;
- `POST /api/v1/runs/:runId/messages` creates a durable worker task and runs
  the single Core 1-to-2 tool through the audited model/process journals. The
  sanitized natural-language instruction is passed to the provider; the
  selected study, roots, executable, and tool grant remain server-owned;
- `POST /api/v1/runs/:runId/branches` creates an isolated evaluation run with
  durable parent-run and branch identity. It never inherits formal release
  authority from the parent;
- `GET /api/v1/runs/:runId/artifacts/:artifactId/content` serves registered
  bytes only after resolving the artifact within the native run root.

The browser-safe workbench also projects bounded processing stages from durable
task/model/process/artifact/Gate events. It exposes output summaries and
provenance, while hiding raw provider chunks, private reasoning, paths, and
process output. Gate decisions carry an explicit option identifier and the
runtime rejects a decision that disagrees with the selected option.

The workbench also projects a bounded durable-context panel. Conversation
instructions, deterministic task results, validator findings, model summaries,
Gate decisions, and branch notes are stored as typed context events and are
retrieved within the active run only. The model receives path-redacted context
with an explicit instruction that validators and Gates are authoritative; the
browser receives the same provenance labels without provider internals.

The existing three-column A2UI consumes these routes. The direct evaluation
pipeline API remains available only as a diagnostics surface (`?pipeline`) and
does not establish formal release authority. The current conversation slice is
evaluation-mode: a Data Auditor block requests a human gate, and Core 2 after
that block is explicitly scaffold evidence. The server performs no R
installation and refuses configured execution while prerequisites are blocked;
multi-user hosting, WebSockets, broad administration APIs, and general process
supervision remain deferred.
