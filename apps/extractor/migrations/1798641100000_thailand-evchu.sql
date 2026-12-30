-- Up Migration

-- Thailand: evchu (DLT new registrations compiled by evchu.com, CC BY 4.0)
CREATE TABLE IF NOT EXISTS car_registrations.thailand__evchu__registrations_by_model (
  year SMALLINT NOT NULL,
  month SMALLINT NOT NULL,
  brand TEXT NOT NULL,
  model TEXT NOT NULL,
  body_type TEXT,
  registrations INTEGER NOT NULL,
  count_basis TEXT NOT NULL,
  evchu_url TEXT,
  extracted_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_car_reg_thailand_evchu_model_ym
  ON car_registrations.thailand__evchu__registrations_by_model (year, month);

CREATE TABLE IF NOT EXISTS car_registrations.thailand__evchu__monthly_totals (
  year SMALLINT NOT NULL,
  month SMALLINT NOT NULL,
  bev_registrations INTEGER NOT NULL,
  passenger_car_registrations INTEGER NOT NULL,
  bev_share_pct NUMERIC,
  bev_change_vs_prev_month_pct NUMERIC,
  bev_change_vs_same_month_last_year_pct NUMERIC,
  extracted_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_car_reg_thailand_evchu_totals_ym
  ON car_registrations.thailand__evchu__monthly_totals (year, month);

-- Down Migration

DROP TABLE IF EXISTS car_registrations.thailand__evchu__monthly_totals;
DROP TABLE IF EXISTS car_registrations.thailand__evchu__registrations_by_model;
