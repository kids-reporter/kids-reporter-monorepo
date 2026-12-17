import { writeSync } from 'node:fs'

import { beforeEach, describe, expect, it, vi } from 'vitest'

import { exitAfterStructuredLog } from './exit-after-log.js'

vi.mock('node:fs', () => ({
  writeSync: vi.fn(),
}))

const writeSyncMock = vi.mocked(writeSync)

describe('exitAfterStructuredLog', () => {
  beforeEach(() => {
    writeSyncMock.mockReset()
  })

  it('flushes the full JSON line to stderr before exiting', () => {
    const chunks: Buffer[] = []
    writeSyncMock.mockImplementation(((
      _fd: number,
      buf: Buffer,
      offset?: number | null,
      length?: number | null
    ) => {
      const start = offset ?? 0
      const n = Math.min(1, length ?? buf.length - start)
      chunks.push(Buffer.from(buf.subarray(start, start + n)))
      return n
    }) as typeof writeSync)
    const exit = vi.fn()
    const payload = {
      severity: 'ERROR' as const,
      message: 'Error: db down\n    at boom',
    }

    exitAfterStructuredLog(payload, 1, exit)

    expect(Buffer.concat(chunks).toString()).toBe(
      `${JSON.stringify(payload)}\n`
    )
    expect(writeSyncMock.mock.calls[0]?.[0]).toBe(process.stderr.fd)
    expect(exit).toHaveBeenCalledWith(1)
    expect(writeSyncMock.mock.invocationCallOrder[0]).toBeLessThan(
      exit.mock.invocationCallOrder[0]
    )
  })

  it('exits even when the stderr write fails', () => {
    writeSyncMock.mockImplementation(() => {
      throw Object.assign(new Error('would block'), { code: 'EAGAIN' })
    })
    const exit = vi.fn()

    exitAfterStructuredLog(
      { severity: 'ALERT', message: 'listen failed' },
      1,
      exit
    )

    expect(exit).toHaveBeenCalledWith(1)
  })
})
