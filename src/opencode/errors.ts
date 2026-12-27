import { defaultMessage, knownProblemCode, problem } from '../problems'
import type { PickerProblemCode } from '../protocol'

export class OpenCodeError extends Error {
  readonly code: PickerProblemCode

  constructor(code: PickerProblemCode, message?: string) {
    super(message ?? defaultMessage(code))
    this.name = 'OpenCodeError'
    this.code = code
  }
}

export function toOpenCodeProblem(error: unknown): { code: PickerProblemCode; message: string } {
  if (error instanceof OpenCodeError) return problem(error.code, error.message)
  const known = knownProblemCode(error)
  if (known) return problem(known)
  if (isErrorLike(error)) return problem('OPENCODE_UNAVAILABLE')
  return problem('UNKNOWN')
}

function isErrorLike(
  error: unknown
): error is { code?: unknown; name?: unknown; killed?: unknown } {
  return typeof error === 'object' && error !== null
}
