-- Up Migration
CREATE TABLE IF NOT EXISTS car_registrations.china__dongchedi_wholesale__model_sales (
  year SMALLINT NOT NULL,
  month SMALLINT NOT NULL,
  series_id INTEGER NOT NULL,
  brand_id INTEGER NOT NULL,
  brand_name TEXT NOT NULL,
  brand_name_en TEXT,
  sub_brand_name TEXT,
  series_name TEXT NOT NULL,
  series_name_en TEXT,
  energy_type TEXT NOT NULL,
  min_price_rmb INTEGER,
  max_price_rmb INTEGER,
  sales INTEGER NOT NULL,
  rank INTEGER,
  extracted_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_china_dongchedi_wholesale_model_sales_ym
  ON car_registrations.china__dongchedi_wholesale__model_sales (year, month);

CREATE INDEX IF NOT EXISTS idx_china_dongchedi_wholesale_model_sales_series
  ON car_registrations.china__dongchedi_wholesale__model_sales (series_id);

-- Down Migration
DROP TABLE IF EXISTS car_registrations.china__dongchedi_wholesale__model_sales;
