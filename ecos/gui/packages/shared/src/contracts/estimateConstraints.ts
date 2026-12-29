// Only the strict object, array and scalar constraints emitted by the estimate schemas.
interface Constraint {
  type?: string
  anyOf?: Constraint[]
  const?: unknown
  properties?: Record<string, Constraint | undefined>
  required?: string[]
  items?: Constraint
  minItems?: number
  maxItems?: number
  enum?: string[]
  pattern?: string
  minLength?: number
  maxLength?: number
  minimum?: number
  maximum?: number
  exclusiveMinimum?: number
}
export function matches(s: Constraint, value: unknown): boolean {
  if (s.anyOf) return s.anyOf.some((option) => matches(option, value))
  if (Object.hasOwn(s, 'const') && value !== s.const) return false
  switch (s.type) {
    case 'object': {
      if (
        !value ||
        typeof value !== 'object' ||
        Object.getPrototypeOf(value) !== Object.prototype
      )
        return false
      const fields = s.properties ?? {}
      return (
        (s.required ?? []).every(
          (key) => Object.hasOwn(value, key) && Reflect.get(value, key) !== undefined,
        ) &&
        Object.entries(value).every(
          ([key, v]) =>
            Object.hasOwn(fields, key) &&
            (v === undefined || (!!fields[key] && matches(fields[key], v))),
        )
      )
    }
    case 'array':
      return (
        Array.isArray(value) &&
        value.length >= (s.minItems ?? 0) &&
        value.length <= (s.maxItems ?? Infinity) &&
        Array.from(value).every((item) => s.items && matches(s.items, item))
      )
    case 'string':
      return (
        typeof value === 'string' &&
        value.length >= (s.minLength ?? 0) &&
        value.length <= (s.maxLength ?? Infinity) &&
        (!s.pattern || new RegExp(s.pattern).test(value)) &&
        (!s.enum || s.enum.includes(value))
      )
    case 'integer':
    case 'number':
      return (
        typeof value === 'number' &&
        Number.isFinite(value) &&
        (s.type !== 'integer' || Number.isSafeInteger(value)) &&
        value >= (s.minimum ?? -Infinity) &&
        value <= (s.maximum ?? Infinity) &&
        value > (s.exclusiveMinimum ?? -Infinity)
      )
    case 'null':
      return value === null
    case 'boolean':
      return typeof value === 'boolean'
    default:
      return false
  }
}
