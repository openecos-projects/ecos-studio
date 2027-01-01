import { existsSync } from 'node:fs'
import { isAbsolute, join } from 'node:path'
import { isDeepStrictEqual } from 'node:util'
import type {
  EcosupState,
  EcosupTaskResult,
  EcosupEvent,
  ResourceMirrorMode,
  PdkAddition,
  EcosupDiscoveryStatus,
  EcosupMigrationHint,
  EcosupPlan,
  EcosupSelection,
  EcosupUpdateInfo,
  RuntimeManagementMode,
} from '@ecos-studio/shared'
import { EcosupTaskCoordinator, planFromEvent } from './ecosupTaskCoordinator'
import { readActiveBindingId, studioPointerIdentity } from './ecosupProfile'
import {
  inspectIncompatibleStudioProfile,
  inspectIncompatibleCliProfile,
} from './ecosupMigration'
import { checkChannel } from './ecosupUpdates'
import {
  validateRequest,
  selectionOf,
  installSelection,
  studioFlags,
} from './ecosupRequest'
import { EcosupClient, EcosupCancelledError } from './ecosupClient'
import {
  activeProfile,
  findEngine,
  legacyBinding,
  managedBinding,
  tierName,
  verifiedSnapshot,
  type Binding,
} from './ecosupDiscovery'
import { ecosRoots } from './paths'

export { validateRequest }

export function missingTier(
  text: string,
): { tier: PdkAddition; files: string[] } | undefined {
  for (const line of [text, ...text.split('\n').reverse()]) {
    try {
      const value = JSON.parse(line)
      for (const item of Array.isArray(value) ? value : [value]) {
        const id = item?.missing_pdk_tier
        if (typeof id !== 'string') continue
        const tier =
          tierName(id) ??
          (id === 'ics55-9t-nldm-sta'
            ? 'standard'
            : id === 'ics55-9t-nldm-extra'
              ? 'extra'
              : /^ics55-9t-ccs(?:-|$)/.test(id)
                ? 'ccs'
                : undefined)
        if (tier)
          return {
            tier,
            files: Array.isArray(item.missing_files)
              ? item.missing_files.filter((f: unknown) => typeof f === 'string')
              : [],
          }
      }
    } catch {
      continue
    }
  }
}

interface Options {
  platform?: NodeJS.Platform
  external?: boolean
  env: NodeJS.ProcessEnv
  resources?: string
  mirror: () => Promise<ResourceMirrorMode>
  emit: (event: EcosupEvent) => void
  activate: (binding: Binding) => Promise<void>
  busy: () => boolean | Promise<boolean>
}
export class PdkTierService {
  readonly client?: EcosupClient
  private readonly roots
  private binding?: Binding
  private readonly tasks = new EcosupTaskCoordinator(() =>
    this.options.emit({ protocol_version: 1, event: 'state', state: this.state() }),
  )
  private mode: RuntimeManagementMode = 'detecting'
  private discoveryStatus: EcosupDiscoveryStatus = { kind: 'detecting' }
  private migration?: EcosupMigrationHint
  private updateInfo?: EcosupUpdateInfo
  private listing = false
  private missing?: ReturnType<typeof missingTier>
  private plan?: { preview: EcosupPlan; args: string[] }
  constructor(private readonly options: Options) {
    this.roots = ecosRoots(options.env)
    if ((options.platform ?? process.platform) !== 'linux') {
      this.mode = 'unavailable'
      this.discoveryStatus = { kind: 'missing' }
      return
    }
    if (options.external) {
      this.mode = 'external'
      this.discoveryStatus = { kind: 'ready' }
      return
    }
    const executable = findEngine(options.env, options.resources)
    if (executable) this.client = new EcosupClient(executable, options.env)
    else this.mode = 'unavailable'
  }
  launch(executable: string) {
    const env = this.binding?.env
    const bindingId = this.binding?.bindingId
    const identity = bindingId ?? env?.ECOS_SNAPSHOT_DIGEST
    if (env && identity && this.client) {
      // A CLI profile can share the snapshot but point at a different PDK view.
      // Keep the engine's lease and pin the verified Studio paths for this job.
      const overrides = [
        'ECC_PDK_ROOT',
        'CHIPCOMPILER_ICS55_PDK_ROOT',
        'CHIPCOMPILER_ECC_PLACEOPT_ROOT',
        'ECC_PLACEOPT_BINARY',
        'CHIPCOMPILER_OSS_CAD_DIR',
        'CHIPCOMPILER_KEPLER_FORMAL_ROOT',
        'ECOS_PROFILE',
      ]
      return {
        command: this.client.executable,
        args: [
          'exec',
          bindingId ? '--binding' : '--snapshot',
          identity,
          '--',
          '/usr/bin/env',
          ...overrides.filter((key) => !env[key]).flatMap((key) => ['-u', key]),
          ...overrides.filter((key) => env[key]).map((key) => key + '=' + env[key]),
          executable,
        ],
      }
    }
    return { command: executable }
  }

  report = (text: string) => {
    if (!this.client || !text.includes('missing_pdk_tier')) return
    const hint = missingTier(text)
    if (!hint) return
    this.missing = hint
    this.tasks.changed()
    this.options.emit({ protocol_version: 1, event: 'missing', ...hint })
  }
  private state(): EcosupState {
    return {
      available: !!this.client,
      platform: this.options.platform ?? process.platform,
      mode: this.mode,
      hostPdkConfigured:
        !this.binding?.env.ECC_PDK_ROOT &&
        isAbsolute(
          this.options.env.ECC_PDK_ROOT ||
            this.options.env.CHIPCOMPILER_ICS55_PDK_ROOT ||
            '',
        ),
      revision: this.tasks.revision,
      activeTask: this.tasks.activeTask,
      lastResult: this.tasks.lastResult,
      discovery: this.discoveryStatus,
      migration: this.migration,
      updateInfo: this.updateInfo,
      preview: this.plan?.preview,
      selection: this.binding ? selectionOf(this.binding) : undefined,
      dataRoot: this.roots.data,
      profile: this.binding?.env.ECOS_PROFILE,
      snapshot: this.binding?.env.ECOS_SNAPSHOT_DIGEST,
      tier: this.binding?.tier,
      ccs: this.binding?.ccs,
      agentExecutable: this.binding?.env.ECOS_AGENT_BIN ?? null,
      missing: this.missing?.tier,
      missingFiles: this.missing?.files,
    }
  }
  private async bind(
    result: Awaited<ReturnType<EcosupClient['run']>>,
    silentIfUnchanged = false,
  ) {
    const active = await activeProfile(this.roots.state, 'studio', result)
    const next = await managedBinding(this.client!, this.roots.data, active)
    if (silentIfUnchanged && isDeepStrictEqual(this.binding, next)) {
      this.discoveryStatus = { kind: 'ready' }
      return
    }
    await this.activate(next)
  }
  private async activate(binding: Binding) {
    await this.options.activate(binding)
    this.binding = binding
    this.plan = undefined
    this.mode = binding.env.ECOS_SNAPSHOT_DIGEST ? 'ecosup' : 'legacy'
    this.discoveryStatus = { kind: 'ready' }
    this.migration = undefined
    this.missing = undefined
    this.tasks.changed()
    this.options.emit({
      protocol_version: 1,
      event: 'complete',
      ok: true,
      profile: binding.env.ECOS_PROFILE,
      snapshot_digest: binding.env.ECOS_SNAPSHOT_DIGEST,
      pdk_profile: binding.tier ? 'ics55-9t-' + binding.tier : undefined,
    })
  }
  // Never follow the CLI active pointer for running jobs. Ask the engine to
  // create a separate Studio profile only if all inputs are available offline.
  private discovery?: Promise<void>
  discover() {
    if ((this.options.platform ?? process.platform) !== 'linux') return Promise.resolve()
    this.discovery ??= this.discoverOnce()
    return this.discovery
  }
  async rediscover(): Promise<void> {
    if ((this.options.platform ?? process.platform) !== 'linux') return
    if (this.tasks.activeTask || this.listing) return
    await this.discovery?.catch(() => undefined)
    if (this.tasks.activeTask || this.listing) return
    const next = this.discoverOnce(true)
    this.discovery = next
    await next
  }
  private async discoverOnce(silentIfUnchanged = false) {
    try {
      await this.detect(silentIfUnchanged)
    } catch (error) {
      this.discoveryStatus = { kind: 'error', detail: String(error) }
      throw error
    } finally {
      if (!this.binding)
        this.mode = this.options.external
          ? 'external'
          : this.client
            ? 'ecosup'
            : 'unavailable'
      this.tasks.changed()
    }
  }
  private async detect(silentIfUnchanged: boolean) {
    const client = this.client
    this.migration = undefined
    if (this.options.external) {
      this.discoveryStatus = { kind: 'ready' }
      return
    }
    if (client) {
      if (existsSync(join(this.roots.state, 'active/studio.json'))) {
        const migration = await inspectIncompatibleStudioProfile(this.roots.state)
        if (migration) {
          this.migration = migration
          this.discoveryStatus = { kind: 'migration_required' }
          return
        }
        const active = await client.run(
          ['--offline', 'pdk', 'status', '--profile', 'studio'],
          () => {},
        )
        await this.bind(active, silentIfUnchanged)
        return
      }
      if (existsSync(join(this.roots.state, 'active/cli.json'))) {
        const incompatible = await inspectIncompatibleCliProfile(this.roots.state)
        if (incompatible) {
          this.discoveryStatus = incompatible
          return
        }
        const cli = await activeProfile(
          this.roots.state,
          'cli',
          await client.run(['--offline', 'pdk', 'status', '--profile', 'cli'], () => {}),
        )
        if (cli.snapshot_digest && cli.profile === 'cli-stable') {
          const args = [...studioFlags]
          const tier = tierName(cli.pdk_profile)
          const shared =
            cli.ownership === 'shared-readonly' &&
            typeof cli.pdk_root === 'string' &&
            cli.pdk_root
          if (shared) args.push('--shared-pdk', shared)
          else if (tier) args.push('--pdk-profile', tier)
          else args.push('--ecc-only')
          if (
            (shared || tier) &&
            (cli.with_agent === true ||
              cli.trees?.['ecos-agent'] ||
              cli.env?.ECOS_AGENT_BIN)
          )
            args.push('--with-agent')
          if (
            cli.with_cpu_sim === true ||
            cli.trees?.['riscv-toolchain'] ||
            cli.trees?.['ecc-fe-cpu-rtl']
          )
            args.push('--with-cpu-sim')
          const plan = await client.run(['--offline', 'resolve', ...args], () => {})
          if (plan.snapshot_digest === cli.snapshot_digest) {
            await verifiedSnapshot(client, this.roots.data, cli.snapshot_digest)
            if (await this.options.busy()) throw new Error('ECC is in use')
            const result = await client.run(
              [
                '--offline',
                'install',
                ...args,
                '--expected-snapshot',
                cli.snapshot_digest,
              ],
              () => {},
              undefined,
              cli.snapshot_digest,
            )
            await this.bind(result, silentIfUnchanged)
            return
          }
        }
      }
    }
    const legacy = await legacyBinding(this.options.env)
    if (legacy) {
      if (silentIfUnchanged && JSON.stringify(this.binding) === JSON.stringify(legacy))
        return
      await this.activate(legacy)
    } else this.discoveryStatus = { kind: 'missing' }
  }

  async run(input: unknown): Promise<EcosupState> {
    const request = validateRequest(input)
    const client = this.client
    if (request.action === 'cancel') {
      this.tasks.cancel(request.taskId)
      return this.state()
    }
    await this.discovery?.catch(() => undefined)
    if (request.action === 'status') return this.state()
    if (!client) throw new Error('ecosup is unavailable')
    if (this.tasks.activeTask || this.listing) throw new Error('ecosup is busy')
    if (request.action === 'list') {
      this.listing = true
      try {
        await client.run(['list', '--all'], () => {})
        return this.state()
      } finally {
        this.listing = false
      }
    }

    const origin = 'origin' in request ? request.origin : undefined
    const signal = this.tasks.start(
      request.action,
      origin ?? ('withAgent' in request && request.withAgent ? 'agent' : 'pdk'),
    )
    let before: string | null | undefined
    let binding = false
    let expected: string | undefined
    try {
      if (
        (request.action === 'install' || request.action === 'add') &&
        (await this.options.busy())
      )
        throw new Error('ECC is in use')
      const mode = await this.options.mirror()
      const mirror = { auto: 'auto', github: 'global', cnb: 'cn' }[mode]
      const run = (args: string[], selection?: EcosupSelection, digest?: string) =>
        client.run(
          ['--mirror', mirror, ...args],
          (event) => {
            if (event.event === 'complete' || signal.aborted) return
            if (event.event === 'plan' && selection)
              this.tasks.plan(planFromEvent(event, selection))
            else this.tasks.progress(event)
            this.options.emit(event)
          },
          signal,
          digest,
        )

      const mutate = async (
        args: string[],
        selection: EcosupSelection,
        digest: string,
      ) => {
        if (signal.aborted) throw new EcosupCancelledError()
        before = await studioPointerIdentity(this.roots.state)
        expected = digest
        const result = await run(args, selection, digest)
        if (signal.aborted) throw new EcosupCancelledError()
        binding = true
        this.tasks.binding()
        await this.bind(result)
      }

      if (request.action === 'checkUpdates') {
        this.updateInfo = await checkChannel(
          client,
          this.roots.data,
          mirror,
          signal,
          this.binding?.env.ECOS_SNAPSHOT_DIGEST ?? this.plan?.preview.snapshotDigest,
        )
        this.tasks.finish({
          outcome: this.updateInfo.status === 'error' ? 'failed' : 'succeeded',
          message: this.updateInfo.detail,
        })
        return this.state()
      }
      if (request.action === 'doctor') await run(['doctor', '--verify-integrity'])
      if (request.action === 'add') {
        const digest = this.binding?.env.ECOS_SNAPSHOT_DIGEST
        if (!digest) throw new Error('Install the Studio profile first')
        const selection = selectionOf(this.binding)
        if (request.tier === 'ccs') selection.ccs = ['all']
        else selection.tier = request.tier === 'extra' ? 'full' : request.tier
        const bindingId =
          this.binding?.bindingId ??
          (await readActiveBindingId(this.roots.state, 'studio'))
        await mutate(
          [
            'pdk',
            'add',
            request.tier,
            '--profile',
            'studio',
            ...(bindingId ? ['--expected-binding', bindingId] : []),
          ],
          selection,
          digest,
        )
      }
      if (request.action === 'resolve' || request.action === 'install') {
        const { selection, args } = installSelection(
          request,
          this.migration ?? this.binding,
        )
        if (
          request.action === 'resolve' ||
          (!request.planId && request.withAgent && !request.tier)
        ) {
          this.plan = undefined
          this.tasks.changed()
          await run(['resolve', ...args], selection)
          const preview = this.tasks.currentPlan()
          if (!preview?.diskOk)
            throw new Error('Insufficient disk space or missing install plan')
          await verifiedSnapshot(client, this.roots.data, preview.snapshotDigest, signal)
          if (signal.aborted) throw new EcosupCancelledError()
          this.plan = { preview, args }
          this.tasks.changed()
          // A guided install can spend considerable time resolving the channel.
          if (request.action === 'install' && (await this.options.busy()))
            throw new Error('ECC is in use')
        }
        if (request.action === 'install') {
          const plan = this.plan
          if (
            !plan ||
            (request.planId && request.planId !== plan.preview.planId) ||
            !isDeepStrictEqual(plan.args, args) ||
            !isDeepStrictEqual(plan.preview.selection, selection)
          )
            throw new Error('Preview the installation first')
          this.plan = undefined
          this.tasks.changed()
          await mutate(
            ['install', ...args, '--expected-snapshot', plan.preview.snapshotDigest],
            selection,
            plan.preview.snapshotDigest,
          )
        }
      }
      this.tasks.finish({ outcome: 'succeeded' })
    } catch (error) {
      const after =
        before === undefined
          ? undefined
          : await studioPointerIdentity(this.roots.state).catch(() => undefined)
      const preserved = before === undefined || after === before
      let cause = error
      const cancelled = error instanceof EcosupCancelledError || signal.aborted
      if (cancelled && !preserved && after && expected) {
        // A late abort can race the engine's atomic active-pointer rename.
        // Only a freshly verified, successfully bound profile counts as success.
        try {
          this.tasks.binding()
          const active = await client.run(
            ['--offline', 'pdk', 'status', '--profile', 'studio'],
            () => {},
            undefined,
            expected,
          )
          await this.bind(active)
          this.tasks.finish({ outcome: 'succeeded', previousActivePreserved: false })
          return this.state()
        } catch (recoveryError) {
          cause = recoveryError
        }
      }
      const failure = cause as Error &
        Pick<
          EcosupTaskResult,
          'code' | 'previousActivePreserved' | 'previousActiveState' | 'taxonomyCode'
        >
      const recovery =
        before !== undefined &&
        (binding || !preserved || failure?.previousActiveState === 'replaced')
      this.tasks.finish({
        outcome: recovery ? 'needs_recovery' : cancelled ? 'cancelled' : 'failed',
        previousActivePreserved:
          before === undefined
            ? (failure?.previousActivePreserved ?? (cancelled ? true : undefined))
            : preserved,
        message: failure?.message ?? String(cause),
        code: failure?.code,
        previousActiveState: failure?.previousActiveState,
        taxonomyCode: failure?.taxonomyCode,
      })
      if (!cancelled) throw error
    }
    return this.state()
  }
}
