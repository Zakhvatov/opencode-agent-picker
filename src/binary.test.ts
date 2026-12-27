import { assert, test } from 'orca/testing'
import { isExecutableFile, resolveExecutable } from './binary'

test('isExecutableFile rejects directories', () => {
  assert.equal(isExecutableFile(process.cwd()), false)
})

test('resolveExecutable ignores an invalid env override and resolves PATH candidates', () => {
  const previous = process.env.OPENCODE_BIN
  process.env.OPENCODE_BIN = process.cwd()
  try {
    const resolved = resolveExecutable('OPENCODE_BIN', 'not-a-real-opencode-bin', [])
    assert.equal(resolved, 'not-a-real-opencode-bin')
  } finally {
    if (previous === undefined) delete process.env.OPENCODE_BIN
    else process.env.OPENCODE_BIN = previous
  }
})
