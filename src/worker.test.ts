import { assert, mockHost, mountWorker, test } from 'orca/testing'
import type { OpenCodeService } from './opencode/types'
import * as workerModule from './worker'
import { createWorker } from './worker'

const STATE_RESULTS = {
  'workspace.readContext': {
    workspaceId: 'ws-1',
    branch: 'main',
    displayName: 'Project',
    terminals: []
  },
  'workspace.list': {
    workspaces: [
      {
        id: 'ws-1',
        kind: 'worktree',
        name: 'Project',
        path: '/tmp/project',
        branch: 'main',
        hostId: 'local'
      }
    ],
    truncated: false
  },
  'agents.list': {
    agents: [
      {
        terminalId: null,
        title: null,
        agent: 'opencode',
        state: 'done',
        stateStartedAt: 1,
        sessionId: 'ses_abc'
      }
    ]
  }
}

function fakeOpenCode() {
  let agent = 'build'
  const calls = {
    version: 0,
    listAgents: 0,
    switchAgent: [] as [string, string][]
  }
  const service: OpenCodeService = {
    async version() {
      calls.version++
      return '2.6.7'
    },
    async listAgents() {
      calls.listAgents++
      return [
        { id: 'build', name: 'Build', description: 'Default', mode: 'primary' },
        { id: 'plan', name: 'Plan', description: 'Plan only', mode: 'primary' }
      ]
    },
    async getSession(sessionId) {
      return { id: sessionId, agent, title: 'Native chat' }
    },
    async listSessions() {
      return []
    },
    async switchAgent(sessionId, agentId) {
      calls.switchAgent.push([sessionId, agentId])
      agent = agentId
    }
  }
  return { service, calls }
}

function mount(deps: { opencode: OpenCodeService; debounceMs?: number }, host = mockHost({ results: STATE_RESULTS })) {
  return mountWorker(
    {
      default: createWorker({ ...deps, now: () => 1000 }),
      deactivate: workerModule.deactivate
    },
    { host }
  )
}

test('picker.load returns workspace, chat, agents and current agent', async () => {
  const host = mockHost({ results: STATE_RESULTS })
  const { service } = fakeOpenCode()
  const worker = await mount({ opencode: service }, host)
  const state = await worker.request('picker.load', {})
  assert.equal(state.workspace?.path, '/tmp/project')
  assert.equal(state.chats.length, 1)
  assert.equal(state.chats[0].currentAgentId, 'build')
  assert.deepEqual(state.agents.map((agent) => agent.id), ['build', 'plan'])
  assert.equal(state.selectedChatId, 'ses_abc')
  assert.equal(state.error, null)
  assert.deepEqual(host.refusals, [])
  await worker.deactivate()
})

test('picker.applyAgent posts picker.changed with the confirmed agent', async () => {
  const host = mockHost({ results: STATE_RESULTS })
  const { service, calls } = fakeOpenCode()
  const worker = await mount({ opencode: service }, host)
  await worker.request('picker.load', {})
  const result = await worker.request('picker.applyAgent', {
    sessionId: 'ses_abc',
    agentId: 'plan'
  })
  assert.deepEqual(result, { ok: true, currentAgentId: 'plan' })
  assert.deepEqual(calls.switchAgent, [['ses_abc', 'plan']])
  const last = worker.posts.at(-1)
  assert.equal(last?.event, 'picker.changed')
  assert.equal((last?.payload as { currentAgentId?: string }).currentAgentId, 'plan')
  await worker.deactivate()
})

test('picker.selectChat stores the session in plugin storage', async () => {
  const host = mockHost({ results: STATE_RESULTS })
  const { service } = fakeOpenCode()
  const worker = await mount({ opencode: service }, host)
  const state = await worker.request('picker.selectChat', { sessionId: 'ses_abc' })
  assert.equal(state.selectedChatId, 'ses_abc')
  assert.equal(host.data().storage['picker.selectedChat.ws-1'], 'ses_abc')
  const last = worker.posts.at(-1)
  assert.equal(last?.event, 'picker.changed')
  const payload = last?.payload
  if (!payload || typeof payload !== 'object' || Array.isArray(payload) || !('selectedChatId' in payload)) {
    assert.fail('picker.changed payload has no selectedChatId')
    return
  }
  assert.equal(payload.selectedChatId, 'ses_abc')
  await worker.deactivate()
})

test('Orca events trigger a coalesced state refresh for open panels', async () => {
  const host = mockHost({ results: STATE_RESULTS })
  const { service, calls } = fakeOpenCode()
  const worker = await mount({ opencode: service, debounceMs: 1 }, host)
  await worker.request('picker.load', {})
  const postsBefore = worker.posts.length
  const callsBefore = calls.listAgents
  await worker.emit('agent.status.changed', {
    workspaceId: 'ws-1',
    paneKey: 'pane-1',
    state: 'working',
    receivedAt: Date.now(),
    sessionId: 'ses_abc'
  })
  await new Promise((resolve) => setTimeout(resolve, 20))
  assert.ok(worker.posts.length >= postsBefore + 1)
  assert.ok(calls.listAgents > callsBefore)
  await worker.deactivate()
})

test('events before the first panel request do not start work', async () => {
  const host = mockHost({ results: STATE_RESULTS })
  const { service, calls } = fakeOpenCode()
  const worker = await mount({ opencode: service, debounceMs: 1 }, host)
  await worker.emit('agent.status.changed', {
    workspaceId: 'ws-1',
    paneKey: 'pane-1',
    state: 'working',
    receivedAt: Date.now()
  })
  await new Promise((resolve) => setTimeout(resolve, 10))
  assert.equal(calls.version, 0)
  assert.equal(worker.posts.length, 0)
  await worker.deactivate()
})

test('picker.startChat launches a chat and sets the chosen agent on the new session', async () => {
  let afterLaunch = false
  let agent: string | null = null
  const host = mockHost({ results: STATE_RESULTS })
  const service: OpenCodeService = {
    async version() {
      return '2.6.7'
    },
    async listAgents() {
      return [
        { id: 'build', name: 'Build', description: 'Default', mode: 'primary' },
        { id: 'plan', name: 'Plan', description: 'Plan only', mode: 'primary' }
      ]
    },
    async getSession(sessionId) {
      return { id: sessionId, agent, title: null }
    },
    async listSessions() {
      return [
        { id: 'ses_old', agent: 'build', title: null, created: 1 },
        ...(afterLaunch ? [{ id: 'ses_new', agent: null, title: null, created: 2 }] : [])
      ]
    },
    async switchAgent(sessionId, agentId) {
      if (sessionId !== 'ses_new') throw new Error('unexpected session')
      agent = agentId
    }
  }
  const worker = await mountWorker(
    {
      default: createWorker({
        opencode: service,
        launcher: {
          async launch() {
            afterLaunch = true
            return { orcaSessionId: 'orca-chat' }
          }
        }
      }),
      deactivate: workerModule.deactivate
    },
    { host }
  )
  const result = await worker.request('picker.startChat', { agentId: 'plan' })
  assert.deepEqual(result, { ok: true, sessionId: 'ses_new', agentId: 'plan' })
  await worker.deactivate()
})
