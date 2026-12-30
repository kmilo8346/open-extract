-- Up Migration

-- Australia: thedriven (FCAI VFACTS + EVC BEV sales compiled by The Driven)
CREATE TABLE IF NOT EXISTS car_registrations.australia__thedriven__registrations_by_brand (
  year SMALLINT NOT NULL,
  month SMALLINT NOT NULL,
  brand TEXT NOT NULL,
  registrations INTEGER NOT NULL,
  extracted_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_car_reg_australia_thedriven_brand_ym
  ON car_registrations.australia__thedriven__registrations_by_brand (year, month);

CREATE TABLE IF NOT EXISTS car_registrations.australia__thedriven__registrations_by_model (
  year SMALLINT NOT NULL,
  month SMALLINT NOT NULL,
  brand TEXT NOT NULL,
  model TEXT NOT NULL,
  model_raw TEXT NOT NULL,
  registrations INTEGER,
  is_estimated BOOLEAN NOT NULL DEFAULT FALSE,
  extracted_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_car_reg_australia_thedriven_model_ym
  ON car_registrations.australia__thedriven__registrations_by_model (year, month);

CREATE TABLE IF NOT EXISTS car_registrations.australia__thedriven__registrations_by_group (
  year SMALLINT NOT NULL,
  month SMALLINT NOT NULL,
  oem_group TEXT NOT NULL,
  registrations INTEGER NOT NULL,
  extracted_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_car_reg_australia_thedriven_group_ym
  ON car_registrations.australia__thedriven__registrations_by_group (year, month);

CREATE TABLE IF NOT EXISTS car_registrations.australia__thedriven__monthly_totals (
  year SMALLINT NOT NULL,
  month SMALLINT NOT NULL,
  fcai_evc_bev_total INTEGER,
  models_reported_total INTEGER,
  models_sum_calculated INTEGER,
  brands_reported_total INTEGER,
  groups_reported_total INTEGER,
  gap_vs_official INTEGER,
  source_url TEXT,
  extracted_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_car_reg_australia_thedriven_totals_ym
  ON car_registrations.australia__thedriven__monthly_totals (year, month);

-- Down Migration

DROP TABLE IF EXISTS car_registrations.australia__thedriven__monthly_totals;
DROP TABLE IF EXISTS car_registrations.australia__thedriven__registrations_by_group;
DROP TABLE IF EXISTS car_registrations.australia__thedriven__registrations_by_model;
DROP TABLE IF EXISTS car_registrations.australia__thedriven__registrations_by_brand;
