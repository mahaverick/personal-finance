/**
 * @file Encrypted object storage against the compose MinIO: what is stored is
 * ciphertext, and what is read back is the original bytes.
 */
import { randomUUID } from 'node:crypto'
import { GetObjectCommand, S3Client } from '@aws-sdk/client-s3'
import { afterEach, describe, expect, it } from 'vitest'
import { getEnv } from '@/configs/env.config'
import { deleteObject, getObject, putObject } from '@/services/object-storage.service'

const keys: string[] = []

/**
 * A key under a per-test tenant prefix, removed in afterEach.
 * @returns The object key.
 */
function newKey(): string {
  const key = `tenants/${randomUUID()}/statements/${randomUUID()}.pdf`
  keys.push(key)
  return key
}

/**
 * Read the stored bytes straight from S3, bypassing decryption.
 * @param key - The object key.
 * @returns The raw stored bytes.
 */
async function readRaw(key: string): Promise<Buffer> {
  const env = getEnv()
  const client = new S3Client({
    ...(env.STORAGE_ENDPOINT ? { endpoint: env.STORAGE_ENDPOINT } : {}),
    region: env.STORAGE_REGION,
    forcePathStyle: env.STORAGE_FORCE_PATH_STYLE,
    credentials: {
      accessKeyId: env.STORAGE_ACCESS_KEY_ID,
      secretAccessKey: env.STORAGE_SECRET_ACCESS_KEY,
    },
  })
  try {
    const out = await client.send(new GetObjectCommand({ Bucket: env.STORAGE_BUCKET, Key: key }))
    return Buffer.from(await out.Body!.transformToByteArray())
  } finally {
    client.destroy()
  }
}

afterEach(async () => {
  await Promise.all(keys.splice(0).map((key) => deleteObject(key)))
})

describe('object storage', () => {
  it('put then get returns the same bytes', async () => {
    const key = newKey()
    const plain = Buffer.from('%PDF-1.7 statement bytes')

    await putObject(key, plain)

    const back = await getObject(key)

    expect(back.equals(plain)).toBe(true)
  })

  it('stored object is not the plaintext', async () => {
    const key = newKey()
    const plain = Buffer.from('%PDF-1.7 statement bytes')

    await putObject(key, plain)
    const raw = await readRaw(key)

    expect(raw.equals(plain)).toBe(false)
    expect(raw.includes('%PDF')).toBe(false)
  })

  it('delete removes it', async () => {
    const key = newKey()
    await putObject(key, Buffer.from('x'))

    await deleteObject(key)

    await expect(getObject(key)).rejects.toThrow()
  })
})
