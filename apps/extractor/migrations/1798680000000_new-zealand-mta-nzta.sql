-- Up Migration

-- New Zealand: MTA vstat (https://vstat.mta.org.nz) — published day 1–2 each month
CREATE TABLE IF NOT EXISTS car_registrations.new_zealand__mta_vstat__registrations_by_brand (
  year SMALLINT NOT NULL,
  month SMALLINT NOT NULL,
  import_status TEXT NOT NULL,
  segment TEXT NOT NULL,
  brand TEXT NOT NULL,
  fuel TEXT NOT NULL,
  registrations INTEGER NOT NULL,
  extracted_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_car_reg_nz_mta_vstat_brand_ym
  ON car_registrations.new_zealand__mta_vstat__registrations_by_brand (year, month);

CREATE TABLE IF NOT EXISTS car_registrations.new_zealand__mta_vstat__registrations_by_model (
  year SMALLINT NOT NULL,
  month SMALLINT NOT NULL,
  import_status TEXT NOT NULL,
  segment TEXT NOT NULL,
  model TEXT NOT NULL,
  fuel TEXT NOT NULL,
  registrations INTEGER NOT NULL,
  extracted_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_car_reg_nz_mta_vstat_model_ym
  ON car_registrations.new_zealand__mta_vstat__registrations_by_model (year, month);

CREATE TABLE IF NOT EXISTS car_registrations.new_zealand__mta_vstat__heavy_registrations_by_model (
  year SMALLINT NOT NULL,
  month SMALLINT NOT NULL,
  body_type TEXT NOT NULL,
  model TEXT NOT NULL,
  fuel TEXT NOT NULL,
  registrations INTEGER NOT NULL,
  extracted_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_car_reg_nz_mta_vstat_heavy_ym
  ON car_registrations.new_zealand__mta_vstat__heavy_registrations_by_model (year, month);

CREATE TABLE IF NOT EXISTS car_registrations.new_zealand__mta_vstat__buyer_mix_by_fuel (
  year SMALLINT NOT NULL,
  month SMALLINT NOT NULL,
  buyer_type TEXT NOT NULL,
  fuel TEXT NOT NULL,
  registrations INTEGER NOT NULL,
  extracted_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_car_reg_nz_mta_vstat_buyer_fuel_ym
  ON car_registrations.new_zealand__mta_vstat__buyer_mix_by_fuel (year, month);

CREATE TABLE IF NOT EXISTS car_registrations.new_zealand__mta_vstat__buyer_mix_by_model (
  year SMALLINT NOT NULL,
  month SMALLINT NOT NULL,
  buyer_type TEXT NOT NULL,
  model TEXT NOT NULL,
  fuel TEXT NOT NULL,
  registrations INTEGER NOT NULL,
  extracted_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_car_reg_nz_mta_vstat_buyer_model_ym
  ON car_registrations.new_zealand__mta_vstat__buyer_mix_by_model (year, month);

CREATE TABLE IF NOT EXISTS car_registrations.new_zealand__mta_vstat__monthly_totals (
  year SMALLINT NOT NULL,
  month SMALLINT NOT NULL,
  new_passenger INTEGER NOT NULL,
  new_light_commercial INTEGER NOT NULL,
  new_light_total INTEGER NOT NULL,
  new_light_bev INTEGER NOT NULL,
  new_light_phev INTEGER NOT NULL,
  new_light_hybrid INTEGER NOT NULL,
  used_passenger INTEGER NOT NULL,
  used_light_commercial INTEGER NOT NULL,
  used_light_total INTEGER NOT NULL,
  heavy_new INTEGER NOT NULL,
  heavy_used INTEGER NOT NULL,
  motorcycles_total INTEGER NOT NULL,
  extracted_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_car_reg_nz_mta_vstat_totals_ym
  ON car_registrations.new_zealand__mta_vstat__monthly_totals (year, month);

-- New Zealand: NZTA Waka Kotahi Motor Vehicle Register (ArcGIS Open Data FeatureServer)
CREATE TABLE IF NOT EXISTS car_registrations.new_zealand__nzta_mvr__registrations_by_model (
  year SMALLINT NOT NULL,
  month SMALLINT NOT NULL,
  import_status TEXT NOT NULL,
  vehicle_type TEXT NOT NULL,
  body_type TEXT,
  brand TEXT,
  model TEXT,
  motive_power TEXT,
  registrations INTEGER NOT NULL,
  extracted_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_car_reg_nz_nzta_mvr_model_ym
  ON car_registrations.new_zealand__nzta_mvr__registrations_by_model (year, month);

CREATE TABLE IF NOT EXISTS car_registrations.new_zealand__nzta_mvr__registrations_by_region (
  year SMALLINT NOT NULL,
  month SMALLINT NOT NULL,
  import_status TEXT NOT NULL,
  vehicle_type TEXT NOT NULL,
  region TEXT,
  motive_power TEXT,
  registrations INTEGER NOT NULL,
  extracted_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_car_reg_nz_nzta_mvr_region_ym
  ON car_registrations.new_zealand__nzta_mvr__registrations_by_region (year, month);

CREATE TABLE IF NOT EXISTS car_registrations.new_zealand__nzta_mvr__registrations_by_usage (
  year SMALLINT NOT NULL,
  month SMALLINT NOT NULL,
  import_status TEXT NOT NULL,
  vehicle_type TEXT NOT NULL,
  vehicle_usage TEXT,
  motive_power TEXT,
  registrations INTEGER NOT NULL,
  extracted_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_car_reg_nz_nzta_mvr_usage_ym
  ON car_registrations.new_zealand__nzta_mvr__registrations_by_usage (year, month);

CREATE TABLE IF NOT EXISTS car_registrations.new_zealand__nzta_mvr__registrations_by_origin (
  year SMALLINT NOT NULL,
  month SMALLINT NOT NULL,
  import_status TEXT NOT NULL,
  vehicle_type TEXT NOT NULL,
  original_country TEXT,
  previous_country TEXT,
  registrations INTEGER NOT NULL,
  extracted_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_car_reg_nz_nzta_mvr_origin_ym
  ON car_registrations.new_zealand__nzta_mvr__registrations_by_origin (year, month);

CREATE TABLE IF NOT EXISTS car_registrations.new_zealand__nzta_mvr__monthly_totals (
  year SMALLINT NOT NULL,
  month SMALLINT NOT NULL,
  total_registrations INTEGER NOT NULL,
  new_total INTEGER NOT NULL,
  used_total INTEGER NOT NULL,
  passenger_new INTEGER NOT NULL,
  passenger_used INTEGER NOT NULL,
  passenger_new_bev INTEGER NOT NULL,
  passenger_new_phev INTEGER NOT NULL,
  passenger_new_bev_share_pct NUMERIC,
  goods_new INTEGER NOT NULL,
  goods_used INTEGER NOT NULL,
  snapshot_updated_at TIMESTAMPTZ NOT NULL,
  extracted_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_car_reg_nz_nzta_mvr_totals_ym
  ON car_registrations.new_zealand__nzta_mvr__monthly_totals (year, month);

-- Down Migration

DROP TABLE IF EXISTS car_registrations.new_zealand__nzta_mvr__monthly_totals;
DROP TABLE IF EXISTS car_registrations.new_zealand__nzta_mvr__registrations_by_origin;
DROP TABLE IF EXISTS car_registrations.new_zealand__nzta_mvr__registrations_by_usage;
DROP TABLE IF EXISTS car_registrations.new_zealand__nzta_mvr__registrations_by_region;
DROP TABLE IF EXISTS car_registrations.new_zealand__nzta_mvr__registrations_by_model;
DROP TABLE IF EXISTS car_registrations.new_zealand__mta_vstat__monthly_totals;
DROP TABLE IF EXISTS car_registrations.new_zealand__mta_vstat__buyer_mix_by_model;
DROP TABLE IF EXISTS car_registrations.new_zealand__mta_vstat__buyer_mix_by_fuel;
DROP TABLE IF EXISTS car_registrations.new_zealand__mta_vstat__heavy_registrations_by_model;
DROP TABLE IF EXISTS car_registrations.new_zealand__mta_vstat__registrations_by_model;
DROP TABLE IF EXISTS car_registrations.new_zealand__mta_vstat__registrations_by_brand;
