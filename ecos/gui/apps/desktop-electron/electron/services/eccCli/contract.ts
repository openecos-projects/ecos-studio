/** Identity returned by a compatible `ecc version --json` process. */
export function supportsEccCliContract(value: unknown): value is Record<string, unknown> {
  if (value === null || typeof value !== 'object') return false
  const record = value as Record<string, unknown>
  return (
    record.schema_version === 2 &&
    record.runtime === 'ECC CLI' &&
    record.cli_contract === 1
  )
}
