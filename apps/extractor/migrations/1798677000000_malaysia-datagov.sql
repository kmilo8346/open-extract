-- Up Migration

-- Malaysia: JPJ registration transactions via data.gov.my (cars_YYYY.csv)
CREATE TABLE IF NOT EXISTS car_registrations.malaysia__datagov__registrations (
  year SMALLINT NOT NULL,
  month SMALLINT NOT NULL,
  brand TEXT NOT NULL,
  model TEXT NOT NULL,
  vehicle_type TEXT NOT NULL,
  fuel TEXT NOT NULL,
  state TEXT NOT NULL,
  registrations INTEGER NOT NULL,
  extracted_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_car_reg_malaysia_datagov_reg_ym
  ON car_registrations.malaysia__datagov__registrations (year, month);

CREATE TABLE IF NOT EXISTS car_registrations.malaysia__datagov__monthly_totals (
  year SMALLINT NOT NULL,
  month SMALLINT NOT NULL,
  total_registrations INTEGER NOT NULL,
  electric_registrations INTEGER NOT NULL,
  hybrid_registrations INTEGER NOT NULL,
  petrol_registrations INTEGER NOT NULL,
  diesel_registrations INTEGER NOT NULL,
  greendiesel_registrations INTEGER NOT NULL,
  other_registrations INTEGER NOT NULL,
  electric_share_pct NUMERIC NOT NULL,
  source_last_modified TIMESTAMPTZ NOT NULL,
  extracted_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_car_reg_malaysia_datagov_totals_ym
  ON car_registrations.malaysia__datagov__monthly_totals (year, month);

-- Down Migration

DROP TABLE IF EXISTS car_registrations.malaysia__datagov__monthly_totals;
DROP TABLE IF EXISTS car_registrations.malaysia__datagov__registrations;
