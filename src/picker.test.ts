import { assert, test } from 'orca/testing'
import { OpenCodeError } from './opencode/errors'
import type { OpenCodeService, OpenCodeSessionSummary } from './opencode/types'
import { applyAgent, loadPickerState, selectChat, startChat } from './picker'
import type { PickerHost, OrcaAgentRow, WorkspaceContext, WorkspaceRow } from './picker'

const NOW = 1_700_000_000_000
const PATH = '/Users/me/project'
const CONTEXT: WorkspaceContext = {
  workspaceId: 'ws-1',
  branch: 'main',
  displayName: 'Project',
  terminals: []
}
const WORKSPACE: WorkspaceRow = {
  id: 'ws-1',
  kind: 'worktree',
  name: 'Project',
  path: PATH,
  branch: 'main',
  hostId: 'local'
}

function nativeChat(sessionId: string | null | undefined, extra: Partial<OrcaAgentRow> = {}): OrcaAgentRow {
  return {
    terminalId: null,
    title: null,
    agent: 'opencode',
    state: 'done',
    sessionId,
    ...extra
  }
}

function makeHost(overrides: {
  context?: WorkspaceContext | null
  workspaces?: WorkspaceRow[]
  agents?: OrcaAgentRow[]
  stored?: Record<string, unknown>
} = {}) {
  const storage = new Map<string, string>(Object.entries(overrides.stored ?? {}) as [string, string][])
  const calls = { readContext: 0, listWorkspaces: 0, listAgents: 0, setStorage: [] as [string, string][] }
  const host: PickerHost = {
    async readContext() {
      calls.readContext++
      return overrides.context === undefined ? CONTEXT : overrides.context
    },
    async listWorkspaces() {
      calls.listWorkspaces++
      return overrides.workspaces ?? [WORKSPACE]
    },
    async listAgents() {
      calls.listAgents++
      return overrides.agents ?? [nativeChat('ses_abc')]
    },
    async getStorage(key) {
      return storage.get(key) ?? null
    },
    async setStorage(key, value) {
      calls.setStorage.push([key, value])
      storage.set(key, value)
    }
  }
  return { host, calls, storage }
}

function makeOpenCode(options: {
  version?: string | Error
  agents?: { id: string; name: string; description: string; mode: string }[] | Error
  sessions?: Record<string, { id: string; agent: string | null; title: string | null } | Error>
  sessionReader?: (sessionId: string) => { id: string; agent: string | null; title: string | null } | Error
  onSwitch?: (sessionId: string, agentId: string) => void
  switchError?: Error
  sessionList?: OpenCodeSessionSummary[] | (() => OpenCodeSessionSummary[])
} = {}) {
  const calls = {
    version: 0,
    listAgents: [] as string[],
    getSession: [] as string[],
    listSessions: [] as string[],
    switchAgent: [] as [string, string][]
  }
  const service: OpenCodeService = {
    async version() {
      calls.version++
      if (options.version instanceof Error) throw options.version
      return options.version ?? '2.6.7'
    },
    async listAgents(directory) {
      calls.listAgents.push(directory)
      if (options.agents instanceof Error) throw options.agents
      return (
        options.agents ?? [
          { id: 'build', name: 'Build', description: 'Default', mode: 'primary' },
          { id: 'plan', name: 'Plan', description: 'Plan only', mode: 'primary' }
        ]
      )
    },
    async getSession(sessionId, sessionOptions) {
      calls.getSession.push(sessionOptions?.directory ? `${sessionId}@${sessionOptions.directory}` : sessionId)
      const value = options.sessionReader
        ? options.sessionReader(sessionId)
        : options.sessions?.[sessionId]
      if (value instanceof Error) throw value
      if (!value) throw new OpenCodeError('SESSION_NOT_FOUND')
      return value
    },
    async listSessions(directory) {
      calls.listSessions.push(directory)
      return typeof options.sessionList === 'function'
        ? options.sessionList()
        : (options.sessionList ?? [])
    },
    async switchAgent(sessionId, agentId) {
      calls.switchAgent.push([sessionId, agentId])
      if (options.switchError) throw options.switchError
      options.onSwitch?.(sessionId, agentId)
    }
  }
  return { service, calls }
}

test('loads a local workspace, its Native Chat and the selected agent', async () => {
  const { host } = makeHost({
    agents: [
      nativeChat('ses_abc'),
      { terminalId: 'term-1', title: 'Terminal', agent: 'opencode', state: 'done', sessionId: 'ses_term' },
      nativeChat('ses_other', { agent: 'other' }),
      nativeChat(null)
    ]
  })
  const { service, calls } = makeOpenCode({
    sessions: { ses_abc: { id: 'ses_abc', agent: 'build', title: 'Chat title' } }
  })
  const state = await loadPickerState({ host, opencode: service, now: () => NOW })

  assert.deepEqual(state.workspace, { id: 'ws-1', name: 'Project', branch: 'main', path: PATH })
  assert.deepEqual(state.chats, [
    {
      sessionId: 'ses_abc',
      title: 'Chat title',
      state: 'done',
      currentAgentId: 'build',
      unavailable: false
    }
  ])
  assert.deepEqual(state.agents.map((agent) => agent.id), ['build', 'plan'])
  assert.equal(state.selectedChatId, 'ses_abc')
  assert.equal(state.currentAgentId, 'build')
  assert.equal(state.error, null)
  assert.equal(state.opencodeVersion, '2.6.7')
  assert.equal(state.updatedAt, NOW)
  assert.deepEqual(calls.listAgents, [PATH])
  assert.deepEqual(calls.getSession, [`ses_abc@${PATH}`])
})

test('multiple chats need a stored selection and fall back safely', async () => {
  const chats = [nativeChat('ses_abc'), nativeChat('ses_def')]
  const sessions = {
    ses_abc: { id: 'ses_abc', agent: 'build', title: null },
    ses_def: { id: 'ses_def', agent: 'plan', title: null }
  }
  const noSelection = await loadPickerState({
    host: makeHost({ agents: chats }).host,
    opencode: makeOpenCode({ sessions }).service,
    now: () => NOW
  })
  assert.equal(noSelection.selectedChatId, null)
  assert.equal(noSelection.currentAgentId, null)

  const stored = await loadPickerState({
    host: makeHost({ agents: chats, stored: { 'picker.selectedChat.ws-1': 'ses_def' } }).host,
    opencode: makeOpenCode({ sessions }).service,
    now: () => NOW
  })
  assert.equal(stored.selectedChatId, 'ses_def')
  assert.equal(stored.currentAgentId, 'plan')

  const stale = await loadPickerState({
    host: makeHost({ agents: chats, stored: { 'picker.selectedChat.ws-1': 'ses_gone' } }).host,
    opencode: makeOpenCode({ sessions }).service,
    now: () => NOW
  })
  assert.equal(stale.selectedChatId, null)
})

test('remote workspace is rejected before OpenCode is called', async () => {
  const host = makeHost({
    workspaces: [{ ...WORKSPACE, hostId: 'ssh:box' }]
  })
  const { service, calls } = makeOpenCode()
  const state = await loadPickerState({ host: host.host, opencode: service, now: () => NOW })
  assert.equal(state.error?.code, 'REMOTE_WORKSPACE')
  assert.equal(state.workspace?.id, 'ws-1')
  assert.equal(state.agents.length, 0)
  assert.equal(calls.version, 0)
  assert.equal(calls.listAgents.length, 0)
})

test('missing workspace returns NO_WORKSPACE', async () => {
  const host = makeHost({ context: null })
  const { service, calls } = makeOpenCode()
  const state = await loadPickerState({ host: host.host, opencode: service, now: () => NOW })
  assert.equal(state.error?.code, 'NO_WORKSPACE')
  assert.equal(state.workspace, null)
  assert.equal(calls.version, 0)
})

test('Native Chat without a ses_... id reports CHAT_SESSION_ID_UNSUPPORTED', async () => {
  const host = makeHost({
    agents: [nativeChat('651dde3a-fed8-405d-bb58-2bac1834e324')]
  })
  const { service } = makeOpenCode()
  const state = await loadPickerState({ host: host.host, opencode: service, now: () => NOW })
  assert.equal(state.error?.code, 'CHAT_SESSION_ID_UNSUPPORTED')
  assert.equal(state.chats.length, 0)
})

test('missing OpenCode keeps the chat list and reports the error', async () => {
  const host = makeHost()
  const { service } = makeOpenCode({ version: new OpenCodeError('OPENCODE_NOT_FOUND') })
  const state = await loadPickerState({ host: host.host, opencode: service, now: () => NOW })
  assert.equal(state.error?.code, 'OPENCODE_NOT_FOUND')
  assert.equal(state.chats.length, 1)
  assert.equal(state.selectedChatId, 'ses_abc')
  assert.equal(state.currentAgentId, null)
  assert.equal(state.agents.length, 0)
})

test('a missing OpenCode session marks the chat unavailable without a global error', async () => {
  const host = makeHost()
  const { service } = makeOpenCode({})
  const state = await loadPickerState({ host: host.host, opencode: service, now: () => NOW })
  assert.equal(state.error, null)
  assert.equal(state.chats[0].unavailable, true)
  assert.equal(state.chats[0].currentAgentId, null)
})

test('a transient session read error is not shown as a missing session', async () => {
  const host = makeHost()
  const { service } = makeOpenCode({
    sessions: { ses_abc: new OpenCodeError('OPENCODE_TIMEOUT') }
  })
  const state = await loadPickerState({ host: host.host, opencode: service, now: () => NOW })
  assert.equal(state.error?.code, 'OPENCODE_TIMEOUT')
  assert.equal(state.chats[0].unavailable, false)
  assert.equal(state.chats[0].currentAgentId, null)
})

test('selectChat persists the choice for the workspace', async () => {
  const host = makeHost({ agents: [nativeChat('ses_abc'), nativeChat('ses_def')] })
  const { service } = makeOpenCode({
    sessions: {
      ses_abc: { id: 'ses_abc', agent: 'build', title: null },
      ses_def: { id: 'ses_def', agent: 'plan', title: null }
    }
  })
  const state = await selectChat(
    { host: host.host, opencode: service, now: () => NOW },
    'ses_def'
  )
  assert.equal(state.selectedChatId, 'ses_def')
  assert.equal(state.currentAgentId, 'plan')
  assert.deepEqual(host.calls.setStorage, [['picker.selectedChat.ws-1', 'ses_def']])
  assert.equal(host.storage.get('picker.selectedChat.ws-1'), 'ses_def')

  const invalid = await selectChat(
    { host: host.host, opencode: service, now: () => NOW },
    'bad'
  )
  assert.equal(invalid.error?.code, 'INVALID_INPUT')
  assert.equal(host.calls.setStorage.length, 1)
})

test('applyAgent switches, confirms and refreshes the state', async () => {
  let agent = 'build'
  const host = makeHost().host
  const { service, calls } = makeOpenCode({
    sessions: {
      get ses_abc() {
        return { id: 'ses_abc', agent, title: null }
      }
    },
    onSwitch: (_sessionId, agentId) => {
      agent = agentId
    }
  })
  const outcome = await applyAgent(
    { host, opencode: service, now: () => NOW },
    { sessionId: 'ses_abc', agentId: 'plan' }
  )
  assert.deepEqual(outcome.result, { ok: true, currentAgentId: 'plan' })
  assert.equal(outcome.state?.currentAgentId, 'plan')
  assert.deepEqual(calls.switchAgent, [['ses_abc', 'plan']])
  assert.deepEqual(calls.getSession, [`ses_abc@${PATH}`, `ses_abc@${PATH}`])
})

test('applyAgent rejects an agent that is not in the filtered list', async () => {
  const host = makeHost().host
  const { service, calls } = makeOpenCode({
    sessions: { ses_abc: { id: 'ses_abc', agent: 'build', title: null } }
  })
  const outcome = await applyAgent(
    { host, opencode: service, now: () => NOW },
    { sessionId: 'ses_abc', agentId: 'hidden-agent' }
  )
  assert.equal(outcome.result.ok, false)
  assert.equal(outcome.result.errorCode, 'AGENT_NOT_FOUND')
  assert.equal(calls.switchAgent.length, 0)
})

test('applyAgent rejects a session from another workspace', async () => {
  const host = makeHost().host
  const { service, calls } = makeOpenCode()
  const outcome = await applyAgent(
    { host, opencode: service, now: () => NOW },
    { sessionId: 'ses_not_mine', agentId: 'plan' }
  )
  assert.equal(outcome.result.errorCode, 'SESSION_NOT_FOUND')
  assert.equal(calls.switchAgent.length, 0)
})

test('applyAgent reports APPLY_UNCONFIRMED when OpenCode keeps the old agent', async () => {
  const host = makeHost().host
  const { service, calls } = makeOpenCode({
    sessions: { ses_abc: { id: 'ses_abc', agent: 'build', title: null } }
  })
  const outcome = await applyAgent(
    { host, opencode: service, now: () => NOW, delay: async () => {} },
    { sessionId: 'ses_abc', agentId: 'plan' }
  )
  assert.equal(outcome.result.ok, false)
  assert.equal(outcome.result.errorCode, 'APPLY_UNCONFIRMED')
  assert.equal(outcome.state, null)
  assert.equal(calls.switchAgent.length, 2)
})

test('applyAgent retries confirmation and re-sends the switch when the read lags', async () => {
  let switched = false
  let readsAfterSwitch = 0
  const host = makeHost().host
  const { service, calls } = makeOpenCode({
    sessionReader: (sessionId) => {
      if (!switched) return { id: sessionId, agent: null, title: null }
      readsAfterSwitch++
      return { id: sessionId, agent: readsAfterSwitch >= 3 ? 'plan' : null, title: null }
    },
    onSwitch: () => {
      switched = true
    }
  })
  const outcome = await applyAgent(
    { host, opencode: service, now: () => NOW, delay: async () => {} },
    { sessionId: 'ses_abc', agentId: 'plan' }
  )
  assert.deepEqual(outcome.result, { ok: true, currentAgentId: 'plan' })
  assert.equal(calls.switchAgent.length, 2)
  assert.ok(calls.getSession.length >= 3)
})

test('applyAgent validates input', async () => {
  const host = makeHost().host
  const { service, calls } = makeOpenCode()
  const outcome = await applyAgent(
    { host, opencode: service, now: () => NOW },
    { sessionId: 'bad', agentId: 'plan' }
  )
  assert.equal(outcome.result.errorCode, 'INVALID_INPUT')
  assert.equal(calls.version, 0)
})

test('startChat opens a new chat, waits for the OpenCode session and sets the agent', async () => {
  let afterLaunch = false
  let agent: string | null = null
  const launched: string[] = []
  const { host } = makeHost({ agents: [] })
  const { service, calls } = makeOpenCode({
    sessionList: () => [
      { id: 'ses_old', agent: 'build', title: 'Old', created: 1 },
      ...(afterLaunch
        ? [{ id: 'ses_new', agent: null, title: null, created: 2 }]
        : [])
    ],
    sessions: {
      get ses_new() {
        return { id: 'ses_new', agent, title: null }
      }
    },
    onSwitch: (_sessionId, agentId) => {
      agent = agentId
    }
  })
  const result = await startChat(
    {
      host,
      opencode: service,
      now: () => NOW,
      delay: async () => {},
      launcher: {
        async launch(directory) {
          launched.push(directory)
          afterLaunch = true
          return { orcaSessionId: 'orca-1' }
        }
      }
    },
    { agentId: 'plan' }
  )
  assert.deepEqual(result, { ok: true, sessionId: 'ses_new', agentId: 'plan' })
  assert.deepEqual(launched, [PATH])
  assert.deepEqual(calls.listSessions, [PATH, PATH, PATH])
  assert.deepEqual(calls.switchAgent, [['ses_new', 'plan']])
  assert.ok(calls.getSession.includes(`ses_new@${PATH}`))
})

test('startChat rejects an unknown agent before launching a chat', async () => {
  const launched: string[] = []
  const { host } = makeHost()
  const { service } = makeOpenCode()
  const result = await startChat(
    {
      host,
      opencode: service,
      delay: async () => {},
      launcher: {
        async launch(directory) {
          launched.push(directory)
          return { orcaSessionId: 'orca-1' }
        }
      }
    },
    { agentId: 'missing-agent' }
  )
  assert.equal(result.ok, false)
  assert.equal(result.errorCode, 'AGENT_NOT_FOUND')
  assert.deepEqual(launched, [])
})

test('startChat reports LAUNCH_FAILED when the new session never appears', async () => {
  const launched: string[] = []
  const { host } = makeHost()
  const { service } = makeOpenCode({
    sessionList: () => [{ id: 'ses_old', agent: 'build', title: 'Old', created: 1 }]
  })
  const result = await startChat(
    {
      host,
      opencode: service,
      delay: async () => {},
      launcher: {
        async launch(directory) {
          launched.push(directory)
          return { orcaSessionId: 'orca-1' }
        }
      }
    },
    { agentId: 'plan' }
  )
  assert.equal(result.ok, false)
  assert.equal(result.errorCode, 'LAUNCH_FAILED')
  assert.deepEqual(launched, [PATH])
})

test('startChat reports LAUNCH_FAILED when Orca CLI refuses to launch', async () => {
  const { host } = makeHost()
  const { service } = makeOpenCode()
  const result = await startChat(
    {
      host,
      opencode: service,
      delay: async () => {},
      launcher: {
        async launch() {
          throw new Error('orca CLI failed')
        }
      }
    },
    { agentId: 'plan' }
  )
  assert.equal(result.ok, false)
  assert.equal(result.errorCode, 'LAUNCH_FAILED')
  assert.match(result.message ?? '', /orca CLI failed/)
})

test('startChat refuses to switch when several new sessions appear', async () => {
  let afterLaunch = false
  const { host } = makeHost({ agents: [] })
  const { service, calls } = makeOpenCode({
    sessionList: () => [
      { id: 'ses_old', agent: 'build', title: 'Old', created: 1 },
      ...(afterLaunch
        ? [
            { id: 'ses_new_a', agent: null, title: null, created: 2 },
            { id: 'ses_new_b', agent: null, title: null, created: 3 }
          ]
        : [])
    ]
  })
  const result = await startChat(
    {
      host,
      opencode: service,
      delay: async () => {},
      launcher: {
        async launch() {
          afterLaunch = true
          return { orcaSessionId: 'orca-1' }
        }
      }
    },
    { agentId: 'plan' }
  )
  assert.equal(result.ok, false)
  assert.equal(result.errorCode, 'LAUNCH_FAILED')
  assert.equal(calls.switchAgent.length, 0)
})

test('startChat refuses a candidate when another new session appears during confirmation', async () => {
  let launched = false
  let polls = 0
  const { host } = makeHost({ agents: [] })
  const { service, calls } = makeOpenCode({
    sessionList: () => {
      if (!launched) return [{ id: 'ses_old', agent: 'build', title: 'Old', created: 1 }]
      polls++
      return [
        { id: 'ses_old', agent: 'build', title: 'Old', created: 1 },
        { id: 'ses_new_a', agent: null, title: null, created: 2 },
        ...(polls > 1 ? [{ id: 'ses_new_b', agent: null, title: null, created: 3 }] : [])
      ]
    }
  })
  const result = await startChat(
    {
      host,
      opencode: service,
      delay: async () => {},
      launcher: {
        async launch() {
          launched = true
          return { orcaSessionId: 'orca-1' }
        }
      }
    },
    { agentId: 'plan' }
  )
  assert.equal(result.ok, false)
  assert.equal(result.errorCode, 'LAUNCH_FAILED')
  assert.equal(calls.switchAgent.length, 0)
})

test('startChat maps launcher abort to CANCELLED', async () => {
  const { host } = makeHost()
  const { service } = makeOpenCode()
  const abort = new Error('aborted')
  abort.name = 'AbortError'
  const result = await startChat(
    {
      host,
      opencode: service,
      delay: async () => {},
      launcher: {
        async launch() {
          throw abort
        }
      }
    },
    { agentId: 'plan' }
  )
  assert.equal(result.ok, false)
  assert.equal(result.errorCode, 'CANCELLED')
})

test('applyAgent keeps success when the signal aborts after switching', async () => {
  let agent = 'build'
  const controller = new AbortController()
  const { host } = makeHost()
  const { service } = makeOpenCode({
    sessions: {
      get ses_abc() {
        return { id: 'ses_abc', agent, title: null }
      }
    },
    onSwitch: (_sessionId, agentId) => {
      agent = agentId
      controller.abort()
    }
  })
  const outcome = await applyAgent(
    { host, opencode: service, now: () => NOW },
    { sessionId: 'ses_abc', agentId: 'plan' },
    { signal: controller.signal }
  )
  assert.deepEqual(outcome.result, { ok: true, currentAgentId: 'plan' })
})

test('loadPickerState caps session reads and keeps the stored selection', async () => {
  const chats = Array.from({ length: 30 }, (_, index) => nativeChat(`ses_chat_${index}`))
  const sessions = Object.fromEntries(
    chats.map((chat) => [chat.sessionId, { id: chat.sessionId, agent: 'build', title: null }])
  )
  const { host } = makeHost({
    agents: chats,
    stored: { 'picker.selectedChat.ws-1': 'ses_chat_29' }
  })
  const { service, calls } = makeOpenCode({ sessions })
  const state = await loadPickerState({ host, opencode: service, now: () => NOW })
  assert.equal(state.chats.length, 30)
  assert.equal(state.selectedChatId, 'ses_chat_29')
  assert.equal(state.currentAgentId, 'build')
  assert.equal(calls.getSession.length, 25)
  assert.ok(calls.getSession.includes(`ses_chat_29@${PATH}`))
})

test('selectChat validates the id before loading state', async () => {
  const { host, calls } = makeHost()
  const { service } = makeOpenCode()
  const state = await selectChat(
    { host, opencode: service, now: () => NOW },
    'bad'
  )
  assert.equal(state.error?.code, 'INVALID_INPUT')
  assert.equal(calls.readContext, 0)
  assert.equal(calls.setStorage.length, 0)
})
