CREATE TABLE "finance_expected_items" (
	"id" varchar(36) PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"tenant_id" varchar(36) NOT NULL,
	"account_id" varchar(36) NOT NULL,
	"name" varchar(80) NOT NULL,
	"direction" varchar(8) NOT NULL,
	"amount_minor" bigint NOT NULL,
	"schedule" jsonb NOT NULL,
	"starts_on" date NOT NULL,
	"ends_on" date,
	"category_id" varchar(36),
	"match_merchant" varchar(120),
	"source" varchar(8) NOT NULL,
	"status" varchar(9) NOT NULL,
	"created_by_user_id" varchar(36),
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"deleted_at" timestamp with time zone,
	CONSTRAINT "finance_expected_items_amount_check" CHECK ("finance_expected_items"."amount_minor" > 0),
	CONSTRAINT "finance_expected_items_period_check" CHECK ("finance_expected_items"."ends_on" is null or "finance_expected_items"."ends_on" >= "finance_expected_items"."starts_on"),
	CONSTRAINT "finance_expected_items_direction_check" CHECK ("finance_expected_items"."direction" in ('outflow', 'inflow')),
	CONSTRAINT "finance_expected_items_source_check" CHECK ("finance_expected_items"."source" in ('user', 'detected')),
	CONSTRAINT "finance_expected_items_status_check" CHECK ("finance_expected_items"."status" in ('suggested', 'confirmed', 'dismissed'))
);
--> statement-breakpoint
ALTER TABLE "audit_logs" DROP CONSTRAINT "audit_logs_target_type_check";--> statement-breakpoint
ALTER TABLE "finance_expected_items" ADD CONSTRAINT "finance_expected_items_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "finance_expected_items" ADD CONSTRAINT "finance_expected_items_account_id_finance_accounts_id_fk" FOREIGN KEY ("account_id") REFERENCES "public"."finance_accounts"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "finance_expected_items" ADD CONSTRAINT "finance_expected_items_category_id_finance_categories_id_fk" FOREIGN KEY ("category_id") REFERENCES "public"."finance_categories"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "finance_expected_items" ADD CONSTRAINT "finance_expected_items_created_by_user_id_users_id_fk" FOREIGN KEY ("created_by_user_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "finance_expected_items_tenant_status_idx" ON "finance_expected_items" USING btree ("tenant_id","status");--> statement-breakpoint
CREATE INDEX "finance_expected_items_tenant_account_idx" ON "finance_expected_items" USING btree ("tenant_id","account_id");--> statement-breakpoint
ALTER TABLE "audit_logs" ADD CONSTRAINT "audit_logs_target_type_check" CHECK ("audit_logs"."target_type" is null or "audit_logs"."target_type" in ('tenant', 'membership', 'invitation', 'settings', 'user', 'email_message', 'email_suppression', 'platform', 'plan', 'billing', 'tax_document', 'finance_account', 'finance_member', 'finance_statement', 'finance_transaction', 'finance_category', 'finance_rule', 'finance_budget', 'finance_spend_target', 'finance_expected_item'));