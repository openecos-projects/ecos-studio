import { computed, ref } from 'vue'
import { expect, it } from 'vitest'
import { hasChipViewerEdits } from './useStagedStepConfigSave'

it.each([
  [false, false, false],
  [false, true, true],
  [true, false, true],
  [true, true, true],
])('protects unsaved edits (dirty %s, saving %s)', (dirty, saving, guarded) => {
  const viewer = {
    editOpen: ref(true),
    dirty: computed(() => dirty),
    saving: ref(saving),
  }
  expect(hasChipViewerEdits(viewer)).toBe(guarded)
})
