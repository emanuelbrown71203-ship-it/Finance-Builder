CREATE TABLE "income_stream_rules" (
	"id" text PRIMARY KEY NOT NULL,
	"user_id" text NOT NULL,
	"merchant_key" text NOT NULL,
	"stream_id" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "income_streams" (
	"id" text PRIMARY KEY NOT NULL,
	"user_id" text NOT NULL,
	"name" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "transactions" ADD COLUMN "stream_id" text;--> statement-breakpoint
ALTER TABLE "income_stream_rules" ADD CONSTRAINT "income_stream_rules_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "income_stream_rules" ADD CONSTRAINT "income_stream_rules_stream_id_income_streams_id_fk" FOREIGN KEY ("stream_id") REFERENCES "public"."income_streams"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "income_streams" ADD CONSTRAINT "income_streams_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "income_stream_rules_user_merchant_idx" ON "income_stream_rules" USING btree ("user_id","merchant_key");--> statement-breakpoint
CREATE INDEX "income_stream_rules_stream_idx" ON "income_stream_rules" USING btree ("stream_id");--> statement-breakpoint
CREATE INDEX "income_streams_user_idx" ON "income_streams" USING btree ("user_id");--> statement-breakpoint
CREATE UNIQUE INDEX "income_streams_user_name_idx" ON "income_streams" USING btree ("user_id",lower("name"));--> statement-breakpoint
ALTER TABLE "transactions" ADD CONSTRAINT "transactions_stream_id_income_streams_id_fk" FOREIGN KEY ("stream_id") REFERENCES "public"."income_streams"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "tx_stream_idx" ON "transactions" USING btree ("stream_id");