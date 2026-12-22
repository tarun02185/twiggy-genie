CREATE TABLE "cart_items" (
	"owner_id" uuid NOT NULL,
	"restaurant_id" text NOT NULL,
	"dish_id" text NOT NULL,
	"quantity" smallint NOT NULL,
	"price_paise" bigint NOT NULL,
	"predicates" jsonb DEFAULT '{}'::jsonb NOT NULL,
	CONSTRAINT "cart_items_owner_id_dish_id_pk" PRIMARY KEY("owner_id","dish_id"),
	CONSTRAINT "cart_items_quantity_check" CHECK ("cart_items"."quantity" BETWEEN 1 AND 50),
	CONSTRAINT "cart_items_price_check" CHECK ("cart_items"."price_paise" > 0 AND "cart_items"."price_paise" % 100 = 0),
	CONSTRAINT "cart_items_predicates_check" CHECK (jsonb_typeof("cart_items"."predicates") = 'object')
);
--> statement-breakpoint
CREATE TABLE "receipts" (
	"owner_id" uuid NOT NULL,
	"request_id" uuid NOT NULL,
	"operation" text NOT NULL,
	"input_digest" "bytea" NOT NULL,
	"result" jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "receipts_owner_id_request_id_pk" PRIMARY KEY("owner_id","request_id"),
	CONSTRAINT "receipts_digest_check" CHECK (octet_length("receipts"."input_digest") = 32)
);
--> statement-breakpoint
ALTER TABLE "cart_items" ADD CONSTRAINT "cart_items_cart_fk" FOREIGN KEY ("owner_id","restaurant_id") REFERENCES "public"."carts"("owner_id","restaurant_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "cart_items" ADD CONSTRAINT "cart_items_dish_fk" FOREIGN KEY ("restaurant_id","dish_id") REFERENCES "public"."dishes"("restaurant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "receipts" ADD CONSTRAINT "receipts_owner_id_profiles_id_fk" FOREIGN KEY ("owner_id") REFERENCES "public"."profiles"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "receipts_created_at_idx" ON "receipts" USING btree ("created_at");