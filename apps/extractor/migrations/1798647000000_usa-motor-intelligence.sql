-- Up Migration

-- USA: motor_intelligence
CREATE TABLE IF NOT EXISTS car_registrations.usa__motor_intelligence__registrations_by_brand (
  year SMALLINT NOT NULL,
  month SMALLINT NOT NULL,
  brand TEXT NOT NULL,
  car_registrations INTEGER,
  truck_registrations INTEGER,
  registrations INTEGER,
  is_estimated BOOLEAN NOT NULL,
  extracted_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_car_reg_usa_motor_intelligence_brand_ym
  ON car_registrations.usa__motor_intelligence__registrations_by_brand (year, month);

-- Down Migration

DROP TABLE IF EXISTS car_registrations.usa__motor_intelligence__registrations_by_brand;
