import { OpenCodeError } from './opencode/errors'
import { isAgentId, isSessionId } from './opencode/client'
import type { OpenCodeService } from './opencode/types'
import type { NativeChatLauncher } from './orca/launcher'
import { isRecord, problem, problemFromUnknown } from './problems'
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
  delay?: (ms: number) => Promise<void>
}

export type LoadOptions = { signal?: AbortSignal }
export type ApplyOutcome = { result: PickerApplyResult; state: PickerState | null }

const CHAT_READ_CONCURRENCY = 4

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

export async function loadPickerState(deps: PickerDeps, options: LoadOptions = {}): Promise<PickerState> {
  const now = deps.now ?? Date.now
  const { host, opencode } = deps
  const signal = options.signal
  let workspace: PickerWorkspace | null = null

  try {
    const context = await host.readContext()
    if (!context?.workspaceId) {
      return emptyState(now(), problem('NO_WORKSPACE'))
    }

    const workspaces = await host.listWorkspaces()
    const row = workspaces.find((item) => item.id === context.workspaceId)
    if (!row) {
      return emptyState(now(), problem('NO_WORKSPACE', 'Workspace не найден в списке Orca.'))
    }

    workspace = {
      id: row.id,
      name: row.name || context.displayName || row.path,
      branch: row.branch ?? context.branch ?? '',
      path: row.path
    }

    if (!isLocalHost(row.hostId)) {
      return emptyState(
        now(),
        problem(
          'REMOTE_WORKSPACE',
          `Workspace на хосте ${row.hostId}. Первая версия плагина работает только с локальными workspace.`
        ),
        workspace
      )
    }

    let error: PickerProblem | null = null
    let chatRows: OrcaAgentRow[] = []
    try {
      chatRows = await host.listAgents(row.id)
    } catch (cause) {
      error = problemFromUnknown(cause)
    }

    const orca = chatsFromOrca(chatRows)
    const chats = orca.chats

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
        agents = toPickerAgents(await opencode.listAgents(workspace.path, { signal }))
      } catch (cause) {
        error = error ?? problemFromUnknown(cause)
      }

      const reads = await mapLimit(
        chats,
        CHAT_READ_CONCURRENCY,
        async (chat) => {
          try {
            const session = await opencode.getSession(chat.sessionId, { signal })
            return { chat, session, error: null as PickerProblem | null }
          } catch (cause) {
            return { chat, session: null, error: problemFromUnknown(cause) }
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
          read.chat.unavailable = true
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

    let storedSelection: unknown = null
    try {
      storedSelection = await host.getStorage(selectionKey(workspace.id))
    } catch {
      storedSelection = null
    }

    let selectedChatId =
      typeof storedSelection === 'string' && chats.some((chat) => chat.sessionId === storedSelection)
        ? storedSelection
        : null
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
  let state = await loadPickerState(deps, options)
  if (!isSessionId(sessionId)) {
    return { ...state, error: problem('INVALID_INPUT', 'Некорректный id сессии.') }
  }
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
  state = {
    ...state,
    selectedChatId: sessionId,
    currentAgentId: selected?.currentAgentId ?? null,
    error: state.error ?? storageError
  }
  return state
}

function wait(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms))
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
    const context = await deps.host.readContext()
    if (!context?.workspaceId) return fail(problem('NO_WORKSPACE'))
    const workspaces = await deps.host.listWorkspaces()
    const row = workspaces.find((item) => item.id === context.workspaceId)
    if (!row) return fail(problem('NO_WORKSPACE', 'Workspace не найден в списке Orca.'))
    if (!isLocalHost(row.hostId)) {
      return fail(
        problem(
          'REMOTE_WORKSPACE',
          `Workspace на хосте ${row.hostId}. Первая версия плагина работает только с локальными workspace.`
        )
      )
    }
    if (!deps.launcher) {
      return fail(problem('LAUNCH_FAILED', 'Запуск нового Native Chat не настроен.'))
    }

    await deps.opencode.version({ signal })
    const agents = await deps.opencode.listAgents(row.path, { signal })
    if (!agents.some((agent) => agent.id === agentId)) {
      return fail(problem('AGENT_NOT_FOUND'))
    }

    const before = await deps.opencode.listSessions(row.path, { signal })
    const beforeIds = new Set(before.map((session) => session.id))

    try {
      await deps.launcher.launch(row.path, { signal })
    } catch (cause) {
      return fail(
        problem(
          'LAUNCH_FAILED',
          cause instanceof Error ? cause.message : 'Orca CLI не открыл новый Native Chat.'
        )
      )
    }

    const pause = deps.delay ?? wait
    const attempts = 40
    let newSessionId: string | null = null
    for (let attempt = 0; attempt < attempts; attempt++) {
      if (signal?.aborted) return fail(problem('CANCELLED'))
      const sessions = await deps.opencode.listSessions(row.path, { signal })
      const fresh = sessions
        .filter((session) => !beforeIds.has(session.id))
        .sort((a, b) => (b.created ?? 0) - (a.created ?? 0))
      if (fresh.length > 0) {
        newSessionId = fresh[0].id
        break
      }
      if (attempt < attempts - 1) await pause(250)
    }
    if (!newSessionId) {
      return fail(
        problem(
          'LAUNCH_FAILED',
          'Новый Native Chat открыт, но его сессия OpenCode не появилась. Закройте лишний чат и попробуйте снова.'
        )
      )
    }

    await deps.opencode.switchAgent(newSessionId, agentId, { signal })
    const confirmed = await deps.opencode.getSession(newSessionId, { signal })
    if (confirmed.agent !== agentId) {
      return fail(
        problem(
          'APPLY_UNCONFIRMED',
          `OpenCode не подтвердил смену агента: сейчас ${confirmed.agent ?? 'агент не выбран'}.`
        )
      )
    }
    return { ok: true, sessionId: newSessionId, agentId: confirmed.agent }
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
    const context = await deps.host.readContext()
    if (!context?.workspaceId) return fail(problem('NO_WORKSPACE'))
    const workspaces = await deps.host.listWorkspaces()
    const row = workspaces.find((item) => item.id === context.workspaceId)
    if (!row) return fail(problem('NO_WORKSPACE', 'Workspace не найден в списке Orca.'))
    if (!isLocalHost(row.hostId)) {
      return fail(
        problem(
          'REMOTE_WORKSPACE',
          `Workspace на хосте ${row.hostId}. Первая версия плагина работает только с локальными workspace.`
        )
      )
    }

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

    await deps.opencode.switchAgent(sessionId, agentId, { signal })
    const confirmed = await deps.opencode.getSession(sessionId, { signal })
    if (confirmed.agent !== agentId) {
      return fail(
        problem(
          'APPLY_UNCONFIRMED',
          `OpenCode не подтвердил смену агента: сейчас ${confirmed.agent ?? 'агент не выбран'}.`
        )
      )
    }

    let state: PickerState | null = null
    try {
      state = await loadPickerState(deps, { signal })
    } catch {
      state = null
    }
    return { result: { ok: true, currentAgentId: confirmed.agent }, state }
  } catch (cause) {
    return fail(cause)
  }
}
