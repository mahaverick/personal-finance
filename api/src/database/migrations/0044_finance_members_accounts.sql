CREATE TABLE "finance_accounts" (
	"id" varchar(36) PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"tenant_id" varchar(36) NOT NULL,
	"institution" varchar(16) NOT NULL,
	"kind" varchar(16) NOT NULL,
	"statement_format" varchar(24),
	"name" varchar(100) NOT NULL,
	"number_mask" varchar(4) NOT NULL,
	"owner_member_id" varchar(36),
	"pays_from_account_id" varchar(36),
	"password_sealed" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"deleted_at" timestamp with time zone,
	CONSTRAINT "finance_accounts_institution_check" CHECK ("finance_accounts"."institution" in ('hdfc', 'idfc_first', 'axis', 'icici', 'zerodha', 'other')),
	CONSTRAINT "finance_accounts_kind_check" CHECK ("finance_accounts"."kind" in ('savings', 'credit_card', 'prepaid', 'broker', 'loan', 'other')),
	CONSTRAINT "finance_accounts_statement_format_check" CHECK ("finance_accounts"."statement_format" is null or "finance_accounts"."statement_format" in ('hdfc_savings', 'hdfc_credit_card')),
	CONSTRAINT "finance_accounts_number_mask_check" CHECK ("finance_accounts"."number_mask" ~ '^[0-9]{4}$'),
	CONSTRAINT "finance_accounts_pays_from_check" CHECK ("finance_accounts"."pays_from_account_id" is null or "finance_accounts"."kind" = 'credit_card')
);
--> statement-breakpoint
CREATE TABLE "finance_members" (
	"id" varchar(36) PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"tenant_id" varchar(36) NOT NULL,
	"user_id" varchar(36),
	"display_name" varchar(100) NOT NULL,
	"statement_names" text[] DEFAULT '{}'::text[] NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "audit_logs" DROP CONSTRAINT "audit_logs_target_type_check";--> statement-breakpoint
ALTER TABLE "finance_accounts" ADD CONSTRAINT "finance_accounts_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "finance_accounts" ADD CONSTRAINT "finance_accounts_owner_member_id_finance_members_id_fk" FOREIGN KEY ("owner_member_id") REFERENCES "public"."finance_members"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "finance_accounts" ADD CONSTRAINT "finance_accounts_pays_from_account_id_fk" FOREIGN KEY ("pays_from_account_id") REFERENCES "public"."finance_accounts"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "finance_members" ADD CONSTRAINT "finance_members_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "finance_members" ADD CONSTRAINT "finance_members_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "finance_accounts_live_unique" ON "finance_accounts" USING btree ("tenant_id","institution","kind","number_mask") WHERE "finance_accounts"."deleted_at" is null;--> statement-breakpoint
CREATE INDEX "finance_accounts_tenant_owner_idx" ON "finance_accounts" USING btree ("tenant_id","owner_member_id");--> statement-breakpoint
CREATE INDEX "finance_accounts_tenant_pays_from_idx" ON "finance_accounts" USING btree ("tenant_id","pays_from_account_id");--> statement-breakpoint
CREATE UNIQUE INDEX "finance_members_tenant_user_unique" ON "finance_members" USING btree ("tenant_id","user_id") WHERE "finance_members"."user_id" is not null;--> statement-breakpoint
ALTER TABLE "audit_logs" ADD CONSTRAINT "audit_logs_target_type_check" CHECK ("audit_logs"."target_type" is null or "audit_logs"."target_type" in ('tenant', 'membership', 'invitation', 'settings', 'user', 'email_message', 'email_suppression', 'platform', 'plan', 'billing', 'tax_document', 'finance_account', 'finance_member'));