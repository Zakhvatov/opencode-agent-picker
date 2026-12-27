import { assert, mockHost, mount, test } from 'orca/testing'
import * as panel from './panel'
import type { PickerApplyResult, PickerState } from './protocol'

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
        title: null,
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
    updatedAt: 1000,
    ...overrides
  }
}

test('shows the workspace, chat, current agent and switches the agent', async () => {
  let state = makeState()
  const applied: { sessionId: string; agentId: string }[] = []
  let applyResult: PickerApplyResult = { ok: true, currentAgentId: 'plan' }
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
        if (applyResult.ok) {
          const agentId = applyResult.currentAgentId ?? input.agentId
          state = {
            ...state,
            currentAgentId: agentId,
            chats: state.chats.map((chat) =>
              chat.sessionId === state.selectedChatId ? { ...chat, currentAgentId: agentId } : chat
            )
          }
        }
        return applyResult
      }
    }
  })
  const view = await mount(panel, { host })

  assert.ok(view.find({ text: 'Project' }))
  assert.ok(view.find({ text: '/tmp/project' }))
  assert.ok(view.find({ text: 'OpenCode 2.6.7' }))
  assert.equal(view.find({ type: 'Badge', text: 'build' })?.text, 'build')

  await view.select({ label: 'Агент OpenCode' }, 'plan')
  await view.press({ text: 'Сменить агента' })
  assert.deepEqual(applied, [{ sessionId: 'ses_abc', agentId: 'plan' }])
  assert.ok(view.find({ text: /Агент изменён/ }))

  await view.post('picker.changed', state)
  assert.equal(view.find({ type: 'Badge', text: 'plan' })?.text, 'plan')

  await view.select({ label: 'Native Chat' }, 'ses_def')
  assert.equal(state.selectedChatId, 'ses_def')
  assert.equal(view.find({ type: 'Badge', text: 'plan' })?.text, 'plan')

  assert.deepEqual(view.errors, [])
  assert.deepEqual(view.refusals, [])
  await view.unmount()
})

test('shows a failed apply without losing the chat list', async () => {
  const state = makeState()
  const host = mockHost({
    requests: {
      'picker.load': () => state,
      'picker.applyAgent': () => ({ ok: false, errorCode: 'AGENT_NOT_FOUND', message: 'Нет такого агента' })
    }
  })
  const view = await mount(panel, { host })
  await view.select({ label: 'Агент OpenCode' }, 'plan')
  await view.press({ text: 'Сменить агента' })
  assert.ok(view.find({ type: 'Callout', text: /Нет такого агента/ }))
  assert.ok(view.find({ type: 'Select', label: 'Native Chat' }))
  assert.deepEqual(view.errors, [])
  assert.deepEqual(view.refusals, [])
  await view.unmount()
})

test('shows an empty agent list', async () => {
  const state = makeState({ agents: [] })
  const host = mockHost({ requests: { 'picker.load': () => state } })
  const view = await mount(panel, { host })
  assert.ok(view.find({ type: 'EmptyState', label: 'Нет агентов OpenCode' }))
  assert.deepEqual(view.errors, [])
  await view.unmount()
})

test('shows the worker error callout and still renders chats', async () => {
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
    ]
  })
  const host = mockHost({
    requests: { 'picker.load': () => state }
  })
  const view = await mount(panel, { host })
  assert.ok(view.find({ type: 'Callout', text: /OpenCode не найден\. Установите CLI\./ }))
  const chatSelect = view.find({ type: 'Select', label: 'Native Chat' })
  assert.ok(chatSelect)
  assert.equal(view.valueOf(chatSelect), 'ses_abc')
  assert.ok(view.find({ type: 'EmptyState', label: 'Нет агентов OpenCode' }))
  assert.deepEqual(view.errors, [])
  await view.unmount()
})

test('shows empty state without Native Chat', async () => {
  const state = makeState({ chats: [], selectedChatId: null, currentAgentId: null })
  const host = mockHost({ requests: { 'picker.load': () => state } })
  const view = await mount(panel, { host })
  assert.ok(view.find({ type: 'EmptyState', label: 'Нет Native Chat' }))
  assert.deepEqual(view.errors, [])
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
