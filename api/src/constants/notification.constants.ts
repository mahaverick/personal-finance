/**
 * @file The in-app notification types and paging limits. The type list has no
 * database CHECK constraint, so adding a type needs no migration; the
 * TypeScript type is its only enforcement.
 */

/**
 * Every in-app notification type this codebase produces:
 * `'tenant_invitation'` (to an existing, verified invitee; in-app only,
 * because the mailed link is the only way to accept), and
 * `'maintenance_mode_changed'`, which goes to every other platform owner and
 * admin when maintenance mode is switched on, escalated or switched off. The
 * billing types go to a workspace's owners: its trial ends in a few days, its
 * payment failed, Paid was cancelled, a member asked
 * to upgrade, the owner who paid left, or a join was refused because the
 * workspace is full. Each billing type carries
 * its email when it has one, so the email is never sent twice.
 * `'account_deletion_requested'` goes to every platform admin, with its
 * email, when a customer asks us to delete their account.
 * `'member_passkey_created'` goes, with its email, to the other members of
 * every workspace a user belongs to when that user enrols their first
 * passkey from a session that did not sign in by passkey: a security notice,
 * so its email cannot be switched off.
 * `'finance_statement_imported'` and `'finance_statement_needs_attention'` go,
 * with their email, to the member who uploaded a statement once its import
 * ends: imported, or stopped or found totals that don't match.
 * The four `'finance_card_…'` types go to every member of a household when a
 * card statement charged interest, a bill was not paid in full, a bill is
 * more than the paying account holds, or a bill is due within five days;
 * they carry their email unless the statement was already past due when it
 * was read. The four budget and spend-target types go to every member when a
 * budget reaches its warning percentage or its amount in a month, a spend
 * target falls behind pace, or it is reached; the warning and the reached
 * notice are in-app only. The forecast type goes to every member when an
 * account's forecast goes below zero within 30 days. The statement type goes
 * to every member when an account's latest statement is older than the rule
 * allows. The unusual-transaction type goes to every member when a recent
 * debit is larger than the household's setting (by email too) or goes to a new
 * merchant (in-app only). Every type
 * starts with both channels on: a user's preference row only turns one off.
 */
export const NOTIFICATION_TYPES = [
  'tenant_invitation',
  'maintenance_mode_changed',
  'billing_trial_ending',
  'billing_payment_failed',
  'billing_paid_cancelled',
  'billing_upgrade_requested',
  'billing_payer_left',
  'workspace_full',
  'account_deletion_requested',
  'member_passkey_created',
  'finance_statement_imported',
  'finance_statement_needs_attention',
  'finance_card_interest_charged',
  'finance_card_partial_payment',
  'finance_card_bill_exceeds_balance',
  'finance_card_bill_due',
  'finance_budget_warning',
  'finance_budget_exceeded',
  'finance_spend_target_behind',
  'finance_spend_target_reached',
  'finance_forecast_shortfall',
  'finance_statement_overdue',
  'finance_unusual_transaction',
] as const

/**
 * The notification types only platform staff see: a user with no platform
 * membership gets none of them in their preferences list, and an update
 * naming one is refused as a nonexistent type.
 */
export const STAFF_ONLY_NOTIFICATION_TYPES = [
  'maintenance_mode_changed',
  'account_deletion_requested',
] as const

/**
 * One of the fixed set of notification types a `notifications` or
 * `notification_preferences` row may carry.
 */
export type NotificationType = (typeof NOTIFICATION_TYPES)[number]

/**
 * The most notifications the SSE replay sends a reconnecting client
 * (`fetchMissedNotifications`); the list endpoint's page size comes from
 * `listParamsSchema`.
 */
export const SSE_REPLAY_LIMIT = 100

/**
 * Bytes a notification stream may have queued for a client before the
 * client is treated as stalled and dropped. Bounds per-connection memory.
 */
export const SSE_MAX_BUFFERED_BYTES = 1_048_576
