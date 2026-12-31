-- Up Migration

-- Chile: anac_informe_bajas_emisiones
-- Ventas del mes por marca y tecnología (negativas si ANAC reclasificó unidades)
CREATE TABLE IF NOT EXISTS car_registrations.chile__anac_informe_bajas_emisiones__registrations_by_brand (
  year SMALLINT NOT NULL,
  month SMALLINT NOT NULL,
  brand TEXT NOT NULL,
  technology TEXT NOT NULL,
  registrations INTEGER NOT NULL,
  extracted_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_car_reg_chile_anac_bajas_emisiones_brand_ym
  ON car_registrations.chile__anac_informe_bajas_emisiones__registrations_by_brand (year, month);

-- Modelos más vendidos por tecnología, acumulado del año hasta el mes del informe
CREATE TABLE IF NOT EXISTS car_registrations.chile__anac_informe_bajas_emisiones__top_models (
  year SMALLINT NOT NULL,
  month SMALLINT NOT NULL,
  technology TEXT NOT NULL,
  rank SMALLINT NOT NULL,
  brand TEXT NOT NULL,
  model TEXT NOT NULL,
  registrations_ytd INTEGER NOT NULL,
  extracted_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_car_reg_chile_anac_bajas_emisiones_top_models_ym
  ON car_registrations.chile__anac_informe_bajas_emisiones__top_models (year, month);

-- Down Migration

DROP TABLE IF EXISTS car_registrations.chile__anac_informe_bajas_emisiones__top_models;
DROP TABLE IF EXISTS car_registrations.chile__anac_informe_bajas_emisiones__registrations_by_brand;
