# AZ Compatibility Package

This package owns the read-only boundary between ER Agent and the pinned AZ
domain pack. It does not copy, patch, or install AZ source. Its narrow governed
execution adapters may invoke verified builder-owned entrypoints without
modifying the checkout.

## Implemented Core 1 Boundary

- a machine-readable Core 1 manifest pins AZ revision
  `640d39c2273660e7f5ffc07225c47f7942419da0`;
- 37 required plugin, skill, agent, reference, builder, auditor, gate,
  validator, and evaluation assets are verified by SHA-256 before use;
- physical files, the detached Git revision, root containment, and symlink
  rejection are checked fail-closed;
- the exact builder entrypoint, four governed gates, 18 expected artifacts,
  and required/optional R package sets are exposed as typed data;
- a non-mutating local probe reports R runtime and package availability;
- execution-request preparation refuses to proceed while required
  prerequisites are unavailable.
- the verified authority surface maps into bounded orchestrator, builder, and
  Data Auditor task packets, explicit builder/auditor tool grants, 18 artifact
  producer bindings, nine validator assets, and human-owned gate release order.
- the pinned scaffold runner executes through the bounded R process primitive,
  parses Core status, and discovers locally written artifacts;
- canonical `az_core1_builder@1` accepts only `{"stage":"core1"}` from the
  model while all paths and execution policy remain locally bound; its model
  observation contains safe status tokens and artifact counts only.

The loader returns verified instructions and descriptors without exposing the
external checkout root to browser DTOs. The source checkout remains read-only.

## Current Execution Seam

Core 1 source verification, request preparation, canonical task/tool planning,
and a real builder evaluation adapter are complete. An opt-in live fixture has
proven Qwen selection followed by journaled real R Core 1 on mock dataset 01.
Formal prepared-case qualification, reproducible R provisioning, canonical
artifact registration/validation/promotion, the real Data Auditor adapter,
human gates, and restart-at-gate evidence are not implemented yet.

The exact contract is documented in
[`AZ_CORE1_EXECUTION_MANIFEST.md`](../../docs/planning/AZ_CORE1_EXECUTION_MANIFEST.md).
