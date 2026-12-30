-- Up Migration

-- Ireland: CSO Ireland (Central Statistics Office - Vehicles Licensed for the First Time via PxStat JSON-RPC API)
CREATE TABLE IF NOT EXISTS car_registrations.ireland__cso__registrations_by_brand (
  year SMALLINT NOT NULL,
  month SMALLINT NOT NULL,
  brand_code TEXT NOT NULL,
  brand TEXT NOT NULL,
  registrations INTEGER NOT NULL,
  market_share NUMERIC,
  extracted_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_car_reg_ireland_cso_brand_ym
  ON car_registrations.ireland__cso__registrations_by_brand (year, month);

CREATE TABLE IF NOT EXISTS car_registrations.ireland__cso__registrations_by_model (
  year SMALLINT NOT NULL,
  month SMALLINT NOT NULL,
  model_code TEXT NOT NULL,
  brand TEXT NOT NULL,
  model TEXT NOT NULL,
  make_model TEXT NOT NULL,
  registrations INTEGER NOT NULL,
  market_share NUMERIC,
  extracted_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_car_reg_ireland_cso_model_ym
  ON car_registrations.ireland__cso__registrations_by_model (year, month);

CREATE TABLE IF NOT EXISTS car_registrations.ireland__cso__registrations_by_model_fuel (
  year SMALLINT NOT NULL,
  month SMALLINT NOT NULL,
  model_code TEXT NOT NULL,
  brand TEXT NOT NULL,
  model TEXT NOT NULL,
  make_model TEXT NOT NULL,
  fuel_code TEXT NOT NULL,
  fuel TEXT NOT NULL,
  registrations INTEGER NOT NULL,
  extracted_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_car_reg_ireland_cso_model_fuel_ym
  ON car_registrations.ireland__cso__registrations_by_model_fuel (year, month);

CREATE TABLE IF NOT EXISTS car_registrations.ireland__cso__registrations_by_fuel (
  year SMALLINT NOT NULL,
  month SMALLINT NOT NULL,
  fuel_code TEXT NOT NULL,
  fuel TEXT NOT NULL,
  registrations INTEGER NOT NULL,
  market_share NUMERIC,
  extracted_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_car_reg_ireland_cso_fuel_ym
  ON car_registrations.ireland__cso__registrations_by_fuel (year, month);

-- Down Migration

DROP TABLE IF EXISTS car_registrations.ireland__cso__registrations_by_fuel;
DROP TABLE IF EXISTS car_registrations.ireland__cso__registrations_by_model_fuel;
DROP TABLE IF EXISTS car_registrations.ireland__cso__registrations_by_model;
DROP TABLE IF EXISTS car_registrations.ireland__cso__registrations_by_brand;
