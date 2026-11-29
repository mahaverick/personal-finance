CREATE TABLE "finance_categories" (
	"id" varchar(36) PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"tenant_id" varchar(36) NOT NULL,
	"name" varchar(100) NOT NULL,
	"parent_id" varchar(36),
	"kind" varchar(8) NOT NULL,
	"is_system" boolean DEFAULT false NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "finance_categories_kind_check" CHECK ("finance_categories"."kind" in ('spend', 'income', 'transfer'))
);
--> statement-breakpoint
CREATE TABLE "finance_rules" (
	"id" varchar(36) PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"tenant_id" varchar(36) NOT NULL,
	"pattern" text NOT NULL,
	"pattern_type" varchar(8) NOT NULL,
	"category_id" varchar(36) NOT NULL,
	"priority" integer NOT NULL,
	"created_by_user_id" varchar(36),
	"source" varchar(8) NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "finance_rules_pattern_type_check" CHECK ("finance_rules"."pattern_type" in ('contains', 'regex')),
	CONSTRAINT "finance_rules_source_check" CHECK ("finance_rules"."source" in ('seed', 'user', 'agent'))
);
--> statement-breakpoint
ALTER TABLE "audit_logs" DROP CONSTRAINT "audit_logs_target_type_check";--> statement-breakpoint
ALTER TABLE "finance_categories" ADD CONSTRAINT "finance_categories_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "finance_categories" ADD CONSTRAINT "finance_categories_parent_id_finance_categories_id_fk" FOREIGN KEY ("parent_id") REFERENCES "public"."finance_categories"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "finance_rules" ADD CONSTRAINT "finance_rules_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "finance_rules" ADD CONSTRAINT "finance_rules_category_id_finance_categories_id_fk" FOREIGN KEY ("category_id") REFERENCES "public"."finance_categories"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "finance_rules" ADD CONSTRAINT "finance_rules_created_by_user_id_users_id_fk" FOREIGN KEY ("created_by_user_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "finance_categories_tenant_name_unique" ON "finance_categories" USING btree ("tenant_id","name");--> statement-breakpoint
CREATE INDEX "finance_categories_tenant_parent_idx" ON "finance_categories" USING btree ("tenant_id","parent_id");--> statement-breakpoint
CREATE UNIQUE INDEX "finance_rules_tenant_pattern_unique" ON "finance_rules" USING btree ("tenant_id","pattern_type","pattern");--> statement-breakpoint
CREATE INDEX "finance_rules_tenant_priority_idx" ON "finance_rules" USING btree ("tenant_id","priority","created_at");--> statement-breakpoint
CREATE INDEX "finance_rules_tenant_category_idx" ON "finance_rules" USING btree ("tenant_id","category_id");--> statement-breakpoint
ALTER TABLE "finance_transactions" ADD CONSTRAINT "finance_transactions_category_id_finance_categories_id_fk" FOREIGN KEY ("category_id") REFERENCES "public"."finance_categories"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "finance_transactions_tenant_category_idx" ON "finance_transactions" USING btree ("tenant_id","category_id");--> statement-breakpoint
ALTER TABLE "audit_logs" ADD CONSTRAINT "audit_logs_target_type_check" CHECK ("audit_logs"."target_type" is null or "audit_logs"."target_type" in ('tenant', 'membership', 'invitation', 'settings', 'user', 'email_message', 'email_suppression', 'platform', 'plan', 'billing', 'tax_document', 'finance_account', 'finance_member', 'finance_statement', 'finance_transaction'));