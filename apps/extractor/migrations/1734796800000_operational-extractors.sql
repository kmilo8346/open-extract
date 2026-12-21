-- Up Migration

-- Schema per topic (19 operational extractors under car_registrations)
CREATE SCHEMA IF NOT EXISTS car_registrations;

-- Belgium: febiac
CREATE TABLE IF NOT EXISTS car_registrations.belgium__febiac__registrations_by_brand (
  year SMALLINT NOT NULL,
  month SMALLINT NOT NULL,
  brand TEXT NOT NULL,
  registrations INTEGER NOT NULL,
  market_share NUMERIC,
  extracted_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_car_reg_belgium_febiac_brand_ym
  ON car_registrations.belgium__febiac__registrations_by_brand (year, month);

-- Czech Republic: sdacia
CREATE TABLE IF NOT EXISTS car_registrations.czech_republic__sdacia__registrations_by_brand (
  year SMALLINT NOT NULL,
  month SMALLINT NOT NULL,
  brand TEXT NOT NULL,
  registrations INTEGER NOT NULL,
  market_share NUMERIC,
  extracted_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_car_reg_czech_republic_sdacia_brand_ym
  ON car_registrations.czech_republic__sdacia__registrations_by_brand (year, month);

CREATE TABLE IF NOT EXISTS car_registrations.czech_republic__sdacia__registrations_by_model (
  year SMALLINT NOT NULL,
  month SMALLINT NOT NULL,
  model TEXT NOT NULL,
  registrations INTEGER NOT NULL,
  market_share NUMERIC,
  extracted_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_car_reg_czech_republic_sdacia_model_ym
  ON car_registrations.czech_republic__sdacia__registrations_by_model (year, month);

-- Europe: acea
CREATE TABLE IF NOT EXISTS car_registrations.europe__acea__eu_efta_uk_registrations_by_brand (
  year SMALLINT NOT NULL,
  month SMALLINT NOT NULL,
  brand TEXT NOT NULL,
  registrations INTEGER NOT NULL,
  market_share NUMERIC,
  extracted_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_car_reg_europe_acea_brand_ym
  ON car_registrations.europe__acea__eu_efta_uk_registrations_by_brand (year, month);

-- France: pfa, pfa_brand
CREATE TABLE IF NOT EXISTS car_registrations.france__pfa__top_100_ytd_registrations_by_model (
  year SMALLINT NOT NULL,
  month SMALLINT NOT NULL,
  model TEXT NOT NULL,
  ytd_registrations INTEGER NOT NULL,
  ytd_market_share NUMERIC,
  extracted_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_car_reg_france_pfa_model_ym
  ON car_registrations.france__pfa__top_100_ytd_registrations_by_model (year, month);

CREATE TABLE IF NOT EXISTS car_registrations.france__pfa_brand__registrations_by_brand (
  year SMALLINT NOT NULL,
  month SMALLINT NOT NULL,
  brand TEXT NOT NULL,
  registrations INTEGER NOT NULL,
  market_share NUMERIC,
  extracted_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_car_reg_france_pfa_brand_ym
  ON car_registrations.france__pfa_brand__registrations_by_brand (year, month);

-- Germany: kba
CREATE TABLE IF NOT EXISTS car_registrations.germany__kba__registrations_by_model (
  year SMALLINT NOT NULL,
  month SMALLINT NOT NULL,
  brand TEXT NOT NULL,
  model TEXT,
  value INTEGER,
  extracted_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_car_reg_germany_kba_model_ym
  ON car_registrations.germany__kba__registrations_by_model (year, month);

-- Greece: seaa
CREATE TABLE IF NOT EXISTS car_registrations.greece__seaa__ytd_registrations_by_brand (
  year SMALLINT NOT NULL,
  month SMALLINT NOT NULL,
  brand TEXT NOT NULL,
  ytd_registrations INTEGER NOT NULL,
  extracted_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_car_reg_greece_seaa_brand_ym
  ON car_registrations.greece__seaa__ytd_registrations_by_brand (year, month);

-- Hong Kong: hkevdb
CREATE TABLE IF NOT EXISTS car_registrations.hong_kong__hkevdb__registrations_by_brand (
  year SMALLINT NOT NULL,
  month SMALLINT NOT NULL,
  brand TEXT NOT NULL,
  registrations INTEGER NOT NULL,
  extracted_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_car_reg_hong_kong_hkevdb_brand_ym
  ON car_registrations.hong_kong__hkevdb__registrations_by_brand (year, month);

CREATE TABLE IF NOT EXISTS car_registrations.hong_kong__hkevdb__registrations_by_model (
  year SMALLINT NOT NULL,
  month SMALLINT NOT NULL,
  model TEXT NOT NULL,
  registrations INTEGER NOT NULL,
  extracted_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_car_reg_hong_kong_hkevdb_model_ym
  ON car_registrations.hong_kong__hkevdb__registrations_by_model (year, month);

-- Israel: car_importers_evs
CREATE TABLE IF NOT EXISTS car_registrations.israel__car_importers_evs__ytd_registrations_by_brand (
  year SMALLINT NOT NULL,
  month SMALLINT NOT NULL,
  brand TEXT NOT NULL,
  ytd_electric_registrations INTEGER NOT NULL,
  ytd_hybrid_registrations INTEGER NOT NULL,
  ytd_plugin_registrations INTEGER NOT NULL,
  ytd_diesel_plugin_registrations INTEGER NOT NULL,
  ytd_registrations INTEGER NOT NULL,
  extracted_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_car_reg_israel_car_importers_evs_brand_ym
  ON car_registrations.israel__car_importers_evs__ytd_registrations_by_brand (year, month);

-- Japan: jaia
CREATE TABLE IF NOT EXISTS car_registrations.japan__jaia__registrations_by_brand (
  year SMALLINT NOT NULL,
  month SMALLINT NOT NULL,
  brand TEXT NOT NULL,
  registrations INTEGER NOT NULL,
  extracted_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_car_reg_japan_jaia_brand_ym
  ON car_registrations.japan__jaia__registrations_by_brand (year, month);

-- Netherlands: bovag
CREATE TABLE IF NOT EXISTS car_registrations.netherlands__bovag__registrations_by_model (
  year SMALLINT NOT NULL,
  month SMALLINT NOT NULL,
  model TEXT NOT NULL,
  registrations INTEGER NOT NULL,
  extracted_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_car_reg_netherlands_bovag_model_ym
  ON car_registrations.netherlands__bovag__registrations_by_model (year, month);

-- Norway: ofv_api
CREATE TABLE IF NOT EXISTS car_registrations.norway__ofv_api__top_30_registrations_by_brand (
  year SMALLINT NOT NULL,
  month SMALLINT NOT NULL,
  brand TEXT NOT NULL,
  registrations INTEGER NOT NULL,
  market_share NUMERIC,
  extracted_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_car_reg_norway_ofv_api_brand_ym
  ON car_registrations.norway__ofv_api__top_30_registrations_by_brand (year, month);

CREATE TABLE IF NOT EXISTS car_registrations.norway__ofv_api__top_30_registrations_by_model (
  year SMALLINT NOT NULL,
  month SMALLINT NOT NULL,
  model TEXT NOT NULL,
  registrations INTEGER NOT NULL,
  market_share NUMERIC,
  extracted_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_car_reg_norway_ofv_api_model_ym
  ON car_registrations.norway__ofv_api__top_30_registrations_by_model (year, month);

-- South Korea: kaida
CREATE TABLE IF NOT EXISTS car_registrations.south_korea__kaida__registrations_by_brand (
  year SMALLINT NOT NULL,
  month SMALLINT NOT NULL,
  brand TEXT NOT NULL,
  registrations INTEGER NOT NULL,
  market_share NUMERIC,
  extracted_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_car_reg_south_korea_kaida_brand_ym
  ON car_registrations.south_korea__kaida__registrations_by_brand (year, month);

-- Spain: anfac
CREATE TABLE IF NOT EXISTS car_registrations.spain__anfac__registrations_by_brand (
  year SMALLINT NOT NULL,
  month SMALLINT NOT NULL,
  brand TEXT NOT NULL,
  registrations INTEGER NOT NULL,
  extracted_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_car_reg_spain_anfac_brand_ym
  ON car_registrations.spain__anfac__registrations_by_brand (year, month);

CREATE TABLE IF NOT EXISTS car_registrations.spain__anfac__registrations_by_model (
  year SMALLINT NOT NULL,
  month SMALLINT NOT NULL,
  brand TEXT NOT NULL,
  model TEXT NOT NULL,
  registrations INTEGER NOT NULL,
  extracted_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_car_reg_spain_anfac_model_ym
  ON car_registrations.spain__anfac__registrations_by_model (year, month);

-- Sweden: mobilitysweden
CREATE TABLE IF NOT EXISTS car_registrations.sweden__mobilitysweden__registrations_by_model (
  year SMALLINT NOT NULL,
  month SMALLINT NOT NULL,
  brand TEXT NOT NULL,
  model TEXT NOT NULL,
  registrations INTEGER NOT NULL,
  market_share NUMERIC,
  extracted_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_car_reg_sweden_mobilitysweden_model_ym
  ON car_registrations.sweden__mobilitysweden__registrations_by_model (year, month);

-- Switzerland: autoswiss
CREATE TABLE IF NOT EXISTS car_registrations.switzerland__autoswiss__ytd_registrations_by_model (
  year SMALLINT NOT NULL,
  month SMALLINT NOT NULL,
  brand TEXT NOT NULL,
  model TEXT NOT NULL,
  ytd_registrations INTEGER NOT NULL,
  extracted_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_car_reg_switzerland_autoswiss_model_ym
  ON car_registrations.switzerland__autoswiss__ytd_registrations_by_model (year, month);

-- Turkey: osd
CREATE TABLE IF NOT EXISTS car_registrations.turkey__osd__registrations_by_brand (
  year SMALLINT NOT NULL,
  month SMALLINT NOT NULL,
  brand TEXT NOT NULL,
  registrations INTEGER,
  extracted_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_car_reg_turkey_osd_brand_ym
  ON car_registrations.turkey__osd__registrations_by_brand (year, month);

-- UK: smmt, smmt_model
CREATE TABLE IF NOT EXISTS car_registrations.uk__smmt__registrations_by_brand (
  year SMALLINT NOT NULL,
  month SMALLINT NOT NULL,
  brand TEXT NOT NULL,
  registrations INTEGER NOT NULL,
  market_share NUMERIC,
  extracted_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_car_reg_uk_smmt_brand_ym
  ON car_registrations.uk__smmt__registrations_by_brand (year, month);

CREATE TABLE IF NOT EXISTS car_registrations.uk__smmt_model__top_10_registrations_by_model (
  year SMALLINT NOT NULL,
  month SMALLINT NOT NULL,
  model TEXT NOT NULL,
  registrations INTEGER NOT NULL,
  extracted_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_car_reg_uk_smmt_model_monthly_ym
  ON car_registrations.uk__smmt_model__top_10_registrations_by_model (year, month);

CREATE TABLE IF NOT EXISTS car_registrations.uk__smmt_model__top_10_ytd_registrations_by_model (
  year SMALLINT NOT NULL,
  month SMALLINT NOT NULL,
  model TEXT NOT NULL,
  registrations INTEGER NOT NULL,
  extracted_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_car_reg_uk_smmt_model_ytd_ym
  ON car_registrations.uk__smmt_model__top_10_ytd_registrations_by_model (year, month);

-- Down Migration

DROP TABLE IF EXISTS car_registrations.uk__smmt_model__top_10_ytd_registrations_by_model;
DROP TABLE IF EXISTS car_registrations.uk__smmt_model__top_10_registrations_by_model;
DROP TABLE IF EXISTS car_registrations.uk__smmt__registrations_by_brand;
DROP TABLE IF EXISTS car_registrations.turkey__osd__registrations_by_brand;
DROP TABLE IF EXISTS car_registrations.switzerland__autoswiss__ytd_registrations_by_model;
DROP TABLE IF EXISTS car_registrations.sweden__mobilitysweden__registrations_by_model;
DROP TABLE IF EXISTS car_registrations.spain__anfac__registrations_by_model;
DROP TABLE IF EXISTS car_registrations.spain__anfac__registrations_by_brand;
DROP TABLE IF EXISTS car_registrations.south_korea__kaida__registrations_by_brand;
DROP TABLE IF EXISTS car_registrations.norway__ofv_api__top_30_registrations_by_model;
DROP TABLE IF EXISTS car_registrations.norway__ofv_api__top_30_registrations_by_brand;
DROP TABLE IF EXISTS car_registrations.netherlands__bovag__registrations_by_model;
DROP TABLE IF EXISTS car_registrations.japan__jaia__registrations_by_brand;
DROP TABLE IF EXISTS car_registrations.israel__car_importers_evs__ytd_registrations_by_brand;
DROP TABLE IF EXISTS car_registrations.hong_kong__hkevdb__registrations_by_model;
DROP TABLE IF EXISTS car_registrations.hong_kong__hkevdb__registrations_by_brand;
DROP TABLE IF EXISTS car_registrations.greece__seaa__ytd_registrations_by_brand;
DROP TABLE IF EXISTS car_registrations.germany__kba__registrations_by_model;
DROP TABLE IF EXISTS car_registrations.france__pfa_brand__registrations_by_brand;
DROP TABLE IF EXISTS car_registrations.france__pfa__top_100_ytd_registrations_by_model;
DROP TABLE IF EXISTS car_registrations.europe__acea__eu_efta_uk_registrations_by_brand;
DROP TABLE IF EXISTS car_registrations.czech_republic__sdacia__registrations_by_model;
DROP TABLE IF EXISTS car_registrations.czech_republic__sdacia__registrations_by_brand;
DROP TABLE IF EXISTS car_registrations.belgium__febiac__registrations_by_brand;
DROP SCHEMA IF EXISTS car_registrations;
