import { resolve } from 'node:path'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import {
  createFrontendCliLaunchResolver,
  type FrontendRpcLaunchResolverOptions,
} from './frontendRpcRuntime'

function record(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value)
}

function createReviewQuery(
  options: FrontendRpcLaunchResolverOptions,
  runtimeEnv: () => Promise<NodeJS.ProcessEnv>,
  args: string[],
) {
  const resolveLaunch = createFrontendCliLaunchResolver(options)
  return async (root: string): Promise<unknown[]> => {
    const launch = resolveLaunch(await runtimeEnv())
    let stdout: string
    try {
      const result = await promisify(execFile)(
        launch.command,
        [...launch.args, ...args, '--workspace', root, '--json'],
        {
          env: launch.env,
          timeout: 15000,
          maxBuffer: 8 * 1024 * 1024,
          windowsHide: true,
        },
      )
      stdout = result.stdout
    } catch (error) {
      // QoR and doctor can return valid diagnostics with a failing status.
      if (!record(error) || error.code !== 1 || typeof error.stdout !== 'string') {
        throw new Error('Could not run ecc-fe ' + args.join(' ') + '.', { cause: error })
      }
      stdout = error.stdout
    }
    const data: unknown = JSON.parse(stdout)
    if (!record(data) || !Array.isArray(data.records))
      throw new Error('Invalid ECC-FE response.')
    return data.records
  }
}

export function createReviewDoctor(
  options: FrontendRpcLaunchResolverOptions,
  runtimeEnv: () => Promise<NodeJS.ProcessEnv>,
) {
  const query = createReviewQuery(options, runtimeEnv, ['doctor', '--step', 'review'])
  return async (root: string) => {
    const records = await query(root)
    const checks = records.filter(record).filter((item) => item.kind === 'doctor_check')
    if (!checks.length) throw new Error('No tool diagnostics returned.')
    return checks
  }
}

// Only ECC-FE interprets the per-tool gates, constraint coverage and waivers.
export function createReviewScopeReader(
  options: FrontendRpcLaunchResolverOptions,
  runtimeEnv: () => Promise<NodeJS.ProcessEnv>,
) {
  const query = createReviewQuery(options, runtimeEnv, ['report', 'qor'])
  return async (root: string) => {
    const [report] = await query(root)
    if (
      !record(report) ||
      report.kind !== 'frontend_qor' ||
      typeof report.workspace !== 'string' ||
      resolve(report.workspace) !== resolve(root) ||
      !record(report.review_scope)
    ) {
      throw new Error('ECC-FE returned no Review scope for the selected workspace.')
    }
    // Failed Review runs may only have a fingerprint for their Prepare inputs.
    const stale = Array.isArray(report.stale_steps)
      ? report.stale_steps.find((step) => step === 'review' || step === 'prepare')
      : undefined
    return {
      scope: report.review_scope,
      ...(stale && {
        stale: true,
        reason: record(report.stale_reasons) ? report.stale_reasons[stale] : undefined,
      }),
      ...(report.freshness === 'unknown' && {
        freshness: 'unknown',
        reason: report.freshness_reason,
      }),
    }
  }
}

// ECC-FE initially shipped single checks without a version change or a
// dedicated capability. Those builds document the selector in run --help.
export function createReviewCapabilities(
  options: FrontendRpcLaunchResolverOptions,
  runtimeEnv: () => Promise<NodeJS.ProcessEnv>,
) {
  const resolveLaunch = createFrontendCliLaunchResolver(options)
  return async () => {
    const launch = resolveLaunch(await runtimeEnv())
    const query = async (...args: string[]) =>
      (
        await promisify(execFile)(launch.command, [...launch.args, ...args], {
          env: { ...launch.env, NO_COLOR: '1' },
          timeout: 15000,
          windowsHide: true,
        })
      ).stdout
    const version: unknown = JSON.parse(await query('version', '--json'))
    if (!record(version)) throw new Error('Invalid ECC-FE version response.')
    const targets = Array.isArray(version.review_targets)
      ? version.review_targets.filter((item): item is string => typeof item === 'string')
      : undefined
    return {
      command: launch.command,
      targets,
      supported: targets
        ? targets.length > 0
        : /\breview\.timing\b/.test(await query('run', '--help')),
    }
  }
}
