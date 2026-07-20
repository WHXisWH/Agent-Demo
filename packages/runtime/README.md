# Runtime Package

Contains the first provider-independent persistence kernel: deterministic run,
task, and gate reduction; strict command processing; restart-safe single-event
idempotency; no-clobber file events and snapshots; authoritative snapshot
verification; and replay.

`FileNativeWorkspace` creates and reopens strict no-clobber project/run
identity manifests under a physical `.keiji` boundary. Its `readActiveRun()`
and `setActiveRun(runId)` methods read and replace `.keiji/active_run` as exactly
one canonical native run ID plus LF. Missing means no selection. Reads bind the
pointer back to physical native manifests; explicit valid selection may repair
malformed regular pointer bytes, while linked/non-file entries and identity
mismatches fail closed. The pointer is a locator only and does not certify an
event stream, projection, gate, validation, or resume state.

The pointer writer is separate from no-clobber authoritative writers. It uses a
same-directory exclusive temporary file, file fsync, atomic rename, strict
writer-temp scavenging, and the native workspace's per-project same-process
queue. It does not create `latest`, clear selections, interpret legacy values,
or claim parent-directory fsync, cross-process coordination, native Windows, or
power-loss durability.

`FileRunProjectionStore` rebuilds fixed run and project indexes from strict
manifests and complete event streams when present, ignores snapshots as
projection inputs, excludes bounded marker-recognized legacy AZ directories,
and persists only an explicit privacy allowlist of identities, status, cursors,
and aggregate counts. Malformed or unsupported regular JSON indexes are
repairable; authoritative source corruption fails the entire rebuild. The
project index is the projection commit record, so a per-run file is accepted
only when it matches the strict manifest's projected identity fields,
authoritative event cursor, and catalog entry. Nonphysical linked index
boundaries fail closed rather than being removed automatically.

It also projects staged artifact identity, provenance, builder-owned validation
state, governance promotion, and an independent materialization state machine.
`LocalArtifactMaterializer` implements the first external side-effect boundary:
it recovers a durable request, resolves only fixed run storage roots, streams
and verifies the staged file, and publishes it under `outputs/` with a
hard-link no-clobber operation. Operation-specific evidence permits recovery
after publication but before a terminal event. Matching content without that
evidence is never adopted, source files are retained, and successful canonical
files are rechecked for missing or changed content during reconciliation.

Governance promotion does not prove filesystem publication. A consumer-ready
artifact is validated when required, promoted, successfully materialized, and
verified against its current SHA-256 hash and byte size.

The local materializer, active-run pointer writer, and projection writer are
limited to one owning process and currently have deterministic evidence on WSL
ext4 only. Native Windows/NTFS, `/mnt/c`, and UNC behavior still require
capability tests.
Portable Node path checks are not a hostile same-user TOCTOU security boundary.
The shared no-clobber JSON writer now fsyncs the containing directory after its
hard-link publication on non-Windows systems and rolls the destination back if
that durability barrier fails. Active-pointer replacement and the complete
storage stack still lack abrupt-power-loss qualification, so the repository
does not claim end-to-end power-loss durability.

`RuntimeModelJournal` durably writes and replays prompt-free
`model.request_audited` and normalized `model.turn_recorded` events. It enforces
audit-before-turn ordering, request/audit identity linkage, envelope and
causation consistency, D0 eligibility, and duplicate rejection. Model events
advance the reducer cursor without adding prompt or provider-object fields to
the aggregate projection.

`RuntimeContextManager` adds the governed context boundary used by the Core
1-to-2 conversation path. It records typed, role-visible context entries and
deterministic summary checkpoints in the same event store, retrieves only
entries from the selected run, redacts local paths before model binding, and
keeps validator and Gate provenance attached to the returned context. Retrieval
is bounded and provenance-first rather than semantic/vector search. Compaction
is a deterministic projection, not a model-generated authority: validator
findings, tool results, explicit user decisions, and Gate decisions remain
separately recorded and authoritative after restart.

`D0SyntheticLoop` is the narrow offline demo integration: it records an audited
initial turn, records the normalized result before executing one bounded tool,
constructs a linked continuation, and records the separately audited final
turn. It passes clones across persistence boundaries so a recorder cannot alter
the call that will execute. This is not the general turn engine, scheduler,
agent lifecycle, context assembly, or cancellation tree; those remain
subsequent slices. Generic tool intent/outcome handling also remains later
work.

The D1 foundation persists strict task packets, assembles bounded role-visible
context, authorizes exact tools and write prefixes, and releases one task only
after dependencies and blocking gates allow it. Reducer invariants repeat these
release checks. `D1SyntheticWorkflow` invokes distinct scripted coordinator,
worker, and Data Auditor executors, executes one authorized `echo_text@1`,
registers one staged artifact, pauses at a blocking gate, and resumes after
reopening without repeating completed executor, tool, or artifact work. It is
not the general scheduler. It propagates task cancellation to the active
executor or tool and persists the cancelled terminal task, but it does not
provide a general run cancellation tree.

`D1ModelAgentExecutor` adapts the same bounded role contract to audited
canonical model requests. It requires unique request/audit identities, records
normalized turns, preserves cancellation, and validates role-specific terminal
shapes. The explicit-opt-in D1 live fixture passed with Beijing
`qwen3.7-plus` after using portable automatic tool selection while retaining
runtime enforcement of the single exact tool call. Callers may now supply a
canonical tool catalog and explicit role instruction; the executor exposes only
definitions matching the task packet's exact grants, rejects missing
definitions before provider access, and rejects returned ungranted calls. A
Data Auditor turn can return either a finding or one governed tool request.

`RuntimeProcessJournal` is the narrow D2 process-evidence boundary. It verifies
an active durable task attempt and its exact tool grant, persists a bounded
`process.execution_started` record before invoking the injected executor, and
persists a causally linked terminal status afterward. Durable records contain
tool identity, attempt identity, policy limits, terminal status, exit status,
and byte counts only; working directories, arguments, environment values, and
stdout/stderr content are omitted. Replay rejects duplicate, unauthorized, or
mislinked evidence and reports a crash-left start as `in_flight` without
inventing success. The Core 1 builder adapter now uses this boundary in an
opt-in Qwen-to-real-R smoke, but complete production workflow orchestration,
artifact registration, validators, the Data Auditor adapter, and gates remain
D2 integration work.

This package may adapt selected Claude Code modules only behind canonical ER
Agent interfaces.
