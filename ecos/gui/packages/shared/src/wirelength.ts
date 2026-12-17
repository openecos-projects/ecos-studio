/** DBU per micron for this stage only. Explicit unknown units are not legacy DBU. */
export function wirelengthDivisor(
  wire: Record<string, unknown> | null,
  designDbu: unknown,
): number | null {
  if (!wire) return null
  if (wire.unit === 'um') return 1
  if ('unit' in wire && wire.unit !== 'dbu') return null
  const local =
    typeof designDbu === 'number' && Number.isSafeInteger(designDbu) && designDbu > 0
      ? designDbu
      : null
  const dbu = 'dbu_per_micron' in wire ? wire.dbu_per_micron : local
  if (
    typeof dbu !== 'number' ||
    !Number.isSafeInteger(dbu) ||
    dbu <= 0 ||
    (local !== null && dbu !== local)
  )
    return null
  return dbu
}
