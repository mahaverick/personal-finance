/**
 * @file The notification types this codebase produces: invitations, the
 * maintenance-mode notice, the six billing notices and the account deletion
 * alert.
 */
import { describe, expect, it } from 'vite-plus/test'
import {
  NOTIFICATION_TYPES,
  STAFF_ONLY_NOTIFICATION_TYPES,
} from '@/constants/notification.constants'

describe('NOTIFICATION_TYPES', () => {
  it('lists exactly the invitation, the maintenance-mode notice, the billing notices, the deletion alert and the member passkey notice', () => {
    expect(NOTIFICATION_TYPES).toEqual([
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
    ])
  })

  it('keeps the maintenance-mode notice and the deletion alert staff-only', () => {
    expect(STAFF_ONLY_NOTIFICATION_TYPES).toEqual([
      'maintenance_mode_changed',
      'account_deletion_requested',
    ])
  })
})
