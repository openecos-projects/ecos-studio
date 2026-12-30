import type { RtlLocation } from './rtlTypes'

const limit = 100

function samePosition(a: RtlLocation | undefined, b: RtlLocation): boolean {
  return a?.path === b.path && a.line === b.line && a.column === b.column
}

function push(stack: RtlLocation[], location: RtlLocation) {
  if (samePosition(stack.at(-1), location)) stack.pop()
  stack.push({ ...location })
  if (stack.length > limit) stack.shift()
}

// Keep cursor snapshots only. An editor model may be gone when a user returns.
export class RtlHistory {
  private readonly back: RtlLocation[] = []
  private readonly forward: RtlLocation[] = []

  get canBack() {
    return this.back.length > 0
  }

  get canForward() {
    return this.forward.length > 0
  }

  record(origin: RtlLocation): void {
    push(this.back, origin)
    this.forward.length = 0
  }

  move(direction: -1 | 1, current: RtlLocation): RtlLocation | undefined {
    const from = direction === -1 ? this.back : this.forward
    while (samePosition(from.at(-1), current)) from.pop()
    const target = from.pop()
    if (target) push(direction === -1 ? this.forward : this.back, current)
    return target
  }

  clear(): void {
    this.back.length = this.forward.length = 0
  }
}
