-- Taps on the store badges and store links on creatio-aura.com (src/badges.ts; Andrew, 2026-12-31: "yes we need to
-- start tracking badge clicks"). Counts only: one row per day, page, store and kind of link, with how many taps.
-- Nothing about who tapped: no IP address, no cookie, no browser details.
CREATE TABLE badge_taps (
  day TEXT NOT NULL,                 -- the day in Colorado, YYYY-MM-DD
  page TEXT NOT NULL,                -- the page's campaign name, e.g. web_effugium (the link's own ct / utm_campaign)
  store TEXT NOT NULL,               -- appstore or play
  spot TEXT NOT NULL,                -- badge (an official store badge) or link (a store link in the text)
  taps INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (day, page, store, spot)
);
