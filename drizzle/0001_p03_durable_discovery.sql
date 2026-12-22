CREATE TABLE "conversations" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"owner_id" uuid NOT NULL,
	"title" text NOT NULL,
	"revision" integer DEFAULT 0 NOT NULL,
	"state" jsonb NOT NULL,
	"created_at" timestamp (3) with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp (3) with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "conversations_owner_id_id_unique" UNIQUE("owner_id","id"),
	CONSTRAINT "conversations_revision_check" CHECK ("conversations"."revision" >= 0),
	CONSTRAINT "conversations_state_check" CHECK (jsonb_typeof("conversations"."state") = 'object')
);
--> statement-breakpoint
CREATE TABLE "turns" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"owner_id" uuid NOT NULL,
	"conversation_id" uuid NOT NULL,
	"client_id" uuid NOT NULL,
	"base_revision" integer NOT NULL,
	"input_digest" "bytea" NOT NULL,
	"user_text" text NOT NULL,
	"status" text NOT NULL,
	"plan" jsonb,
	"assistant_text" text,
	"result" jsonb,
	"tool_summary" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"usage" jsonb DEFAULT '{"models":[]}'::jsonb NOT NULL,
	"lease_until" timestamp (3) with time zone,
	"created_at" timestamp (3) with time zone DEFAULT now() NOT NULL,
	"finished_at" timestamp (3) with time zone,
	CONSTRAINT "turns_owner_conversation_client_unique" UNIQUE("owner_id","conversation_id","client_id"),
	CONSTRAINT "turns_base_revision_check" CHECK ("turns"."base_revision" >= 0),
	CONSTRAINT "turns_digest_check" CHECK (octet_length("turns"."input_digest") = 32),
	CONSTRAINT "turns_status_check" CHECK ("turns"."status" IN ('running','complete','failed','interrupted')),
	CONSTRAINT "turns_lease_check" CHECK (("turns"."status" = 'running' AND "turns"."lease_until" IS NOT NULL AND "turns"."finished_at" IS NULL) OR ("turns"."status" <> 'running' AND "turns"."lease_until" IS NULL AND "turns"."finished_at" IS NOT NULL))
);
--> statement-breakpoint
ALTER TABLE "conversations" ADD CONSTRAINT "conversations_owner_id_profiles_id_fk" FOREIGN KEY ("owner_id") REFERENCES "public"."profiles"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "turns" ADD CONSTRAINT "turns_owner_conversation_fk" FOREIGN KEY ("owner_id","conversation_id") REFERENCES "public"."conversations"("owner_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "conversations_owner_updated_idx" ON "conversations" USING btree ("owner_id","updated_at" DESC NULLS LAST,"id" DESC NULLS LAST);--> statement-breakpoint
CREATE UNIQUE INDEX "turns_running_unique" ON "turns" USING btree ("owner_id","conversation_id") WHERE "turns"."status" = 'running';--> statement-breakpoint
CREATE INDEX "turns_owner_conversation_created_idx" ON "turns" USING btree ("owner_id","conversation_id","created_at" DESC NULLS LAST,"id" DESC NULLS LAST);--> statement-breakpoint
ALTER TABLE "carts" ADD CONSTRAINT "carts_owner_cap_thread_fk" FOREIGN KEY ("owner_id","cap_thread_id") REFERENCES "public"."conversations"("owner_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "credentials" ADD CONSTRAINT "credentials_owner_conversation_fk" FOREIGN KEY ("owner_id","conversation_id") REFERENCES "public"."conversations"("owner_id","id") ON DELETE cascade ON UPDATE no action;