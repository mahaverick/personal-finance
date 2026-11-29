CREATE TABLE "finance_statements" (
	"id" varchar(36) PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"tenant_id" varchar(36) NOT NULL,
	"account_id" varchar(36) NOT NULL,
	"uploaded_by_user_id" varchar(36),
	"file_key" varchar(200) NOT NULL,
	"file_sha256" char(64) NOT NULL,
	"byte_size" bigint NOT NULL,
	"status" varchar(20) NOT NULL,
	"status_detail" text,
	"period_start" date,
	"period_end" date,
	"summary" jsonb,
	"reconciliation" jsonb,
	"parser_format" varchar(24),
	"imported_count" integer,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "finance_statements_status_check" CHECK ("finance_statements"."status" in ('queued', 'parsing', 'imported', 'needs_review', 'password_needed', 'unsupported', 'account_mismatch', 'failed')),
	CONSTRAINT "finance_statements_parser_format_check" CHECK ("finance_statements"."parser_format" is null or "finance_statements"."parser_format" in ('hdfc_savings', 'hdfc_credit_card')),
	CONSTRAINT "finance_statements_file_sha256_check" CHECK ("finance_statements"."file_sha256" ~ '^[0-9a-f]{64}$')
);
--> statement-breakpoint
ALTER TABLE "audit_logs" DROP CONSTRAINT "audit_logs_target_type_check";--> statement-breakpoint
ALTER TABLE "finance_statements" ADD CONSTRAINT "finance_statements_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "finance_statements" ADD CONSTRAINT "finance_statements_account_id_finance_accounts_id_fk" FOREIGN KEY ("account_id") REFERENCES "public"."finance_accounts"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "finance_statements" ADD CONSTRAINT "finance_statements_uploaded_by_user_id_users_id_fk" FOREIGN KEY ("uploaded_by_user_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "finance_statements_account_sha_unique" ON "finance_statements" USING btree ("tenant_id","account_id","file_sha256");--> statement-breakpoint
CREATE INDEX "finance_statements_tenant_created_idx" ON "finance_statements" USING btree ("tenant_id","created_at","id");--> statement-breakpoint
CREATE INDEX "finance_statements_tenant_account_created_idx" ON "finance_statements" USING btree ("tenant_id","account_id","created_at","id");--> statement-breakpoint
ALTER TABLE "audit_logs" ADD CONSTRAINT "audit_logs_target_type_check" CHECK ("audit_logs"."target_type" is null or "audit_logs"."target_type" in ('tenant', 'membership', 'invitation', 'settings', 'user', 'email_message', 'email_suppression', 'platform', 'plan', 'billing', 'tax_document', 'finance_account', 'finance_member', 'finance_statement'));