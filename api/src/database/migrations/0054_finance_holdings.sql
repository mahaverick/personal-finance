CREATE TABLE "finance_holding_snapshots" (
	"id" varchar(36) PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"tenant_id" varchar(36) NOT NULL,
	"account_id" varchar(36) NOT NULL,
	"statement_id" varchar(36) NOT NULL,
	"as_of" date NOT NULL,
	"summary" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"is_current" boolean DEFAULT false NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "finance_holding_snapshots_statement_unique" UNIQUE("statement_id")
);
--> statement-breakpoint
CREATE TABLE "finance_holdings" (
	"id" varchar(36) PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"tenant_id" varchar(36) NOT NULL,
	"snapshot_id" varchar(36) NOT NULL,
	"asset_class" varchar(12) NOT NULL,
	"symbol" text NOT NULL,
	"isin" varchar(12) NOT NULL,
	"sector" text,
	"instrument_type" text,
	"quantity" numeric NOT NULL,
	"quantity_available" numeric NOT NULL,
	"quantity_long_term" numeric,
	"quantity_pledged_margin" numeric NOT NULL,
	"quantity_pledged_loan" numeric NOT NULL,
	"quantity_discrepant" numeric NOT NULL,
	"average_price_minor" bigint NOT NULL,
	"last_price_minor" bigint NOT NULL,
	"invested_minor" bigint NOT NULL,
	"present_minor" bigint NOT NULL,
	"pnl_minor" bigint NOT NULL,
	"line_no" integer NOT NULL,
	CONSTRAINT "finance_holdings_asset_class_check" CHECK ("finance_holdings"."asset_class" in ('equity', 'mutual_fund'))
);
--> statement-breakpoint
ALTER TABLE "finance_accounts" DROP CONSTRAINT "finance_accounts_statement_format_check";--> statement-breakpoint
ALTER TABLE "finance_statements" DROP CONSTRAINT "finance_statements_parser_format_check";--> statement-breakpoint
ALTER TABLE "finance_holding_snapshots" ADD CONSTRAINT "finance_holding_snapshots_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "finance_holding_snapshots" ADD CONSTRAINT "finance_holding_snapshots_account_id_finance_accounts_id_fk" FOREIGN KEY ("account_id") REFERENCES "public"."finance_accounts"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "finance_holding_snapshots" ADD CONSTRAINT "finance_holding_snapshots_statement_id_finance_statements_id_fk" FOREIGN KEY ("statement_id") REFERENCES "public"."finance_statements"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "finance_holdings" ADD CONSTRAINT "finance_holdings_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "finance_holdings" ADD CONSTRAINT "finance_holdings_snapshot_id_finance_holding_snapshots_id_fk" FOREIGN KEY ("snapshot_id") REFERENCES "public"."finance_holding_snapshots"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "finance_holding_snapshots_current_unique" ON "finance_holding_snapshots" USING btree ("account_id","as_of") WHERE "finance_holding_snapshots"."is_current";--> statement-breakpoint
CREATE INDEX "finance_holding_snapshots_tenant_account_as_of_idx" ON "finance_holding_snapshots" USING btree ("tenant_id","account_id","as_of");--> statement-breakpoint
CREATE UNIQUE INDEX "finance_holdings_snapshot_line_unique" ON "finance_holdings" USING btree ("snapshot_id","line_no");--> statement-breakpoint
CREATE INDEX "finance_holdings_tenant_snapshot_idx" ON "finance_holdings" USING btree ("tenant_id","snapshot_id");--> statement-breakpoint
ALTER TABLE "finance_accounts" ADD CONSTRAINT "finance_accounts_statement_format_check" CHECK ("finance_accounts"."statement_format" is null or "finance_accounts"."statement_format" in ('hdfc_savings', 'hdfc_credit_card', 'idfc_savings', 'axis_savings', 'icici_credit_card', 'zerodha_holdings'));--> statement-breakpoint
ALTER TABLE "finance_statements" ADD CONSTRAINT "finance_statements_parser_format_check" CHECK ("finance_statements"."parser_format" is null or "finance_statements"."parser_format" in ('hdfc_savings', 'hdfc_credit_card', 'idfc_savings', 'axis_savings', 'icici_credit_card', 'zerodha_holdings'));--> statement-breakpoint
-- Live Zerodha broker accounts made before this stage take the holdings export format.
UPDATE "finance_accounts" SET "statement_format" = 'zerodha_holdings' WHERE "institution" = 'zerodha' AND "kind" = 'broker' AND "statement_format" IS NULL AND "deleted_at" IS NULL;