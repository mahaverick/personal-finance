/**
 * @file Razorpay Checkout's script is refused under the production policy:
 * this app takes no payments, so `script-src` names no Razorpay host. It
 * loads the script the way `loadRazorpay()` in `src/lib/razorpay-checkout.ts`
 * does (the bundle does not export that function, and `script-src` matches
 * the script's URL whoever adds the tag). The browser refuses the request
 * before it leaves, so nothing reaches Razorpay's servers. Tagged `@no-api`,
 * so CI runs it against the container with nothing behind `/api`.
 */
import { expect, test } from '@playwright/test'
import {
  CONTENT_SECURITY_POLICY,
  flushCspReports,
  requireServedApp,
  watchCspViolations,
} from './csp'

test.beforeEach(requireServedApp)

/** `SCRIPT_SRC` in `src/lib/razorpay-checkout.ts`, which its unit test pins too. */
const SCRIPT_SRC = 'https://checkout.razorpay.com/v1/checkout.js'

test("the policy refuses Razorpay Checkout's script", { tag: '@no-api' }, async ({ page }) => {
  const violations = await watchCspViolations(page)
  const response = await page.goto('/login')
  expect(response?.headers()['content-security-policy']).toBe(CONTENT_SECURITY_POLICY)
  await expect(page.getByRole('heading', { name: 'Sign in', level: 1 })).toBeVisible()

  const loaded = await page.evaluate(
    (src) =>
      new Promise<string>((resolve) => {
        const script = document.createElement('script')
        script.src = src
        script.async = true
        script.addEventListener('load', () => {
          resolve('loaded')
        })
        script.addEventListener('error', () => {
          resolve('error')
        })
        document.head.append(script)
      }),
    SCRIPT_SRC
  )

  expect(loaded).toBe('error')
  await flushCspReports(page)
  expect(violations).toContainEqual(expect.stringContaining('script-src'))
})
