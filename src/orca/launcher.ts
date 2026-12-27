import { execFile } from 'node:child_process'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { resolveExecutable } from '../binary'

const LAUNCH_TIMEOUT_MS = 20_000
const MAX_BUFFER = 1024 * 1024

export type NativeChatLaunch = {
  orcaSessionId: string
}

export interface NativeChatLauncher {
  launch(directory: string, options?: { signal?: AbortSignal }): Promise<NativeChatLaunch>
}

type ExecOutcome = { stdout: string; stderr: string }

export function resolveOrcaBinary(): string {
  return resolveExecutable('ORCA_BIN', 'orca', [
    '/Applications/Orca.app/Contents/Resources/bin/orca',
    '/usr/local/bin/orca',
    join(homedir(), '.local', 'bin', 'orca')
  ])
}

function execOrca(
  binary: string,
  args: readonly string[],
  options: { signal?: AbortSignal }
): Promise<ExecOutcome> {
  return new Promise((resolve, reject) => {
    execFile(
      binary,
      args,
      {
        timeout: LAUNCH_TIMEOUT_MS,
        maxBuffer: MAX_BUFFER,
        encoding: 'utf8',
        signal: options.signal,
        windowsHide: true
      },
      (error, stdout, stderr) => {
        if (error) {
          reject(error)
          return
        }
        resolve({ stdout, stderr })
      }
    )
  })
}

function launchFailureDetail(response: Record<string, unknown>): string {
  const direct = [response.message, response.error, response.reason].find(
    (value): value is string => typeof value === 'string' && value.trim().length > 0
  )
  if (direct) return direct.trim().slice(0, 300)
  const nested = response.error
  if (typeof nested === 'object' && nested !== null && !Array.isArray(nested)) {
    const message = (nested as Record<string, unknown>).message
    if (typeof message === 'string' && message.trim()) return message.trim().slice(0, 300)
  }
  return ''
}

function parseLaunchResult(stdout: string): NativeChatLaunch {
  let parsed: unknown
  try {
    parsed = JSON.parse(stdout) as unknown
  } catch {
    throw new Error('Orca CLI вернул не JSON при запуске чата.')
  }
  if (typeof parsed !== 'object' || parsed === null) {
    throw new Error('Orca CLI вернул неожиданный ответ при запуске чата.')
  }
  const response = parsed as Record<string, unknown>
  const result = response.result
  if (response.ok !== true || typeof result !== 'object' || result === null) {
    const detail = launchFailureDetail(response)
    throw new Error(
      detail ? `Orca CLI не смог открыть Native Chat: ${detail}` : 'Orca CLI не смог открыть Native Chat.'
    )
  }
  const outcome = (result as Record<string, unknown>).outcome
  if (typeof outcome !== 'object' || outcome === null) {
    throw new Error('В ответе Orca CLI нет результата запуска.')
  }
  const record = outcome as Record<string, unknown>
  if (
    record.kind !== 'structured' ||
    typeof record.sessionId !== 'string' ||
    !record.sessionId.trim()
  ) {
    throw new Error('Orca открыла чат не как Native Chat OpenCode.')
  }
  return { orcaSessionId: record.sessionId }
}

export class OrcaCliLauncher implements NativeChatLauncher {
  private readonly binary: string
  private readonly run: typeof execOrca

  constructor(options: { binary?: string; run?: typeof execOrca } = {}) {
    this.binary = options.binary ?? resolveOrcaBinary()
    this.run = options.run ?? execOrca
  }

  async launch(directory: string, options: { signal?: AbortSignal } = {}): Promise<NativeChatLaunch> {
    if (!directory || directory.includes('\u0000')) {
      throw new Error('Некорректный путь workspace для запуска чата.')
    }
    const args = [
      'agent',
      'launch',
      '--agent',
      'opencode',
      '--surface',
      'chat',
      '--focus',
      '--worktree',
      `path:${directory}`,
      '--json'
    ]
    try {
      const result = await this.run(this.binary, args, { signal: options.signal })
      return parseLaunchResult(result.stdout)
    } catch (error) {
      if (error instanceof Error) throw error
      throw new Error('Не удалось запустить orca agent launch.')
    }
  }
}
