/**
 * @file The household's alert thresholds: any member reads them (the row is
 * created with the defaults on first read), an editor changes them. A change
 * affects the next evaluation only; alerts already recorded are left alone.
 */
import { SETTINGS_THRESHOLD_ORDER_MESSAGE } from '@/constants/finance.constants'
import type { FinanceSettings } from '@/database/models/finance-settings.model'
import { FinanceSettingsRepository } from '@/repositories/finance-settings.repository'
import { record } from '@/services/audit.service'
import { withTransaction } from '@/services/database.service'
import { fieldError } from '@/services/finance/categorisation.service'
import { lockWriter } from '@/services/finance/finance-access.service'
import type { Actor } from '@/types/actor'
import type { UpdateFinanceSettingsInput } from '@/validators/finance.validators'

const settingsRepository = new FinanceSettingsRepository()

/**
 * The household's settings, created with the defaults on the first read.
 * @param tenantId - The household.
 * @returns The settings.
 */
export async function getSettings(tenantId: string): Promise<FinanceSettings> {
  return settingsRepository.findOrCreate(tenantId)
}

/**
 * Change the household's thresholds. The new-merchant amount may not exceed
 * the large one, judged on the values after the change.
 * @param actor - The signed-in member.
 * @param tenantId - The household.
 * @param input - The validated changes.
 * @returns The settings as saved.
 * @throws {HttpError} 400 when the new-merchant amount would exceed the large one; 404 when the actor is not a member; 403 below editor.
 */
export async function updateSettings(
  actor: Actor,
  tenantId: string,
  input: UpdateFinanceSettingsInput
): Promise<FinanceSettings> {
  return withTransaction(async (tx) => {
    await lockWriter(actor, tenantId, tx)
    const current = await settingsRepository.findOrCreate(tenantId, tx)
    const large = input.largeTransactionMinor ?? current.largeTransactionMinor
    const newMerchant = input.newMerchantMinor ?? current.newMerchantMinor
    if (newMerchant > large) {
      throw fieldError(
        input.newMerchantMinor === undefined ? 'largeTransactionMinor' : 'newMerchantMinor',
        SETTINGS_THRESHOLD_ORDER_MESSAGE
      )
    }
    const saved = await settingsRepository.update(
      tenantId,
      {
        ...(input.largeTransactionMinor !== undefined && {
          largeTransactionMinor: input.largeTransactionMinor,
        }),
        ...(input.newMerchantMinor !== undefined && { newMerchantMinor: input.newMerchantMinor }),
        ...(input.statementOverdueDays !== undefined && {
          statementOverdueDays: input.statementOverdueDays,
        }),
      },
      actor.userId,
      tx
    )
    await record(
      {
        action: 'finance.settings_updated',
        actor,
        access: 'member',
        tenantId,
        targetId: tenantId,
        metadata: { changed: Object.keys(input) },
      },
      tx
    )
    return saved
  })
}
