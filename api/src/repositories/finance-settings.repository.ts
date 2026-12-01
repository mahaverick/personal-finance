/**
 * @file Query access to `finance_settings`. Every query takes the tenant, so
 * no lookup can reach another household's thresholds.
 */
import { eq } from 'drizzle-orm'
import {
  financeSettingsModel,
  type FinanceSettings,
} from '@/database/models/finance-settings.model'
import { db, type DbExecutor } from '@/services/database.service'

const settings = financeSettingsModel

/**
 * The columns a settings update may change.
 */
export type FinanceSettingsChanges = Partial<
  Pick<FinanceSettings, 'largeTransactionMinor' | 'newMerchantMinor' | 'statementOverdueDays'>
>

/**
 * Query access to `finance_settings`.
 */
export class FinanceSettingsRepository {
  /**
   * The household's settings, created with the defaults when it has none.
   * Two readers at once both end with the one row.
   * @param tenantId - The household.
   * @param executor - Where to run the query. Defaults to the pool.
   * @returns The row.
   */
  async findOrCreate(tenantId: string, executor: DbExecutor = db): Promise<FinanceSettings> {
    await executor.insert(settings).values({ tenantId }).onConflictDoNothing()
    const [row] = await executor.select().from(settings).where(eq(settings.tenantId, tenantId))
    if (!row) throw new Error('The finance settings row is missing after its insert.')
    return row
  }

  /**
   * Change the household's settings.
   * @param tenantId - The household.
   * @param changes - The columns to set.
   * @param updatedByUserId - Who changed them.
   * @param executor - Where to run the query. Defaults to the pool.
   * @returns The row as saved.
   */
  async update(
    tenantId: string,
    changes: FinanceSettingsChanges,
    updatedByUserId: string,
    executor: DbExecutor = db
  ): Promise<FinanceSettings> {
    const [row] = await executor
      .update(settings)
      .set({ ...changes, updatedByUserId, updatedAt: new Date() })
      .where(eq(settings.tenantId, tenantId))
      .returning()
    if (!row) throw new Error('The finance settings row is missing at its update.')
    return row
  }
}
