import { expect, it } from 'vitest'
import { StepEnum } from '@/api/type'
import { createStepConfigSession } from './stepConfigSession'

const route = 'route.top_layer'
const density = 'place.target_density'
const metadata = {
  [route]: {
    param: route,
    defaultValue: 'MET3',
    hasDefault: true,
    applies: 'placement,routing',
  },
  [density]: {
    param: density,
    defaultValue: 0.5,
    hasDefault: true,
    applies: 'placement,diff_opt',
  },
}

it('preserves persisted scope and committed values on reload, flagging only same-field edits', () => {
  const session = createStepConfigSession()
  const step = StepEnum.PLACEMENT
  session.load(step, 'placement', 7, { [route]: 'MET3', [density]: 0.5 }, metadata)
  session.updateDraft(step, { [route]: 'MET4', [density]: 0.6 })
  session.load(step, 'placement', 8, { [route]: 'MET5', [density]: 0.5 }, metadata)
  expect(session.draftFor(step)).toEqual({ [route]: 'MET4', [density]: 0.6 })
  expect(session.pending.value.get(step)?.[0]).toMatchObject({
    step,
    persistedStepId: 'placement',
    baseRevision: 7,
    param: route,
    committedValue: 'MET3',
    after: 'MET4',
  })
  expect(session.conflicts.value).toEqual([
    { param: route, after: 'MET4', liveValue: 'MET5' },
  ])
  session.discardAll()
  expect(session.pending.value.size).toBe(0)
  expect(session.draftFor(step)).toEqual({ [route]: 'MET5', [density]: 0.5 })
})

it('shares workspace overrides across panels and isolates historical placement overrides', () => {
  const session = createStepConfigSession()
  const placement = StepEnum.PLACEMENT
  const diff = StepEnum.DIFF_OPT
  const routing = StepEnum.ROUTING
  session.load(placement, 'placement', 1, { [route]: 'MET3', [density]: 0.5 }, metadata)
  session.load(diff, 'diff_opt', 1, { [density]: 0.4 }, { [density]: metadata[density] })
  session.load(routing, 'routing', 1, { [route]: 'MET3' }, { [route]: metadata[route] })
  session.updateDraft(placement, { [route]: 'MET4', [density]: 0.7 })
  expect(session.draftFor(routing)).toEqual({ [route]: 'MET4' })
  expect(session.draftFor(diff)).toEqual({ [density]: 0.4 })
  session.updateDraft(routing, { [route]: 'MET5' })
  session.updateDraft(diff, { [density]: 0.6 })
  const changes = [...session.pending.value.values()].flat()
  expect(
    changes.map(({ persistedStepId, param, after }) => [persistedStepId, param, after]),
  ).toEqual([
    ['placement', route, 'MET5'],
    ['placement', density, 0.7],
    ['diff_opt', density, 0.6],
  ])
  session.markSaved(changes.slice(0, 2))
  expect(session.draftFor(routing)).toEqual({ [route]: 'MET5' })
  expect(session.pending.value.get(diff)).toHaveLength(1)
})
