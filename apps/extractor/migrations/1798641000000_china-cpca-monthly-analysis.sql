-- Up Migration

-- China: cpca_monthly_analysis
CREATE TABLE IF NOT EXISTS car_registrations.china__cpca_monthly_analysis__nev_sales_by_manufacturer (
  year SMALLINT NOT NULL,
  month SMALLINT NOT NULL,
  manufacturer TEXT NOT NULL,
  manufacturer_en TEXT,
  wholesale INTEGER,
  export INTEGER,
  retail INTEGER,
  extracted_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_car_reg_china_cpca_monthly_nev_mfr_ym
  ON car_registrations.china__cpca_monthly_analysis__nev_sales_by_manufacturer (year, month);

CREATE TABLE IF NOT EXISTS car_registrations.china__cpca_monthly_analysis__top_models_wholesale (
  year SMALLINT NOT NULL,
  month SMALLINT NOT NULL,
  model TEXT NOT NULL,
  model_en TEXT,
  wholesale INTEGER NOT NULL,
  extracted_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_car_reg_china_cpca_monthly_top_models_ym
  ON car_registrations.china__cpca_monthly_analysis__top_models_wholesale (year, month);

CREATE TABLE IF NOT EXISTS car_registrations.china__cpca_monthly_analysis__hev_wholesale_by_manufacturer (
  year SMALLINT NOT NULL,
  month SMALLINT NOT NULL,
  manufacturer TEXT NOT NULL,
  manufacturer_en TEXT,
  wholesale INTEGER NOT NULL,
  extracted_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_car_reg_china_cpca_monthly_hev_mfr_ym
  ON car_registrations.china__cpca_monthly_analysis__hev_wholesale_by_manufacturer (year, month);

CREATE TABLE IF NOT EXISTS car_registrations.china__cpca_monthly_analysis__market_summary (
  year SMALLINT NOT NULL,
  month SMALLINT NOT NULL,
  total_retail INTEGER,
  total_wholesale INTEGER,
  total_production INTEGER,
  total_export INTEGER,
  nev_retail INTEGER,
  nev_wholesale INTEGER,
  nev_production INTEGER,
  nev_export INTEGER,
  nev_retail_penetration_pct NUMERIC,
  nev_wholesale_penetration_pct NUMERIC,
  extracted_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_car_reg_china_cpca_monthly_summary_ym
  ON car_registrations.china__cpca_monthly_analysis__market_summary (year, month);

-- Down Migration

DROP TABLE IF EXISTS car_registrations.china__cpca_monthly_analysis__market_summary;
DROP TABLE IF EXISTS car_registrations.china__cpca_monthly_analysis__hev_wholesale_by_manufacturer;
DROP TABLE IF EXISTS car_registrations.china__cpca_monthly_analysis__top_models_wholesale;
DROP TABLE IF EXISTS car_registrations.china__cpca_monthly_analysis__nev_sales_by_manufacturer;
