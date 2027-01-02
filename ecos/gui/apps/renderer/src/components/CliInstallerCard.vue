<template>
  <section
    class="cli-installer"
    :class="{ 'cli-installer--compact': compact }"
    :aria-label="t('cliInstallerCardCommandLineTools')"
  >
    <div class="cli-installer__header">
      <div class="cli-installer__heading min-w-0 flex-1">
        <h3 class="cli-installer__title">{{ t('cliInstallerCardCommandLineTools') }}</h3>
        <p class="cli-installer__message selectable">
          {{ message }}
        </p>
      </div>
      <span class="cli-installer__state" role="status">{{ stateLabel }}</span>
    </div>

    <dl
      v-if="state?.versionDir || state?.shimPath"
      class="cli-installer__meta selectable"
    >
      <div v-if="state?.installedVersion" class="cli-installer__meta-row">
        <dt>{{ t('version') }}</dt>
        <dd>{{ state.installedVersion }}</dd>
      </div>
      <div v-if="state?.versionDir" class="cli-installer__meta-row">
        <dt>{{ t('cliInstallerCardBundle') }}</dt>
        <dd class="break-all" data-user-content>{{ state.versionDir }}</dd>
      </div>
      <div v-if="state?.shimPath" class="cli-installer__meta-row">
        <dt>{{ t('cliInstallerCardShim') }}</dt>
        <dd class="break-all" data-user-content>{{ state.shimPath }}</dd>
      </div>
    </dl>

    <div
      v-if="activeJob"
      class="cli-installer__progress"
      role="progressbar"
      :aria-label="t('cliInstallerCardECCCLIInstallProgress')"
      :aria-valuenow="progressPercent"
      aria-valuemin="0"
      aria-valuemax="100"
      aria-live="polite"
    >
      <div class="cli-installer__progress-bar" aria-hidden="true">
        <span
          class="cli-installer__progress-fill"
          :style="{ width: `${progressPercent}%` }"
        />
      </div>
      <p class="cli-installer__progress-text">{{ progressText }}</p>
    </div>

    <p v-if="state?.warning" class="cli-installer__warning" role="status">
      {{ state.warning }}
    </p>

    <p v-if="state?.error" class="cli-installer__error selectable" role="alert">
      <template v-if="pdkFailure">
        <span data-user-content>{{ pdkFailure.root }}</span> —
        <span
          >{{ pdkFailure.prefix
          }}<template v-if="pdkFailure.opaque"
            >{{ pdkFailure.separator
            }}<span data-user-content>{{ pdkFailure.opaque }}</span
            >{{ pdkFailure.suffix }}</template
          ></span
        >
      </template>
      <template v-else>{{ state.error }}</template>
    </p>

    <div v-if="actionsVisible" class="cli-installer__actions">
      <button
        v-if="showInstall"
        type="button"
        class="cli-installer__action cli-installer__action--primary"
        :disabled="actionsDisabled"
        @click="runInstall"
      >
        {{ installLabel }}
      </button>
      <button
        v-if="showUninstall"
        type="button"
        class="cli-installer__action"
        :disabled="actionsDisabled"
        @click="runUninstall"
      >
        {{ uninstallLabel }}
      </button>
    </div>
  </section>
</template>

<script setup lang="ts">
import { useI18n } from '@/i18n'
import { runtimeText } from '@/i18n/messages'
import { computed, onMounted, onUnmounted, ref } from 'vue'
import {
  fetchCliInstallerStatus,
  installEccCli,
  subscribeCliInstallerProgress,
  uninstallEccCli,
  type CliInstallState,
  type CliInstallerProgressEvent,
} from '@/api/cliInstaller'

const { locale, t } = useI18n()

defineProps<{ compact?: boolean }>()
const emit = defineEmits<{ refresh: [] }>()

const state = ref<CliInstallState | null>(null)
// cliSelfCheck prefixes PDK failures with the user's installation path.
// Localize the surrounding failure wrapper separately from opaque ECC
// diagnostics and filenames so dynamic failures localize in zh-CN too.
const pdkFailure = computed(() => {
  const match = state.value?.error?.match(/^(.+) — (PDK .+)$/)
  if (!match) return null
  const [, root, rawSummary] = match
  const summary = rawSummary.trim()
  if (
    summary ===
    'PDK verification failed: Ambiguous PDK manifests. Check the PDK root and sha256/ for duplicate checksum manifests.'
  ) {
    return {
      root,
      prefix: t('cliInstallerCardPdkVerifyFailedAmbiguous'),
      separator: '',
      opaque: null as string | null,
      suffix: '',
    }
  }
  if (
    summary ===
    'PDK verification failed. Check the PDK root and checksum manifest, then retry.'
  ) {
    return {
      root,
      prefix: t('cliInstallerCardPdkVerifyFailedGeneric'),
      separator: '',
      opaque: null as string | null,
      suffix: '',
    }
  }
  const withReason = summary.match(
    /^PDK verification failed: (.+)\. Check the PDK root and checksum manifest, then retry\.$/,
  )
  if (withReason) {
    const detail = withReason[1].trim()
    const timeout = detail.match(/^verification timed out \((\d+) ms\)$/)
    if (timeout) {
      return {
        root,
        prefix: t('cliInstallerCardPdkVerifyFailedTimeout', { ms: timeout[1] }),
        separator: '',
        opaque: null as string | null,
        suffix: '',
      }
    }
    const separator = locale.value === 'zh-CN' ? '' : ' '
    const missing = detail.match(/^missing files: (.+)$/)
    if (missing) {
      return {
        root,
        prefix: t('cliInstallerCardPdkVerifyFailedMissingPrefix'),
        separator,
        opaque: missing[1],
        suffix: t('cliInstallerCardPdkVerifyFailedSuffix'),
      }
    }
    return {
      root,
      prefix: t('cliInstallerCardPdkVerifyFailedReasonPrefix'),
      separator,
      opaque: detail,
      suffix: t('cliInstallerCardPdkVerifyFailedSuffix'),
    }
  }
  return {
    root,
    prefix: runtimeText(summary),
    separator: '',
    opaque: null as string | null,
    suffix: '',
  }
})
/** Latest non-terminal progress event; cleared on done/error/cancelled. */
const activeJob = ref<CliInstallerProgressEvent | null>(null)
const busy = ref(false)
let unsubscribe: (() => void) | null = null

const terminalPhases = new Set(['done', 'error', 'cancelled'])

const stateLabel = computed(() => {
  switch (state.value?.status) {
    case 'unsupported':
      return t('cliInstallerCardUnsupported')
    case 'dev-wrapper':
      return t('cliInstallerCardDevelopment')
    case 'not-installed':
      return t('notInstalled')
    case 'installing':
      return t('installing')
    case 'ready':
      return t('ready')
    case 'self-check-failed':
      return t('cliInstallerCardSelfCheckFailed')
    case 'failed':
      return t('flowStepFailed')
    default:
      return ''
  }
})

const message = computed(() => {
  switch (state.value?.status) {
    case 'unsupported':
      return t('cliInstallerCardTheEcosEccHostCommandCurrentlyRequires')
    case 'dev-wrapper':
      return t('cliInstallerCardDevelopmentModeRunsEcosEccFromThe')
    case 'not-installed':
      return t('cliInstallerCardInstallTheEcosEccHostCommandTo')
    case 'installing':
      return activeJob.value?.message ?? t('cliInstallerCardInstallingTheECCBundle')
    case 'ready':
      if (state.value?.source === 'external') {
        return state.value?.shimPath
          ? t('cliInstallerCardUsingAnExternalECCRuntimeECOSStudio')
          : t('cliInstallerCardUsingAnExternalECCRuntimeECOSStudioDetail')
      }
      return t('cliInstallerCardEcosEccIsAvailableFromAnyExternal')
    case 'self-check-failed':
      return state.value?.source === 'external'
        ? t('cliInstallerCardTheExternalECCRuntimeSelfCheckFailed')
        : t('cliInstallerCardTheBundleIsInstalledButItsSelf')
    case 'failed':
      return t('cliInstallerCardTheLastInstallAttemptFailedRetryOr')
    default:
      return ''
  }
})

const actionsVisible = computed(
  () => state.value?.status !== 'unsupported' && state.value !== null,
)

const showInstall = computed(() => {
  const status = state.value?.status
  return (
    status === 'not-installed' ||
    status === 'failed' ||
    status === 'installing' ||
    status === 'self-check-failed' ||
    status === 'ready' ||
    (status === 'dev-wrapper' && !state.value?.shimPath)
  )
})

const isExternal = computed(() => state.value?.source === 'external')

const installLabel = computed(() => {
  if (isExternal.value) {
    return state.value?.shimPath
      ? t('cliInstallerCardReinstallShim')
      : t('cliInstallerCardInstallShim')
  }
  return state.value?.status === 'ready' ? t('cliInstallerCardReinstall') : t('install')
})

const uninstallLabel = computed(() =>
  isExternal.value ? t('cliInstallerCardRemoveShim') : t('uninstall'),
)

const hasRemovableShim = computed(() =>
  Boolean(state.value?.shimPath || state.value?.shimOwned),
)

const showUninstall = computed(() => {
  const status = state.value?.status
  if (status === 'dev-wrapper' || isExternal.value) return hasRemovableShim.value
  return status === 'ready' || status === 'self-check-failed'
})

const progressPercent = computed(() =>
  Math.min(100, Math.max(0, Math.round((activeJob.value?.progress ?? 0) * 100))),
)

const progressText = computed(
  () => activeJob.value?.message ?? t('cliInstallerCardWorking'),
)

/** Buttons stay disabled while any install (including background drift) runs. */
const actionsDisabled = computed(
  () => busy.value || state.value?.status === 'installing' || activeJob.value !== null,
)

async function refreshStatus(): Promise<void> {
  try {
    const next = await fetchCliInstallerStatus()
    if (next) state.value = next
  } catch {
    // Bridge unavailable; keep the last known state instead of flickering.
  }
}

async function runInstall(): Promise<void> {
  busy.value = true
  if (state.value) {
    state.value = { ...state.value, status: 'installing', error: null }
  }
  try {
    state.value = await installEccCli()
  } catch (error) {
    if (state.value) {
      state.value = {
        ...state.value,
        status: 'failed',
        error: error instanceof Error ? error.message : String(error),
      }
    }
  } finally {
    busy.value = false
    await refreshStatus()
    emit('refresh')
  }
}

async function runUninstall(): Promise<void> {
  busy.value = true
  try {
    state.value = await uninstallEccCli()
  } catch (error) {
    if (state.value) {
      state.value = {
        ...state.value,
        error: error instanceof Error ? error.message : String(error),
      }
    }
  } finally {
    busy.value = false
    await refreshStatus()
    emit('refresh')
  }
}

onMounted(() => {
  void refreshStatus()
  unsubscribe = subscribeCliInstallerProgress((event) => {
    if (terminalPhases.has(event.phase)) {
      activeJob.value = null
      void refreshStatus()
      emit('refresh')
      return
    }
    // Startup acquisition (or another window) may be installing without any
    // local action: reflect it immediately.
    activeJob.value = event
    if (state.value?.status !== 'ready') {
      state.value = { ...(state.value ?? emptyState()), status: 'installing' }
    }
  })
})

onUnmounted(() => {
  unsubscribe?.()
  unsubscribe = null
})

defineExpose({ refreshStatus })

function emptyState(): CliInstallState {
  return {
    status: 'installing',
    expectedVersion: '',
    installedVersion: null,
    source: null,
    versionDir: null,
    shimPath: null,
    selfCheck: null,
    warning: null,
    error: null,
  }
}
</script>

<style scoped>
.cli-installer {
  width: 100%;
  padding: 0.875rem 1rem;
  border: 1px solid var(--border-color);
  border-radius: 0.625rem;
  background: var(--bg-secondary);
}

.cli-installer--compact {
  padding: 0.625rem 0.8125rem;
  background: var(--bg-elevated);
}

.cli-installer__header {
  display: flex;
  align-items: flex-start;
  gap: 0.75rem;
}

.cli-installer__title {
  margin: 0;
  color: var(--text-primary);
  font-size: 0.875rem;
  font-weight: 600;
  line-height: 1.35;
}

.cli-installer__message {
  margin: 0.35rem 0 0;
  color: var(--text-secondary);
  font-size: 0.75rem;
  line-height: 1.5;
}

.cli-installer__state {
  flex-shrink: 0;
  padding: 0.15rem 0.45rem;
  border: 1px solid var(--border-color);
  border-radius: 999px;
  color: var(--text-secondary);
  font-size: 0.6875rem;
  font-weight: 500;
  line-height: 1.3;
  white-space: nowrap;
}

.cli-installer__meta {
  display: grid;
  gap: 0.35rem;
  margin: 0.75rem 0 0;
}

.cli-installer__meta-row {
  display: grid;
  grid-template-columns: 4rem minmax(0, 1fr);
  gap: 0.5rem;
  margin: 0;
  font-size: 0.6875rem;
  line-height: 1.4;
}

.cli-installer__meta-row dt {
  margin: 0;
  color: var(--text-secondary);
  font-weight: 500;
}

.cli-installer__meta-row dd {
  margin: 0;
  color: var(--text-primary);
}

.cli-installer__progress {
  margin-top: 0.75rem;
}

.cli-installer__progress-bar {
  height: 0.25rem;
  overflow: hidden;
  border-radius: 999px;
  background: color-mix(in srgb, var(--border-color) 80%, transparent);
}

.cli-installer__progress-fill {
  display: block;
  height: 100%;
  border-radius: inherit;
  background: var(--accent-color);
  transition: width 160ms ease;
}

.cli-installer__progress-text {
  margin: 0.35rem 0 0;
  color: var(--text-secondary);
  font-size: 0.6875rem;
  line-height: 1.4;
}

.cli-installer__warning {
  margin: 0.65rem 0 0;
  color: var(--warn-color);
  font-size: 0.6875rem;
  line-height: 1.45;
}

.cli-installer__error {
  margin: 0.65rem 0 0;
  color: var(--danger-color);
  font-size: 0.6875rem;
  line-height: 1.45;
}

.cli-installer__actions {
  display: flex;
  flex-wrap: wrap;
  gap: 0.5rem;
  margin-top: 0.875rem;
}

.cli-installer__action {
  min-height: 2.125rem;
  padding: 0.4rem 0.85rem;
  border: 1px solid var(--border-color);
  border-radius: 0.5rem;
  background: var(--bg-primary);
  color: var(--text-primary);
  font-size: 0.75rem;
  font-weight: 500;
  line-height: 1.3;
  text-align: center;
}

.cli-installer__action:disabled {
  opacity: 0.55;
  cursor: not-allowed;
}

.cli-installer__action--primary {
  border-color: color-mix(in srgb, var(--accent-color) 45%, var(--border-color));
  background: color-mix(in srgb, var(--accent-color) 12%, var(--bg-primary));
  color: var(--text-primary);
}

.cli-installer__action:not(:disabled):hover {
  border-color: color-mix(in srgb, var(--accent-color) 35%, var(--border-color));
}
</style>
