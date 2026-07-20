# Model Gateway Package

Implements the D0 provider boundary: bounded OpenAI-compatible SSE parsing,
canonical request and response normalization, explicit capabilities, honest
usage availability, cancellation, and fixed safe provider errors.

## Phase-One Demo

The implementation follows
[`PHASE_ONE_DEMO.md`](../../docs/planning/PHASE_ONE_DEMO.md) and supports one
configured OpenAI-compatible Qwen, GLM, or equivalent open-source/open-weight
endpoint. HTTPS is required except for an explicit loopback HTTP endpoint;
userinfo, query strings, fragments, redirects, and internal retries are
rejected. Bearer credentials are resolved only immediately before the request
and are not serialized by adapter diagnostics.

`AuditedModelGateway` sanitizes canonical input before authorization, binds a
prompt-free SHA-256 request hash to a code-authorized synthetic fixture, and
waits for durable audit persistence before starting either the initial or
continuation request. A denial or persistence failure makes zero provider
calls. Collected provider output is sanitized again before tool execution or
durable recording. The D0 adapter accepts one complete tool call only and
fails closed on truncated or filtered tool fragments.

The scripted adapter is test-only. The offline conformance suite and the
explicit-opt-in Alibaba Cloud Model Studio `qwen3.7-plus` D0 fixture are GREEN.
Anthropic, a second open-model endpoint, parallel tool calls, images, caching,
and broad conformance are deferred while remaining part of this package's
target boundary.
