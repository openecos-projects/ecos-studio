const mhz = new Intl.NumberFormat('en-US', {
  maximumFractionDigits: 2,
  useGrouping: false,
})

/** Presentation only. Keep the original value for comparisons and workspace edits. */
export function formatFrequencyMhz(value: string | number): string {
  const numeric = Number(value)
  return String(value).trim() && Number.isFinite(numeric)
    ? mhz.format(numeric)
    : String(value)
}
