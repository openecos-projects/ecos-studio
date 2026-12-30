import { stat } from 'node:fs/promises'
import { expect } from 'vitest'
import type { E2EApp } from './launch'

export async function reviewAndExportSignoffPackage(
  { page, app }: E2EApp,
  output: string,
  captureReview: () => Promise<string>,
): Promise<void> {
  await page
    .locator('.workspace-tabs')
    .getByRole('button', { name: 'Signoff', exact: true })
    .click()
  const delivery = page.locator('.delivery')
  const review = delivery.getByRole('button', { name: 'Review Signoff Package' })
  const exportPackage = delivery.getByRole('button', { name: 'Export Signoff Package' })
  expect(await exportPackage.isDisabled()).toBe(true)
  await review.click()
  await delivery.locator('progress').first().waitFor({ timeout: 30_000 })
  expect(await review.isEnabled()).toBe(true)
  expect(await exportPackage.isEnabled()).toBe(true)
  await captureReview()

  // Only replace the native picker. ECC still creates the archive.
  const restoreDialog = await app.evaluateHandle(({ dialog }, filePath) => {
    const original = dialog.showSaveDialog
    dialog.showSaveDialog = async () => ({ canceled: false, filePath })
    return () => {
      dialog.showSaveDialog = original
    }
  }, output)
  try {
    await exportPackage.click()
    await page
      .getByText('Signoff Package Exported', { exact: true })
      .first()
      .waitFor({ timeout: 120_000 })
  } finally {
    await restoreDialog.evaluate((restore) => restore())
    await restoreDialog.dispose()
  }
  expect((await stat(output)).size).toBeGreaterThan(0)
}
