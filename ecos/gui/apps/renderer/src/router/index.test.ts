// @vitest-environment happy-dom
import { expect, it } from 'vitest'
import router from './index'

it.each(['/workspace/autopilot', '/workspace/autopilot?session=ap-123'])(
  'matches the static Autopilot route at %s',
  (url) => {
    const route = router.resolve(url)
    expect(route.name).toBe('WorkspaceAutopilot')
    expect(route.query.session).toBe(url.includes('?') ? 'ap-123' : undefined)
    const children = router.getRoutes().find((r) => r.name === 'Workspace')!.children
    expect(children.findIndex((r) => r.path === 'autopilot')).toBeLessThan(
      children.findIndex((r) => r.path === ':step'),
    )
  },
)

it('matches AI tools as a static workspace route before dynamic steps', () => {
  const route = router.resolve('/workspace/ai-tools?tuning=tune-42')
  expect(route.name).toBe('WorkspaceAiTools')
  expect(route.query.tuning).toBe('tune-42')
  const children = router.getRoutes().find((r) => r.name === 'Workspace')!.children
  expect(children.findIndex((r) => r.path === 'ai-tools')).toBeLessThan(
    children.findIndex((r) => r.path === ':step'),
  )
})
