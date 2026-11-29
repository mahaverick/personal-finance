CREATE TABLE "finance_ai_decisions" (
	"id" varchar(36) PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"tenant_id" varchar(36) NOT NULL,
	"merchant" text NOT NULL,
	"category_id" varchar(36),
	"model" varchar(100) NOT NULL,
	"decided_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "finance_ai_decisions" ADD CONSTRAINT "finance_ai_decisions_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "finance_ai_decisions" ADD CONSTRAINT "finance_ai_decisions_category_id_finance_categories_id_fk" FOREIGN KEY ("category_id") REFERENCES "public"."finance_categories"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "finance_ai_decisions_tenant_merchant_unique" ON "finance_ai_decisions" USING btree ("tenant_id","merchant");--> statement-breakpoint
CREATE INDEX "finance_ai_decisions_tenant_category_idx" ON "finance_ai_decisions" USING btree ("tenant_id","category_id");