import { execFile } from 'node:child_process'
import { accessSync, constants, existsSync } from 'node:fs'
import { delimiter, join } from 'node:path'

const LAUNCH_TIMEOUT_MS = 20_000
const MAX_BUFFER = 1024 * 1024

export type NativeChatLaunch = {
  orcaSessionId: string
}

export interface NativeChatLauncher {
  launch(directory: string, options?: { signal?: AbortSignal }): Promise<NativeChatLaunch>
}

type ExecOutcome = { stdout: string; stderr: string }

function isExecutable(path: string): boolean {
  try {
    if (!existsSync(path)) return false
    accessSync(path, constants.X_OK)
    return true
  } catch {
    return false
  }
}

export function resolveOrcaBinary(): string {
  const fromEnv = process.env.ORCA_BIN?.trim()
  if (fromEnv) return fromEnv
  const pathDirs = (process.env.PATH ?? '').split(delimiter).filter(Boolean)
  const candidates = [
    ...pathDirs.map((dir) => join(dir, 'orca')),
    '/Applications/Orca.app/Contents/Resources/bin/orca',
    '/usr/local/bin/orca',
    join(process.env.HOME ?? '', '.local', 'bin', 'orca')
  ]
  for (const candidate of candidates) {
    if (candidate && isExecutable(candidate)) return candidate
  }
  return 'orca'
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
    throw new Error('Orca CLI не смог открыть Native Chat.')
  }
  const outcome = (result as Record<string, unknown>).outcome
  if (typeof outcome !== 'object' || outcome === null) {
    throw new Error('В ответе Orca CLI нет результата запуска.')
  }
  const record = outcome as Record<string, unknown>
  if (record.kind !== 'structured' || typeof record.sessionId !== 'string') {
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
