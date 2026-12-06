import type { Page } from 'playwright-core'

export async function selectAppearance(
  page: Page,
  mode: 'Dark' | 'Light',
  name: string,
): Promise<void> {
  const trigger = page.getByRole('button', { name: 'Appearance', exact: true })
  const palette = page.getByRole('dialog', { name: 'Appearance', exact: true })
  if (!(await palette.isVisible())) await trigger.click()
  await palette.getByRole('button', { name: mode, exact: true }).click()
  await palette
    .getByRole('button')
    .filter({ has: page.getByText(name, { exact: true }) })
    .click()
}
