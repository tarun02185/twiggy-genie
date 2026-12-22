CREATE TABLE "order_items" (
	"owner_id" uuid NOT NULL,
	"order_id" uuid NOT NULL,
	"dish_id" text NOT NULL,
	"name" text NOT NULL,
	"unit_paise" bigint NOT NULL,
	"quantity" smallint NOT NULL,
	"metadata" jsonb NOT NULL,
	CONSTRAINT "order_items_order_id_dish_id_pk" PRIMARY KEY("order_id","dish_id"),
	CONSTRAINT "order_items_amount_check" CHECK ("order_items"."quantity" BETWEEN 1 AND 50 AND "order_items"."unit_paise" > 0 AND "order_items"."unit_paise" % 100 = 0)
);
--> statement-breakpoint
CREATE TABLE "orders" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"owner_id" uuid NOT NULL,
	"preview_id" uuid NOT NULL,
	"restaurant_id" text NOT NULL,
	"restaurant_name" text NOT NULL,
	"address_snapshot" jsonb NOT NULL,
	"total_paise" bigint NOT NULL,
	"eta_minutes" integer NOT NULL,
	"placed_at" timestamp (3) with time zone NOT NULL,
	"cancelled_at" timestamp (3) with time zone,
	CONSTRAINT "orders_preview_id_unique" UNIQUE("preview_id"),
	CONSTRAINT "orders_owner_id_id_unique" UNIQUE("owner_id","id"),
	CONSTRAINT "orders_amount_check" CHECK ("orders"."total_paise" > 0 AND "orders"."total_paise" % 100 = 0 AND "orders"."eta_minutes" > 0),
	CONSTRAINT "orders_cancellation_check" CHECK ("orders"."cancelled_at" >= "orders"."placed_at")
);
--> statement-breakpoint
CREATE TABLE "previews" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"owner_id" uuid NOT NULL,
	"token_digest" "bytea" NOT NULL,
	"encrypted_token" "bytea",
	"mode" text NOT NULL,
	"binding" text NOT NULL,
	"conversation_id" uuid,
	"cart_version" integer NOT NULL,
	"profile_revision" integer NOT NULL,
	"snapshot" jsonb NOT NULL,
	"required" smallint NOT NULL,
	"approved" smallint DEFAULT 0 NOT NULL,
	"stage_digest" "bytea",
	"stage_session" text,
	"status" text DEFAULT 'open' NOT NULL,
	"created_at" timestamp (3) with time zone NOT NULL,
	"expires_at" timestamp (3) with time zone NOT NULL,
	"consumed_at" timestamp (3) with time zone,
	CONSTRAINT "previews_token_digest_unique" UNIQUE("token_digest"),
	CONSTRAINT "previews_owner_id_id_unique" UNIQUE("owner_id","id"),
	CONSTRAINT "previews_mode_check" CHECK (("previews"."mode" = 'genie' AND "previews"."conversation_id" IS NOT NULL)
    OR ("previews"."mode" IN ('eval', 'personal') AND "previews"."conversation_id" IS NULL)),
	CONSTRAINT "previews_status_check" CHECK ("previews"."status" IN ('open', 'denied', 'stale', 'expired', 'consumed')
    AND ("previews"."status" = 'consumed') = ("previews"."consumed_at" IS NOT NULL)),
	CONSTRAINT "previews_approvals_check" CHECK ("previews"."required" IN (1, 2) AND "previews"."approved" BETWEEN 0 AND "previews"."required"),
	CONSTRAINT "previews_expiry_check" CHECK ("previews"."expires_at" = "previews"."created_at" + interval '5 minutes'),
	CONSTRAINT "previews_digest_check" CHECK (octet_length("previews"."token_digest") = 32 AND octet_length("previews"."stage_digest") = 32),
	CONSTRAINT "previews_snapshot_check" CHECK (jsonb_typeof("previews"."snapshot") = 'object' AND "previews"."profile_revision" >= 0 AND "previews"."cart_version" >= 0)
);
--> statement-breakpoint
ALTER TABLE "order_items" ADD CONSTRAINT "order_items_dish_id_dishes_id_fk" FOREIGN KEY ("dish_id") REFERENCES "public"."dishes"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "order_items" ADD CONSTRAINT "order_items_owner_order_fk" FOREIGN KEY ("owner_id","order_id") REFERENCES "public"."orders"("owner_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "orders" ADD CONSTRAINT "orders_owner_id_profiles_id_fk" FOREIGN KEY ("owner_id") REFERENCES "public"."profiles"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "orders" ADD CONSTRAINT "orders_restaurant_id_restaurants_id_fk" FOREIGN KEY ("restaurant_id") REFERENCES "public"."restaurants"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "orders" ADD CONSTRAINT "orders_owner_preview_fk" FOREIGN KEY ("owner_id","preview_id") REFERENCES "public"."previews"("owner_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "previews" ADD CONSTRAINT "previews_owner_id_profiles_id_fk" FOREIGN KEY ("owner_id") REFERENCES "public"."profiles"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "previews" ADD CONSTRAINT "previews_owner_conversation_fk" FOREIGN KEY ("owner_id","conversation_id") REFERENCES "public"."conversations"("owner_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "orders_owner_placed_idx" ON "orders" USING btree ("owner_id","placed_at" DESC NULLS LAST,"id" DESC NULLS LAST);--> statement-breakpoint
CREATE UNIQUE INDEX "previews_open_binding_unique" ON "previews" USING btree ("owner_id","binding") WHERE "previews"."status" = 'open';--> statement-breakpoint
CREATE INDEX "previews_owner_status_idx" ON "previews" USING btree ("owner_id","status");--> statement-breakpoint
CREATE INDEX "previews_expires_at_idx" ON "previews" USING btree ("expires_at");--> statement-breakpoint
ALTER TABLE "credentials" ADD CONSTRAINT "credentials_owner_review_fk" FOREIGN KEY ("owner_id","review_id") REFERENCES "public"."previews"("owner_id","id") ON DELETE cascade ON UPDATE no action;