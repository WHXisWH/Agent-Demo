export class RuntimeInvariantError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'RuntimeInvariantError'
  }
}

export class DuplicateEventError extends Error {
  constructor(eventId: string) {
    super(`Event identifier already exists: ${eventId}`)
    this.name = 'DuplicateEventError'
  }
}

export class EventStreamIdentityError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'EventStreamIdentityError'
  }
}

export class IdempotencyConflictError extends Error {
  constructor(idempotencyKey: string) {
    super(`Idempotency key was already used for another command: ${idempotencyKey}`)
    this.name = 'IdempotencyConflictError'
  }
}

export class MaterializedArtifactCorruptionError extends Error {
  constructor(artifactId: string) {
    super(`Materialized artifact is missing or changed: ${artifactId}`)
    this.name = 'MaterializedArtifactCorruptionError'
  }
}

export class EventStoreCorruptionError extends Error {
  constructor(message: string, options?: ErrorOptions) {
    super(message, options)
    this.name = 'EventStoreCorruptionError'
  }
}

export class SnapshotCorruptionError extends Error {
  constructor(message: string, options?: ErrorOptions) {
    super(message, options)
    this.name = 'SnapshotCorruptionError'
  }
}

export class WorkspaceIdentityError extends Error {
  constructor(message: string, options?: ErrorOptions) {
    super(message, options)
    this.name = 'WorkspaceIdentityError'
  }
}

export class WorkspacePathError extends Error {
  constructor(message: string, options?: ErrorOptions) {
    super(message, options)
    this.name = 'WorkspacePathError'
  }
}

export class ProjectionCorruptionError extends Error {
  constructor(message: string, options?: ErrorOptions) {
    super(message, options)
    this.name = 'ProjectionCorruptionError'
  }
}

export class ProjectionSourceError extends Error {
  constructor(message: string, options?: ErrorOptions) {
    super(message, options)
    this.name = 'ProjectionSourceError'
  }
}
