CREATE TABLE "finance_settings" (
	"tenant_id" varchar(36) PRIMARY KEY NOT NULL,
	"large_transaction_minor" bigint DEFAULT 5000000 NOT NULL,
	"new_merchant_minor" bigint DEFAULT 1000000 NOT NULL,
	"statement_overdue_days" integer DEFAULT 40 NOT NULL,
	"updated_by_user_id" varchar(36),
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "finance_settings_large_check" CHECK ("finance_settings"."large_transaction_minor" > 0),
	CONSTRAINT "finance_settings_new_merchant_check" CHECK ("finance_settings"."new_merchant_minor" > 0 and "finance_settings"."new_merchant_minor" <= "finance_settings"."large_transaction_minor"),
	CONSTRAINT "finance_settings_overdue_days_check" CHECK ("finance_settings"."statement_overdue_days" between 20 and 120)
);
--> statement-breakpoint
ALTER TABLE "audit_logs" DROP CONSTRAINT "audit_logs_target_type_check";--> statement-breakpoint
ALTER TABLE "finance_alerts" DROP CONSTRAINT "finance_alerts_kind_check";--> statement-breakpoint
ALTER TABLE "finance_settings" ADD CONSTRAINT "finance_settings_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "finance_settings" ADD CONSTRAINT "finance_settings_updated_by_user_id_users_id_fk" FOREIGN KEY ("updated_by_user_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "audit_logs" ADD CONSTRAINT "audit_logs_target_type_check" CHECK ("audit_logs"."target_type" is null or "audit_logs"."target_type" in ('tenant', 'membership', 'invitation', 'settings', 'user', 'email_message', 'email_suppression', 'platform', 'plan', 'billing', 'tax_document', 'finance_account', 'finance_member', 'finance_statement', 'finance_transaction', 'finance_category', 'finance_rule', 'finance_budget', 'finance_spend_target', 'finance_expected_item', 'finance_settings'));--> statement-breakpoint
ALTER TABLE "finance_alerts" ADD CONSTRAINT "finance_alerts_kind_check" CHECK ("finance_alerts"."kind" in ('card_interest_charged', 'card_partial_payment', 'card_bill_exceeds_balance', 'card_bill_due', 'budget_warning', 'budget_exceeded', 'spend_target_behind', 'spend_target_reached', 'forecast_shortfall', 'statement_overdue'));