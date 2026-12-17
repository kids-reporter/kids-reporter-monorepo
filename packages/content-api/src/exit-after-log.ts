import { writeSync } from 'node:fs'

import type { StructuredLogPayload } from '@kids-reporter/logger'

/**
 * Write one structured JSON line with a blocking stderr write, then exit.
 * `console.error` is asynchronous when stderr is a pipe (Cloud Run), so
 * `process.exit` immediately after it can drop the line before Error Reporting sees it.
 */
export function exitAfterStructuredLog(
  payload: StructuredLogPayload,
  code = 1,
  exit: (code: number) => void = process.exit
): void {
  try {
    const buf = Buffer.from(`${JSON.stringify(payload)}\n`)
    let offset = 0
    // ponytail: retry short writes only. A stuck nonblocking pipe throws EAGAIN and we still exit.
    while (offset < buf.length) {
      const written = writeSync(
        process.stderr.fd,
        buf,
        offset,
        buf.length - offset
      )
      if (written <= 0) break
      offset += written
    }
  } catch {
    // stderr closed or would block; still terminate
  }
  exit(code)
}
