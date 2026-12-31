-- Up Migration

-- ============================================================================
-- Poland: pzpm_soisd (PZPM - Pierwsze rejestracje SO i SD <=3,5t, monthly XLSX/XLS)
-- ============================================================================

CREATE TABLE IF NOT EXISTS car_registrations.poland__pzpm_soisd__monthly_totals (
  year SMALLINT NOT NULL,
  month SMALLINT NOT NULL,
  vehicle_type TEXT NOT NULL,
  registrations INTEGER NOT NULL,
  prev_year_registrations INTEGER,
  yoy_change_pct NUMERIC,
  ytd_registrations INTEGER NOT NULL,
  prev_year_ytd_registrations INTEGER,
  ytd_yoy_change_pct NUMERIC,
  extracted_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_car_reg_poland_pzpm_soisd_totals_ym
  ON car_registrations.poland__pzpm_soisd__monthly_totals (year, month);

CREATE TABLE IF NOT EXISTS car_registrations.poland__pzpm_soisd__pc_by_brand (
  year SMALLINT NOT NULL,
  month SMALLINT NOT NULL,
  period_type TEXT NOT NULL,
  rank SMALLINT,
  brand TEXT NOT NULL,
  is_other BOOLEAN NOT NULL DEFAULT FALSE,
  registrations INTEGER NOT NULL,
  market_share NUMERIC NOT NULL,
  prev_year_registrations INTEGER,
  yoy_change_pct NUMERIC,
  extracted_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_car_reg_poland_pzpm_soisd_pc_brand_ym
  ON car_registrations.poland__pzpm_soisd__pc_by_brand (year, month);

CREATE TABLE IF NOT EXISTS car_registrations.poland__pzpm_soisd__pc_by_model (
  year SMALLINT NOT NULL,
  month SMALLINT NOT NULL,
  period_type TEXT NOT NULL,
  rank SMALLINT,
  model TEXT NOT NULL,
  is_other BOOLEAN NOT NULL DEFAULT FALSE,
  registrations INTEGER NOT NULL,
  market_share NUMERIC NOT NULL,
  prev_year_registrations INTEGER,
  yoy_change_pct NUMERIC,
  extracted_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_car_reg_poland_pzpm_soisd_pc_model_ym
  ON car_registrations.poland__pzpm_soisd__pc_by_model (year, month);

CREATE TABLE IF NOT EXISTS car_registrations.poland__pzpm_soisd__pc_by_buyer_brand (
  year SMALLINT NOT NULL,
  month SMALLINT NOT NULL,
  buyer_type TEXT NOT NULL,
  period_type TEXT NOT NULL,
  rank SMALLINT,
  brand TEXT NOT NULL,
  is_other BOOLEAN NOT NULL DEFAULT FALSE,
  registrations INTEGER NOT NULL,
  market_share NUMERIC NOT NULL,
  prev_year_registrations INTEGER,
  yoy_change_pct NUMERIC,
  extracted_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_car_reg_poland_pzpm_soisd_buyer_brand_ym
  ON car_registrations.poland__pzpm_soisd__pc_by_buyer_brand (year, month);

CREATE TABLE IF NOT EXISTS car_registrations.poland__pzpm_soisd__pc_by_buyer_model (
  year SMALLINT NOT NULL,
  month SMALLINT NOT NULL,
  buyer_type TEXT NOT NULL,
  period_type TEXT NOT NULL,
  rank SMALLINT,
  model TEXT NOT NULL,
  is_other BOOLEAN NOT NULL DEFAULT FALSE,
  registrations INTEGER NOT NULL,
  market_share NUMERIC NOT NULL,
  prev_year_registrations INTEGER,
  yoy_change_pct NUMERIC,
  extracted_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_car_reg_poland_pzpm_soisd_buyer_model_ym
  ON car_registrations.poland__pzpm_soisd__pc_by_buyer_model (year, month);

CREATE TABLE IF NOT EXISTS car_registrations.poland__pzpm_soisd__lcv_by_brand (
  year SMALLINT NOT NULL,
  month SMALLINT NOT NULL,
  period_type TEXT NOT NULL,
  rank SMALLINT,
  brand TEXT NOT NULL,
  is_other BOOLEAN NOT NULL DEFAULT FALSE,
  registrations INTEGER NOT NULL,
  market_share NUMERIC NOT NULL,
  prev_year_registrations INTEGER,
  yoy_change_pct NUMERIC,
  extracted_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_car_reg_poland_pzpm_soisd_lcv_brand_ym
  ON car_registrations.poland__pzpm_soisd__lcv_by_brand (year, month);

CREATE TABLE IF NOT EXISTS car_registrations.poland__pzpm_soisd__lcv_by_model (
  year SMALLINT NOT NULL,
  month SMALLINT NOT NULL,
  period_type TEXT NOT NULL,
  rank SMALLINT,
  model TEXT NOT NULL,
  is_other BOOLEAN NOT NULL DEFAULT FALSE,
  registrations INTEGER NOT NULL,
  market_share NUMERIC NOT NULL,
  prev_year_registrations INTEGER,
  yoy_change_pct NUMERIC,
  extracted_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_car_reg_poland_pzpm_soisd_lcv_model_ym
  ON car_registrations.poland__pzpm_soisd__lcv_by_model (year, month);

-- ============================================================================
-- Poland: pzpm_erejestracje (PZPM - eRejestracje, monthly XLSX)
-- ============================================================================

CREATE TABLE IF NOT EXISTS car_registrations.poland__pzpm_erejestracje__by_fuel (
  year SMALLINT NOT NULL,
  month SMALLINT NOT NULL,
  vehicle_category TEXT NOT NULL,
  fuel_type TEXT NOT NULL,
  registrations INTEGER NOT NULL,
  market_share NUMERIC NOT NULL,
  yoy_change_pct NUMERIC,
  ytd_registrations INTEGER NOT NULL,
  ytd_market_share NUMERIC NOT NULL,
  ytd_yoy_change_pct NUMERIC,
  extracted_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_car_reg_poland_pzpm_erej_fuel_ym
  ON car_registrations.poland__pzpm_erejestracje__by_fuel (year, month);

CREATE TABLE IF NOT EXISTS car_registrations.poland__pzpm_erejestracje__pc_ev_by_brand (
  year SMALLINT NOT NULL,
  month SMALLINT NOT NULL,
  powertrain TEXT NOT NULL,
  rank SMALLINT,
  brand TEXT NOT NULL,
  is_other BOOLEAN NOT NULL DEFAULT FALSE,
  ytd_registrations INTEGER NOT NULL,
  ytd_market_share NUMERIC NOT NULL,
  prev_year_ytd_registrations INTEGER,
  ytd_yoy_change_pct NUMERIC,
  extracted_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_car_reg_poland_pzpm_erej_pc_brand_ym
  ON car_registrations.poland__pzpm_erejestracje__pc_ev_by_brand (year, month);

CREATE TABLE IF NOT EXISTS car_registrations.poland__pzpm_erejestracje__pc_ev_by_model (
  year SMALLINT NOT NULL,
  month SMALLINT NOT NULL,
  powertrain TEXT NOT NULL,
  rank SMALLINT,
  model TEXT NOT NULL,
  is_other BOOLEAN NOT NULL DEFAULT FALSE,
  ytd_registrations INTEGER NOT NULL,
  ytd_market_share NUMERIC NOT NULL,
  prev_year_ytd_registrations INTEGER,
  ytd_yoy_change_pct NUMERIC,
  extracted_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_car_reg_poland_pzpm_erej_pc_model_ym
  ON car_registrations.poland__pzpm_erejestracje__pc_ev_by_model (year, month);

CREATE TABLE IF NOT EXISTS car_registrations.poland__pzpm_erejestracje__lcv_bev_by_brand (
  year SMALLINT NOT NULL,
  month SMALLINT NOT NULL,
  rank SMALLINT,
  brand TEXT NOT NULL,
  is_other BOOLEAN NOT NULL DEFAULT FALSE,
  ytd_registrations INTEGER NOT NULL,
  ytd_market_share NUMERIC NOT NULL,
  prev_year_ytd_registrations INTEGER,
  ytd_yoy_change_pct NUMERIC,
  extracted_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_car_reg_poland_pzpm_erej_lcv_brand_ym
  ON car_registrations.poland__pzpm_erejestracje__lcv_bev_by_brand (year, month);

CREATE TABLE IF NOT EXISTS car_registrations.poland__pzpm_erejestracje__lcv_bev_by_model (
  year SMALLINT NOT NULL,
  month SMALLINT NOT NULL,
  rank SMALLINT,
  model TEXT NOT NULL,
  is_other BOOLEAN NOT NULL DEFAULT FALSE,
  ytd_registrations INTEGER NOT NULL,
  ytd_market_share NUMERIC NOT NULL,
  prev_year_ytd_registrations INTEGER,
  ytd_yoy_change_pct NUMERIC,
  extracted_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_car_reg_poland_pzpm_erej_lcv_model_ym
  ON car_registrations.poland__pzpm_erejestracje__lcv_bev_by_model (year, month);

-- ============================================================================
-- Poland: pzpm_provisional (PZPM - Dane cząstkowe 10/20 dni bm., PDF)
-- ============================================================================

CREATE TABLE IF NOT EXISTS car_registrations.poland__pzpm_provisional__partial_totals (
  year SMALLINT NOT NULL,
  month SMALLINT NOT NULL,
  day SMALLINT NOT NULL,
  vehicle_type TEXT NOT NULL,
  registrations INTEGER NOT NULL,
  prev_year_registrations INTEGER,
  yoy_change_pct NUMERIC,
  prev_month_registrations INTEGER,
  mom_change_pct NUMERIC,
  daily_average NUMERIC,
  prev_year_daily_average NUMERIC,
  daily_average_yoy_change_pct NUMERIC,
  business_days_in_month SMALLINT,
  business_days_in_period SMALLINT,
  extracted_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_car_reg_poland_pzpm_provisional_ym
  ON car_registrations.poland__pzpm_provisional__partial_totals (year, month, day);

-- Down Migration

DROP TABLE IF EXISTS car_registrations.poland__pzpm_provisional__partial_totals;
DROP TABLE IF EXISTS car_registrations.poland__pzpm_erejestracje__lcv_bev_by_model;
DROP TABLE IF EXISTS car_registrations.poland__pzpm_erejestracje__lcv_bev_by_brand;
DROP TABLE IF EXISTS car_registrations.poland__pzpm_erejestracje__pc_ev_by_model;
DROP TABLE IF EXISTS car_registrations.poland__pzpm_erejestracje__pc_ev_by_brand;
DROP TABLE IF EXISTS car_registrations.poland__pzpm_erejestracje__by_fuel;
DROP TABLE IF EXISTS car_registrations.poland__pzpm_soisd__lcv_by_model;
DROP TABLE IF EXISTS car_registrations.poland__pzpm_soisd__lcv_by_brand;
DROP TABLE IF EXISTS car_registrations.poland__pzpm_soisd__pc_by_buyer_model;
DROP TABLE IF EXISTS car_registrations.poland__pzpm_soisd__pc_by_buyer_brand;
DROP TABLE IF EXISTS car_registrations.poland__pzpm_soisd__pc_by_model;
DROP TABLE IF EXISTS car_registrations.poland__pzpm_soisd__pc_by_brand;
DROP TABLE IF EXISTS car_registrations.poland__pzpm_soisd__monthly_totals;
