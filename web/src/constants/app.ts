/**
 * The product name: the suffix of every page title and the heading of the
 * signed-out pages' brand panel. A derived project changes it here.
 */
export const APP_NAME = 'Household Finance'

/** The one line under the app name on the signed-out pages' brand panel. */
export const APP_TAGLINE = 'Your household’s statements, spending and card bills in one place.'

/** A page's document title: `Profile` becomes `Profile · Household Finance`. */
export function pageTitle(page: string): string {
  return `${page} · ${APP_NAME}`
}
