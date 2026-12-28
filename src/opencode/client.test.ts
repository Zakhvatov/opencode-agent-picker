import { assert, test } from 'orca/testing'
import { OpenCodeClient, parseAgentEventLine, parseVersion } from './client'
import { OpenCodeError } from './errors'
import type { ExecFileFn } from './client'

type Call = { file: string; args: readonly string[]; options: Parameters<ExecFileFn>[2] }

async function rejectsWith(
  promise: Promise<unknown>,
  code: string
): Promise<OpenCodeError> {
  try {
    await promise
  } catch (error) {
    assert.ok(error instanceof OpenCodeError, `expected OpenCodeError, got ${String(error)}`)
    assert.equal(error.code, code)
    return error
  }
  assert.fail(`expected rejection with ${code}`)
}

function scripted(handler: (args: readonly string[]) => string) {
  const calls: Call[] = []
  const exec: ExecFileFn = async (file, args, options) => {
    calls.push({ file, args, options })
    return { stdout: handler(args), stderr: '' }
  }
  return { calls, exec }
}

test('listAgents reads project agents with the workspace as cwd', async () => {
  const body = JSON.stringify([
    { id: 'build', name: 'Build', description: 'Default', mode: 'primary', hidden: false },
    { id: 'hidden', name: 'Hidden', mode: 'primary', hidden: true },
    { id: 'explore', name: 'Explore', mode: 'subagent', hidden: false },
    { id: 'custom', name: '', description: 42, mode: 'all', hidden: false },
    { id: 'build', name: 'Dup', mode: 'primary', hidden: false },
    { id: '', name: 'Bad', mode: 'primary', hidden: false }
  ])
  const { calls, exec } = scripted(() => body)
  const client = new OpenCodeClient({ binary: '/fake/opencode', exec })
  const agents = await client.listAgents('/tmp/my project')
  assert.deepEqual(agents, [
    { id: 'build', name: 'Build', description: 'Default', mode: 'primary' },
    { id: 'custom', name: 'custom', description: '', mode: 'all' }
  ])
  assert.equal(calls.length, 1)
  assert.equal(calls[0].file, '/fake/opencode')
  assert.deepEqual(calls[0].args, ['debug', 'agents'])
  assert.equal(calls[0].options.cwd, '/tmp/my project')
})

test('listAgents turns malformed JSON into BAD_RESPONSE', async () => {
  const { exec } = scripted(() => 'not json')
  const client = new OpenCodeClient({ binary: '/fake/opencode', exec })
  await rejectsWith(client.listAgents('/tmp'), 'BAD_RESPONSE')
})

test('version is cached and only 2.x is supported', async () => {
  let version = 'opencode v2.6.7\n'
  const calls: string[][] = []
  const exec: ExecFileFn = async (_file, args) => {
    calls.push([...args])
    return { stdout: version, stderr: '' }
  }
  const client = new OpenCodeClient({ binary: '/fake/opencode', exec })
  assert.equal(await client.version(), '2.6.7')
  assert.equal(await client.version(), '2.6.7')
  assert.equal(calls.length, 1)

  version = 'opencode v1.9.0\n'
  const old = new OpenCodeClient({ binary: '/fake/opencode', exec })
  await rejectsWith(old.version(), 'OPENCODE_UNSUPPORTED')
})

test('parseVersion reads the CLI line', () => {
  assert.equal(parseVersion('opencode v2.6.7'), '2.6.7')
  assert.equal(parseVersion('2.0.0'), '2.0.0')
  assert.equal(parseVersion('notice v1.2.3\nopencode v2.6.7\n'), '2.6.7')
})

test('listSessions compares normalized directories', async () => {
  const body = JSON.stringify({
    data: [
      {
        id: 'ses_abc',
        agent: 'build',
        title: 'Here',
        time: { created: 10 },
        location: { directory: '/tmp/project/./' }
      }
    ]
  })
  const { exec } = scripted(() => body)
  const client = new OpenCodeClient({ binary: '/fake/opencode', exec })
  const sessions = await client.listSessions('/tmp/project')
  assert.deepEqual(sessions.map((session) => session.id), ['ses_abc'])
})

test('version rejects immediately when the signal is already aborted', async () => {
  let calls = 0
  const exec: ExecFileFn = async () => {
    calls++
    throw { code: 'ENOENT', message: 'spawn opencode ENOENT' }
  }
  const client = new OpenCodeClient({ binary: '/fake/opencode', exec })
  const controller = new AbortController()
  controller.abort()
  await rejectsWith(client.version({ signal: controller.signal }), 'CANCELLED')
  assert.equal(calls, 0)
})

test('concurrent version calls are not cancelled by the first caller signal', async () => {
  const gate = Promise.withResolvers<{ stdout: string; stderr: string }>()
  let calls = 0
  const exec: ExecFileFn = async () => {
    calls++
    return gate.promise
  }
  const client = new OpenCodeClient({ binary: '/fake/opencode', exec })
  const controller = new AbortController()
  const first = client.version({ signal: controller.signal })
  const second = client.version()
  controller.abort()
  await rejectsWith(first, 'CANCELLED')
  gate.resolve({ stdout: 'opencode v2.6.7\n', stderr: '' })
  assert.equal(await second, '2.6.7')
  assert.equal(calls, 1)
})

test('getSession reads the agent and title', async () => {
  const { calls, exec } = scripted(() =>
    JSON.stringify({
      data: { id: 'ses_abc', agent: 'plan', title: 'My chat', location: { directory: '/tmp' } }
    })
  )
  const client = new OpenCodeClient({ binary: '/fake/opencode', exec })
  const session = await client.getSession('ses_abc', { directory: '/tmp/project' })
  assert.deepEqual(session, { id: 'ses_abc', agent: 'plan', title: 'My chat' })
  assert.deepEqual(calls[0].args, ['api', 'GET', '/api/session/ses_abc'])
  assert.equal(calls[0].options.cwd, '/tmp/project')
})

test('getSession maps a missing session to SESSION_NOT_FOUND', async () => {
  const exec: ExecFileFn = async () => {
    throw {
      code: 1,
      stdout: JSON.stringify({ _tag: 'SessionNotFoundError', sessionID: 'ses_gone' }),
      stderr: 'HTTP 404 Not Found'
    }
  }
  const client = new OpenCodeClient({ binary: '/fake/opencode', exec })
  await rejectsWith(client.getSession('ses_gone'), 'SESSION_NOT_FOUND')
})

test('listSessions filters by directory and sorts newest first', async () => {
  const body = JSON.stringify({
    data: [
      {
        id: 'ses_old',
        agent: 'build',
        title: 'Old',
        time: { created: 10 },
        location: { directory: '/tmp/project' }
      },
      {
        id: 'ses_new',
        title: 'New',
        time: { created: 20 },
        location: { directory: '/tmp/project' }
      },
      {
        id: 'ses_other',
        agent: 'plan',
        time: { created: 30 },
        location: { directory: '/tmp/other' }
      },
      {
        id: 'bad id',
        time: { created: 40 },
        location: { directory: '/tmp/project' }
      }
    ]
  })
  const { calls, exec } = scripted(() => body)
  const client = new OpenCodeClient({ binary: '/fake/opencode', exec })
  const sessions = await client.listSessions('/tmp/project')
  assert.deepEqual(sessions, [
    { id: 'ses_new', agent: null, title: 'New', created: 20 },
    { id: 'ses_old', agent: 'build', title: 'Old', created: 10 }
  ])
  assert.deepEqual(calls[0].args, ['api', 'GET', '/api/session'])
})

test('getSession and switchAgent validate ids without calling the CLI', async () => {
  let called = 0
  const exec: ExecFileFn = async () => {
    called++
    return { stdout: '', stderr: '' }
  }
  const client = new OpenCodeClient({ binary: '/fake/opencode', exec })
  await rejectsWith(client.getSession('bad id'), 'INVALID_INPUT')
  await rejectsWith(client.switchAgent('ses_ok', 'bad\u0000agent'), 'INVALID_INPUT')
  assert.equal(called, 0)
})

test('switchAgent posts the agent as JSON data', async () => {
  const { calls, exec } = scripted(() => '')
  const client = new OpenCodeClient({ binary: '/fake/opencode', exec })
  await client.switchAgent('ses_abc', 'plan', { directory: '/tmp/project' })
  assert.equal(calls.length, 1)
  assert.deepEqual(calls[0].args, [
    'api',
    'POST',
    '/api/session/ses_abc/agent',
    '--data',
    '{"agent":"plan"}'
  ])
  assert.equal(calls[0].options.cwd, '/tmp/project')
})

test('exec failures map to stable problem codes', async () => {
  const missing: ExecFileFn = async () => {
    throw { code: 'ENOENT', message: 'spawn opencode ENOENT' }
  }
  const client = new OpenCodeClient({ binary: '/fake/opencode', exec: missing })
  await rejectsWith(client.listAgents('/tmp'), 'OPENCODE_NOT_FOUND')

  const timeout: ExecFileFn = async () => {
    throw { name: 'TimeoutError', killed: true, message: 'timed out' }
  }
  const slow = new OpenCodeClient({ binary: '/fake/opencode', exec: timeout })
  await rejectsWith(slow.listAgents('/tmp'), 'OPENCODE_TIMEOUT')
})

test('watchAgentEvents drains stderr, buffers chunks and stops on dispose', () => {
  const hooks: { stdout?: (chunk: unknown) => void } = {}
  let stderrDrained = false
  let killed = false
  const child = {
    stdout: {
      on: (_event: 'data', listener: (chunk: unknown) => void) => {
        hooks.stdout = listener
      }
    },
    stderr: {
      on: (_event: 'data', listener: (chunk: unknown) => void) => {
        stderrDrained = listener !== null
      }
    },
    on: () => {},
    kill: () => {
      killed = true
      return true
    }
  }
  const client = new OpenCodeClient({
    binary: '/fake/opencode',
    spawnProcess: (() => child) as never
  })
  const events: { sessionId: string; agentId: string }[] = []
  const watcher = client.watchAgentEvents((event) => events.push(event))
  assert.equal(stderrDrained, true)
  const line = 'data: {"type":"session.agent.selected","data":{"sessionID":"ses_abc","agent":"plan"}}\n'
  hooks.stdout?.(line.slice(0, 17))
  assert.equal(events.length, 0)
  hooks.stdout?.(line.slice(17))
  assert.deepEqual(events, [{ sessionId: 'ses_abc', agentId: 'plan' }])
  watcher.dispose()
  assert.equal(killed, true)
  hooks.stdout?.(line)
  assert.equal(events.length, 1)
})

test('parseAgentEventLine understands only session.agent.selected', () => {
  assert.deepEqual(
    parseAgentEventLine(
      'data: {"type":"session.agent.selected","data":{"sessionID":"ses_abc","agent":"plan"}}'
    ),
    { sessionId: 'ses_abc', agentId: 'plan' }
  )
  assert.equal(parseAgentEventLine('data: {"type":"session.updated","data":{}}'), null)
  assert.equal(parseAgentEventLine(': heartbeat'), null)
  assert.equal(parseAgentEventLine('data: not json'), null)
  assert.equal(
    parseAgentEventLine(
      'data: {"type":"session.agent.selected","data":{"sessionID":"not-a-session","agent":"plan"}}'
    ),
    null
  )
})
