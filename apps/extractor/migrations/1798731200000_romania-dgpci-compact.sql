-- Up Migration

-- Compact Romania DGPCI tables by removing high-cardinality / raw columns
-- (county, manufacture_year, brand_raw, fuel_raw, subcategory, traction_type)
-- and truncating prior uncompacted rows so space is reclaimed immediately before reindexing 2023-01+.
TRUNCATE TABLE
  car_registrations.romania__dgpci__registrations,
  car_registrations.romania__dgpci__deregistrations,
  car_registrations.romania__dgpci__acea_summary;

ALTER TABLE car_registrations.romania__dgpci__registrations
  DROP COLUMN IF EXISTS brand_raw,
  DROP COLUMN IF EXISTS subcategory,
  DROP COLUMN IF EXISTS fuel_raw,
  DROP COLUMN IF EXISTS traction_type,
  DROP COLUMN IF EXISTS county,
  DROP COLUMN IF EXISTS manufacture_year;

ALTER TABLE car_registrations.romania__dgpci__deregistrations
  DROP COLUMN IF EXISTS brand_raw,
  DROP COLUMN IF EXISTS fuel_raw,
  DROP COLUMN IF EXISTS county,
  DROP COLUMN IF EXISTS manufacture_year;

-- Down Migration

ALTER TABLE car_registrations.romania__dgpci__registrations
  ADD COLUMN IF NOT EXISTS brand_raw TEXT,
  ADD COLUMN IF NOT EXISTS subcategory TEXT,
  ADD COLUMN IF NOT EXISTS fuel_raw TEXT,
  ADD COLUMN IF NOT EXISTS traction_type TEXT,
  ADD COLUMN IF NOT EXISTS county TEXT,
  ADD COLUMN IF NOT EXISTS manufacture_year SMALLINT;

ALTER TABLE car_registrations.romania__dgpci__deregistrations
  ADD COLUMN IF NOT EXISTS brand_raw TEXT,
  ADD COLUMN IF NOT EXISTS fuel_raw TEXT,
  ADD COLUMN IF NOT EXISTS county TEXT,
  ADD COLUMN IF NOT EXISTS manufacture_year SMALLINT;
