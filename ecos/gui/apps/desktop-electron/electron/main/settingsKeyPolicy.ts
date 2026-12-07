const PROTECTED_PREFIX =
  /^(copilot|agent|secret|secrets|auth|token|tokens|ecc|cli|runtime|pdk|mpc|security)\./i
const PROTECTED_FRAGMENT = /apikey|secret|token/i

export function assertRendererSettingKeyAllowed(key: unknown): string {
  if (typeof key !== 'string' || !key.trim() || key.length > 256 || /\p{Cc}/u.test(key)) {
    throw new Error('Invalid renderer settings key.')
  }
  if (
    PROTECTED_PREFIX.test(key.trim()) ||
    PROTECTED_FRAGMENT.test(key) ||
    Object.hasOwn(Object.prototype, key)
  ) {
    throw new Error('Renderer access to this settings key is denied.')
  }
  return key
}
