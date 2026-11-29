import { QueryClientProvider } from '@tanstack/react-query'
import { createMemoryHistory, createRouter, RouterProvider } from '@tanstack/react-router'
import { render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { http } from 'msw'
import { beforeEach, describe, expect, it, vi } from 'vite-plus/test'
import { resetSessionForTests } from '@/http/session'
import { queryClient, ROUTER_DEFAULTS } from '@/router'
import { routeTree } from '@/routeTree.gen'
import { useAuthStore } from '@/states/auth.store'
import { ok, testUser } from '@/tests/mocks/handlers'
import { server } from '@/tests/mocks/server'

const webauthn = vi.hoisted(() => ({ support: vi.fn(), request: vi.fn() }))

vi.mock('@/lib/webauthn', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/webauthn')>()),
  passkeySupport: webauthn.support,
  requestPasskey: webauthn.request,
}))

/** Mounts the real route tree at `path` and returns the router. */
function renderAt(path: string) {
  const router = createRouter({
    routeTree,
    context: { queryClient },
    history: createMemoryHistory({ initialEntries: [path] }),
    ...ROUTER_DEFAULTS,
  })
  render(
    <QueryClientProvider client={queryClient}>
      <RouterProvider router={router as never} />
    </QueryClientProvider>
  )
  return router
}

describe('passkey sign-in page', () => {
  beforeEach(() => {
    resetSessionForTests()
    queryClient.clear()
    useAuthStore.setState({
      accessToken: 'link-token',
      user: testUser,
      isAuthenticated: true,
      isBootstrapped: true,
    })
    webauthn.support.mockReset().mockResolvedValue({ create: true, autofill: false })
    webauthn.request.mockReset().mockResolvedValue({ id: 'cred' })
    server.use(
      http.post('/api/v1/auth/passkeys/sign-in/options', () =>
        ok({ challengeId: 'c', options: {} }, 'Options.')
      ),
      http.post('/api/v1/auth/passkeys/sign-in/verify', () =>
        ok(
          { user: testUser, accessToken: 'passkey-token', isNewUser: false, redirect: null },
          'Signed in.'
        )
      )
    )
  })

  it('explains why, offers to add a passkey, and to sign in with one', async () => {
    renderAt('/passkey-sign-in')

    expect(
      await screen.findByRole('heading', { level: 1, name: 'Sign in with your passkey' })
    ).toBeInTheDocument()
    expect(
      screen.getByText(/^Household finances open only after a passkey sign-in/)
    ).toBeInTheDocument()
    expect(await screen.findByRole('button', { name: 'Create a passkey' })).toBeInTheDocument()
    expect(
      await screen.findByRole('button', { name: 'Sign in with a passkey' })
    ).toBeInTheDocument()
  })

  it('signs in with the passkey and returns to the page that asked for it', async () => {
    const router = renderAt('/passkey-sign-in?redirect=%2Fsettings%2Faccount%2Fprofile')

    await userEvent
      .setup()
      .click(await screen.findByRole('button', { name: 'Sign in with a passkey' }))

    await waitFor(() => {
      expect(router.state.location.pathname).toBe('/settings/account/profile')
    })
    expect(useAuthStore.getState().accessToken).toBe('passkey-token')
  })

  it('lands on the dashboard when the redirect is not a safe in-app path', async () => {
    const router = renderAt('/passkey-sign-in?redirect=https%3A%2F%2Fevil.test%2F')

    await userEvent
      .setup()
      .click(await screen.findByRole('button', { name: 'Sign in with a passkey' }))

    await waitFor(() => {
      expect(router.state.location.pathname).toBe('/dashboard')
    })
  })

  it('says why where the browser cannot use passkeys', async () => {
    webauthn.support.mockResolvedValue({ create: false, autofill: false })
    renderAt('/passkey-sign-in')

    expect(await screen.findByText(/This browser can’t use passkeys/)).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Sign in with a passkey' })).not.toBeInTheDocument()
  })
})
