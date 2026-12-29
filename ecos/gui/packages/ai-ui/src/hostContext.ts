import { inject, provide, type InjectionKey } from 'vue'
import type { AiHostAdapter } from '@ecos/ai-core'

export const AI_HOST_KEY: InjectionKey<AiHostAdapter> = Symbol('ecos-ai-host')

export function provideAiHost(adapter: AiHostAdapter): void {
  provide(AI_HOST_KEY, adapter)
}
export function useOptionalAiHost(): AiHostAdapter | undefined {
  return inject(AI_HOST_KEY, undefined)
}
export function useAiHost(): AiHostAdapter {
  const adapter = useOptionalAiHost()
  if (!adapter) throw new Error('Call provideAiHost() in a parent component')
  return adapter
}
