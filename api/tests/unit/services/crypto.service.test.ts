import { beforeEach, describe, expect, it, vi } from 'vite-plus/test'
import { parseEnv } from '@/configs/env.config'
import { decryptBytes, decryptString, encryptBytes, encryptString } from '@/services/crypto.service'

const keyA = Buffer.alloc(32, 'a').toString('base64')
const keyB = Buffer.alloc(32, 'b').toString('base64')
const currentKey = vi.hoisted(() => ({ value: '' }))

vi.mock('@/configs/env.config', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/configs/env.config')>()),
  getEnv: () => ({ DATA_ENCRYPTION_KEY: currentKey.value }),
}))

beforeEach(() => {
  currentKey.value = keyA
})

describe('crypto.service', () => {
  it('round-trips bytes', () => {
    const plain = Buffer.from([0, 1, 2, 255, 254])
    const sealed = encryptBytes(plain)
    expect(sealed[0]).toBe(1)
    expect(sealed.length).toBe(1 + 12 + 16 + plain.length)
    expect(decryptBytes(sealed).equals(plain)).toBe(true)
  })

  it('round-trips a string', () => {
    const sealed = encryptString('statement password é')
    expect(sealed).not.toContain('statement')
    expect(decryptString(sealed)).toBe('statement password é')
  })

  it('two encryptions of the same input differ', () => {
    const plain = Buffer.from('same input')
    expect(encryptBytes(plain).equals(encryptBytes(plain))).toBe(false)
    expect(encryptString('same')).not.toBe(encryptString('same'))
  })

  it('rejects tampered ciphertext', () => {
    const sealed = encryptBytes(Buffer.from('payload'))
    sealed[sealed.length - 1] = (sealed.at(-1) ?? 0) ^ 1
    expect(() => decryptBytes(sealed)).toThrow()
  })

  it('rejects an unknown version byte', () => {
    const sealed = encryptBytes(Buffer.from('payload'))
    sealed[0] = 2
    expect(() => decryptBytes(sealed)).toThrow()
  })

  it('rejects a value too short to hold the header', () => {
    expect(() => decryptBytes(Buffer.alloc(10))).toThrow()
  })

  it('rejects a wrong key', () => {
    const sealed = encryptBytes(Buffer.from('payload'))
    currentKey.value = keyB
    expect(() => decryptBytes(sealed)).toThrow()
  })
})

describe('DATA_ENCRYPTION_KEY', () => {
  const base = {
    APP_ENV: 'local',
    NODE_ENV: 'test',
    APP_URL: 'http://localhost:4040',
    WEB_URL: 'http://localhost:5173',
    DATABASE_URL: 'postgres://user:pass@localhost:5432/db',
    REDIS_URL: 'redis://localhost:6379',
    JWT_ACCESS_SECRET: 'a'.repeat(32),
    STORAGE_BUCKET: 'statements-test',
    STORAGE_ACCESS_KEY_ID: 'minio-test',
    STORAGE_SECRET_ACCESS_KEY: 'minio-test-secret',
    SESSION_SECRET: 'c'.repeat(32),
  }

  it('refuses to start without a 32-byte key', () => {
    const short = Buffer.alloc(16, 'a').toString('base64')
    expect(() => parseEnv({ ...base, DATA_ENCRYPTION_KEY: short })).toThrow(/DATA_ENCRYPTION_KEY/)
    expect(() => parseEnv(base)).toThrow(/DATA_ENCRYPTION_KEY/)
  })

  it('accepts a 32-byte key', () => {
    expect(parseEnv({ ...base, DATA_ENCRYPTION_KEY: keyA }).DATA_ENCRYPTION_KEY).toBe(keyA)
  })
})
