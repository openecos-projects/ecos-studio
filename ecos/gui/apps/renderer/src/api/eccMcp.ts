import { getOptionalDesktopApi } from '@/platform/desktop'
import type { DesktopEccMcpStatus } from '@ecos-studio/shared'

export async function fetchEccMcpStatus(): Promise<DesktopEccMcpStatus | null> {
  return (await getOptionalDesktopApi()?.eccMcp?.getStatus()) ?? null
}
