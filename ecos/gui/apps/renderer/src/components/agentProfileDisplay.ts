import type { DesktopModelProfile } from '@ecos-studio/shared'
import { useI18n } from '@/i18n'

export function displayModelProfileName(
  profile: Pick<DesktopModelProfile, 'id' | 'name' | 'builtIn'>,
): string {
  const { t } = useI18n()
  if (profile.builtIn) {
    if (profile.id === 'glm' && profile.name === 'GLM（智谱）') return t('glmProvider')
    if (profile.id === 'codex' && profile.name === 'Codex（GPT）')
      return t('codexProvider')
  }
  return profile.name
}
