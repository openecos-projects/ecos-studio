import { homedir } from 'node:os'
import { join } from 'node:path'

export function ecosRoots(env: NodeJS.ProcessEnv, dataHome?: string) {
  const home = env.HOME || homedir()
  return env.ECOS_HOME
    ? {
        data: join(env.ECOS_HOME, 'data'),
        cache: join(env.ECOS_HOME, 'cache'),
        state: join(env.ECOS_HOME, 'state'),
      }
    : {
        data: join(dataHome || env.XDG_DATA_HOME || join(home, '.local/share'), 'ecos'),
        cache: join(env.XDG_CACHE_HOME || join(home, '.cache'), 'ecos'),
        state: join(env.XDG_STATE_HOME || join(home, '.local/state'), 'ecos'),
      }
}

export function temporaryMount(value: string) {
  return /(?:^|[\\/])\.mount_/.test(value)
}
