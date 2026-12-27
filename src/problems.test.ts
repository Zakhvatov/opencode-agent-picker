import { assert, test } from 'orca/testing'
import { toOpenCodeProblem } from './opencode/errors'
import { isPickerProblemCode, problemFromUnknown } from './problems'

test('prototype properties are not problem codes', () => {
  assert.equal(isPickerProblemCode('toString'), false)
  assert.equal(isPickerProblemCode('constructor'), false)
  assert.equal(isPickerProblemCode('__proto__'), false)
  assert.equal(isPickerProblemCode('OPENCODE_TIMEOUT'), true)

  const result = problemFromUnknown({ code: 'toString' })
  assert.equal(result.code, 'UNKNOWN')
  assert.equal(typeof result.message, 'string')
})

test('abort and timeout error shapes map to stable codes', () => {
  assert.equal(problemFromUnknown({ name: 'AbortError' }).code, 'CANCELLED')
  assert.equal(problemFromUnknown({ code: 'ABORT_ERR' }).code, 'CANCELLED')
  assert.equal(problemFromUnknown({ killed: true }).code, 'OPENCODE_TIMEOUT')
  assert.equal(problemFromUnknown({ code: 'ETIMEDOUT' }).code, 'OPENCODE_TIMEOUT')
  assert.equal(toOpenCodeProblem({ code: 'ERR_ABORTED' }).code, 'CANCELLED')
  assert.equal(problemFromUnknown({ code: 'cancelled' }).code, 'CANCELLED')
})
