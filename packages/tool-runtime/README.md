# Tool Runtime

This package contains the narrow phase-one D0 tool boundary plus the bounded
process primitive required before D2 can invoke R. It is not the general
filesystem, approval, or policy runtime described by the target architecture.

`D0ToolRuntime` accepts canonical model tool calls and exposes only
`echo_text` version `1`. Its strict Zod argument schema rejects unknown fields,
and the runtime checks the exact name-version pair before invoking the injected
handler. The default handler returns the validated synthetic text; callers can
inject a handler for deterministic tests or controlled integration.

Every execution returns a canonical tool-result observation. Error content is
deterministic and does not include validation internals, thrown error messages,
stdout, or stderr. Successful handler content is measured in UTF-8 bytes before
it can be supplied to a model continuation, and oversized content is replaced
by a bounded error observation. An already-aborted signal prevents handler
invocation, and the same signal is passed to an active handler for cooperative
cancellation.

`D0SyntheticLoop` uses this runtime between two separately audited model
requests. Schema-invalid arguments never reach the handler; their deterministic
bounded error observation can be returned to the continuation without turning
this package into a general tool runtime.

## Bounded R Process Primitive

`BoundedRProcessExecutor` is an internal server-owned process boundary, not a
model-facing arbitrary command tool. It requires an absolute executable and a
physical working directory inside explicit approved roots, invokes the child
without a shell, supplies only an explicit environment map, limits arguments,
enforces a timeout and combined output cap, and propagates caller cancellation
to the direct child. It returns bounded completed, failed, timeout, or cancelled
outcomes without logging the executable, arguments, roots, or environment.

Deterministic tests inject the current Node executable to prove success,
environment non-inheritance, output-limit termination, timeout, cancellation,
and working-root rejection; those tests do not invoke R. The opt-in Core 1 live
fixture uses this primitive with the local absolute `Rscript` executable and
the pinned AZ scaffold. The runtime package wraps it with durable
start/terminal evidence that omits process data. Process-tree ownership,
reproducible R provisioning, and native Windows behavior remain D2 work.
