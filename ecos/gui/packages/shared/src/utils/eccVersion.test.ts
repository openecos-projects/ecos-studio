import { describe, expect, it } from 'vitest'
import { normalizeEccVersion } from './eccVersion'

describe('normalizeEccVersion', () => {
  it('normalizes Python prerelease spelling for comparison', () => {
    expect(normalizeEccVersion('0.1.0a12')).toBe('0.1.0-alpha.12')
    expect(normalizeEccVersion('0.1.0b3')).toBe('0.1.0-beta.3')
    expect(normalizeEccVersion('0.1.0rc1')).toBe('0.1.0-rc.1')
  })

  it('normalizes PEP 440 post-releases of prereleases', () => {
    expect(normalizeEccVersion('0.2.0a2.post1')).toBe('0.2.0-alpha.2.post1')
    expect(normalizeEccVersion('0.2.0b1.post2')).toBe('0.2.0-beta.1.post2')
    expect(normalizeEccVersion('0.2.0rc1.post1')).toBe('0.2.0-rc.1.post1')
    expect(normalizeEccVersion(' 0.2.0a2.post0 ')).toBe('0.2.0-alpha.2.post0')
  })

  it('preserves already-normalized, final post-release, and unparseable values', () => {
    expect(normalizeEccVersion('0.1.0-alpha.12')).toBe('0.1.0-alpha.12')
    expect(normalizeEccVersion('0.2.0-alpha.2.post1')).toBe('0.2.0-alpha.2.post1')
    expect(normalizeEccVersion('0.2.0.post1')).toBe('0.2.0.post1')
    expect(normalizeEccVersion('0.2.0a2.post')).toBe('0.2.0a2.post')
    expect(normalizeEccVersion(' nightly ')).toBe('nightly')
  })
})
