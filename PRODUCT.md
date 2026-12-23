# Product — OpenExtract

## Vision

**OpenExtract** is an open, domain-agnostic **public data extraction platform**.

Its goal is to connect to official public sources (governments, industry associations, statistical APIs, earnings calls, public reports) to extract as much useful data as possible across topics (`car_registrations`, `earnings_calls`, and future domains) and store it in an automated, structured way.

Other systems and applications will consume this platform as a **source of truth** (initially through an API and then by reacting to events whenever a source publishes new data) to build their own databases and views.

**Scope boundary:** OpenExtract focuses strictly on extracting, preserving raw files, and structuring source data. Any derived generators, cross-source aggregations, analytics, or dashboards must live in separate consumer projects rather than inside OpenExtract.

---

## Key Concepts

### Source (`source`)
A **source** is a specific public data origin on the internet with its own publication schedule or mechanism (for example: a monthly PDF, a statistical API, an Excel file inside a `.zip`, or HTML tables in a press release).

### Extractor
An **extractor** is the code module mapped **1-to-1 to a source**. Its responsibilities are:
1. Determine the target period to query (`DateId`: monthly `YYYY-MM`, daily `YYYY-MM-DD`, or quarterly `YYYY-Q1`).
2. Download the raw file from the source and store it in Storage (if it does not already exist).
3. Transform the raw file into structured datasets.
4. Delegate persistence and reindexing to `BaseExtractor` (an extractor does not write SQL or manage storage directly).

### Rule for Splitting vs. Grouping Extractors
- **Split into separate extractors** when fetching involves independent files, formats, or extraction logic — even if they belong to the same website and are published on the same date.
  - *Example:* in the UK, `smmt` downloads a `.zip` and extracts a brand Excel file (`.xls`), while `smmt_model` scrapes HTML tables from the press release into a `.json` file for models. Keeping them separate keeps the code simple, preserves each raw file in its original format, and isolates failures if one part changes.
- **Keep in a single extractor** when all the information comes from the **same already-downloaded file** (for example, a single PDF or Excel workbook containing tables by brand, by model, and by fuel type).

---

## Data Flow and Storage

### 1. Raw Files — Google Cloud Storage
Every downloaded file is stored unmodified in Google Cloud Storage (or the local `fake-gcs-server` emulator in development) under a fixed, explicit, validated path:

```text
{topic}/{scope}/{source}/{period}.{ext}
```

Where `topic` is the data domain (`car_registrations`, `earning_calls`, etc.) and `scope` is the entity or geography inside that topic (country/region for car registrations, company for earnings calls, etc.).

Examples:
- `car_registrations/germany/kba/2026-10.xlsx`
- `car_registrations/europe/acea/2026-10.pdf`
- `car_registrations/uk/smmt/2026-11.xls`
- `car_registrations/uk/smmt_model/2026-11.json`
- `earning_calls/tesla/shareholder_deck/2026-Q3.pdf`

This makes it easy to audit exactly what each source published and to **reindex** data at any time without re-downloading from the internet.

### 2. Structured Data — PostgreSQL
The outputs of `transform()` are stored in PostgreSQL following these rules:
- **1 schema per topic, dedicated tables per `{scope}__{source}__{dataset}`:** e.g. `car_registrations.uk__smmt_model__top_10_registrations_by_model` or `earning_calls.tesla__shareholder_deck__operational_summary`. Each source owns its own tables instead of forcing a single global table, allowing every scope/source to evolve metrics without affecting others.
- **1 source → 1 or more tables by entity:**
  - Multiple metrics for the **same entity** (e.g., per brand: total, EV, hybrid, market share) belong as columns in the **same table**.
  - Entities at **different granularities** within the same document (e.g., registrations by brand vs. by model vs. by fuel type) belong in **separate tables** associated with that source.
- **Generic persistence in `BaseExtractor`:** extractors only return their transformed datasets; `BaseExtractor` handles transactional per-period writes (`save`) and full rebuilds from raw files in GCS (`reindex`).

### 3. External Consumption — API and Events *(future stage)*
- Whenever new data is saved for a source, the system will emit **events**.
- External systems will be able to fetch initial history through an **API** and stay incrementally updated by listening to those events.

---

## References
- Operational status of extractors: `docs/estado-extractores.md`
