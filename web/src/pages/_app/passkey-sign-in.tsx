import '@/lib/zod-jitless'
import { createFileRoute, useNavigate } from '@tanstack/react-router'
import { useId } from 'react'
import { z } from 'zod'
import { PasskeySignInButton } from '@/components/features/auth/passkey-sign-in'
import { PasskeysSection } from '@/components/features/profile/passkeys-section'
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card'
import { pageTitle } from '@/constants/app'
import { ROUTES } from '@/constants/routes'
import { safeLanding } from '@/lib/landing'
import { usePasskeyCreateSupport } from '@/queries/passkey-manage.queries'
import { usePasskeyConfig } from '@/queries/passkey.queries'

const TITLE = 'Sign in with your passkey'
const LEAD =
  'Household finances open only after a passkey sign-in, because they hold your bank and card statements.'
const STEPS = 'If you don’t have a passkey yet, create one below. Then sign in with it.'
const UNSUPPORTED =
  'This browser can’t use passkeys. Open the app in a current version of Chrome, Edge, Firefox or Safari to see household finances.'
const PASSKEYS_OFF =
  'Passkeys are turned off for this app, so household finances are closed. Ask the person who runs the app to turn them on.'

/**
 * Where a finance route sends a session that did not sign in with a passkey
 * (403 `PASSKEY_SIGN_IN_REQUIRED`, `installPasskeySignInRedirect`). `redirect`
 * is the page that asked; any value `safeLanding` refuses is dropped.
 */
export const Route = createFileRoute('/_app/passkey-sign-in')({
  validateSearch: z.object({ redirect: z.string().optional().catch(undefined) }),
  head: () => ({ meta: [{ title: pageTitle(TITLE) }] }),
  staticData: { crumb: TITLE },
  component: PasskeySignInPage,
})

/**
 * Why the household's finances need a passkey sign-in, the account's passkeys
 * with Create a passkey (the Security settings section, reused), and Sign in
 * with a passkey. Signing in replaces this session with a passkey one, then
 * returns to the page that asked, or the dashboard.
 */
function PasskeySignInPage() {
  const { redirect } = Route.useSearch()
  const navigate = useNavigate()
  const config = usePasskeyConfig()
  const passkeysOff = config.data?.mode === 'off'
  const support = usePasskeyCreateSupport()
  const addHeadingId = useId()
  const signInHeadingId = useId()
  const landing = safeLanding(redirect)

  /** Leaves for the page that asked, replacing this one in history. */
  const onSignedIn = () => {
    void (landing
      ? navigate({ href: landing, replace: true })
      : navigate({ to: ROUTES.dashboard, replace: true }))
  }

  return (
    <Card>
      <CardHeader>
        <CardTitle>
          <h1>{TITLE}</h1>
        </CardTitle>
        <CardDescription>{LEAD}</CardDescription>
      </CardHeader>
      <CardContent className="grid gap-6">
        {passkeysOff ? (
          <p className="text-sm">{PASSKEYS_OFF}</p>
        ) : (
          <>
            <section aria-labelledby={addHeadingId} className="grid gap-2">
              <h2 id={addHeadingId} className="text-sm font-medium">
                Add a passkey
              </h2>
              <p className="text-sm text-muted-foreground">{STEPS}</p>
              <PasskeysSection />
            </section>
            <section aria-labelledby={signInHeadingId} className="grid gap-2">
              <h2 id={signInHeadingId} className="text-sm font-medium">
                Sign in
              </h2>
              {support.known && !support.create ? <p className="text-sm">{UNSUPPORTED}</p> : null}
              <div>
                {/* No autofill runs on this page, so a prompt that ends without a sign-in has nothing to restart. */}
                <PasskeySignInButton onSignedIn={onSignedIn} onModalSettled={() => undefined} />
              </div>
            </section>
          </>
        )}
      </CardContent>
    </Card>
  )
}
