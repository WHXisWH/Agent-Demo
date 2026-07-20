import {
  modelCapabilitiesSchema,
  maxToolResultBytes,
  type ModelCapabilities,
} from '@er-agent/protocol'
import {
  OpenAiCompatibleAdapter,
  type FetchLike,
} from './openAiCompatibleAdapter.js'

export type EnvironmentRecord = Readonly<
  Record<string, string | undefined>
>

export type EnvironmentModelConfigurationErrorCode =
  | 'missing_environment'
  | 'invalid_environment'

export class EnvironmentModelConfigurationError extends Error {
  readonly code: EnvironmentModelConfigurationErrorCode
  readonly variable_names: string[]

  constructor(
    code: EnvironmentModelConfigurationErrorCode,
    variableNames: readonly string[],
  ) {
    super('OpenAI-compatible model environment configuration is incomplete')
    this.name = 'EnvironmentModelConfigurationError'
    this.code = code
    this.variable_names = [...variableNames].sort()
  }
}

export type LoadedOpenAiCompatibleEnvironment = {
  adapter: OpenAiCompatibleAdapter
  capabilities: ModelCapabilities
}

const requiredVariableNames = [
  'ER_AGENT_MODEL_ENDPOINT',
  'ER_AGENT_MODEL_NAME',
  'ER_AGENT_MODEL_AUTH',
  'ER_AGENT_PROVIDER_CONFIGURATION_ID',
  'ER_AGENT_MODEL_PROFILE_ID',
] as const

export function loadOpenAiCompatibleEnvironment(
  environment: EnvironmentRecord = process.env,
  options: { fetch?: FetchLike } = {},
): LoadedOpenAiCompatibleEnvironment {
  const missing: string[] = requiredVariableNames.filter(
    name => normalizedValue(environment[name]) === undefined,
  )
  const authenticationKind = normalizedValue(
    environment.ER_AGENT_MODEL_AUTH,
  )
  if (
    authenticationKind === 'bearer' &&
    normalizedValue(environment.ER_AGENT_MODEL_API_KEY) === undefined
  ) {
    missing.push('ER_AGENT_MODEL_API_KEY')
  }
  if (missing.length > 0) {
    throw new EnvironmentModelConfigurationError(
      'missing_environment',
      missing,
    )
  }
  if (authenticationKind !== 'bearer' && authenticationKind !== 'none') {
    throw new EnvironmentModelConfigurationError('invalid_environment', [
      'ER_AGENT_MODEL_AUTH',
    ])
  }

  const streamingUsage =
    normalizedValue(environment.ER_AGENT_MODEL_STREAMING_USAGE) ??
    'unavailable'
  if (streamingUsage !== 'reported' && streamingUsage !== 'unavailable') {
    throw new EnvironmentModelConfigurationError('invalid_environment', [
      'ER_AGENT_MODEL_STREAMING_USAGE',
    ])
  }

  const endpoint = environment.ER_AGENT_MODEL_ENDPOINT!.trim()
  const model = environment.ER_AGENT_MODEL_NAME!.trim()
  const providerConfigurationId =
    environment.ER_AGENT_PROVIDER_CONFIGURATION_ID!.trim()
  const modelProfileId = environment.ER_AGENT_MODEL_PROFILE_ID!.trim()
  const apiKey = normalizedValue(environment.ER_AGENT_MODEL_API_KEY)
  if (apiKey !== undefined && /[\u0000-\u001f\u007f]/.test(apiKey)) {
    throw new EnvironmentModelConfigurationError('invalid_environment', [
      'ER_AGENT_MODEL_API_KEY',
    ])
  }

  let capabilities: ModelCapabilities
  try {
    capabilities = modelCapabilitiesSchema.parse({
      schema_version: 1,
      provider_kind: 'openai_compatible',
      provider_configuration_id: providerConfigurationId,
      model_profile_id: modelProfileId,
      streaming: true,
      tool_calls: true,
      parallel_tool_calls: false,
      cancellation: true,
      structured_output: 'none',
      streaming_usage: streamingUsage,
      max_context_tokens: null,
      max_output_tokens: 65_536,
      max_tool_result_bytes: maxToolResultBytes,
    })
  } catch {
    throw new EnvironmentModelConfigurationError('invalid_environment', [
      'ER_AGENT_PROVIDER_CONFIGURATION_ID',
      'ER_AGENT_MODEL_PROFILE_ID',
    ])
  }

  try {
    const adapter = new OpenAiCompatibleAdapter({
      endpoint,
      model,
      capabilities,
      authentication:
        authenticationKind === 'bearer'
          ? {
              kind: 'bearer',
              resolveCredential: async () => apiKey!,
            }
          : { kind: 'none' },
      ...(options.fetch ? { fetch: options.fetch } : {}),
      sseLimits: {
        maxEventBytes: 65_536,
        maxTotalBytes: 1_048_576,
      },
    })
    return { adapter, capabilities: structuredClone(capabilities) }
  } catch {
    throw new EnvironmentModelConfigurationError('invalid_environment', [
      'ER_AGENT_MODEL_ENDPOINT',
      'ER_AGENT_MODEL_NAME',
    ])
  }
}

function normalizedValue(value: string | undefined): string | undefined {
  const normalized = value?.trim()
  return normalized === '' ? undefined : normalized
}
