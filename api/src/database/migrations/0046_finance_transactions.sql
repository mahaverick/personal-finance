CREATE TABLE "finance_transactions" (
	"id" varchar(36) PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"tenant_id" varchar(36) NOT NULL,
	"account_id" varchar(36) NOT NULL,
	"statement_id" varchar(36) NOT NULL,
	"member_id" varchar(36),
	"posted_on" date NOT NULL,
	"posted_at" time,
	"description" text NOT NULL,
	"merchant" text NOT NULL,
	"amount_minor" bigint NOT NULL,
	"direction" varchar(6) NOT NULL,
	"reference" text,
	"balance_minor" bigint,
	"is_international" boolean DEFAULT false NOT NULL,
	"fingerprint" char(64) NOT NULL,
	"flags" text[] DEFAULT '{}'::text[] NOT NULL,
	"transfer_group_id" varchar(36),
	"category_id" varchar(36),
	"category_source" varchar(8),
	"note" text,
	"updated_by_user_id" varchar(36),
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "finance_transactions_amount_check" CHECK ("finance_transactions"."amount_minor" > 0),
	CONSTRAINT "finance_transactions_direction_check" CHECK ("finance_transactions"."direction" in ('debit', 'credit')),
	CONSTRAINT "finance_transactions_flags_check" CHECK ("finance_transactions"."flags" <@ array['transfer', 'card_payment', 'refund', 'fee', 'interest', 'fx']::text[]),
	CONSTRAINT "finance_transactions_category_source_check" CHECK ("finance_transactions"."category_source" is null or "finance_transactions"."category_source" in ('rule', 'ai', 'user')),
	CONSTRAINT "finance_transactions_fingerprint_check" CHECK ("finance_transactions"."fingerprint" ~ '^[0-9a-f]{64}$')
);
--> statement-breakpoint
ALTER TABLE "finance_transactions" ADD CONSTRAINT "finance_transactions_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "finance_transactions" ADD CONSTRAINT "finance_transactions_account_id_finance_accounts_id_fk" FOREIGN KEY ("account_id") REFERENCES "public"."finance_accounts"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "finance_transactions" ADD CONSTRAINT "finance_transactions_statement_id_finance_statements_id_fk" FOREIGN KEY ("statement_id") REFERENCES "public"."finance_statements"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "finance_transactions" ADD CONSTRAINT "finance_transactions_member_id_finance_members_id_fk" FOREIGN KEY ("member_id") REFERENCES "public"."finance_members"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "finance_transactions" ADD CONSTRAINT "finance_transactions_updated_by_user_id_users_id_fk" FOREIGN KEY ("updated_by_user_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "finance_transactions_account_fingerprint_unique" ON "finance_transactions" USING btree ("tenant_id","account_id","fingerprint");--> statement-breakpoint
CREATE INDEX "finance_transactions_tenant_posted_idx" ON "finance_transactions" USING btree ("tenant_id","posted_on","id");--> statement-breakpoint
CREATE INDEX "finance_transactions_tenant_account_posted_idx" ON "finance_transactions" USING btree ("tenant_id","account_id","posted_on","id");--> statement-breakpoint
CREATE INDEX "finance_transactions_tenant_statement_idx" ON "finance_transactions" USING btree ("tenant_id","statement_id");