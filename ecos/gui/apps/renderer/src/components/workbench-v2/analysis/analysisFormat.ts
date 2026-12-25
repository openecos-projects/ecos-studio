import { formatLocale } from '@/i18n/messages'
type Value = number | null | undefined
export const dash = '—'
export function num(v: Value, digits = 3): string {
  if (v == null || !Number.isFinite(v)) return dash
  if (v !== 0 && Math.abs(v) < 10 ** -digits) return v.toExponential(2)
  return v.toLocaleString(formatLocale(), { maximumFractionDigits: digits })
}
export function unit(v: Value, u: string, digits = 3) {
  const n = num(v, digits)
  return n === dash ? n : n + (u === '%' || u === '×' || !u ? '' : ' ') + u
}
function scale(v: Value, units: string[], base = 1000) {
  if (v == null) return dash
  let i = 0
  while (Math.abs(v) >= base && i < units.length - 1) {
    v /= base
    i++
  }
  return unit(v, units[i])
}
export const ns = (v: Value) => unit(v, 'ns', 4)
export const time = (v: Value) =>
  v != null && Math.abs(v) < 1 ? unit(v * 1000, 'ps') : ns(v)
export const mhz = (v: Value) => unit(v, 'MHz')
export const wire = (v: Value) => scale(v, ['µm', 'mm', 'm'])
export const area = (v: Value) => scale(v, ['µm²', 'mm²'], 1e6)
export const power = (v: Value) => scale(v, ['µW', 'mW'])
export const mw = (v: Value) => unit(v == null ? null : v / 1000, 'mW', 4)
export const cap = (v: Value) => scale(v, ['fF', 'pF'])
export const resistance = (v: Value) => scale(v, ['Ω', 'kΩ', 'MΩ'])
export const mv = (v: Value) => unit(v, 'mV')
export const pct = (v: Value) => unit(v, '%', 2)
export const ratio = (v: Value) => unit(v, '×')
export const memory = (v: Value) => scale(v, ['MB', 'GB'], 1024)
export const current = (amps: Value) =>
  scale(amps == null ? null : amps * 1e6, ['µA', 'mA'])
export const width = (v: Value) => Math.min(100, Math.max(0, v ?? 0)) + '%'
export const basename = (path?: string | null) => path?.split(/[\\/]/).pop() || dash
export function duration(s: Value) {
  if (s == null || !Number.isFinite(s)) return dash
  if (s < 60) return unit(s, 's')
  const rounded = Math.round(s)
  const hours = Math.floor(rounded / 3600)
  return (
    (hours ? hours + 'h ' : '') +
    Math.floor((rounded % 3600) / 60) +
    'm ' +
    (rounded % 60) +
    's'
  )
}

export function ratioOrPct(cellPct: Value, netPct: Value) {
  const factor = cellPct != null && netPct != null && cellPct + netPct <= 1.05 ? 100 : 1
  return [cellPct, netPct]
    .map((value) => pct(value == null ? null : value * factor))
    .join(' / ')
}
