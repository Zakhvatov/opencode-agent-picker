import { execFile, spawn } from 'node:child_process'
import { accessSync, constants, existsSync } from 'node:fs'
import { homedir } from 'node:os'
import { delimiter, join } from 'node:path'
import { OpenCodeError, toOpenCodeProblem } from './errors'
import type {
  AgentChangeEvent,
  CallOptions,
  OpenCodeAgent,
  OpenCodeService,
  OpenCodeSession,
  OpenCodeSessionSummary
} from './types'

const API_TIMEOUT_MS = 12_000
const VERSION_TIMEOUT_MS = 5_000
const MAX_BUFFER = 2 * 1024 * 1024
const SESSION_ID = /^ses[A-Za-z0-9_-]{1,500}$/
const VERSION = /v?(\d+)\.(\d+)\.(\d+)/

type ExecResult = { stdout: string; stderr: string }
type ExecError = {
  code?: string | number | null
  name?: string
  killed?: boolean
  message?: string
  stdout?: string
  stderr?: string
}
export type ExecFileFn = (
  file: string,
  args: readonly string[],
  options: {
    timeout: number
    maxBuffer: number
    encoding: 'utf8'
    signal?: AbortSignal
    cwd?: string
  }
) => Promise<ExecResult>
type SpawnFn = typeof spawn

export type OpenCodeClientOptions = {
  binary?: string
  exec?: ExecFileFn
  spawnProcess?: SpawnFn
  apiTimeoutMs?: number
}

function normalizeError(error: unknown): ExecError {
  if (typeof error === 'object' && error !== null) return error as ExecError
  return { message: String(error) }
}

function isJsonRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

const defaultExec: ExecFileFn = (file, args, options) =>
  new Promise((resolve, reject) => {
    execFile(
      file,
      args,
      { ...options, windowsHide: true },
      (error, stdout, stderr) => {
        if (error) {
          const info = error as ExecError
          info.stdout = stdout
          info.stderr = stderr
          reject(info)
          return
        }
        resolve({ stdout, stderr })
      }
    )
  })

function parseJson(stdout: string): unknown {
  try {
    return JSON.parse(stdout) as unknown
  } catch {
    throw new OpenCodeError('BAD_RESPONSE', 'OpenCode вернул не JSON.')
  }
}

function isExecutable(path: string): boolean {
  try {
    if (!existsSync(path)) return false
    accessSync(path, constants.X_OK)
    return true
  } catch {
    return false
  }
}

/** Finds the CLI even when the GUI app starts the worker with a short PATH. */
export function resolveOpenCodeBinary(): string {
  const fromEnv = process.env.OPENCODE_BIN?.trim()
  if (fromEnv) return fromEnv

  const pathDirs = (process.env.PATH ?? '').split(delimiter).filter(Boolean)
  const candidates = [
    ...pathDirs.map((dir) => join(dir, 'opencode')),
    '/opt/homebrew/bin/opencode',
    '/usr/local/bin/opencode',
    join(homedir(), '.opencode', 'bin', 'opencode'),
    join(homedir(), '.local', 'bin', 'opencode')
  ]
  for (const candidate of candidates) {
    if (isExecutable(candidate)) return candidate
  }
  return 'opencode'
}

export function parseVersion(output: string): string {
  const match = VERSION.exec(output)
  if (!match) {
    throw new OpenCodeError('BAD_RESPONSE', 'Не удалось прочитать версию OpenCode.')
  }
  return `${match[1]}.${match[2]}.${match[3]}`
}

function assertSupportedVersion(version: string): void {
  const major = Number(version.split('.')[0])
  if (!Number.isFinite(major) || major < 2) {
    throw new OpenCodeError(
      'OPENCODE_UNSUPPORTED',
      `Нужен OpenCode 2.x, установлен ${version}.`
    )
  }
}

export function isSessionId(value: unknown): value is string {
  return typeof value === 'string' && SESSION_ID.test(value)
}

export function isAgentId(value: unknown): value is string {
  return (
    typeof value === 'string' &&
    value.length > 0 &&
    value.length <= 200 &&
    value === value.trim() &&
    !/[\u0000-\u001f\u007f]/.test(value)
  )
}

function normalizeAgent(item: unknown): OpenCodeAgent | null {
  if (!isJsonRecord(item)) return null
  if (typeof item.id !== 'string' || !isAgentId(item.id)) return null
  if (item.hidden === true) return null
  if (item.mode === 'subagent') return null
  const name = typeof item.name === 'string' && item.name.trim() ? item.name.trim() : item.id
  const description = typeof item.description === 'string' ? item.description : ''
  const mode = typeof item.mode === 'string' ? item.mode : 'primary'
  return { id: item.id, name, description, mode }
}

function normalizeSession(item: unknown, expectedId: string): OpenCodeSession {
  if (!isJsonRecord(item) || item.id !== expectedId) {
    throw new OpenCodeError('BAD_RESPONSE', 'OpenCode вернул не ту сессию.')
  }
  return {
    id: expectedId,
    agent: typeof item.agent === 'string' && item.agent ? item.agent : null,
    title: typeof item.title === 'string' && item.title.trim() ? item.title.trim() : null
  }
}

function dataOf(response: unknown): unknown {
  if (!isJsonRecord(response)) {
    throw new OpenCodeError('BAD_RESPONSE', 'OpenCode вернул не объект.')
  }
  return response.data
}

function errorFromExec(error: unknown): OpenCodeError {
  if (error instanceof OpenCodeError) return error
  const info = normalizeError(error)
  const stdout = typeof info.stdout === 'string' ? info.stdout : ''
  const stderr = typeof info.stderr === 'string' ? info.stderr : ''
  let upstreamMessage = ''
  if (stdout.trim().startsWith('{')) {
    try {
      const body = JSON.parse(stdout) as unknown
      if (isJsonRecord(body)) {
        if (typeof body.message === 'string') upstreamMessage = body.message
        if (body._tag === 'SessionNotFoundError') {
          return new OpenCodeError('SESSION_NOT_FOUND')
        }
      }
    } catch {
      // Keep the generic mapping below.
    }
  }
  if (/SessionNotFound|Session not found/i.test(`${stdout}\n${stderr}`)) {
    return new OpenCodeError('SESSION_NOT_FOUND')
  }
  const code = toOpenCodeProblem(info)
  if (
    code.code === 'OPENCODE_NOT_FOUND' ||
    code.code === 'CANCELLED' ||
    code.code === 'OPENCODE_TIMEOUT'
  ) {
    return new OpenCodeError(code.code)
  }
  return new OpenCodeError(
    code.code,
    upstreamMessage ? upstreamMessage.slice(0, 300) : 'OpenCode CLI завершился с ошибкой.'
  )
}

/** Parses one SSE line from `/api/event`. Returns null for everything else. */
export function parseAgentEventLine(line: string): AgentChangeEvent | null {
  const trimmed = line.trim()
  if (!trimmed.startsWith('data:')) return null
  const payload = trimmed.slice(5).trim()
  if (!payload.startsWith('{')) return null
  try {
    const event = JSON.parse(payload) as unknown
    if (!isJsonRecord(event) || event.type !== 'session.agent.selected') return null
    const data = event.data
    if (!isJsonRecord(data)) return null
    if (!isSessionId(data.sessionID) || !isAgentId(data.agent)) return null
    return { sessionId: data.sessionID, agentId: data.agent }
  } catch {
    return null
  }
}

export class OpenCodeClient implements OpenCodeService {
  private readonly binary: string
  private readonly exec: ExecFileFn
  private readonly spawnProcess: SpawnFn
  private readonly apiTimeoutMs: number
  private versionPromise: Promise<string> | null = null

  constructor(options: OpenCodeClientOptions = {}) {
    this.binary = options.binary ?? resolveOpenCodeBinary()
    this.exec = options.exec ?? defaultExec
    this.spawnProcess = options.spawnProcess ?? spawn
    this.apiTimeoutMs = options.apiTimeoutMs ?? API_TIMEOUT_MS
  }

  private async run(
    args: readonly string[],
    timeout: number,
    options?: CallOptions & { cwd?: string }
  ): Promise<ExecResult> {
    if (options?.signal?.aborted) throw new OpenCodeError('CANCELLED')
    try {
      return await this.exec(this.binary, args, {
        timeout,
        maxBuffer: MAX_BUFFER,
        encoding: 'utf8',
        signal: options?.signal,
        cwd: options?.cwd
      })
    } catch (error) {
      throw errorFromExec(error)
    }
  }

  async version(options?: CallOptions): Promise<string> {
    if (!this.versionPromise) {
      this.versionPromise = this.run(['--version'], VERSION_TIMEOUT_MS, options)
        .then((result) => {
          const version = parseVersion(result.stdout)
          assertSupportedVersion(version)
          return version
        })
        .catch((error: unknown) => {
          this.versionPromise = null
          throw error
        })
    }
    return this.versionPromise
  }

  async listAgents(directory: string, options?: CallOptions): Promise<OpenCodeAgent[]> {
    if (!directory || directory.length > 32 * 1024 || directory.includes('\u0000')) {
      throw new OpenCodeError('INVALID_INPUT', 'Некорректный путь workspace.')
    }
    // `/api/agent` on the shared service answers with the server directory's config and
    // misses project agents. Running `debug agents` with the workspace as cwd reads the
    // project's own `.opencode/agents` and opencode.json.
    const result = await this.run(['debug', 'agents'], this.apiTimeoutMs, {
      ...options,
      cwd: directory
    })
    const parsed = parseJson(result.stdout)
    if (!Array.isArray(parsed)) {
      throw new OpenCodeError('BAD_RESPONSE', 'В ответе debug agents нет массива агентов.')
    }
    const seen = new Set<string>()
    const agents: OpenCodeAgent[] = []
    for (const item of parsed) {
      const agent = normalizeAgent(item)
      if (!agent || seen.has(agent.id)) continue
      seen.add(agent.id)
      agents.push(agent)
    }
    return agents
  }

  async getSession(sessionId: string, options?: CallOptions): Promise<OpenCodeSession> {
    if (!isSessionId(sessionId)) throw new OpenCodeError('INVALID_INPUT', 'Некорректный id сессии.')
    const result = await this.run(
      ['api', 'GET', `/api/session/${encodeURIComponent(sessionId)}`],
      this.apiTimeoutMs,
      options
    )
    return normalizeSession(dataOf(parseJson(result.stdout)), sessionId)
  }

  async listSessions(
    directory: string,
    options?: CallOptions
  ): Promise<OpenCodeSessionSummary[]> {
    if (!directory || directory.length > 32 * 1024 || directory.includes('\u0000')) {
      throw new OpenCodeError('INVALID_INPUT', 'Некорректный путь workspace.')
    }
    const result = await this.run(['api', 'GET', '/api/session'], this.apiTimeoutMs, options)
    const response = parseJson(result.stdout)
    if (!isJsonRecord(response) || !Array.isArray(response.data)) {
      throw new OpenCodeError('BAD_RESPONSE', 'В ответе /api/session нет массива data.')
    }
    const sessions: OpenCodeSessionSummary[] = []
    for (const item of response.data) {
      if (!isJsonRecord(item) || !isSessionId(item.id)) continue
      const location = isJsonRecord(item.location) ? item.location : null
      if (!location || location.directory !== directory) continue
      const time = isJsonRecord(item.time) ? item.time : null
      sessions.push({
        id: item.id,
        agent: typeof item.agent === 'string' && item.agent ? item.agent : null,
        title: typeof item.title === 'string' && item.title.trim() ? item.title.trim() : null,
        created: time && typeof time.created === 'number' ? time.created : null
      })
    }
    sessions.sort((a, b) => (b.created ?? 0) - (a.created ?? 0))
    return sessions
  }

  async switchAgent(sessionId: string, agentId: string, options?: CallOptions): Promise<void> {
    if (!isSessionId(sessionId)) throw new OpenCodeError('INVALID_INPUT', 'Некорректный id сессии.')
    if (!isAgentId(agentId)) throw new OpenCodeError('INVALID_INPUT', 'Некорректный id агента.')
    await this.run(
      [
        'api',
        'POST',
        `/api/session/${encodeURIComponent(sessionId)}/agent`,
        '--data',
        JSON.stringify({ agent: agentId })
      ],
      this.apiTimeoutMs,
      options
    )
  }

  watchAgentEvents(onChange: (event: AgentChangeEvent) => void): { dispose(): void } {
    let disposed = false
    let child: ReturnType<SpawnFn> | null = null
    let retryTimer: ReturnType<typeof setTimeout> | null = null
    let buffer = ''

    const scheduleRetry = () => {
      if (disposed || retryTimer) return
      retryTimer = setTimeout(() => {
        retryTimer = null
        start()
      }, 5_000)
    }

    const start = () => {
      if (disposed) return
      buffer = ''
      try {
        child = this.spawnProcess(this.binary, ['api', 'GET', '/api/event'], {
          env: process.env,
          windowsHide: true
        })
      } catch {
        scheduleRetry()
        return
      }
      child.stdout?.on('data', (chunk: unknown) => {
        buffer += String(chunk)
        if (buffer.length > 512 * 1024) buffer = buffer.slice(-256 * 1024)
        let newline = buffer.indexOf('\n')
        while (newline >= 0) {
          const line = buffer.slice(0, newline)
          buffer = buffer.slice(newline + 1)
          const event = parseAgentEventLine(line)
          if (event) onChange(event)
          newline = buffer.indexOf('\n')
        }
      })
      child.on('error', () => {
        child = null
        scheduleRetry()
      })
      child.on('exit', () => {
        child = null
        scheduleRetry()
      })
    }

    start()
    return {
      dispose() {
        disposed = true
        if (retryTimer) clearTimeout(retryTimer)
        retryTimer = null
        if (child) {
          try {
            child.kill()
          } catch {
            // The stream may already be closed.
          }
          child = null
        }
      }
    }
  }
}
