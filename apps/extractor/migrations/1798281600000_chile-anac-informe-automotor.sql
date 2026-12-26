-- Up Migration

-- Chile: anac_informe_automotor
CREATE TABLE IF NOT EXISTS car_registrations.chile__anac_informe_automotor__registrations_by_brand (
  year SMALLINT NOT NULL,
  month SMALLINT NOT NULL,
  brand TEXT NOT NULL,
  registrations INTEGER NOT NULL,
  market_share NUMERIC,
  extracted_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_car_reg_chile_anac_informe_automotor_brand_ym
  ON car_registrations.chile__anac_informe_automotor__registrations_by_brand (year, month);

-- Down Migration

DROP TABLE IF EXISTS car_registrations.chile__anac_informe_automotor__registrations_by_brand;
