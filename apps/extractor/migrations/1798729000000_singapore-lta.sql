-- Up Migration

-- Singapore: LTA DataMall (M03, M02, M08, M09, M05)
CREATE TABLE IF NOT EXISTS car_registrations.singapore__lta__car_registrations (
  year SMALLINT NOT NULL,
  month SMALLINT NOT NULL,
  brand TEXT NOT NULL,
  importer_type TEXT,
  fuel_group TEXT NOT NULL,
  fuel_type TEXT NOT NULL,
  vehicle_type TEXT NOT NULL,
  registrations INTEGER NOT NULL,
  extracted_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_car_reg_singapore_lta_car_reg_ym
  ON car_registrations.singapore__lta__car_registrations (year, month);

CREATE TABLE IF NOT EXISTS car_registrations.singapore__lta__registrations_by_quota (
  year SMALLINT NOT NULL,
  month SMALLINT NOT NULL,
  category TEXT NOT NULL,
  registrations INTEGER NOT NULL,
  extracted_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_car_reg_singapore_lta_quota_ym
  ON car_registrations.singapore__lta__registrations_by_quota (year, month);

CREATE TABLE IF NOT EXISTS car_registrations.singapore__lta__cvs_registrations (
  year SMALLINT NOT NULL,
  month SMALLINT NOT NULL,
  brand TEXT NOT NULL,
  fuel_group TEXT NOT NULL,
  fuel_type TEXT NOT NULL,
  vehicle_type TEXT NOT NULL,
  registrations INTEGER NOT NULL,
  extracted_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_car_reg_singapore_lta_cvs_reg_ym
  ON car_registrations.singapore__lta__cvs_registrations (year, month);

CREATE TABLE IF NOT EXISTS car_registrations.singapore__lta__vehicle_population (
  year SMALLINT NOT NULL,
  month SMALLINT NOT NULL,
  category TEXT NOT NULL,
  fuel_group TEXT NOT NULL,
  fuel_type TEXT NOT NULL,
  population INTEGER NOT NULL,
  extracted_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_car_reg_singapore_lta_pop_ym
  ON car_registrations.singapore__lta__vehicle_population (year, month);

CREATE TABLE IF NOT EXISTS car_registrations.singapore__lta__deregistrations_by_quota (
  year SMALLINT NOT NULL,
  month SMALLINT NOT NULL,
  category TEXT NOT NULL,
  deregistrations INTEGER NOT NULL,
  extracted_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_car_reg_singapore_lta_dereg_ym
  ON car_registrations.singapore__lta__deregistrations_by_quota (year, month);

-- Down Migration

DROP TABLE IF EXISTS car_registrations.singapore__lta__deregistrations_by_quota;
DROP TABLE IF EXISTS car_registrations.singapore__lta__vehicle_population;
DROP TABLE IF EXISTS car_registrations.singapore__lta__cvs_registrations;
DROP TABLE IF EXISTS car_registrations.singapore__lta__registrations_by_quota;
DROP TABLE IF EXISTS car_registrations.singapore__lta__car_registrations;
