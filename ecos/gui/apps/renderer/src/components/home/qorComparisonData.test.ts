import { describe, expect, it } from 'vitest'
import { formatQorScore, qorScoreTone } from './qorComparisonData'

describe('QoR score presentation', () => {
  it('formats rated scores to one decimal place and marks missing scores as NR', () => {
    expect(formatQorScore(88)).toBe('88.0')
    expect(formatQorScore(81.45519607843136)).toBe('81.5')
    expect(formatQorScore(88.04)).toBe('88.0')
    expect(formatQorScore(null)).toBe('NR')
  })

  it('maps the qor-v3 scalar status to the score tone', () => {
    expect(qorScoreTone('GREEN')).toBe('green')
    expect(qorScoreTone('YELLOW')).toBe('yellow')
    expect(qorScoreTone('ORANGE')).toBe('orange')
    expect(qorScoreTone('RED')).toBe('red')
    expect(qorScoreTone('FAIL')).toBe('red')
    expect(qorScoreTone('NOT_RATED')).toBe('unrated')
    expect(qorScoreTone(null)).toBe('unrated')
  })
})
