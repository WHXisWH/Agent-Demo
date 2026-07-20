export const SECRET_REDACTION_MARKER = '[REDACTED]' as const

export type SecretSanitizationLimits = {
  maxDepth?: number
  maxNodes?: number
  maxStringCharacters?: number
}

export type SecretSanitizationOptions = {
  explicitSecrets?: readonly string[]
  limits?: SecretSanitizationLimits
}

export type SecretFragmentSanitizationOptions = {
  explicitSecrets?: readonly string[]
  limits?: {
    maxTotalCharacters?: number
  }
}

export type SecretSanitizationErrorCode =
  | 'invalid_options'
  | 'depth_exceeded'
  | 'node_limit_exceeded'
  | 'string_limit_exceeded'
  | 'cycle_detected'
  | 'unsupported_value'
  | 'unsafe_property'
  | 'key_collision'
  | 'fragment_limit_exceeded'
  | 'fragment_closed'

export class SecretSanitizationError extends Error {
  readonly code: SecretSanitizationErrorCode

  constructor(code: SecretSanitizationErrorCode) {
    super(`Secret sanitization failed: ${code}`)
    this.name = 'SecretSanitizationError'
    this.code = code
  }
}

const sensitiveHeaderNames = new Set([
  'authorization',
  'proxy-authorization',
  'cookie',
  'set-cookie',
  'x-api-key',
  'api-key',
  'apikey',
])

const sensitiveQueryNames = new Set([
  'access_token',
  'api_key',
  'apikey',
  'auth',
  'authorization',
  'key',
  'password',
  'secret',
  'token',
])

const knownSecretPatterns = [
  /gh[pousr]_[A-Za-z0-9]{20,}/g,
  /github_pat_[A-Za-z0-9_]{20,}/g,
  /sk-(?:proj-)?[A-Za-z0-9_-]{20,}/g,
]

const defaultLimits = {
  maxDepth: 32,
  maxNodes: 10_000,
  maxStringCharacters: 1_048_576,
}

export function sanitizeSecrets<Value>(
  value: Value,
  options: SecretSanitizationOptions = {},
): Value {
  const explicitSecrets = normalizeSecrets(options.explicitSecrets ?? [])
  const limits = {
    maxDepth: validatePositiveLimit(
      options.limits?.maxDepth ?? defaultLimits.maxDepth,
    ),
    maxNodes: validatePositiveLimit(
      options.limits?.maxNodes ?? defaultLimits.maxNodes,
    ),
    maxStringCharacters: validatePositiveLimit(
      options.limits?.maxStringCharacters ??
        defaultLimits.maxStringCharacters,
    ),
  }
  let nodes = 0
  const ancestors = new WeakSet<object>()

  const visit = (candidate: unknown, depth: number): unknown => {
    nodes += 1
    if (nodes > limits.maxNodes) {
      throw new SecretSanitizationError('node_limit_exceeded')
    }
    if (depth > limits.maxDepth) {
      throw new SecretSanitizationError('depth_exceeded')
    }
    if (candidate === null || typeof candidate === 'boolean') return candidate
    if (typeof candidate === 'number') {
      if (!Number.isFinite(candidate)) {
        throw new SecretSanitizationError('unsupported_value')
      }
      return candidate
    }
    if (typeof candidate === 'string') {
      if (candidate.length > limits.maxStringCharacters) {
        throw new SecretSanitizationError('string_limit_exceeded')
      }
      return sanitizeString(candidate, explicitSecrets)
    }
    if (typeof candidate !== 'object') {
      throw new SecretSanitizationError('unsupported_value')
    }
    if (ancestors.has(candidate)) {
      throw new SecretSanitizationError('cycle_detected')
    }
    ancestors.add(candidate)
    try {
      if (candidate instanceof Error) {
        const normalized: Record<string, unknown> = {
          name: sanitizeString(candidate.name, explicitSecrets),
          message: sanitizeString(candidate.message, explicitSecrets),
        }
        if ('cause' in candidate && candidate.cause !== undefined) {
          normalized.cause = visit(candidate.cause, depth + 1)
        }
        const code = errorCode(candidate)
        if (code !== undefined) normalized.code = sanitizeString(code, explicitSecrets)
        return normalized
      }
      if (Array.isArray(candidate)) {
        return candidate.map(item => visit(item, depth + 1))
      }
      const prototype = Object.getPrototypeOf(candidate)
      if (prototype !== Object.prototype && prototype !== null) {
        throw new SecretSanitizationError('unsupported_value')
      }
      const descriptors = Object.getOwnPropertyDescriptors(candidate)
      if (Object.getOwnPropertySymbols(candidate).length > 0) {
        throw new SecretSanitizationError('unsafe_property')
      }
      const normalized: Record<string, unknown> = {}
      for (const [rawKey, descriptor] of Object.entries(descriptors)) {
        if ('get' in descriptor || 'set' in descriptor) {
          throw new SecretSanitizationError('unsafe_property')
        }
        const key = sanitizeString(rawKey, explicitSecrets)
        if (Object.hasOwn(normalized, key)) {
          throw new SecretSanitizationError('key_collision')
        }
        normalized[key] = sensitiveHeaderNames.has(rawKey.toLowerCase())
          ? SECRET_REDACTION_MARKER
          : visit(descriptor.value, depth + 1)
      }
      return normalized
    } finally {
      ancestors.delete(candidate)
    }
  }

  return visit(value, 0) as Value
}

export function createSecretFragmentSanitizer(
  options: SecretFragmentSanitizationOptions = {},
): { push(fragment: string): string; finish(): string } {
  const maxTotalCharacters = validatePositiveLimit(
    options.limits?.maxTotalCharacters ?? 65_536,
  )
  const explicitSecrets = normalizeSecrets(options.explicitSecrets ?? [])
  let buffer = ''
  let closed = false

  return {
    push(fragment: string): string {
      if (closed) throw new SecretSanitizationError('fragment_closed')
      if (buffer.length + fragment.length > maxTotalCharacters) {
        throw new SecretSanitizationError('fragment_limit_exceeded')
      }
      buffer += fragment
      return ''
    },
    finish(): string {
      if (closed) throw new SecretSanitizationError('fragment_closed')
      closed = true
      return sanitizeString(buffer, explicitSecrets)
    },
  }
}

function sanitizeString(
  value: string,
  explicitSecrets: readonly string[],
): string {
  const url = sanitizeUrl(value, explicitSecrets)
  let sanitized = url ?? value
  for (const secret of explicitSecrets) {
    sanitized = sanitized.split(secret).join(SECRET_REDACTION_MARKER)
  }
  for (const pattern of knownSecretPatterns) {
    sanitized = sanitized.replace(pattern, SECRET_REDACTION_MARKER)
  }
  return sanitized
}

function sanitizeUrl(
  value: string,
  explicitSecrets: readonly string[],
): string | undefined {
  if (!/^https?:\/\//i.test(value)) return undefined
  let parsed: URL
  try {
    parsed = new URL(value)
  } catch {
    return undefined
  }
  if (parsed.username !== '') parsed.username = SECRET_REDACTION_MARKER
  if (parsed.password !== '') parsed.password = SECRET_REDACTION_MARKER
  for (const [name, queryValue] of parsed.searchParams) {
    if (sensitiveQueryNames.has(name.toLowerCase())) {
      parsed.searchParams.set(name, SECRET_REDACTION_MARKER)
    } else {
      parsed.searchParams.set(
        name,
        redactKnownText(queryValue, explicitSecrets),
      )
    }
  }
  return parsed.toString()
}

function redactKnownText(
  value: string,
  explicitSecrets: readonly string[],
): string {
  let sanitized = value
  for (const secret of explicitSecrets) {
    sanitized = sanitized.split(secret).join(SECRET_REDACTION_MARKER)
  }
  for (const pattern of knownSecretPatterns) {
    sanitized = sanitized.replace(pattern, SECRET_REDACTION_MARKER)
  }
  return sanitized
}

function normalizeSecrets(secrets: readonly string[]): string[] {
  const normalized = [...new Set(secrets)]
  if (normalized.some(secret => secret.length < 8)) {
    throw new SecretSanitizationError('invalid_options')
  }
  return normalized.sort((left, right) => right.length - left.length)
}

function validatePositiveLimit(value: number): number {
  if (!Number.isSafeInteger(value) || value <= 0) {
    throw new SecretSanitizationError('invalid_options')
  }
  return value
}

function errorCode(error: Error): string | undefined {
  if ('code' in error) {
    const value = error.code
    if (typeof value === 'string' || typeof value === 'number') {
      return String(value)
    }
  }
  return undefined
}
