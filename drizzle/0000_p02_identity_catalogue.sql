CREATE TABLE "account" (
	"id" text PRIMARY KEY NOT NULL,
	"account_id" text NOT NULL,
	"provider_id" text NOT NULL,
	"user_id" text NOT NULL,
	"access_token" text,
	"refresh_token" text,
	"id_token" text,
	"access_token_expires_at" timestamp with time zone,
	"refresh_token_expires_at" timestamp with time zone,
	"scope" text,
	"password" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "account_provider_account_unique" UNIQUE("provider_id","account_id")
);
--> statement-breakpoint
CREATE TABLE "session" (
	"id" text PRIMARY KEY NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	"token" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"ip_address" text,
	"user_agent" text,
	"user_id" text NOT NULL,
	CONSTRAINT "session_token_unique" UNIQUE("token")
);
--> statement-breakpoint
CREATE TABLE "user" (
	"id" text PRIMARY KEY NOT NULL,
	"name" text NOT NULL,
	"email" text NOT NULL,
	"email_verified" boolean DEFAULT false NOT NULL,
	"image" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "user_email_unique" UNIQUE("email")
);
--> statement-breakpoint
CREATE TABLE "verification" (
	"id" text PRIMARY KEY NOT NULL,
	"identifier" text NOT NULL,
	"value" text NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "carts" (
	"owner_id" uuid PRIMARY KEY NOT NULL,
	"restaurant_id" text,
	"version" integer DEFAULT 0 NOT NULL,
	"hard" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"cap_thread_id" uuid,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "carts_owner_restaurant_unique" UNIQUE("owner_id","restaurant_id"),
	CONSTRAINT "carts_version_check" CHECK ("carts"."version" >= 0),
	CONSTRAINT "carts_hard_check" CHECK (jsonb_typeof("carts"."hard") = 'object'),
	CONSTRAINT "carts_empty_state_check" CHECK ("carts"."restaurant_id" IS NOT NULL OR ("carts"."cap_thread_id" IS NULL AND "carts"."hard" = '{}'::jsonb))
);
--> statement-breakpoint
CREATE TABLE "dishes" (
	"id" text PRIMARY KEY NOT NULL,
	"restaurant_id" text NOT NULL,
	"name" text NOT NULL,
	"veg_type" text NOT NULL,
	"jain_friendly" boolean NOT NULL,
	"spice_level" smallint NOT NULL,
	"allergens" text[] NOT NULL,
	"price_paise" bigint NOT NULL,
	"prep_minutes" smallint NOT NULL,
	"rating" numeric(2, 1) NOT NULL,
	CONSTRAINT "dishes_restaurant_id_id_unique" UNIQUE("restaurant_id","id"),
	CONSTRAINT "dishes_id_check" CHECK ("dishes"."id" ~ '^D[0-9]{4}$'),
	CONSTRAINT "dishes_type_check" CHECK ("dishes"."veg_type" IN ('veg','egg','nonveg') AND (NOT "dishes"."jain_friendly" OR "dishes"."veg_type" = 'veg')),
	CONSTRAINT "dishes_spice_check" CHECK ("dishes"."spice_level" BETWEEN 0 AND 5),
	CONSTRAINT "dishes_allergens_check" CHECK (array_position("dishes"."allergens", NULL) IS NULL AND "dishes"."allergens" <@ ARRAY['peanut','tree_nut','dairy','egg','gluten','soy','shellfish']::text[]),
	CONSTRAINT "dishes_price_check" CHECK ("dishes"."price_paise" > 0 AND "dishes"."price_paise" % 100 = 0),
	CONSTRAINT "dishes_prep_check" CHECK ("dishes"."prep_minutes" BETWEEN 1 AND 240),
	CONSTRAINT "dishes_rating_check" CHECK ("dishes"."rating" BETWEEN 0 AND 5)
);
--> statement-breakpoint
CREATE TABLE "restaurants" (
	"id" text PRIMARY KEY NOT NULL,
	"name" text NOT NULL,
	"city" text NOT NULL,
	"cuisine" text NOT NULL,
	"description" text NOT NULL,
	"lat" numeric(9, 6) NOT NULL,
	"lng" numeric(9, 6) NOT NULL,
	"rating" numeric(2, 1) NOT NULL,
	"open_hours" text NOT NULL,
	"is_open" boolean NOT NULL,
	"price_band" smallint NOT NULL,
	CONSTRAINT "restaurants_id_check" CHECK ("restaurants"."id" ~ '^R[0-9]{3}$'),
	CONSTRAINT "restaurants_city_check" CHECK ("restaurants"."city" IN ('Bengaluru','Chennai','Delhi','Hyderabad','Mumbai','Pune')),
	CONSTRAINT "restaurants_coordinates_check" CHECK ("restaurants"."lat" BETWEEN -90 AND 90 AND "restaurants"."lng" BETWEEN -180 AND 180),
	CONSTRAINT "restaurants_rating_check" CHECK ("restaurants"."rating" BETWEEN 0 AND 5),
	CONSTRAINT "restaurants_price_band_check" CHECK ("restaurants"."price_band" BETWEEN 1 AND 4)
);
--> statement-breakpoint
CREATE TABLE "credentials" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"owner_id" uuid NOT NULL,
	"kind" text NOT NULL,
	"digest" "bytea" NOT NULL,
	"label" text,
	"session_id" text,
	"conversation_id" uuid,
	"scope" text NOT NULL,
	"review_id" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	"revoked_at" timestamp with time zone,
	CONSTRAINT "credentials_digest_unique" UNIQUE("digest"),
	CONSTRAINT "credentials_scope_check" CHECK ((
    ("credentials"."kind" = 'genie' AND "credentials"."session_id" IS NOT NULL AND
      (("credentials"."scope" = 'standard' AND "credentials"."review_id" IS NULL) OR
       ("credentials"."scope" = 'place' AND "credentials"."review_id" IS NOT NULL AND "credentials"."conversation_id" IS NOT NULL))) OR
    (("credentials"."kind", "credentials"."scope") IN (('personal','personal'),('eval','eval')) AND
      "credentials"."session_id" IS NULL AND "credentials"."conversation_id" IS NULL AND "credentials"."review_id" IS NULL)
  )),
	CONSTRAINT "credentials_label_check" CHECK (("credentials"."kind" = 'personal' AND "credentials"."label" IS NOT NULL AND char_length("credentials"."label") BETWEEN 1 AND 40 AND "credentials"."label" !~ '[[:cntrl:]]') OR ("credentials"."kind" <> 'personal' AND "credentials"."label" IS NULL)),
	CONSTRAINT "credentials_digest_check" CHECK (octet_length("credentials"."digest") = 32),
	CONSTRAINT "credentials_expiry_check" CHECK ("credentials"."expires_at" > "credentials"."created_at")
);
--> statement-breakpoint
CREATE TABLE "profiles" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"auth_user_id" text,
	"kind" text NOT NULL,
	"city" text NOT NULL,
	"address" text,
	"lat" numeric(9, 6),
	"lng" numeric(9, 6),
	"diet" text NOT NULL,
	"allergens" text[] DEFAULT '{}'::text[] NOT NULL,
	"budget_paise" bigint,
	"revision" integer DEFAULT 0 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "profiles_auth_user_id_unique" UNIQUE("auth_user_id"),
	CONSTRAINT "profiles_kind_check" CHECK (("profiles"."kind" = 'web' AND "profiles"."auth_user_id" IS NOT NULL AND "profiles"."address" IS NOT NULL AND char_length(btrim("profiles"."address")) BETWEEN 1 AND 240) OR ("profiles"."kind" = 'eval' AND "profiles"."auth_user_id" IS NULL AND "profiles"."address" IS NULL)),
	CONSTRAINT "profiles_city_check" CHECK ("profiles"."city" IN ('Bengaluru','Chennai','Delhi','Hyderabad','Mumbai','Pune')),
	CONSTRAINT "profiles_coordinates_check" CHECK (("profiles"."lat" IS NULL AND "profiles"."lng" IS NULL) OR ("profiles"."lat" IS NOT NULL AND "profiles"."lng" IS NOT NULL AND "profiles"."lat" BETWEEN -90 AND 90 AND "profiles"."lng" BETWEEN -180 AND 180)),
	CONSTRAINT "profiles_diet_check" CHECK ("profiles"."diet" IN ('veg','jain','eggetarian','nonveg')),
	CONSTRAINT "profiles_allergens_check" CHECK (array_position("profiles"."allergens", NULL) IS NULL AND "profiles"."allergens" <@ ARRAY['peanut','tree_nut','dairy','egg','gluten','soy','shellfish']::text[]),
	CONSTRAINT "profiles_budget_check" CHECK ("profiles"."budget_paise" BETWEEN 0 AND 1000000000 AND "profiles"."budget_paise" % 100 = 0),
	CONSTRAINT "profiles_revision_check" CHECK ("profiles"."revision" >= 0)
);
--> statement-breakpoint
CREATE TABLE "rate_windows" (
	"bucket" text NOT NULL,
	"subject_digest" "bytea" NOT NULL,
	"minute" timestamp with time zone NOT NULL,
	"hits" integer DEFAULT 1 NOT NULL,
	CONSTRAINT "rate_windows_bucket_subject_digest_minute_pk" PRIMARY KEY("bucket","subject_digest","minute"),
	CONSTRAINT "rate_windows_hits_check" CHECK ("rate_windows"."hits" > 0),
	CONSTRAINT "rate_windows_digest_check" CHECK (octet_length("rate_windows"."subject_digest") = 32)
);
--> statement-breakpoint
ALTER TABLE "account" ADD CONSTRAINT "account_user_id_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "session" ADD CONSTRAINT "session_user_id_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "carts" ADD CONSTRAINT "carts_owner_id_profiles_id_fk" FOREIGN KEY ("owner_id") REFERENCES "public"."profiles"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "carts" ADD CONSTRAINT "carts_restaurant_id_restaurants_id_fk" FOREIGN KEY ("restaurant_id") REFERENCES "public"."restaurants"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "dishes" ADD CONSTRAINT "dishes_restaurant_id_restaurants_id_fk" FOREIGN KEY ("restaurant_id") REFERENCES "public"."restaurants"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "credentials" ADD CONSTRAINT "credentials_owner_id_profiles_id_fk" FOREIGN KEY ("owner_id") REFERENCES "public"."profiles"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "credentials" ADD CONSTRAINT "credentials_session_id_session_id_fk" FOREIGN KEY ("session_id") REFERENCES "public"."session"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "profiles" ADD CONSTRAINT "profiles_auth_user_id_user_id_fk" FOREIGN KEY ("auth_user_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "account_userId_idx" ON "account" USING btree ("user_id");--> statement-breakpoint
CREATE INDEX "session_userId_idx" ON "session" USING btree ("user_id");--> statement-breakpoint
CREATE INDEX "verification_identifier_idx" ON "verification" USING btree ("identifier");--> statement-breakpoint
CREATE INDEX "dishes_restaurant_price_idx" ON "dishes" USING btree ("restaurant_id","price_paise");--> statement-breakpoint
CREATE INDEX "restaurants_city_open_cuisine_rating_idx" ON "restaurants" USING btree ("city","is_open","cuisine","rating" DESC NULLS LAST);--> statement-breakpoint
CREATE INDEX "credentials_owner_kind_idx" ON "credentials" USING btree ("owner_id","kind");--> statement-breakpoint
CREATE INDEX "credentials_expires_at_idx" ON "credentials" USING btree ("expires_at");--> statement-breakpoint
CREATE INDEX "rate_windows_minute_idx" ON "rate_windows" USING btree ("minute");