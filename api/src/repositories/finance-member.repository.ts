/**
 * @file Query access to `finance_members`. It does not extend
 * `BaseRepository`: the table has no `deletedAt`, and every query takes the
 * tenant, so no lookup can reach another household's person.
 */
import { and, asc, eq, sql } from 'drizzle-orm'
import { financeMemberModel, type FinanceMember } from '@/database/models/finance-member.model'
import { db, type DbExecutor, type DbTransaction } from '@/services/database.service'

/**
 * The columns a member update may change.
 */
export type FinanceMemberChanges = Partial<Pick<FinanceMember, 'displayName' | 'statementNames'>>

/**
 * Query access to `finance_members`.
 */
export class FinanceMemberRepository {
  /**
   * Make a member row for each membership of the tenant that has none. The
   * display name is the user's name, else the part of their address before
   * the `@`; the statement names start as that full name, uppercased, when
   * the user has one. A concurrent call is harmless: the unique index
   * (tenant, user) makes the second insert skip the row.
   * @param tenantId - The tenant.
   * @param executor - Where to run the query. Defaults to the pool.
   */
  async ensureForMemberships(tenantId: string, executor: DbExecutor = db): Promise<void> {
    await executor.execute(sql`
      insert into finance_members (tenant_id, user_id, display_name, statement_names)
      select
        m.tenant_id,
        m.user_id,
        left(coalesce(
          nullif(trim(coalesce(u.first_name, '') || ' ' || coalesce(u.last_name, '')), ''),
          split_part(u.email, '@', 1)
        ), 100),
        case
          when trim(coalesce(u.first_name, '') || ' ' || coalesce(u.last_name, '')) = ''
            then '{}'::text[]
          else array[left(upper(regexp_replace(
            trim(coalesce(u.first_name, '') || ' ' || coalesce(u.last_name, '')), '\\s+', ' ', 'g'
          )), 100)]
        end
      from user_memberships m
      join users u on u.id = m.user_id and u.deleted_at is null
      where m.tenant_id = ${tenantId}
        and not exists (
          select 1 from finance_members f
          where f.tenant_id = m.tenant_id and f.user_id = m.user_id
        )
      on conflict do nothing
    `)
  }

  /**
   * Every person of a tenant.
   * @param tenantId - The tenant.
   * @param executor - Where to run the query. Defaults to the pool.
   * @returns The rows, oldest first.
   */
  async listByTenant(tenantId: string, executor: DbExecutor = db): Promise<FinanceMember[]> {
    return executor
      .select()
      .from(financeMemberModel)
      .where(eq(financeMemberModel.tenantId, tenantId))
      .orderBy(asc(financeMemberModel.createdAt), asc(financeMemberModel.id))
  }

  /**
   * One person of a tenant.
   * @param tenantId - The tenant.
   * @param id - The person's id.
   * @param executor - Where to run the query. Defaults to the pool.
   * @returns The row, or undefined when the tenant has no such person.
   */
  async findById(
    tenantId: string,
    id: string,
    executor: DbExecutor = db
  ): Promise<FinanceMember | undefined> {
    const [row] = await executor
      .select()
      .from(financeMemberModel)
      .where(and(eq(financeMemberModel.tenantId, tenantId), eq(financeMemberModel.id, id)))
    return row
  }

  /**
   * Lock one person of a tenant for the rest of the transaction.
   * @param tenantId - The tenant.
   * @param id - The person's id.
   * @param executor - The transaction to hold the lock in.
   * @returns The locked row, or undefined when the tenant has no such person.
   */
  async lockById(
    tenantId: string,
    id: string,
    executor: DbTransaction
  ): Promise<FinanceMember | undefined> {
    const [row] = await executor
      .select()
      .from(financeMemberModel)
      .where(and(eq(financeMemberModel.tenantId, tenantId), eq(financeMemberModel.id, id)))
      .for('no key update')
    return row
  }

  /**
   * Change a person's columns.
   * @param tenantId - The tenant.
   * @param id - The person's id.
   * @param values - The columns to change.
   * @param executor - Where to run the query. Defaults to the pool.
   * @returns The updated row, or undefined when the tenant has no such person.
   */
  async update(
    tenantId: string,
    id: string,
    values: FinanceMemberChanges,
    executor: DbExecutor = db
  ): Promise<FinanceMember | undefined> {
    const [row] = await executor
      .update(financeMemberModel)
      .set({ ...values, updatedAt: sql`now()` })
      .where(and(eq(financeMemberModel.tenantId, tenantId), eq(financeMemberModel.id, id)))
      .returning()
    return row
  }

  /**
   * The people of a tenant whose statements print a name.
   * @param tenantId - The tenant.
   * @param name - The normalised, uppercased name.
   * @param executor - Where to run the query. Defaults to the pool.
   * @returns At most two rows: enough to tell no match, one match and an ambiguous name apart.
   */
  async findByStatementName(
    tenantId: string,
    name: string,
    executor: DbExecutor = db
  ): Promise<FinanceMember[]> {
    return executor
      .select()
      .from(financeMemberModel)
      .where(
        and(
          eq(financeMemberModel.tenantId, tenantId),
          sql`${financeMemberModel.statementNames} @> array[${name}]::text[]`
        )
      )
      .orderBy(asc(financeMemberModel.createdAt), asc(financeMemberModel.id))
      .limit(2)
  }
}
