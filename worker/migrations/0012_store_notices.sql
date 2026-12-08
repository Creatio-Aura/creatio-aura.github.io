-- Sales, renewals and refunds Apple and Google tell us about (src/sales.ts; Andrew, 2026-12-08), one row per
-- notice: so a notice sent twice is emailed once, and so sales can be counted. Never who bought: no names, no
-- accounts, none of Apple's or Google's purchase numbers; only the store's own ID for the notice itself.
CREATE TABLE store_notices (
  id TEXT PRIMARY KEY,                 -- "apple:<notificationUUID>", "play:<Pub/Sub message ID>", or "alert:<store>:<day>"
  store TEXT NOT NULL,                 -- "App Store" or "Google Play" ("apple"/"google" on alerts)
  app TEXT NOT NULL,                   -- e.g. "Effugium Aura"
  kind TEXT NOT NULL,                  -- sale, renewal, refund, refund reversed, test, alert
  product TEXT,                        -- the product ID, when the notice names it
  price_milli INTEGER,                 -- Apple only: the price in thousandths of the currency
  currency TEXT,
  country TEXT,                        -- Apple only: the store's country (three letters)
  sandbox INTEGER NOT NULL DEFAULT 0,  -- 1: Apple's sandbox (TestFlight or a developer's test, no money)
  at TEXT NOT NULL,                    -- when it happened, by the store's clock
  received_at TEXT NOT NULL
);
CREATE INDEX store_notices_at ON store_notices (at);
