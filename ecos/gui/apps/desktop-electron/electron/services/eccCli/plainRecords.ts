const PLAIN_FIELD = /([a-z][a-z0-9_]*)=("(?:[^"\\]|\\.)*"|\S*)/g
const PLAIN_ESCAPES: Record<string, string> = { n: '\n', r: '\r', t: '\t' }

/** The records of ECC `--plain` output, one per `key=value` line. */
export function plainRecords(stdout: string): Record<string, unknown>[] {
  return stdout
    .split('\n')
    .filter((line) => /^[a-z][a-z0-9_]*=/.test(line))
    .map((line) => {
      const record: Record<string, unknown> = {}
      for (const [, key, raw] of line.matchAll(PLAIN_FIELD)) {
        record[key!] = raw!.startsWith('"')
          ? raw!
              .slice(1, -1)
              .replace(
                /\\(.)/g,
                (_, escaped: string) => PLAIN_ESCAPES[escaped] ?? escaped,
              )
          : raw
      }
      return record
    })
}
