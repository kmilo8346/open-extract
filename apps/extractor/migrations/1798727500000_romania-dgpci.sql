-- Up Migration

-- Romania: DGPCI (Direcția Generală Permise de Conducere și Înmatriculări, MAI)
CREATE TABLE IF NOT EXISTS car_registrations.romania__dgpci__registrations (
  year SMALLINT NOT NULL,
  month SMALLINT NOT NULL,
  vehicle_class TEXT NOT NULL,
  registration_type TEXT NOT NULL,
  eu_category TEXT,
  brand TEXT NOT NULL,
  brand_raw TEXT NOT NULL,
  model TEXT,
  subcategory TEXT,
  fuel_group TEXT NOT NULL,
  fuel_raw TEXT,
  traction_type TEXT,
  owner_type TEXT NOT NULL,
  county TEXT NOT NULL,
  manufacture_year SMALLINT,
  registrations INTEGER NOT NULL,
  avg_power_kw NUMERIC,
  avg_engine_cc NUMERIC,
  avg_weight_kg NUMERIC,
  avg_max_weight_kg NUMERIC,
  extracted_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_car_reg_romania_dgpci_reg_ym
  ON car_registrations.romania__dgpci__registrations (year, month);

CREATE TABLE IF NOT EXISTS car_registrations.romania__dgpci__deregistrations (
  year SMALLINT NOT NULL,
  month SMALLINT NOT NULL,
  national_category TEXT,
  eu_category TEXT,
  brand TEXT NOT NULL,
  brand_raw TEXT NOT NULL,
  model TEXT,
  fuel_group TEXT NOT NULL,
  fuel_raw TEXT,
  reason TEXT NOT NULL,
  county TEXT NOT NULL,
  manufacture_year SMALLINT,
  deregistrations INTEGER NOT NULL,
  extracted_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_car_reg_romania_dgpci_dereg_ym
  ON car_registrations.romania__dgpci__deregistrations (year, month);

CREATE TABLE IF NOT EXISTS car_registrations.romania__dgpci__acea_summary (
  year SMALLINT NOT NULL,
  month SMALLINT NOT NULL,
  category_code TEXT NOT NULL,
  category_label TEXT NOT NULL,
  new_registrations INTEGER NOT NULL,
  prev_year_registrations INTEGER,
  extracted_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_car_reg_romania_dgpci_acea_ym
  ON car_registrations.romania__dgpci__acea_summary (year, month);

-- Down Migration

DROP TABLE IF EXISTS car_registrations.romania__dgpci__acea_summary;
DROP TABLE IF EXISTS car_registrations.romania__dgpci__deregistrations;
DROP TABLE IF EXISTS car_registrations.romania__dgpci__registrations;
