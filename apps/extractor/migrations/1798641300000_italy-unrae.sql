-- Up Migration

-- Italy: unrae
CREATE TABLE IF NOT EXISTS car_registrations.italy__unrae__ytd_registrations_by_model (
  year SMALLINT NOT NULL,
  month SMALLINT NOT NULL,
  brand TEXT NOT NULL,
  model TEXT NOT NULL,
  ytd_registrations INTEGER NOT NULL,
  ytd_market_share NUMERIC,
  extracted_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_car_reg_italy_unrae_model_ym
  ON car_registrations.italy__unrae__ytd_registrations_by_model (year, month);

-- Italy: unrae_brand
CREATE TABLE IF NOT EXISTS car_registrations.italy__unrae_brand__registrations_by_brand (
  year SMALLINT NOT NULL,
  month SMALLINT NOT NULL,
  brand TEXT NOT NULL,
  registrations INTEGER NOT NULL,
  market_share NUMERIC,
  extracted_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_car_reg_italy_unrae_brand_brand_ym
  ON car_registrations.italy__unrae_brand__registrations_by_brand (year, month);

-- Down Migration

DROP TABLE IF EXISTS car_registrations.italy__unrae_brand__registrations_by_brand;
DROP TABLE IF EXISTS car_registrations.italy__unrae__ytd_registrations_by_model;
