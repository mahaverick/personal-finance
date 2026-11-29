CREATE TABLE "finance_alerts" (
	"id" varchar(36) PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"tenant_id" varchar(36) NOT NULL,
	"kind" varchar(32) NOT NULL,
	"dedupe_key" varchar(100) NOT NULL,
	"statement_id" varchar(36),
	"account_id" varchar(36),
	"details" jsonb NOT NULL,
	"is_emailed" boolean NOT NULL,
	"notified_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "finance_alerts_kind_check" CHECK ("finance_alerts"."kind" in ('card_interest_charged', 'card_partial_payment', 'card_bill_exceeds_balance', 'card_bill_due'))
);
--> statement-breakpoint
ALTER TABLE "finance_alerts" ADD CONSTRAINT "finance_alerts_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "finance_alerts" ADD CONSTRAINT "finance_alerts_statement_id_finance_statements_id_fk" FOREIGN KEY ("statement_id") REFERENCES "public"."finance_statements"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "finance_alerts" ADD CONSTRAINT "finance_alerts_account_id_finance_accounts_id_fk" FOREIGN KEY ("account_id") REFERENCES "public"."finance_accounts"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "finance_alerts_tenant_dedupe_unique" ON "finance_alerts" USING btree ("tenant_id","dedupe_key");--> statement-breakpoint
CREATE INDEX "finance_alerts_tenant_pending_idx" ON "finance_alerts" USING btree ("tenant_id","created_at") WHERE "finance_alerts"."notified_at" is null;--> statement-breakpoint
CREATE INDEX "finance_alerts_tenant_statement_idx" ON "finance_alerts" USING btree ("tenant_id","statement_id");--> statement-breakpoint
CREATE INDEX "finance_alerts_tenant_account_idx" ON "finance_alerts" USING btree ("tenant_id","account_id");