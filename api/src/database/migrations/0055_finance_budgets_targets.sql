CREATE TABLE "finance_budgets" (
	"id" varchar(36) PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"tenant_id" varchar(36) NOT NULL,
	"category_id" varchar(36) NOT NULL,
	"member_id" varchar(36),
	"amount_minor" bigint NOT NULL,
	"warn_pct" integer DEFAULT 80 NOT NULL,
	"created_by_user_id" varchar(36),
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"deleted_at" timestamp with time zone,
	CONSTRAINT "finance_budgets_amount_check" CHECK ("finance_budgets"."amount_minor" > 0),
	CONSTRAINT "finance_budgets_warn_pct_check" CHECK ("finance_budgets"."warn_pct" between 1 and 99)
);
--> statement-breakpoint
CREATE TABLE "finance_spend_targets" (
	"id" varchar(36) PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"tenant_id" varchar(36) NOT NULL,
	"account_id" varchar(36) NOT NULL,
	"name" varchar(100) NOT NULL,
	"amount_minor" bigint NOT NULL,
	"starts_on" date NOT NULL,
	"ends_on" date NOT NULL,
	"excluded_category_ids" text[] DEFAULT '{}'::text[] NOT NULL,
	"created_by_user_id" varchar(36),
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"deleted_at" timestamp with time zone,
	CONSTRAINT "finance_spend_targets_amount_check" CHECK ("finance_spend_targets"."amount_minor" > 0),
	CONSTRAINT "finance_spend_targets_period_check" CHECK ("finance_spend_targets"."ends_on" > "finance_spend_targets"."starts_on")
);
--> statement-breakpoint
ALTER TABLE "audit_logs" DROP CONSTRAINT "audit_logs_target_type_check";--> statement-breakpoint
ALTER TABLE "finance_budgets" ADD CONSTRAINT "finance_budgets_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "finance_budgets" ADD CONSTRAINT "finance_budgets_category_id_finance_categories_id_fk" FOREIGN KEY ("category_id") REFERENCES "public"."finance_categories"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "finance_budgets" ADD CONSTRAINT "finance_budgets_member_id_finance_members_id_fk" FOREIGN KEY ("member_id") REFERENCES "public"."finance_members"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "finance_budgets" ADD CONSTRAINT "finance_budgets_created_by_user_id_users_id_fk" FOREIGN KEY ("created_by_user_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "finance_spend_targets" ADD CONSTRAINT "finance_spend_targets_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "finance_spend_targets" ADD CONSTRAINT "finance_spend_targets_account_id_finance_accounts_id_fk" FOREIGN KEY ("account_id") REFERENCES "public"."finance_accounts"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "finance_spend_targets" ADD CONSTRAINT "finance_spend_targets_created_by_user_id_users_id_fk" FOREIGN KEY ("created_by_user_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "finance_budgets_tenant_category_member_unique" ON "finance_budgets" USING btree ("tenant_id","category_id",coalesce("member_id", '')) WHERE "finance_budgets"."deleted_at" is null;--> statement-breakpoint
CREATE INDEX "finance_spend_targets_tenant_account_idx" ON "finance_spend_targets" USING btree ("tenant_id","account_id");--> statement-breakpoint
ALTER TABLE "audit_logs" ADD CONSTRAINT "audit_logs_target_type_check" CHECK ("audit_logs"."target_type" is null or "audit_logs"."target_type" in ('tenant', 'membership', 'invitation', 'settings', 'user', 'email_message', 'email_suppression', 'platform', 'plan', 'billing', 'tax_document', 'finance_account', 'finance_member', 'finance_statement', 'finance_transaction', 'finance_category', 'finance_rule', 'finance_budget', 'finance_spend_target'));