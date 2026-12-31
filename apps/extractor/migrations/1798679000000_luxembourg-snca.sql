-- Up Migration

-- Luxembourg: SNCA (Société Nationale de Circulation Automobile) via data.public.lu Opérations Delta
CREATE TABLE IF NOT EXISTS car_registrations.luxembourg__snca__registrations (
  year SMALLINT NOT NULL,
  month SMALLINT NOT NULL,
  operation_code TEXT NOT NULL,
  vehicle_class TEXT NOT NULL,
  vehicle_category_code TEXT NOT NULL,
  brand TEXT NOT NULL,
  model TEXT,
  fuel_group TEXT NOT NULL,
  fuel_code TEXT,
  fuel_label TEXT,
  buyer_type TEXT NOT NULL,
  registrations INTEGER NOT NULL,
  avg_co2_wltp_g_km NUMERIC,
  avg_electric_range_km NUMERIC,
  avg_power_kw NUMERIC,
  extracted_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_car_reg_luxembourg_snca_reg_ym
  ON car_registrations.luxembourg__snca__registrations (year, month);

CREATE TABLE IF NOT EXISTS car_registrations.luxembourg__snca__monthly_totals (
  year SMALLINT NOT NULL,
  month SMALLINT NOT NULL,
  passenger_cars_new INTEGER NOT NULL,
  passenger_cars_used_import INTEGER NOT NULL,
  passenger_cars_new_bev INTEGER NOT NULL,
  passenger_cars_new_bev_share_pct NUMERIC,
  passenger_cars_new_phev INTEGER NOT NULL,
  passenger_cars_new_phev_share_pct NUMERIC,
  passenger_cars_new_hev INTEGER NOT NULL,
  passenger_cars_new_private INTEGER NOT NULL,
  passenger_cars_new_corporate INTEGER NOT NULL,
  passenger_cars_new_avg_co2_wltp_g_km NUMERIC,
  vans_new INTEGER NOT NULL,
  vans_new_bev INTEGER NOT NULL,
  all_vehicles_new INTEGER NOT NULL,
  all_vehicles_used_import INTEGER NOT NULL,
  all_vehicles_transfers INTEGER NOT NULL,
  all_vehicles_exports INTEGER NOT NULL,
  all_vehicles_suspensions INTEGER NOT NULL,
  extracted_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_car_reg_luxembourg_snca_totals_ym
  ON car_registrations.luxembourg__snca__monthly_totals (year, month);

-- Down Migration

DROP TABLE IF EXISTS car_registrations.luxembourg__snca__monthly_totals;
DROP TABLE IF EXISTS car_registrations.luxembourg__snca__registrations;
