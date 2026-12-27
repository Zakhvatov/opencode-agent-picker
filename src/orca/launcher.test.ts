import { assert, test } from 'orca/testing'
import { OrcaCliLauncher } from './launcher'

test('launches a focused Native Chat in the workspace with fixed CLI arguments', async () => {
  const calls: string[][] = []
  const launcher = new OrcaCliLauncher({
    binary: '/fake/orca',
    run: async (_file, args) => {
      calls.push([...args])
      return {
        stdout: JSON.stringify({
          ok: true,
          result: { outcome: { kind: 'structured', sessionId: 'orca-chat-1' } }
        }),
        stderr: ''
      }
    }
  })
  const result = await launcher.launch('/tmp/my project')
  assert.deepEqual(result, { orcaSessionId: 'orca-chat-1' })
  assert.deepEqual(calls, [
    [
      'agent',
      'launch',
      '--agent',
      'opencode',
      '--surface',
      'chat',
      '--focus',
      '--worktree',
      'path:/tmp/my project',
      '--json'
    ]
  ])
})

test('refuses a launch that fell back to a terminal or returned broken JSON', async () => {
  const terminal = new OrcaCliLauncher({
    binary: '/fake/orca',
    run: async () => ({
      stdout: JSON.stringify({ ok: true, result: { outcome: { kind: 'terminal' } } }),
      stderr: ''
    })
  })
  await assert.rejects(() => terminal.launch('/tmp'), /не как Native Chat/)

  const broken = new OrcaCliLauncher({
    binary: '/fake/orca',
    run: async () => ({ stdout: 'not json', stderr: '' })
  })
  await assert.rejects(() => broken.launch('/tmp'), /не JSON/)

  const refused = new OrcaCliLauncher({
    binary: '/fake/orca',
    run: async () => ({
      stdout: JSON.stringify({ ok: false, error: { message: 'workspace is gone' } }),
      stderr: ''
    })
  })
  await assert.rejects(() => refused.launch('/tmp'), /workspace is gone/)
})
