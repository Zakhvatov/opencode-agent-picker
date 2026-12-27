import { assert, mockHost, mount, test } from 'orca/testing'
import * as panel from './panel'
import type { PickerState } from './protocol'

function makeState(overrides: Partial<PickerState> = {}): PickerState {
  return {
    workspace: { id: 'ws-1', name: 'Project', branch: 'main', path: '/tmp/project' },
    chats: [
      {
        sessionId: 'ses_abc',
        title: 'First chat',
        state: 'done',
        currentAgentId: 'build',
        unavailable: false
      },
      {
        sessionId: 'ses_def',
        title: 'Second chat',
        state: 'done',
        currentAgentId: 'plan',
        unavailable: false
      }
    ],
    agents: [
      { id: 'build', name: 'Build', description: 'Default', mode: 'primary' },
      { id: 'plan', name: 'Plan', description: 'Plan only', mode: 'primary' }
    ],
    selectedChatId: 'ses_abc',
    currentAgentId: 'build',
    error: null,
    opencodeVersion: '2.6.7',
    ignoredChats: 0,
    updatedAt: 1000,
    ...overrides
  }
}

test('selecting an agent applies it immediately without a confirm button', async () => {
  let state = makeState()
  const applied: { sessionId: string; agentId: string }[] = []
  const host = mockHost({
    requests: {
      'picker.load': () => state,
      'picker.selectChat': ({ sessionId }) => {
        const chat = state.chats.find((item) => item.sessionId === sessionId) ?? state.chats[0]
        state = {
          ...state,
          selectedChatId: chat.sessionId,
          currentAgentId: chat.currentAgentId
        }
        return state
      },
      'picker.applyAgent': (input) => {
        applied.push(input)
        const agentId = input.agentId
        state = {
          ...state,
          currentAgentId: agentId,
          chats: state.chats.map((chat) =>
            chat.sessionId === state.selectedChatId ? { ...chat, currentAgentId: agentId } : chat
          )
        }
        return { ok: true, currentAgentId: agentId }
      }
    }
  })
  const view = await mount(panel, { host })

  assert.ok(view.find({ type: 'Select', label: 'Чат' }))
  assert.ok(view.find({ type: 'List', label: 'Агент' }))
  assert.equal(view.find({ type: 'Button' }), null)

  await view.press({ label: 'Plan' })
  assert.deepEqual(applied, [{ sessionId: 'ses_abc', agentId: 'plan' }])

  await view.post('picker.changed', state)
  assert.equal(view.find({ type: 'ListItem', label: 'Plan' })?.props.current, true)
  assert.equal(view.find({ type: 'ListItem', label: 'Build' })?.props.current, false)

  await view.select({ label: 'Чат' }, 'ses_def')
  assert.equal(state.selectedChatId, 'ses_def')
  assert.equal(view.find({ type: 'ListItem', label: 'Plan' })?.props.current, true)

  assert.deepEqual(view.errors, [])
  assert.deepEqual(view.refusals, [])
  await view.unmount()
})

test('hides the chat selector and unrelated workspace details for a single chat', async () => {
  const state = makeState({
    chats: [
      {
        sessionId: 'ses_abc',
        title: 'First chat',
        state: 'done',
        currentAgentId: 'build',
        unavailable: false
      }
    ],
    selectedChatId: 'ses_abc',
    currentAgentId: 'build'
  })
  const host = mockHost({
    requests: {
      'picker.load': () => state,
      'picker.applyAgent': () => ({ ok: true, currentAgentId: 'plan' })
    }
  })
  const view = await mount(panel, { host })
  assert.equal(view.find({ type: 'Select', label: 'Чат' }), null)
  assert.ok(view.find({ type: 'List', label: 'Агент' }))
  const tree = JSON.stringify(view.tree())
  assert.equal(tree.includes('Project'), false)
  assert.equal(tree.includes('/tmp/project'), false)
  assert.equal(tree.includes('2.6.7'), false)
  assert.equal(tree.includes('ses_abc'), false)
  assert.equal(tree.includes('First chat'), false)
  assert.deepEqual(view.errors, [])
  await view.unmount()
})

test('shows a failed apply without losing the chat list', async () => {
  const state = makeState()
  const host = mockHost({
    requests: {
      'picker.load': () => state,
      'picker.applyAgent': () => ({
        ok: false,
        errorCode: 'AGENT_NOT_FOUND',
        message: 'Нет такого агента'
      })
    }
  })
  const view = await mount(panel, { host })
  await view.press({ label: 'Plan' })
  assert.ok(view.find({ type: 'Callout', text: /Нет такого агента/ }))
  assert.ok(view.find({ type: 'Select', label: 'Чат' }))
  assert.ok(view.find({ type: 'List', label: 'Агент' }))
  assert.deepEqual(view.errors, [])
  assert.deepEqual(view.refusals, [])
  await view.unmount()
})

test('shows the worker error callout and an empty agent state', async () => {
  const state = makeState({
    error: { code: 'OPENCODE_NOT_FOUND', message: 'OpenCode не найден. Установите CLI.' },
    agents: [],
    opencodeVersion: null,
    currentAgentId: null,
    chats: [
      {
        sessionId: 'ses_abc',
        title: null,
        state: 'done',
        currentAgentId: null,
        unavailable: false
      }
    ],
    selectedChatId: 'ses_abc'
  })
  const host = mockHost({
    requests: { 'picker.load': () => state }
  })
  const view = await mount(panel, { host })
  assert.ok(view.find({ type: 'Callout', text: /OpenCode не найден\. Установите CLI\./ }))
  assert.equal(view.find({ type: 'Select', label: 'Чат' }), null)
  assert.ok(view.find({ type: 'EmptyState', label: 'Нет агентов OpenCode' }))
  assert.deepEqual(view.errors, [])
  await view.unmount()
})

test('clicking an agent without a Native Chat starts a new chat with it', async () => {
  const state = makeState({ chats: [], selectedChatId: null, currentAgentId: null })
  const started: string[] = []
  const host = mockHost({
    requests: {
      'picker.load': () => state,
      'picker.startChat': ({ agentId }) => {
        started.push(agentId)
        return { ok: true, sessionId: 'ses_new', agentId }
      }
    }
  })
  const view = await mount(panel, { host })
  assert.ok(view.find({ text: /Нажмите на агента, чтобы открыть новый Native Chat/ }))
  const build = view.find({ type: 'ListItem', label: 'Build' })
  const plan = view.find({ type: 'ListItem', label: 'Plan' })
  assert.ok(build)
  assert.ok(plan)
  assert.equal(build.disabled, false)
  assert.equal(plan.disabled, false)
  await view.press({ label: 'Build' })
  assert.deepEqual(started, ['build'])
  assert.ok(view.find({ text: /Чат открыт с агентом Build/ }))
  assert.equal(view.find({ type: 'ListItem', label: 'Plan' })?.disabled, true)
  assert.deepEqual(view.errors, [])
  assert.deepEqual(view.refusals, [])
  await view.unmount()
})

test('shows a local error when the worker request fails', async () => {
  const host = mockHost({
    requests: {
      'picker.load': () => {
        throw new Error('worker is not running')
      }
    }
  })
  const view = await mount(panel, { host })
  assert.ok(view.find({ type: 'Callout', text: /worker is not running/ }))
  assert.deepEqual(view.errors, [])
  await view.unmount()
})

test('blocks starting a new chat when the only Orca chats lack a session id', async () => {
  const state = makeState({
    error: {
      code: 'CHAT_SESSION_ID_UNSUPPORTED',
      message: 'Orca вернула Native Chat без идентификатора сессии OpenCode вида ses_...'
    },
    chats: [],
    selectedChatId: null,
    currentAgentId: null
  })
  const started: string[] = []
  const host = mockHost({
    requests: {
      'picker.load': () => state,
      'picker.startChat': ({ agentId }) => {
        started.push(agentId)
        return { ok: true, sessionId: 'ses_new', agentId }
      }
    }
  })
  const view = await mount(panel, { host })
  assert.equal(view.find({ type: 'ListItem', label: 'Plan' })?.disabled, true)
  assert.deepEqual(started, [])
  assert.deepEqual(view.errors, [])
  await view.unmount()
})

test('keeps an action error when a background state update arrives', async () => {
  const state = makeState()
  const host = mockHost({
    requests: {
      'picker.load': () => state,
      'picker.applyAgent': () => ({
        ok: false,
        errorCode: 'AGENT_NOT_FOUND',
        message: 'Нет такого агента'
      })
    }
  })
  const view = await mount(panel, { host })
  await view.press({ label: 'Plan' })
  assert.ok(view.find({ type: 'Callout', text: /Нет такого агента/ }))
  await view.post('picker.changed', state)
  assert.ok(view.find({ type: 'Callout', text: /Нет такого агента/ }))
  await view.unmount()
})

test('shows an unavailable session warning', async () => {
  const state = makeState({
    chats: [
      {
        sessionId: 'ses_abc',
        title: null,
        state: 'done',
        currentAgentId: null,
        unavailable: true
      }
    ],
    selectedChatId: 'ses_abc',
    currentAgentId: null
  })
  const host = mockHost({ requests: { 'picker.load': () => state } })
  const view = await mount(panel, { host })
  assert.ok(view.find({ type: 'Callout', text: /Сессия OpenCode не найдена/ }))
  assert.ok(view.find({ type: 'List', label: 'Агент' }))
  assert.deepEqual(view.errors, [])
  await view.unmount()
})
