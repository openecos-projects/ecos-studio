import { describe, expect, it } from 'vitest'
import { compileSafeRegex } from './safeRegex'

describe('safe log regex', () => {
  it.each([
    [
      String.raw`^(?:warn|error)\s+\[\w+\]:.*\\\d{2,4}$`,
      'ERROR [Route_5]: detail\\123',
      'error [route]: detail\\1',
    ],
    [String.raw`^[^a-z0-9_]+[a-z0-9_]?$`, '!?X', 'XX'],
    [String.raw`^\D\W\S\s\x21\u0061$`, 'a%0\t!A', '0%0\t!A'],
    [String.raw`^[à-ö]$`, 'Á', 'Z'],
    [String.raw`^[^\D]+$`, '0129', '00A'],
    ['ab{3}c', '123abbbc456', 'abbc'],
    ['^ab{2,}c$', 'abbbbbc', 'xabbc'],
    ['^(?:a?|b)*c$', 'aabbc', 'aabbd'],
    ['^.*$', '', 'a\nb'],
    ['^a|b$', 'zzb', 'zzbz'],
  ])('matches %s in case-insensitive mode', (pattern, accepted, rejected) => {
    const regex = compileSafeRegex(pattern, 'i')
    if (!regex.ok) throw new Error(regex.error)
    expect(regex.test(accepted)).toBe(true)
    expect(regex.test(rejected)).toBe(false)
  })

  it.each([
    ['[a', 'syntax'],
    ['[z-a]', 'syntax'],
    ['a{4,2}', 'syntax'],
    ['a**', 'syntax'],
    ['(', 'syntax'],
    ['(?=a)', 'unsupported'],
    ['(?<=a)b', 'unsupported'],
    [String.raw`(a)\1`, 'unsupported'],
    ['a'.repeat(513), 'length'],
    ['a{2048}', 'complexity'],
    ['(a{0}){2048}', 'complexity'],
    ['(?:a{50}){50}', 'complexity'],
  ])('returns a bounded compilation error for %s', (pattern, reason) => {
    expect(compileSafeRegex(pattern)).toMatchObject({
      ok: false,
      error: expect.any(String),
      reason,
    })
  })

  it.each(['(a+)+$', '([a-zA-Z]+)*X', '(a|aa)+b'])(
    'matches %s without backtracking',
    (pattern) => {
      const regex = compileSafeRegex(pattern)
      if (!regex.ok) throw new Error(regex.error)
      const started = performance.now()
      const match = regex.test('a'.repeat(40) + '!')
      expect(performance.now() - started).toBeLessThan(20)
      expect(match).toBe(false)
    },
  )
})
