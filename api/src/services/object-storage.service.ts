/**
 * @file Encrypted object storage for uploaded statements on an S3-compatible
 * bucket. Every object is sealed with `encryptBytes` before it leaves the
 * process, so the bucket never holds plaintext. Key convention:
 * `tenants/{tenantId}/statements/{statementId}.pdf`.
 */
import {
  DeleteObjectCommand,
  GetObjectCommand,
  PutObjectCommand,
  S3Client,
} from '@aws-sdk/client-s3'
import { getEnv } from '@/configs/env.config'
import { HttpError } from '@/errors/http-error'
import { decryptBytes, encryptBytes } from '@/services/crypto.service'

let client: S3Client | undefined

/**
 * The shared S3 client, built on first use from the validated environment.
 * @returns The client.
 */
function storageClient(): S3Client {
  if (client) return client
  const env = getEnv()
  client = new S3Client({
    ...(env.STORAGE_ENDPOINT ? { endpoint: env.STORAGE_ENDPOINT } : {}),
    region: env.STORAGE_REGION,
    forcePathStyle: env.STORAGE_FORCE_PATH_STYLE,
    credentials: {
      accessKeyId: env.STORAGE_ACCESS_KEY_ID,
      secretAccessKey: env.STORAGE_SECRET_ACCESS_KEY,
    },
  })
  return client
}

/**
 * The 503 code for a storage request that ran past its time limit.
 */
const STORAGE_TIMEOUT_CODE = 'STORAGE_TIMEOUT'

/**
 * The 503 message for a storage request that ran past its time limit.
 */
const STORAGE_TIMEOUT_MESSAGE =
  'Storage took too long to answer, so nothing was saved. Try again in a moment.'

/**
 * Run one storage request, cancelled after `STORAGE_REQUEST_TIMEOUT_MS`.
 * @param run - Starts the request with the abort option the client takes.
 * @returns What the request returns.
 * @throws {HttpError} 503 `STORAGE_TIMEOUT` when the request is cancelled for its time.
 */
async function withTimeout<T>(
  run: (options: { abortSignal: AbortSignal }) => Promise<T>
): Promise<T> {
  try {
    return await run({ abortSignal: AbortSignal.timeout(getEnv().STORAGE_REQUEST_TIMEOUT_MS) })
  } catch (error) {
    if (error instanceof Error && (error.name === 'AbortError' || error.name === 'TimeoutError')) {
      throw new HttpError(STORAGE_TIMEOUT_MESSAGE, 503, STORAGE_TIMEOUT_CODE, undefined, {
        cause: error,
        retryAfterSeconds: 5,
        exposeMessage: true,
      })
    }
    throw error
  }
}

/**
 * Encrypt bytes and store them under a key, replacing any object already there.
 * @param key - The object key.
 * @param plain - The bytes to store; only their ciphertext is written.
 */
export async function putObject(key: string, plain: Buffer): Promise<void> {
  const command = new PutObjectCommand({
    Bucket: getEnv().STORAGE_BUCKET,
    Key: key,
    Body: encryptBytes(plain),
    ContentType: 'application/octet-stream',
  })
  await withTimeout(async (options) => storageClient().send(command, options))
}

/**
 * Fetch an object and decrypt it.
 * @param key - The object key.
 * @returns The original bytes.
 * @throws {Error} When the object is missing, or fails authentication (tampering or a wrong key).
 * @throws {HttpError} 503 `STORAGE_TIMEOUT` when storage does not answer in time.
 */
export async function getObject(key: string): Promise<Buffer> {
  const command = new GetObjectCommand({ Bucket: getEnv().STORAGE_BUCKET, Key: key })
  return withTimeout(async (options) => {
    const out = await storageClient().send(command, options)
    if (!out.Body) throw new Error('Storage returned no body.')
    return decryptBytes(Buffer.from(await out.Body.transformToByteArray()))
  })
}

/**
 * Delete an object. Deleting a key that does not exist succeeds.
 * @param key - The object key.
 */
export async function deleteObject(key: string): Promise<void> {
  const command = new DeleteObjectCommand({ Bucket: getEnv().STORAGE_BUCKET, Key: key })
  await withTimeout(async (options) => storageClient().send(command, options))
}
