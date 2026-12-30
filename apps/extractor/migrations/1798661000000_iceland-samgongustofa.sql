-- Up Migration

-- Iceland: Samgöngustofa (Icelandic Transport Authority) via Power BI public querydata API
CREATE TABLE IF NOT EXISTS car_registrations.iceland__samgongustofa__registrations (
  year SMALLINT NOT NULL,
  month SMALLINT NOT NULL,
  import_state TEXT NOT NULL,
  vehicle_class TEXT NOT NULL,
  fuel TEXT,
  brand TEXT,
  model TEXT,
  registrations INTEGER NOT NULL,
  extracted_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_car_reg_iceland_samgongustofa_reg_ym
  ON car_registrations.iceland__samgongustofa__registrations (year, month);

CREATE TABLE IF NOT EXISTS car_registrations.iceland__samgongustofa__monthly_totals (
  year SMALLINT NOT NULL,
  month SMALLINT NOT NULL,
  total_registrations INTEGER NOT NULL,
  new_registrations INTEGER NOT NULL,
  used_registrations INTEGER NOT NULL,
  passenger_car_total_registrations INTEGER NOT NULL,
  passenger_car_new_registrations INTEGER NOT NULL,
  passenger_car_new_bev_registrations INTEGER NOT NULL,
  passenger_car_new_bev_share_pct NUMERIC,
  last_refresh_time TIMESTAMPTZ NOT NULL,
  extracted_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_car_reg_iceland_samgongustofa_totals_ym
  ON car_registrations.iceland__samgongustofa__monthly_totals (year, month);

-- Down Migration

DROP TABLE IF EXISTS car_registrations.iceland__samgongustofa__monthly_totals;
DROP TABLE IF EXISTS car_registrations.iceland__samgongustofa__registrations;
