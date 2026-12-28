import { OpenCodeError } from './opencode/errors'
import { isAgentId, isSessionId } from './opencode/client'
import type { OpenCodeService, OpenCodeSession } from './opencode/types'
import type { NativeChatLaunch, NativeChatLauncher } from './orca/launcher'
import { isAbortError, isRecord, problem, problemFromUnknown } from './problems'
import type {
  PickerAgent,
  PickerApplyResult,
  PickerChat,
  PickerProblem,
  PickerStartResult,
  PickerState,
  PickerWorkspace
} from './protocol'

export type WorkspaceContext = {
  workspaceId?: string
  branch: string
  displayName: string
  terminals: { id: string; title?: string }[]
}

export type WorkspaceRow = {
  id: string
  kind: 'worktree' | 'folder'
  name: string
  path: string
  branch: string | null
  hostId: string | null
}

export type OrcaAgentRow = {
  terminalId: string | null
  title: string | null
  agent: string | null
  state: 'working' | 'blocked' | 'waiting' | 'done'
  sessionId?: string | null
}

export interface PickerHost {
  readContext(): Promise<WorkspaceContext | null>
  listWorkspaces(): Promise<WorkspaceRow[]>
  listAgents(workspaceId: string): Promise<OrcaAgentRow[]>
  getStorage(key: string): Promise<unknown>
  setStorage(key: string, value: string): Promise<void>
}

export type PickerDeps = {
  host: PickerHost
  opencode: OpenCodeService
  launcher?: NativeChatLauncher
  now?: () => number
  delay?: (ms: number, signal?: AbortSignal) => Promise<void>
}

export type LoadOptions = { signal?: AbortSignal }
export type ApplyOutcome = { result: PickerApplyResult; state: PickerState | null }

const CHAT_READ_CONCURRENCY = 4
const MAX_CHAT_READS = 25

function selectionKey(workspaceId: string): string {
  return `picker.selectedChat.${workspaceId}`
}

function emptyState(now: number, error: PickerProblem | null, workspace: PickerWorkspace | null = null): PickerState {
  return {
    workspace,
    chats: [],
    agents: [],
    selectedChatId: null,
    currentAgentId: null,
    error,
    opencodeVersion: null,
    ignoredChats: 0,
    updatedAt: now
  }
}

function chatsFromOrca(rows: OrcaAgentRow[]): { chats: PickerChat[]; invalidCount: number } {
  const seen = new Set<string>()
  const chats: PickerChat[] = []
  let invalidCount = 0
  for (const row of rows) {
    if (row.terminalId !== null) continue
    if (row.agent !== 'opencode') continue
    if (!isSessionId(row.sessionId)) {
      invalidCount++
      continue
    }
    if (seen.has(row.sessionId)) continue
    seen.add(row.sessionId)
    chats.push({
      sessionId: row.sessionId,
      title: row.title,
      state: row.state ?? null,
      currentAgentId: null,
      unavailable: false
    })
  }
  return { chats, invalidCount }
}

async function mapLimit<T, R>(
  items: readonly T[],
  limit: number,
  fn: (item: T, index: number) => Promise<R>,
  signal?: AbortSignal
): Promise<R[]> {
  const results: R[] = new Array(items.length)
  let next = 0
  const count = Math.max(1, Math.min(limit, items.length))
  const workers = Array.from({ length: count }, async () => {
    while (true) {
      if (signal?.aborted) throw new OpenCodeError('CANCELLED')
      const index = next++
      if (index >= items.length) return
      results[index] = await fn(items[index], index)
    }
  })
  await Promise.all(workers)
  return results
}

function toPickerAgents(agents: { id: string; name: string; description: string; mode: string }[]): PickerAgent[] {
  return agents.map((agent) => ({
    id: agent.id,
    name: agent.name,
    description: agent.description,
    mode: agent.mode
  }))
}

function isLocalHost(hostId: string | null | undefined): boolean {
  return !hostId || hostId === 'local'
}

type ResolvedWorkspace =
  | { ok: true; row: WorkspaceRow; workspace: PickerWorkspace }
  | { ok: false; workspace: PickerWorkspace | null; error: PickerProblem }

async function resolveLocalWorkspace(host: PickerHost): Promise<ResolvedWorkspace> {
  const context = await host.readContext()
  if (!context?.workspaceId) {
    return { ok: false, workspace: null, error: problem('NO_WORKSPACE') }
  }
  const workspaces = await host.listWorkspaces()
  const row = workspaces.find((item) => item.id === context.workspaceId)
  if (!row) {
    return { ok: false, workspace: null, error: problem('NO_WORKSPACE', 'Workspace не найден в списке Orca.') }
  }
  const workspace: PickerWorkspace = {
    id: row.id,
    name: row.name || context.displayName || row.path,
    branch: row.branch ?? context.branch ?? '',
    path: row.path
  }
  if (!isLocalHost(row.hostId)) {
    return {
      ok: false,
      workspace,
      error: problem(
        'REMOTE_WORKSPACE',
        `Workspace на хосте ${row.hostId}. Первая версия плагина работает только с локальными workspace.`
      )
    }
  }
  return { ok: true, row, workspace }
}

export async function loadPickerState(deps: PickerDeps, options: LoadOptions = {}): Promise<PickerState> {
  const now = deps.now ?? Date.now
  const { host, opencode } = deps
  const signal = options.signal
  let workspace: PickerWorkspace | null = null

  try {
    const resolved = await resolveLocalWorkspace(host)
    if (!resolved.ok) {
      return emptyState(now(), resolved.error, resolved.workspace)
    }
    const { row } = resolved
    workspace = resolved.workspace
    const workspacePath = workspace.path

    let error: PickerProblem | null = null
    let chatRows: OrcaAgentRow[] = []
    try {
      chatRows = await host.listAgents(row.id)
    } catch (cause) {
      error = problemFromUnknown(cause)
    }

    const orca = chatsFromOrca(chatRows)
    const chats = orca.chats

    let storedSelection: unknown = null
    try {
      storedSelection = await host.getStorage(selectionKey(workspace.id))
    } catch {
      storedSelection = null
    }
    const storedChatId =
      typeof storedSelection === 'string' && chats.some((chat) => chat.sessionId === storedSelection)
        ? storedSelection
        : null

    let opencodeVersion: string | null = null
    let agents: PickerAgent[] = []
    let opencodeReady = false

    if (!error) {
      try {
        opencodeVersion = await opencode.version({ signal })
        opencodeReady = true
      } catch (cause) {
        error = problemFromUnknown(cause)
      }
    }

    if (opencodeReady) {
      try {
        agents = toPickerAgents(await opencode.listAgents(workspacePath, { signal }))
      } catch (cause) {
        error = error ?? problemFromUnknown(cause)
      }

      const selectedFirst = storedChatId
        ? [
            ...chats.filter((chat) => chat.sessionId === storedChatId),
            ...chats.filter((chat) => chat.sessionId !== storedChatId)
          ]
        : chats
      const reads = await mapLimit(
        selectedFirst.slice(0, MAX_CHAT_READS),
        CHAT_READ_CONCURRENCY,
        async (chat) => {
          try {
            const session = await opencode.getSession(chat.sessionId, { signal, directory: workspacePath })
            return { chat, session, error: null as PickerProblem | null }
          } catch (cause) {
            const issue = problemFromUnknown(cause)
            if (issue.code === 'CANCELLED') throw new OpenCodeError('CANCELLED')
            return { chat, session: null, error: issue }
          }
        },
        signal
      )

      for (const read of reads) {
        if (read.session) {
          read.chat.currentAgentId = read.session.agent
          read.chat.title = read.session.title ?? read.chat.title
          read.chat.unavailable = false
        } else {
          read.chat.unavailable = read.error?.code === 'SESSION_NOT_FOUND'
          if (read.error && read.error.code !== 'SESSION_NOT_FOUND' && !error) {
            error = read.error
          }
        }
      }
    }

    if (!error && chats.length === 0 && orca.invalidCount > 0) {
      error = problem(
        'CHAT_SESSION_ID_UNSUPPORTED',
        'Orca вернула Native Chat без идентификатора сессии OpenCode вида ses_...'
      )
    }

    let selectedChatId = storedChatId
    if (!selectedChatId && chats.length === 1) selectedChatId = chats[0].sessionId
    const selected = chats.find((chat) => chat.sessionId === selectedChatId) ?? null

    return {
      workspace,
      chats,
      agents,
      selectedChatId,
      currentAgentId: selected?.currentAgentId ?? null,
      error,
      opencodeVersion,
      ignoredChats: orca.invalidCount,
      updatedAt: now()
    }
  } catch (cause) {
    return emptyState(now(), problemFromUnknown(cause), workspace)
  }
}

export async function selectChat(
  deps: PickerDeps,
  sessionId: string,
  options: LoadOptions = {}
): Promise<PickerState> {
  if (!isSessionId(sessionId)) {
    return emptyState((deps.now ?? Date.now)(), problem('INVALID_INPUT', 'Некорректный id сессии.'))
  }
  const state = await loadPickerState(deps, options)
  if (!state.workspace) return state
  if (!state.chats.some((chat) => chat.sessionId === sessionId)) {
    return {
      ...state,
      error: problem('INVALID_INPUT', 'Этот Native Chat не найден в текущем workspace.')
    }
  }

  let storageError: PickerProblem | null = null
  try {
    await deps.host.setStorage(selectionKey(state.workspace.id), sessionId)
  } catch (cause) {
    storageError = problemFromUnknown(cause)
  }

  const selected = state.chats.find((chat) => chat.sessionId === sessionId) ?? null
  if (
    selected &&
    selected.currentAgentId === null &&
    !selected.unavailable &&
    state.opencodeVersion
  ) {
    try {
      const session = await deps.opencode.getSession(sessionId, {
        signal: options.signal,
        directory: state.workspace.path
      })
      selected.currentAgentId = session.agent
      selected.title = session.title ?? selected.title
    } catch (cause) {
      const issue = problemFromUnknown(cause)
      if (issue.code === 'SESSION_NOT_FOUND') selected.unavailable = true
      else if (issue.code !== 'CANCELLED') storageError = storageError ?? issue
    }
  }

  return {
    ...state,
    selectedChatId: sessionId,
    currentAgentId: selected?.currentAgentId ?? null,
    error: storageError ?? state.error,
    updatedAt: (deps.now ?? Date.now)()
  }
}

async function confirmAgentSwitch(
  deps: PickerDeps,
  sessionId: string,
  agentId: string,
  directory: string
): Promise<{ confirmed: boolean; session: OpenCodeSession | null }> {
  const pause = deps.delay ?? wait
  let session: OpenCodeSession | null = null
  let retried = false
  for (let attempt = 0; attempt < 5; attempt++) {
    session = await deps.opencode.getSession(sessionId, { directory })
    if (session.agent === agentId) return { confirmed: true, session }
    if (!retried && attempt >= 1) {
      retried = true
      await deps.opencode.switchAgent(sessionId, agentId, { directory })
    }
    if (attempt < 4) await pause(150)
  }
  return { confirmed: false, session }
}

function wait(ms: number, signal?: AbortSignal): Promise<void> {
  const { promise, resolve, reject } = Promise.withResolvers<void>()
  if (signal?.aborted) {
    reject(new OpenCodeError('CANCELLED'))
    return promise
  }
  const onAbort = () => {
    clearTimeout(timer)
    reject(new OpenCodeError('CANCELLED'))
  }
  const timer = setTimeout(() => {
    signal?.removeEventListener('abort', onAbort)
    resolve()
  }, ms)
  signal?.addEventListener('abort', onAbort, { once: true })
  return promise
}

export async function startChat(
  deps: PickerDeps,
  input: unknown,
  options: LoadOptions = {}
): Promise<PickerStartResult> {
  const signal = options.signal
  if (!isRecord(input) || !isAgentId(input.agentId)) {
    const issue = problem('INVALID_INPUT', 'Нужен корректный agentId.')
    return { ok: false, errorCode: issue.code, message: issue.message }
  }
  const agentId = input.agentId
  const fail = (cause: PickerProblem): PickerStartResult => ({
    ok: false,
    errorCode: cause.code,
    message: cause.message
  })

  try {
    const resolved = await resolveLocalWorkspace(deps.host)
    if (!resolved.ok) return fail(resolved.error)
    const { row } = resolved
    if (!deps.launcher) {
      return fail(problem('LAUNCH_FAILED', 'Запуск нового Native Chat не настроен.'))
    }

    await deps.opencode.version({ signal })
    const agents = await deps.opencode.listAgents(row.path, { signal })
    if (!agents.some((agent) => agent.id === agentId)) {
      return fail(problem('AGENT_NOT_FOUND'))
    }

    const before = await deps.opencode.listSessions(row.path, { signal, directory: row.path })
    const beforeIds = new Set(before.map((session) => session.id))

    let launch: NativeChatLaunch
    try {
      launch = await deps.launcher.launch(row.path, { signal })
    } catch (cause) {
      if (signal?.aborted || isAbortError(cause)) return fail(problem('CANCELLED'))
      return fail(
        problem(
          'LAUNCH_FAILED',
          cause instanceof Error ? cause.message : 'Orca CLI не открыл новый Native Chat.'
        )
      )
    }
    if (!launch.orcaSessionId.trim()) {
      return fail(problem('LAUNCH_FAILED', 'Orca CLI не вернула идентификатор открытого чата.'))
    }

    const pause = deps.delay ?? wait
    const attempts = 40
    const freshFrom = (sessions: { id: string; created: number | null }[]) =>
      sessions
        .filter((session) => !beforeIds.has(session.id))
        .sort((a, b) => (b.created ?? 0) - (a.created ?? 0))
    let candidate: string | null = null
    for (let attempt = 0; attempt < attempts; attempt++) {
      if (signal?.aborted) return fail(problem('CANCELLED'))
      const fresh = freshFrom(
        await deps.opencode.listSessions(row.path, { signal, directory: row.path })
      )
      if (fresh.length > 1) {
        return fail(
          problem(
            'LAUNCH_FAILED',
            'После запуска появилось несколько новых сессий OpenCode. Не переключаю агента, чтобы не изменить чужой чат.'
          )
        )
      }
      if (fresh.length === 1) {
        candidate = fresh[0].id
        break
      }
      if (attempt < attempts - 1) await pause(250, signal)
    }
    if (!candidate) {
      return fail(
        problem(
          'LAUNCH_FAILED',
          'Новый Native Chat открыт, но его сессия OpenCode не появилась. Закройте лишний чат и попробуйте снова.'
        )
      )
    }

    await pause(250, signal)
    const confirmedFresh = freshFrom(
      await deps.opencode.listSessions(row.path, { signal, directory: row.path })
    )
    if (confirmedFresh.length !== 1 || confirmedFresh[0].id !== candidate) {
      return fail(
        problem(
          'LAUNCH_FAILED',
          'Не удалось однозначно определить сессию нового чата OpenCode: появились другие новые сессии. Закройте лишний чат и попробуйте снова.'
        )
      )
    }
    const newSessionId = candidate

    await deps.opencode.switchAgent(newSessionId, agentId, { signal, directory: row.path })
    const confirmation = await confirmAgentSwitch(deps, newSessionId, agentId, row.path)
    if (!confirmation.confirmed || !confirmation.session) {
      return fail(
        problem(
          'APPLY_UNCONFIRMED',
          `OpenCode не подтвердил смену агента: сейчас ${confirmation.session?.agent ?? 'агент не выбран'}.`
        )
      )
    }
    return { ok: true, sessionId: newSessionId, agentId }
  } catch (cause) {
    const issue = problemFromUnknown(cause)
    return { ok: false, errorCode: issue.code, message: issue.message }
  }
}

export async function applyAgent(
  deps: PickerDeps,
  input: unknown,
  options: LoadOptions = {}
): Promise<ApplyOutcome> {
  const signal = options.signal
  if (!isRecord(input) || !isSessionId(input.sessionId) || !isAgentId(input.agentId)) {
    return {
      result: {
        ok: false,
        errorCode: 'INVALID_INPUT',
        message: problem('INVALID_INPUT', 'Нужны корректные sessionId и agentId.').message
      },
      state: null
    }
  }
  const sessionId = input.sessionId
  const agentId = input.agentId

  const fail = (cause: unknown): ApplyOutcome => {
    const issue = problemFromUnknown(cause)
    return { result: { ok: false, errorCode: issue.code, message: issue.message }, state: null }
  }

  try {
    const resolved = await resolveLocalWorkspace(deps.host)
    if (!resolved.ok) return fail(resolved.error)
    const { row } = resolved

    await deps.opencode.version({ signal })
    const orcaRows = await deps.host.listAgents(row.id)
    const { chats } = chatsFromOrca(orcaRows)
    if (!chats.some((chat) => chat.sessionId === sessionId)) {
      return fail(problem('SESSION_NOT_FOUND', 'Этот Native Chat не найден в текущем workspace.'))
    }

    const agents = await deps.opencode.listAgents(row.path, { signal })
    if (!agents.some((agent) => agent.id === agentId)) {
      return fail(problem('AGENT_NOT_FOUND'))
    }

    await deps.opencode.switchAgent(sessionId, agentId, { signal, directory: row.path })
    const confirmation = await confirmAgentSwitch(deps, sessionId, agentId, row.path)
    if (!confirmation.confirmed || !confirmation.session) {
      return fail(
        problem(
          'APPLY_UNCONFIRMED',
          `OpenCode не подтвердил смену агента: сейчас ${confirmation.session?.agent ?? 'агент не выбран'}.`
        )
      )
    }

    const state = await loadPickerState(deps)
    return { result: { ok: true, currentAgentId: agentId }, state }
  } catch (cause) {
    return fail(cause)
  }
}
