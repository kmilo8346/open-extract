-- Up Migration

-- China: cpca_nev_wholesale_flash
CREATE TABLE IF NOT EXISTS car_registrations.china__cpca_nev_wholesale_flash__summary (
  year SMALLINT NOT NULL,
  month SMALLINT NOT NULL,
  nev_wholesale_est INTEGER NOT NULL,
  yoy_pct NUMERIC,
  mom_pct NUMERIC,
  top_manufacturers_wholesale_est INTEGER,
  prior_month_top_share_pct NUMERIC,
  extracted_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_car_reg_china_cpca_flash_summary_ym
  ON car_registrations.china__cpca_nev_wholesale_flash__summary (year, month);

CREATE TABLE IF NOT EXISTS car_registrations.china__cpca_nev_wholesale_flash__by_manufacturer (
  year SMALLINT NOT NULL,
  month SMALLINT NOT NULL,
  manufacturer TEXT NOT NULL,
  manufacturer_en TEXT,
  wholesale_est INTEGER NOT NULL,
  is_estimate BOOLEAN NOT NULL DEFAULT FALSE,
  extracted_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_car_reg_china_cpca_flash_mfr_ym
  ON car_registrations.china__cpca_nev_wholesale_flash__by_manufacturer (year, month);

-- Down Migration

DROP TABLE IF EXISTS car_registrations.china__cpca_nev_wholesale_flash__by_manufacturer;
DROP TABLE IF EXISTS car_registrations.china__cpca_nev_wholesale_flash__summary;
