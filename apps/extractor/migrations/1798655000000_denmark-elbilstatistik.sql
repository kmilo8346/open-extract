-- Up Migration

-- Denmark: elbilstatistik (Motorstyrelsen DMR weekly extract via api.elbilstatistik.dk)
CREATE TABLE IF NOT EXISTS car_registrations.denmark__elbilstatistik__registrations_by_brand (
  year SMALLINT NOT NULL,
  month SMALLINT NOT NULL,
  brand TEXT NOT NULL,
  brand_slug TEXT NOT NULL,
  fuel TEXT,
  new_registrations INTEGER NOT NULL,
  used_import_registrations INTEGER NOT NULL,
  total_registrations INTEGER NOT NULL,
  extracted_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_car_reg_denmark_elbilstatistik_brand_ym
  ON car_registrations.denmark__elbilstatistik__registrations_by_brand (year, month);

CREATE TABLE IF NOT EXISTS car_registrations.denmark__elbilstatistik__registrations_by_model (
  year SMALLINT NOT NULL,
  month SMALLINT NOT NULL,
  brand TEXT NOT NULL,
  brand_slug TEXT NOT NULL,
  model TEXT,
  model_id INTEGER NOT NULL,
  model_slug TEXT NOT NULL,
  fuel TEXT,
  new_registrations INTEGER NOT NULL,
  used_import_registrations INTEGER NOT NULL,
  total_registrations INTEGER NOT NULL,
  extracted_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_car_reg_denmark_elbilstatistik_model_ym
  ON car_registrations.denmark__elbilstatistik__registrations_by_model (year, month);

CREATE TABLE IF NOT EXISTS car_registrations.denmark__elbilstatistik__registrations_by_fuel (
  year SMALLINT NOT NULL,
  month SMALLINT NOT NULL,
  fuel TEXT,
  new_registrations INTEGER NOT NULL,
  used_import_registrations INTEGER NOT NULL,
  total_registrations INTEGER NOT NULL,
  extracted_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_car_reg_denmark_elbilstatistik_fuel_ym
  ON car_registrations.denmark__elbilstatistik__registrations_by_fuel (year, month);

CREATE TABLE IF NOT EXISTS car_registrations.denmark__elbilstatistik__monthly_totals (
  year SMALLINT NOT NULL,
  month SMALLINT NOT NULL,
  new_registrations INTEGER NOT NULL,
  used_import_registrations INTEGER NOT NULL,
  total_registrations INTEGER NOT NULL,
  bev_new_registrations INTEGER NOT NULL,
  bev_used_import_registrations INTEGER NOT NULL,
  bev_total_registrations INTEGER NOT NULL,
  bev_new_share_pct NUMERIC,
  data_date DATE NOT NULL,
  extracted_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_car_reg_denmark_elbilstatistik_totals_ym
  ON car_registrations.denmark__elbilstatistik__monthly_totals (year, month);

-- Down Migration

DROP TABLE IF EXISTS car_registrations.denmark__elbilstatistik__monthly_totals;
DROP TABLE IF EXISTS car_registrations.denmark__elbilstatistik__registrations_by_fuel;
DROP TABLE IF EXISTS car_registrations.denmark__elbilstatistik__registrations_by_model;
DROP TABLE IF EXISTS car_registrations.denmark__elbilstatistik__registrations_by_brand;
