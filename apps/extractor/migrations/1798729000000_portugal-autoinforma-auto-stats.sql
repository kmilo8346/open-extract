-- Up Migration

-- AutoInforma / MotorData (ACAP) — full breakdown by vehicle category × brand × fuel (2026-11+)
CREATE TABLE car_registrations.portugal__autoinforma__registrations (
  year SMALLINT NOT NULL,
  month SMALLINT NOT NULL,
  vehicle_category_id SMALLINT NOT NULL,
  vehicle_category TEXT NOT NULL,
  brand TEXT NOT NULL,
  fuel_id SMALLINT NOT NULL,
  fuel TEXT NOT NULL,
  registrations INTEGER NOT NULL,
  ytd_registrations INTEGER NOT NULL,
  yoy_monthly_pct NUMERIC,
  yoy_ytd_pct NUMERIC,
  extracted_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX idx_portugal__autoinforma__registrations_ym
  ON car_registrations.portugal__autoinforma__registrations (year, month);

CREATE TABLE car_registrations.portugal__autoinforma__category_totals (
  year SMALLINT NOT NULL,
  month SMALLINT NOT NULL,
  vehicle_category_id SMALLINT NOT NULL,
  vehicle_category TEXT NOT NULL,
  registrations INTEGER NOT NULL,
  prev_year_registrations INTEGER NOT NULL,
  ytd_registrations INTEGER NOT NULL,
  prev_year_ytd_registrations INTEGER NOT NULL,
  extracted_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX idx_portugal__autoinforma__category_totals_ym
  ON car_registrations.portugal__autoinforma__category_totals (year, month);

-- auto-stats.eu (ACAP + INE) — historical & ongoing monthly series (2023-12+)
CREATE TABLE car_registrations.portugal__auto_stats__registrations_by_brand (
  year SMALLINT NOT NULL,
  month SMALLINT NOT NULL,
  vehicle_type TEXT NOT NULL,
  brand TEXT NOT NULL,
  registrations INTEGER NOT NULL,
  prev_year_registrations INTEGER,
  share_pct NUMERIC,
  mom_pct NUMERIC,
  yoy_pct NUMERIC,
  rank SMALLINT,
  rank_change SMALLINT,
  extracted_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX idx_portugal__auto_stats__registrations_by_brand_ym
  ON car_registrations.portugal__auto_stats__registrations_by_brand (year, month);

CREATE TABLE car_registrations.portugal__auto_stats__registrations_by_fuel (
  year SMALLINT NOT NULL,
  month SMALLINT NOT NULL,
  condition TEXT NOT NULL,
  fuel TEXT NOT NULL,
  registrations INTEGER NOT NULL,
  share_pct NUMERIC,
  extracted_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX idx_portugal__auto_stats__registrations_by_fuel_ym
  ON car_registrations.portugal__auto_stats__registrations_by_fuel (year, month);

CREATE TABLE car_registrations.portugal__auto_stats__monthly_totals (
  year SMALLINT NOT NULL,
  month SMALLINT NOT NULL,
  vehicle_type TEXT NOT NULL,
  total_registrations INTEGER NOT NULL,
  new_registrations INTEGER NOT NULL,
  used_import_registrations INTEGER,
  ytd_total INTEGER,
  ytd_new INTEGER,
  ytd_used_import INTEGER,
  new_share_pct NUMERIC,
  used_share_pct NUMERIC,
  mom_pct NUMERIC,
  yoy_pct NUMERIC,
  brand_origin TEXT,
  fuel_origin TEXT,
  extracted_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX idx_portugal__auto_stats__monthly_totals_ym
  ON car_registrations.portugal__auto_stats__monthly_totals (year, month);

-- Down Migration

DROP TABLE IF EXISTS car_registrations.portugal__auto_stats__monthly_totals;
DROP TABLE IF EXISTS car_registrations.portugal__auto_stats__registrations_by_fuel;
DROP TABLE IF EXISTS car_registrations.portugal__auto_stats__registrations_by_brand;
DROP TABLE IF EXISTS car_registrations.portugal__autoinforma__category_totals;
DROP TABLE IF EXISTS car_registrations.portugal__autoinforma__registrations;
