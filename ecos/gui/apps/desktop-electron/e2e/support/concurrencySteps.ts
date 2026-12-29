export function validateConcurrencySteps(
  stepNames: readonly string[],
  startAfterStep?: string,
  throughStep?: string,
): void {
  const end = throughStep ?? stepNames.at(-1)
  if (!stepNames.length || end === undefined) {
    throw new Error('No persisted flow steps for concurrency test')
  }
  const endIndex = stepNames.indexOf(end)
  if (endIndex === -1) throw new Error(`Unknown concurrency end step: ${end}`)
  if (startAfterStep === undefined) return

  const startIndex = stepNames.indexOf(startAfterStep)
  if (startIndex === -1) {
    throw new Error(`Unknown concurrency start step: ${startAfterStep}`)
  }
  if (startIndex >= endIndex) {
    throw new Error(`Concurrency start step ${startAfterStep} must precede ${end}`)
  }
}
