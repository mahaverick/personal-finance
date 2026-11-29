/**
 * @file Authenticated encryption for statement files and saved statement
 * passwords. Sealed format: version (1 byte, 0x01) | iv (12) | tag (16) | ciphertext.
 */
import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto'
import { getEnv } from '@/configs/env.config'

const VERSION = 1
const IV_BYTES = 12
const TAG_BYTES = 16
const HEADER_BYTES = 1 + IV_BYTES + TAG_BYTES

/**
 * Read the data key from the validated environment.
 * @returns The 32-byte AES key.
 */
function dataKey(): Buffer {
  return Buffer.from(getEnv().DATA_ENCRYPTION_KEY, 'base64')
}

/**
 * Encrypt bytes with AES-256-GCM under a fresh random IV.
 * @param plain - The bytes to protect.
 * @returns The sealed value: version, IV, tag, then ciphertext.
 */
export function encryptBytes(plain: Buffer): Buffer {
  const iv = randomBytes(IV_BYTES)
  const cipher = createCipheriv('aes-256-gcm', dataKey(), iv)
  const ciphertext = Buffer.concat([cipher.update(plain), cipher.final()])
  return Buffer.concat([Buffer.from([VERSION]), iv, cipher.getAuthTag(), ciphertext])
}

/**
 * Decrypt a value made by `encryptBytes`.
 * @param sealed - The sealed value.
 * @returns The original bytes.
 * @throws {Error} When the value is too short, has an unknown version, or fails authentication (tampering or a wrong key).
 */
export function decryptBytes(sealed: Buffer): Buffer {
  if (sealed.length < HEADER_BYTES) throw new Error('Sealed value is too short.')
  if (sealed[0] !== VERSION) throw new Error('Unsupported sealed value version.')
  const iv = sealed.subarray(1, 1 + IV_BYTES)
  const tag = sealed.subarray(1 + IV_BYTES, HEADER_BYTES)
  const decipher = createDecipheriv('aes-256-gcm', dataKey(), iv)
  decipher.setAuthTag(tag)
  return Buffer.concat([decipher.update(sealed.subarray(HEADER_BYTES)), decipher.final()])
}

/**
 * Encrypt a UTF-8 string.
 * @param plain - The text to protect.
 * @returns The sealed bytes, base64-encoded.
 */
export function encryptString(plain: string): string {
  return encryptBytes(Buffer.from(plain, 'utf8')).toString('base64')
}

/**
 * Decrypt a value made by `encryptString`.
 * @param sealed - The base64 sealed value.
 * @returns The original text.
 * @throws {Error} Under the same conditions as `decryptBytes`.
 */
export function decryptString(sealed: string): string {
  return decryptBytes(Buffer.from(sealed, 'base64')).toString('utf8')
}
