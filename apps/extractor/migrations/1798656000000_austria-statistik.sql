-- Up Migration

-- Austria: statistik_total (Statistik Austria - Fahrzeug-Neuzulassungen)
CREATE TABLE IF NOT EXISTS car_registrations.austria__statistik_total__registrations_by_brand (
  year SMALLINT NOT NULL,
  month SMALLINT NOT NULL,
  brand TEXT NOT NULL,
  registrations INTEGER NOT NULL,
  market_share NUMERIC NOT NULL,
  extracted_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_car_reg_austria_statistik_total_brand_ym
  ON car_registrations.austria__statistik_total__registrations_by_brand (year, month);

CREATE TABLE IF NOT EXISTS car_registrations.austria__statistik_total__registrations_by_fuel (
  year SMALLINT NOT NULL,
  month SMALLINT NOT NULL,
  fuel_type TEXT NOT NULL,
  is_sub_category BOOLEAN NOT NULL,
  registrations INTEGER NOT NULL,
  market_share NUMERIC NOT NULL,
  extracted_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_car_reg_austria_statistik_total_fuel_ym
  ON car_registrations.austria__statistik_total__registrations_by_fuel (year, month);

CREATE TABLE IF NOT EXISTS car_registrations.austria__statistik_total__top_10_ev_by_brand (
  year SMALLINT NOT NULL,
  month SMALLINT NOT NULL,
  brand TEXT NOT NULL,
  registrations INTEGER NOT NULL,
  market_share NUMERIC NOT NULL,
  extracted_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_car_reg_austria_statistik_total_ev_brand_ym
  ON car_registrations.austria__statistik_total__top_10_ev_by_brand (year, month);

CREATE TABLE IF NOT EXISTS car_registrations.austria__statistik_total__top_10_ev_by_model (
  year SMALLINT NOT NULL,
  month SMALLINT NOT NULL,
  model TEXT NOT NULL,
  registrations INTEGER NOT NULL,
  market_share NUMERIC NOT NULL,
  extracted_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_car_reg_austria_statistik_total_ev_model_ym
  ON car_registrations.austria__statistik_total__top_10_ev_by_model (year, month);

CREATE TABLE IF NOT EXISTS car_registrations.austria__statistik_total__top_20_by_model (
  year SMALLINT NOT NULL,
  month SMALLINT NOT NULL,
  model TEXT NOT NULL,
  registrations INTEGER NOT NULL,
  market_share NUMERIC NOT NULL,
  extracted_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_car_reg_austria_statistik_total_top20_model_ym
  ON car_registrations.austria__statistik_total__top_20_by_model (year, month);

-- Austria: statistik_provisional (Statistik Austria - Vorläufige Kfz-Neuzulassungen 10/20/30)
CREATE TABLE IF NOT EXISTS car_registrations.austria__statistik_provisional__registrations_by_brand (
  year SMALLINT NOT NULL,
  month SMALLINT NOT NULL,
  day SMALLINT NOT NULL,
  brand TEXT NOT NULL,
  registrations INTEGER NOT NULL,
  market_share NUMERIC NOT NULL,
  extracted_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_car_reg_austria_statistik_provisional_brand_ym
  ON car_registrations.austria__statistik_provisional__registrations_by_brand (year, month);

-- Down Migration

DROP TABLE IF EXISTS car_registrations.austria__statistik_provisional__registrations_by_brand;
DROP TABLE IF EXISTS car_registrations.austria__statistik_total__top_20_by_model;
DROP TABLE IF EXISTS car_registrations.austria__statistik_total__top_10_ev_by_model;
DROP TABLE IF EXISTS car_registrations.austria__statistik_total__top_10_ev_by_brand;
DROP TABLE IF EXISTS car_registrations.austria__statistik_total__registrations_by_fuel;
DROP TABLE IF EXISTS car_registrations.austria__statistik_total__registrations_by_brand;
