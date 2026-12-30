-- Up Migration

-- Finland: Traficom official PxWeb API (Ensirekisteroinnit: 010, 040, 050, 080)
CREATE TABLE IF NOT EXISTS car_registrations.finland__traficom__registrations_by_brand (
  year SMALLINT NOT NULL,
  month SMALLINT NOT NULL,
  brand_code TEXT NOT NULL,
  brand TEXT NOT NULL,
  driving_power_code TEXT NOT NULL,
  driving_power TEXT NOT NULL,
  registrations INTEGER NOT NULL,
  extracted_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_car_reg_finland_traficom_brand_ym
  ON car_registrations.finland__traficom__registrations_by_brand (year, month);

CREATE TABLE IF NOT EXISTS car_registrations.finland__traficom__registrations_by_model (
  year SMALLINT NOT NULL,
  month SMALLINT NOT NULL,
  brand TEXT NOT NULL,
  model_code TEXT NOT NULL,
  model TEXT NOT NULL,
  driving_power_code TEXT NOT NULL,
  driving_power TEXT NOT NULL,
  registrations INTEGER NOT NULL,
  extracted_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_car_reg_finland_traficom_model_ym
  ON car_registrations.finland__traficom__registrations_by_model (year, month);

CREATE TABLE IF NOT EXISTS car_registrations.finland__traficom__registrations_by_fuel (
  year SMALLINT NOT NULL,
  month SMALLINT NOT NULL,
  driving_power_code TEXT NOT NULL,
  driving_power TEXT NOT NULL,
  registrations INTEGER NOT NULL,
  share_pct NUMERIC NOT NULL,
  co2_wltp_g_km NUMERIC,
  extracted_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_car_reg_finland_traficom_fuel_ym
  ON car_registrations.finland__traficom__registrations_by_fuel (year, month);

CREATE TABLE IF NOT EXISTS car_registrations.finland__traficom__registrations_by_region (
  year SMALLINT NOT NULL,
  month SMALLINT NOT NULL,
  region_code TEXT NOT NULL,
  region TEXT NOT NULL,
  driving_power_code TEXT NOT NULL,
  driving_power TEXT NOT NULL,
  registrations INTEGER NOT NULL,
  extracted_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_car_reg_finland_traficom_region_ym
  ON car_registrations.finland__traficom__registrations_by_region (year, month);

CREATE TABLE IF NOT EXISTS car_registrations.finland__traficom__registrations_by_vehicle_class (
  year SMALLINT NOT NULL,
  month SMALLINT NOT NULL,
  vehicle_class_code TEXT NOT NULL,
  vehicle_class TEXT NOT NULL,
  driving_power_code TEXT NOT NULL,
  driving_power TEXT NOT NULL,
  registrations INTEGER NOT NULL,
  extracted_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_car_reg_finland_traficom_vclass_ym
  ON car_registrations.finland__traficom__registrations_by_vehicle_class (year, month);

CREATE TABLE IF NOT EXISTS car_registrations.finland__traficom__monthly_totals (
  year SMALLINT NOT NULL,
  month SMALLINT NOT NULL,
  passenger_cars_total INTEGER NOT NULL,
  campervans INTEGER NOT NULL,
  passenger_cars_excl_campervans INTEGER NOT NULL,
  bev_registrations INTEGER NOT NULL,
  bev_share_pct NUMERIC NOT NULL,
  phev_registrations INTEGER NOT NULL,
  phev_share_pct NUMERIC NOT NULL,
  co2_wltp_g_km NUMERIC,
  vans_total INTEGER NOT NULL,
  vans_bev INTEGER NOT NULL,
  all_vehicles_total INTEGER NOT NULL,
  extracted_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_car_reg_finland_traficom_totals_ym
  ON car_registrations.finland__traficom__monthly_totals (year, month);

-- Down Migration

DROP TABLE IF EXISTS car_registrations.finland__traficom__monthly_totals;
DROP TABLE IF EXISTS car_registrations.finland__traficom__registrations_by_vehicle_class;
DROP TABLE IF EXISTS car_registrations.finland__traficom__registrations_by_region;
DROP TABLE IF EXISTS car_registrations.finland__traficom__registrations_by_fuel;
DROP TABLE IF EXISTS car_registrations.finland__traficom__registrations_by_model;
DROP TABLE IF EXISTS car_registrations.finland__traficom__registrations_by_brand;
