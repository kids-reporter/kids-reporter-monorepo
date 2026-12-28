import { describe, expect, it } from 'vitest'

import { printError } from './print-error.js'

describe('printError', () => {
  it('includes the error message and a stack frame', () => {
    const message = printError(new Error('db down'))
    expect(message).toContain('Error: db down')
    expect(message).toContain('at ')
  })
})
