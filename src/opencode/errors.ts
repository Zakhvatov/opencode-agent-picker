import { defaultMessage, problem } from '../problems'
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
  if (isErrorLike(error)) {
    if (error.code === 'ENOENT') return problem('OPENCODE_NOT_FOUND')
    if (error.code === 'ABORT_ERR' || error.name === 'AbortError') return problem('CANCELLED')
    if (error.name === 'TimeoutError' || error.killed === true || error.code === 'ETIMEDOUT') {
      return problem('OPENCODE_TIMEOUT')
    }
    return problem('OPENCODE_UNAVAILABLE')
  }
  return problem('UNKNOWN')
}

function isErrorLike(
  error: unknown
): error is { code?: unknown; name?: unknown; killed?: unknown } {
  return typeof error === 'object' && error !== null
}
