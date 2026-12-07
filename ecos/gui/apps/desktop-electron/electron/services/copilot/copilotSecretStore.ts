import { safeStorage } from 'electron'
import { randomUUID } from 'node:crypto'
import { chmod, mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'

export interface SafeStorageLike {
  isEncryptionAvailable(): boolean
  getSelectedStorageBackend?(): string
  encryptString(value: string): Buffer
  decryptString(value: Buffer): string
}

export class CopilotSecretStore {
  private readonly path: string

  constructor(
    private readonly userData: string,
    private readonly storage: SafeStorageLike = safeStorage,
  ) {
    this.path = join(userData, 'copilot-secrets.json')
  }

  encryptionAvailable(): boolean {
    return (
      this.storage.isEncryptionAvailable() &&
      this.storage.getSelectedStorageBackend?.() !== 'basic_text'
    )
  }

  async hasApiKey(): Promise<boolean> {
    return (await this.readEncrypted()) !== null
  }

  async getApiKey(): Promise<string | null> {
    if (!this.encryptionAvailable()) return null
    const encrypted = await this.readEncrypted()
    return encrypted ? this.storage.decryptString(encrypted) : null
  }

  async setApiKey(key: string): Promise<void> {
    if (!this.encryptionAvailable()) {
      throw Object.assign(new Error('COPILOT_ENCRYPTION_UNAVAILABLE'), {
        code: 'COPILOT_ENCRYPTION_UNAVAILABLE',
      })
    }
    const encrypted = this.storage.encryptString(key).toString('base64')
    await mkdir(this.userData, { recursive: true })
    const temp = join(this.userData, `copilot-secrets-${randomUUID()}.tmp`)
    try {
      await writeFile(temp, JSON.stringify({ encrypted }), { mode: 0o600, flag: 'wx' })
      if (process.platform !== 'win32') await chmod(temp, 0o600)
      await rename(temp, this.path)
    } finally {
      await rm(temp, { force: true })
    }
  }

  async clearApiKey(): Promise<void> {
    await rm(this.path, { force: true })
  }

  private async readEncrypted(): Promise<Buffer | null> {
    try {
      const { encrypted } = JSON.parse(await readFile(this.path, 'utf8'))
      if (typeof encrypted !== 'string' || !encrypted) {
        throw new Error('Invalid Copilot encrypted key file.')
      }
      return Buffer.from(encrypted, 'base64')
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null
      throw error
    }
  }
}
