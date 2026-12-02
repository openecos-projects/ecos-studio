import { shallowReadonly, shallowRef } from 'vue'

export interface ConfirmDialogOptions {
  title: string
  message: string
  confirmLabel: string
  cancelLabel: string
  tone?: 'default' | 'warn' | 'danger'
}

interface ConfirmDialogRequest {
  options: ConfirmDialogOptions
  resolve: (accepted: boolean) => void
}

const active = shallowRef<ConfirmDialogRequest>()
const queue: ConfirmDialogRequest[] = []

function requestConfirmation(options: ConfirmDialogOptions): Promise<boolean> {
  return new Promise((resolve) => {
    const request = { options: { ...options }, resolve }
    if (active.value) queue.push(request)
    else active.value = request
  })
}

function settle(request: ConfirmDialogRequest, accepted: boolean): void {
  if (active.value !== request) return
  active.value = queue.shift()
  request.resolve(accepted)
}

function dismissAll(): void {
  for (const request of queue.splice(0)) request.resolve(false)
  if (active.value) settle(active.value, false)
}

export function useConfirmDialog() {
  return { active: shallowReadonly(active), requestConfirmation, settle, dismissAll }
}
