import { defineStore } from 'pinia'
import { onScopeDispose, ref, shallowRef } from 'vue'
import type { ResourceMirrorMode, ResourceUpdatesDetectedItem } from '@ecos-studio/shared'
import {
  cancelResourceApi,
  checkResourceUpdatesApi,
  importLocalResourcePathApi,
  installResourceApi,
  getMirrorPreferenceApi,
  setMirrorPreferenceApi,
  listResourcesApi,
  listPdkInstallationsApi,
  pdkInstallationToResourceItem,
  removePdkReferenceApi,
  removePdkInstallationApi,
  subscribeResourceProgress,
  subscribeResourcesChanged,
  subscribeResourceUpdatesDetected,
  uninstallResourceApi,
  updateResourceApi,
  validatePdkApi,
} from '@/api/plugin'
import type { InstallProgress, ResourceItem } from '@/api/plugin'

const PROGRESS_UPDATE_INTERVAL_MS = 180
export const usePluginStore = defineStore('plugin', () => {
  const resources = ref<ResourceItem[]>([])
  const loading = ref(false)
  const mirrorPreference = ref<ResourceMirrorMode>('auto')
  const refreshing = ref(false)
  const error = ref<string | null>(null)
  const resourceErrors = ref<Record<string, string>>({})
  const resourceProgress = ref<Record<string, InstallProgress>>({})
  /** Updates found by the last automatic (pushed) update check. */
  const detectedUpdates = shallowRef<ResourceUpdatesDetectedItem[]>([])

  const _sseConnections = new Map<string, { close: () => void }>()
  const _terminalRefreshes = new Map<string, Promise<void>>()
  const _pendingProgress = new Map<string, InstallProgress>()
  const _progressTimers = new Map<string, ReturnType<typeof setTimeout>>()
  const _cancelledResources = new Set<string>()
  let _resourcesChangedSubscribed = false
  let _resourcesChangedUnsubscribe: (() => void) | null = null
  let _fetchSequence = 0
  let _visibleFetchCount = 0

  function _resourceName(resourceId: string): string {
    const resource = _resourceById(resourceId)
    if (resource) {
      return resource.name
    }
    return resourceId.replace(/^(tool|pdk):/, '')
  }

  function _resourceById(resourceId: string): ResourceItem | undefined {
    return (
      resources.value.find(
        (item) => item.id === resourceId && item.type === 'pdk' && item.path !== null,
      ) ?? resources.value.find((item) => item.id === resourceId)
    )
  }

  function _applyResourceProgress(progress: InstallProgress): void {
    resourceProgress.value[progress.resourceId] = progress
  }

  function _clearProgressTimer(resourceId: string): void {
    const timer = _progressTimers.get(resourceId)
    if (timer) {
      clearTimeout(timer)
      _progressTimers.delete(resourceId)
    }
    _pendingProgress.delete(resourceId)
  }

  function _queueResourceProgress(progress: InstallProgress): void {
    const resourceId = progress.resourceId
    if (!_progressTimers.has(resourceId)) {
      _applyResourceProgress(progress)
      _progressTimers.set(
        resourceId,
        setTimeout(() => {
          _progressTimers.delete(resourceId)
          const pending = _pendingProgress.get(resourceId)
          _pendingProgress.delete(resourceId)
          if (pending) {
            _queueResourceProgress(pending)
          }
        }, PROGRESS_UPDATE_INTERVAL_MS),
      )
      return
    }

    _pendingProgress.set(resourceId, progress)
  }

  function _clearResourceProgress(resourceId: string): void {
    _clearProgressTimer(resourceId)
    delete resourceProgress.value[resourceId]
  }

  function _setResourceStatus(resourceId: string, status: ResourceItem['status']): void {
    const resource = _resourceById(resourceId)
    if (!resource) {
      return
    }
    resource.status = status
    if (status !== 'error') {
      resource.error = null
    }
  }

  function _setResourceError(resourceId: string, message: string): void {
    resourceErrors.value[resourceId] = message

    const resource = _resourceById(resourceId)
    if (!resource) {
      return
    }
    resource.status = 'error'
    resource.error = message
  }

  function _ensureResourcesChangedSubscription(): void {
    if (_resourcesChangedSubscribed) return
    _resourcesChangedSubscribed = true
    // Listings are served cache-first; when the background registry refresh
    // lands, re-fetch silently so fresh resources appear without a manual
    // refresh.
    _resourcesChangedUnsubscribe = subscribeResourcesChanged(() => {
      void fetchTools({ silent: true })
    })
  }

  async function fetchTools(options?: { silent?: boolean }): Promise<void> {
    const silent = options?.silent === true
    const fetchSequence = ++_fetchSequence
    if (!silent) {
      _ensureResourcesChangedSubscription()
      _visibleFetchCount += 1
      loading.value = true
    }
    error.value = null
    try {
      const [genericResources, installations] = await Promise.all([
        listResourcesApi(),
        listPdkInstallationsApi(),
      ])
      const inventoryResources = installations.map(
        (installation) =>
          genericResources.find(
            (resource) =>
              resource.id === installation.id &&
              resource.type === 'pdk' &&
              resource.path !== null,
          ) ?? pdkInstallationToResourceItem(installation),
      )
      const nextResources = [
        ...genericResources.filter(
          (resource) => resource.type !== 'pdk' || resource.path === null,
        ),
        ...inventoryResources,
      ]
      if (fetchSequence === _fetchSequence) {
        resources.value = nextResources
      }
    } catch (e) {
      if (fetchSequence === _fetchSequence) {
        error.value = e instanceof Error ? e.message : 'Failed to fetch tools'
      }
    } finally {
      if (!silent) {
        _visibleFetchCount -= 1
        loading.value = _visibleFetchCount > 0
      }
    }
  }

  function _subscribeResourceProgress(resourceId: string) {
    _sseConnections.get(resourceId)?.close()
    let closeTimer: ReturnType<typeof setTimeout> | undefined
    const conn = {
      close() {
        if (_sseConnections.get(resourceId) !== conn) return
        clearTimeout(closeTimer)
        _sseConnections.delete(resourceId)
        subscription?.close()
        _clearResourceProgress(resourceId)
      },
    }
    const subscription = subscribeResourceProgress(
      resourceId,
      (progress) => {
        if (
          progress.phase === 'done' ||
          progress.phase === 'error' ||
          progress.phase === 'cancelled'
        ) {
          conn.close()
          if (progress.phase === 'done' || progress.phase === 'cancelled') {
            delete resourceErrors.value[progress.resourceId]
          } else {
            _setResourceError(
              progress.resourceId,
              progress.message || 'Installation failed',
            )
          }
          const refreshPromise = fetchTools({ silent: true })
          _terminalRefreshes.set(resourceId, refreshPromise)
          void refreshPromise.finally(() => {
            if (_terminalRefreshes.get(resourceId) === refreshPromise) {
              _terminalRefreshes.delete(resourceId)
            }
          })
          return
        }

        _queueResourceProgress(progress)
      },
      () => conn.close(),
    )
    _sseConnections.set(resourceId, conn)
    return (started: boolean) => {
      if (_sseConnections.get(resourceId) !== conn) return
      if (!started) return conn.close()
      // A 'started' reply can precede the terminal progress event. Allow queued
      // events to drain, but release the listener even if that event is lost.
      closeTimer = setTimeout(() => {
        conn.close()
        void fetchTools({ silent: true })
      }, 1000)
    }
  }

  async function loadMirrorPreference() {
    mirrorPreference.value = await getMirrorPreferenceApi()
  }

  async function setMirrorPreference(mode: ResourceMirrorMode) {
    mirrorPreference.value = await setMirrorPreferenceApi(mode)
  }

  async function installResource(
    resourceId: string,
    version?: string,
    mirrorMode?: ResourceMirrorMode,
  ): Promise<void> {
    delete resourceErrors.value[resourceId]
    _setResourceStatus(resourceId, 'installing')
    const finish = _subscribeResourceProgress(resourceId)
    let started = false
    try {
      const result = mirrorMode
        ? await installResourceApi(resourceId, version, mirrorMode)
        : await installResourceApi(resourceId, version)
      started = result?.status === 'started'
      _cancelledResources.delete(resourceId)
      const pendingRefresh = _terminalRefreshes.get(resourceId)
      if (pendingRefresh) {
        _terminalRefreshes.delete(resourceId)
        await pendingRefresh
      }
    } catch (e) {
      if (_cancelledResources.has(resourceId)) {
        _cancelledResources.delete(resourceId)
        delete resourceErrors.value[resourceId]
        await fetchTools({ silent: true })
      } else {
        _setResourceError(
          resourceId,
          e instanceof Error
            ? e.message
            : `Failed to install ${_resourceName(resourceId)}`,
        )
      }
    } finally {
      finish(started)
    }
  }

  async function updateResource(resourceId: string): Promise<void> {
    delete resourceErrors.value[resourceId]
    _setResourceStatus(resourceId, 'installing')
    const finish = _subscribeResourceProgress(resourceId)
    let started = false
    try {
      const result = await updateResourceApi(resourceId)
      started = result?.status === 'started'
      _cancelledResources.delete(resourceId)
      const pendingRefresh = _terminalRefreshes.get(resourceId)
      if (pendingRefresh) {
        _terminalRefreshes.delete(resourceId)
        await pendingRefresh
      }
    } catch (e) {
      if (_cancelledResources.has(resourceId)) {
        _cancelledResources.delete(resourceId)
        delete resourceErrors.value[resourceId]
        await fetchTools({ silent: true })
      } else {
        _setResourceError(
          resourceId,
          e instanceof Error
            ? e.message
            : `Failed to update ${_resourceName(resourceId)}`,
        )
      }
    } finally {
      finish(started)
    }
  }

  async function cancelResource(resourceId: string): Promise<void> {
    _cancelledResources.add(resourceId)
    try {
      await cancelResourceApi(resourceId)
      _clearResourceProgress(resourceId)
    } catch (e) {
      _cancelledResources.delete(resourceId)
      throw e
    }
  }

  async function uninstallResource(resourceId: string): Promise<void> {
    delete resourceErrors.value[resourceId]
    const resource = _resourceById(resourceId)
    const prevStatus = resource?.status
    const prevError = resource?.error ?? null
    if (resource)
      _setResourceStatus(
        resourceId,
        resource.type === 'tool' ? 'uninstalling' : 'removing',
      )
    try {
      if (resource?.source === 'managed' || resource?.source === 'imported') {
        await removePdkInstallationApi(resourceId)
      } else {
        await uninstallResourceApi(resourceId)
      }
      await fetchTools({ silent: true })
    } catch (e) {
      _setResourceError(
        resourceId,
        e instanceof Error
          ? e.message
          : `Failed to uninstall ${_resourceName(resourceId)}`,
      )
      if (resource && prevStatus) {
        resource.status = prevStatus
        resource.error = prevError
      }
      await fetchTools({ silent: true })
    }
  }

  async function validatePdk(resourceId: string): Promise<void> {
    await validatePdkApi(resourceId)
    await fetchTools({ silent: true })
  }

  async function removePdkReference(resourceId: string): Promise<void> {
    const resource = resources.value.find(
      (item) =>
        item.id === resourceId &&
        (item.source === 'managed' || item.source === 'imported'),
    )
    if (resource?.source === 'managed' || resource?.source === 'imported') {
      await removePdkInstallationApi(resourceId)
    } else {
      await removePdkReferenceApi(resourceId)
    }
    await fetchTools({ silent: true })
  }

  async function importLocalResource(resourceId: string, path: string): Promise<void> {
    delete resourceErrors.value[resourceId]
    try {
      await importLocalResourcePathApi(resourceId, path)
      await fetchTools({ silent: true })
    } catch (e) {
      _setResourceError(
        resourceId,
        e instanceof Error ? e.message : `Failed to import ${_resourceName(resourceId)}`,
      )
      await fetchTools({ silent: true })
    }
  }

  async function refresh(): Promise<void> {
    refreshing.value = true
    error.value = null
    try {
      await checkResourceUpdatesApi({ force: true, refreshRegistry: true })
      await fetchTools({ silent: true })
    } catch (e) {
      error.value = e instanceof Error ? e.message : 'Failed to refresh registry'
    } finally {
      refreshing.value = false
    }
  }

  function cleanup(): void {
    _resourcesChangedUnsubscribe?.()
    _resourcesChangedUnsubscribe = null
    _resourcesChangedSubscribed = false
  }

  function disposeDownloads(): void {
    for (const conn of _sseConnections.values()) {
      conn.close()
    }
    _sseConnections.clear()
    _terminalRefreshes.clear()
    for (const resourceId of _progressTimers.keys()) {
      _clearProgressTimer(resourceId)
    }
  }

  // App creates this store before route views; notifications live for its entire scope.
  const unsubscribeUpdates = subscribeResourceUpdatesDetected((event) => {
    detectedUpdates.value = event.resources
    void fetchTools({ silent: true })
  })
  onScopeDispose(() => {
    cleanup()
    disposeDownloads()
    unsubscribeUpdates?.()
  })

  return {
    resources,
    loading,
    refreshing,
    error,
    resourceErrors,
    resourceProgress,
    detectedUpdates,
    fetchTools,
    mirrorPreference,
    loadMirrorPreference,
    setMirrorPreference,
    installResource,
    updateResource,
    cancelResource,
    uninstallResource,
    validatePdk,
    removePdkReference,
    importLocalResource,
    refresh,
    cleanup,
  }
})
