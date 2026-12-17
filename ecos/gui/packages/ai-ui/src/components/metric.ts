export function metric(value: number | null | undefined, unit = '') {
  if (value == null || !Number.isFinite(value)) return '暂无数据'
  return [Number(value.toPrecision(5)), unit].join(' ').trim()
}
