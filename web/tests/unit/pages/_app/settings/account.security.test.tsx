import { QueryClientProvider } from '@tanstack/react-query'
import { createMemoryHistory, createRouter, RouterProvider } from '@tanstack/react-router'
import { act, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { http } from 'msw'
import { beforeEach, describe, expect, it } from 'vite-plus/test'
import { resetSessionForTests } from '@/http/session'
import { router as appRouter, queryClient, ROUTER_DEFAULTS } from '@/router'
import { routeTree } from '@/routeTree.gen'
import { useAuthStore } from '@/states/auth.store'
import { fail, ok, testUser } from '@/tests/mocks/handlers'
import { server } from '@/tests/mocks/server'

/** Mounts the real route tree on the security settings. */
function renderSecurity() {
  const router = createRouter({
    routeTree,
    context: { queryClient },
    history: createMemoryHistory({ initialEntries: ['/settings/account/security'] }),
    ...ROUTER_DEFAULTS,
  })
  render(
    <QueryClientProvider client={queryClient}>
      <RouterProvider router={router as never} />
    </QueryClientProvider>
  )
}

describe('security settings page', () => {
  beforeEach(() => {
    resetSessionForTests()
    queryClient.clear()
    useAuthStore.setState({
      accessToken: 'access-token',
      user: testUser,
      isAuthenticated: true,
      isBootstrapped: true,
    })
  })

  it('renders the Security section under the layout heading', async () => {
    renderSecurity()

    expect(await screen.findByRole('heading', { level: 1, name: 'Security' })).toBeInTheDocument()
    expect(await screen.findByRole('region', { name: 'Security' })).toBeInTheDocument()
    expect(screen.getByRole('heading', { level: 2, name: 'Security' })).toHaveClass('sr-only')
    expect(
      await screen.findByRole('button', { name: 'Sign out other sessions' })
    ).toBeInTheDocument()
  })

  it('lists the account’s passkeys on the page', async () => {
    server.use(
      http.get('/api/v1/auth/passkeys', () =>
        ok(
          {
            passkeys: [
              {
                id: 'pk-1',
                name: 'MacBook',
                provider: { name: 'iCloud Keychain', iconLight: null, iconDark: null },
                synced: true,
                createdAt: '2026-10-01T10:00:00.000Z',
                lastUsedAt: null,
                credentialId: 'cred-1',
              },
            ],
            userHandle: 'H',
          },
          'Passkeys retrieved.'
        )
      )
    )
    renderSecurity()

    expect(await screen.findByText('MacBook')).toBeInTheDocument()
    expect(screen.getByRole('heading', { level: 3, name: 'Passkeys' })).toBeInTheDocument()
  })

  it('a passkey delete refused for a session that did not sign in by passkey sends the user to the passkey sign-in page', async () => {
    server.use(
      http.get('/api/v1/auth/passkeys', () =>
        ok(
          {
            passkeys: [
              {
                id: 'pk-1',
                name: 'MacBook',
                provider: { name: 'iCloud Keychain', iconLight: null, iconDark: null },
                synced: true,
                createdAt: '2026-10-01T10:00:00.000Z',
                lastUsedAt: null,
                credentialId: 'cred-1',
              },
            ],
            userHandle: 'H',
          },
          'Passkeys retrieved.'
        )
      ),
      http.delete('/api/v1/auth/passkeys/pk-1', () =>
        fail(
          'Sign in with one of your passkeys to add or delete a passkey.',
          403,
          'PASSKEY_SIGN_IN_REQUIRED'
        )
      )
    )
    // The app's own router: the redirect interceptor is installed on it (src/router.tsx).
    await act(() => appRouter.navigate({ to: '/settings/account/security' }))
    render(
      <QueryClientProvider client={queryClient}>
        <RouterProvider router={appRouter} />
      </QueryClientProvider>
    )
    const user = userEvent.setup()

    await user.click(await screen.findByRole('button', { name: 'Delete MacBook' }))
    const dialog = await screen.findByRole('alertdialog')
    await user.click(within(dialog).getByRole('button', { name: 'Delete passkey' }))

    await waitFor(() => {
      expect(appRouter.state.location.pathname).toBe('/passkey-sign-in')
    })
    expect(appRouter.state.location.search).toEqual({ redirect: '/settings/account/security' })
  })
})
