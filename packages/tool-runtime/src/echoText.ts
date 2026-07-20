import type { CanonicalModelRequest } from '@er-agent/protocol'
import { z } from 'zod'

export const echoTextV1ArgumentsSchema = z
  .object({
    text: z.string().min(1).max(4_096),
  })
  .strict()

export type EchoTextV1Arguments = z.infer<
  typeof echoTextV1ArgumentsSchema
>

export type EchoTextHandlerContext = Readonly<{
  signal: AbortSignal
}>

export type EchoTextHandler = (
  arguments_: EchoTextV1Arguments,
  context: EchoTextHandlerContext,
) => string | Promise<string>

export const echoTextV1Definition: CanonicalModelRequest['tools'][number] = {
  name: 'echo_text',
  version: '1',
  description: 'Return one bounded synthetic string.',
  input_schema: {
    type: 'object',
    properties: {
      text: { type: 'string', minLength: 1, maxLength: 4_096 },
    },
    required: ['text'],
    additionalProperties: false,
  },
}

export const defaultEchoTextHandler: EchoTextHandler = arguments_ =>
  arguments_.text
