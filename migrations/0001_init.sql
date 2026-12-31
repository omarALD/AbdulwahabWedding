-- Cloudflare D1 Schema for Abdulwahab Wedding QR & RSVP System

CREATE TABLE IF NOT EXISTS guests (
  code TEXT PRIMARY KEY,
  name TEXT NOT NULL DEFAULT '',
  max_guests INTEGER NOT NULL DEFAULT 1,
  checked_in_count INTEGER NOT NULL DEFAULT 0,
  checked_in INTEGER NOT NULL DEFAULT 0,
  checked_in_at TEXT,
  status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'revoked')),
  sent INTEGER NOT NULL DEFAULT 0,
  sent_at TEXT,
  revoked_at TEXT,
  refunded_seats INTEGER NOT NULL DEFAULT 0,
  check_in_history TEXT NOT NULL DEFAULT '[]',
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);

CREATE INDEX IF NOT EXISTS idx_guests_status_created ON guests (status, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_guests_max_guests ON guests (max_guests);

CREATE TABLE IF NOT EXISTS budgets (
  id TEXT PRIMARY KEY,
  total_budget INTEGER NOT NULL DEFAULT 500,
  issued_seats INTEGER NOT NULL DEFAULT 0,
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);

INSERT OR IGNORE INTO budgets (id, total_budget, issued_seats)
VALUES ('main_budget', 500, 0);

CREATE TABLE IF NOT EXISTS rsvps (
  category TEXT NOT NULL CHECK (category IN ('men', 'women', 'women_bride')),
  device_id TEXT NOT NULL,
  confirmed INTEGER NOT NULL DEFAULT 1,
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  PRIMARY KEY (category, device_id)
);

CREATE INDEX IF NOT EXISTS idx_rsvps_category_confirmed ON rsvps (category, confirmed);
