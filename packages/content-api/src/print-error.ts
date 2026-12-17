// @ts-ignore `@twreporter/errors` does not have typescript definition file yet
import _errors from '@twreporter/errors'

// Node keeps the CJS `exports.default`. Vitest unwraps it.
const errors = _errors.helpers ? _errors : _errors.default

export function printError(err: unknown): string {
  const error = err instanceof Error ? err : new Error(String(err))
  return errors.helpers.printAll(error, {
    withStack: true,
    withPayload: false,
  })
}
