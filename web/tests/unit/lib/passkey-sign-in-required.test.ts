import type { AnyRouter } from '@tanstack/react-router'
import axios, { AxiosError, type AxiosAdapter } from 'axios'
import { afterEach, describe, expect, it, vi } from 'vite-plus/test'
import {
  installPasskeySignInRedirect,
  isPasskeySignInRequired,
  PASSKEY_SIGN_IN_PATH,
} from '@/lib/passkey-sign-in-required'

/** A client whose every request is refused with `status` and `code`. */
function clientRefusing(status: number, code: string) {
  /** Refuses the request the way the API would. */
  const adapter: AxiosAdapter = (config) =>
    Promise.reject(
      new AxiosError('refused', String(status), config, null, {
        status,
        statusText: '',
        headers: {},
        config,
        data: { success: false, message: 'Sign in with your passkey.', code },
      })
    )
  return axios.create({ adapter })
}

/** A router stand-in on `href`, with a spy for `navigate`. */
function routerAt(href: string) {
  const navigate = vi.fn(() => Promise.resolve())
  const pathname = href.split('?', 1)[0] ?? href
  const router = { state: { location: { href, pathname } }, navigate } as unknown as AnyRouter
  return { router, navigate }
}

describe('installPasskeySignInRedirect', () => {
  let uninstall: (() => void) | undefined

  afterEach(() => {
    uninstall?.()
    uninstall = undefined
  })

  it('a 403 PASSKEY_SIGN_IN_REQUIRED sends the user to the passkey sign-in page, carrying where they were, and still rejects', async () => {
    const client = clientRefusing(403, 'PASSKEY_SIGN_IN_REQUIRED')
    const { router, navigate } = routerAt('/finance?month=2026-11')
    uninstall = installPasskeySignInRedirect(client, router)

    await expect(client.get('/x')).rejects.toBeInstanceOf(AxiosError)

    expect(navigate).toHaveBeenCalledWith({
      to: PASSKEY_SIGN_IN_PATH,
      search: { redirect: '/finance?month=2026-11' },
    })
  })

  it('does not navigate for another 403, or for the code on another status', async () => {
    const { router, navigate } = routerAt('/finance')
    const other = clientRefusing(403, 'FORBIDDEN')
    const offOther = installPasskeySignInRedirect(other, router)
    const wrongStatus = clientRefusing(401, 'PASSKEY_SIGN_IN_REQUIRED')
    uninstall = installPasskeySignInRedirect(wrongStatus, router)

    await expect(other.get('/x')).rejects.toBeInstanceOf(AxiosError)
    await expect(wrongStatus.get('/x')).rejects.toBeInstanceOf(AxiosError)
    offOther()

    expect(navigate).not.toHaveBeenCalled()
  })

  it('stays put when the refusal comes from the passkey sign-in page itself', async () => {
    const client = clientRefusing(403, 'PASSKEY_SIGN_IN_REQUIRED')
    const { router, navigate } = routerAt(`${PASSKEY_SIGN_IN_PATH}?redirect=%2Ffinance`)
    uninstall = installPasskeySignInRedirect(client, router)

    await expect(client.get('/x')).rejects.toBeInstanceOf(AxiosError)

    expect(navigate).not.toHaveBeenCalled()
  })

  it('stops after the cleanup', async () => {
    const client = clientRefusing(403, 'PASSKEY_SIGN_IN_REQUIRED')
    const { router, navigate } = routerAt('/finance')
    installPasskeySignInRedirect(client, router)()

    await expect(client.get('/x')).rejects.toBeInstanceOf(AxiosError)

    expect(navigate).not.toHaveBeenCalled()
  })
})

describe('isPasskeySignInRequired', () => {
  it('is true only for a 403 with the code', async () => {
    const refusal = await clientRefusing(403, 'PASSKEY_SIGN_IN_REQUIRED')
      .get('/x')
      .catch((error: unknown) => error)
    const other = await clientRefusing(403, 'PASSKEY_SETUP_REQUIRED')
      .get('/x')
      .catch((error: unknown) => error)

    expect(isPasskeySignInRequired(refusal)).toBe(true)
    expect(isPasskeySignInRequired(other)).toBe(false)
    expect(isPasskeySignInRequired(new Error('x'))).toBe(false)
  })
})
