import type { PickerProblem, PickerProblemCode } from './protocol'

const MESSAGES: Record<PickerProblemCode, string> = {
  NO_WORKSPACE: 'Нет активного workspace Orca.',
  REMOTE_WORKSPACE: 'Плагин пока работает только с локальными workspace на этой машине.',
  OPENCODE_NOT_FOUND: 'OpenCode не найден. Проверьте, что команда opencode доступна или задан OPENCODE_BIN.',
  OPENCODE_UNSUPPORTED: 'Нужен OpenCode 2.x с debug agents и HTTP API /api/session.',
  OPENCODE_UNAVAILABLE: 'OpenCode не ответил через свой CLI.',
  OPENCODE_TIMEOUT: 'OpenCode не ответил вовремя.',
  BAD_RESPONSE: 'OpenCode вернул неожиданный ответ.',
  INVALID_INPUT: 'Некорректные данные запроса.',
  SESSION_NOT_FOUND: 'Сессия OpenCode не найдена.',
  AGENT_NOT_FOUND: 'Агент OpenCode не найден среди доступных primary-агентов этого workspace.',
  CHAT_SESSION_ID_UNSUPPORTED: 'Orca не вернула для Native Chat идентификатор сессии OpenCode вида ses_...',
  APPLY_UNCONFIRMED: 'OpenCode не подтвердил смену агента.',
  LAUNCH_FAILED: 'Не удалось открыть новый Native Chat с выбранным агентом.',
  CANCELLED: 'Запрос отменён.',
  UNKNOWN: 'Не удалось выполнить действие.'
}

export function problem(code: PickerProblemCode, message?: string): PickerProblem {
  const text = message?.trim()
  return { code, message: text ? text.slice(0, 500) : MESSAGES[code] }
}

export function defaultMessage(code: PickerProblemCode): string {
  return MESSAGES[code]
}

export function isPickerProblemCode(value: string): value is PickerProblemCode {
  return Object.hasOwn(MESSAGES, value)
}

export function isAbortError(error: unknown): boolean {
  return knownProblemCode(error) === 'CANCELLED'
}

export function knownProblemCode(error: unknown): PickerProblemCode | null {
  if (!isRecord(error)) return null
  const rawCode = typeof error.code === 'string' ? error.code : ''
  const name = typeof error.name === 'string' ? error.name : ''
  if (isPickerProblemCode(rawCode)) return rawCode
  if (rawCode === 'ERR_ABORTED' || rawCode === 'ABORT_ERR' || rawCode === 'cancelled' || name === 'AbortError') {
    return 'CANCELLED'
  }
  if (rawCode === 'ENOENT') return 'OPENCODE_NOT_FOUND'
  if (rawCode === 'ETIMEDOUT' || rawCode === 'timeout' || name === 'TimeoutError' || error.killed === true) {
    return 'OPENCODE_TIMEOUT'
  }
  return null
}

export function problemFromUnknown(error: unknown): PickerProblem {
  if (isRecord(error)) {
    const rawCode = typeof error.code === 'string' ? error.code : ''
    const message = typeof error.message === 'string' ? error.message : undefined
    const code = knownProblemCode(error)
    if (code) return problem(code, isPickerProblemCode(rawCode) ? message : undefined)
    if (message) return problem('UNKNOWN', message)
  }
  return problem('UNKNOWN')
}

export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}
