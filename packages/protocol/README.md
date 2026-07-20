# Protocol Package

Contains the first strict, versioned canonical identifier, command, command
lineage, and event schemas. The initial lifecycle covers run creation, task
creation and execution, human gate request and resolution, and governed
artifact registration, validation, promotion, and materialization.

It also defines strict version-1 native project and run identity manifests.
They contain only version/kind markers, canonical identities, run mode, and
runtime creation time; local paths, objectives, mutable status, and arbitrary
extensions are rejected.

Artifact registration selects a fixed storage-root identifier and uses a
portable forward-slash relative path. The path schema rejects traversal,
absolute and drive-prefixed paths, backslashes, control and Windows-invalid
characters, reserved device names, trailing dots or spaces, non-NFC text, and
runtime-reserved `.er-agent` segments.

The public `artifact.materialize` command accepts only `artifact_id`. The
runtime derives the frozen source, target, hash, size, and side-effect identity
for `artifact.materialization_requested`. Success and failure events are
trusted runtime outcomes with request causation; they are deliberately absent
from the public command union. Materialization failures use a bounded canonical
code taxonomy.

The D0 model contract is implemented. It includes provider-neutral requests
and messages, an explicit tool-result role, versioned tool definitions and
calls, bounded UTF-8 observations, streamed lifecycle events, capability and
usage declarations, safe provider failures, prompt-free model-bound audits,
request-content hashes, and normalized turn results. Request history rejects
orphan, duplicate, unresolved, and definition-mismatched tool results.

The D1 contract adds strict task packets with durable task-field binding,
completion criteria, dependency and artifact references, exact tool grants,
canonical write prefixes, and explicit context budgets. It also defines
role-visible provenance facts for bounded context assembly.

`model.request_audited` and `model.turn_recorded` are trusted, commandless,
internal runtime events. Task packets currently travel on `task.created` rather
than a broad message event family. General agent lifecycle, finding, browser
transport, run-level cancellation trees, and broad tool-runtime contracts
remain subsequent slices. D1 task cancellation uses the narrow
`task.cancel`/`task.cancelled` contract.

Provider SDK and runtime implementation types are not part of this package.
