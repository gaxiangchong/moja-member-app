-- Push-notification targets: one row per app install signed in as a member.
-- The FCM registration token is the identity, and is unique across members so
-- an install that signs in as someone else stops notifying the previous one.
CREATE TABLE "customer_devices" (
    "id" UUID NOT NULL,
    "customer_id" UUID NOT NULL,
    "token" VARCHAR(512) NOT NULL,
    "platform" VARCHAR(16) NOT NULL,
    "app_version" VARCHAR(40),
    "last_seen_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "customer_devices_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "customer_devices_token_key" ON "customer_devices"("token");

CREATE INDEX "customer_devices_customer_id_idx" ON "customer_devices"("customer_id");

ALTER TABLE "customer_devices" ADD CONSTRAINT "customer_devices_customer_id_fkey"
  FOREIGN KEY ("customer_id") REFERENCES "customers"("id") ON DELETE CASCADE ON UPDATE CASCADE;
