import { describe, expect, it } from 'vitest'

import { goApiOrigin } from './environment-variables.js'

describe('goApiOrigin', () => {
  it('maps each deployed env to its go-api host', () => {
    expect(goApiOrigin('prod')).toBe('https://go-api.twreporter.org')
    expect(goApiOrigin('dev')).toBe('https://dev-go-api.twreporter.org')
    expect(goApiOrigin('staging')).toBe('https://staging-go-api.twreporter.org')
  })

  it('keeps unset and unknown values on staging', () => {
    expect(goApiOrigin(undefined)).toBe('https://staging-go-api.twreporter.org')
    expect(goApiOrigin('local')).toBe('https://staging-go-api.twreporter.org')
  })
})
