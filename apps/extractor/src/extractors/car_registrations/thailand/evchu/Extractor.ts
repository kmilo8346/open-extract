import axios from 'axios';
import Papa from 'papaparse';
import z from 'zod';
import {
  FileData,
  FileOuput,
  MonthDateId,
  MonthExtractor,
} from '../../../../lib';

const BY_MODEL_CSV_URL = 'https://evchu.com/data/ev-sales-by-model.csv';
const MONTHLY_TOTALS_CSV_URL = 'https://evchu.com/data/ev-sales.csv';
const MONTHLY_TOTALS_START_YEAR = 2025;

const USER_AGENT =
  'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';

const MAX_RETRIES = 3;
const RETRY_BASE_DELAY_MS = 1000;

interface RawCsvRow {
  [key: string]: string;
}

interface EvchuMonthPayload {
  period: string;
  year: number;
  month: number;
  by_model: RawCsvRow[];
  monthly_total: RawCsvRow | null;
}

function parseOptionalString(value: unknown): string | null {
  if (typeof value !== 'string') {
    return null;
  }
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : null;
}

function parseOptionalNumber(value: unknown): number | null {
  if (value === null || value === undefined) {
    return null;
  }
  if (typeof value === 'number') {
    return Number.isFinite(value) ? value : null;
  }
  if (typeof value === 'string') {
    const trimmed = value.trim();
    if (trimmed.length === 0) {
      return null;
    }
    const parsed = Number(trimmed);
    return Number.isFinite(parsed) ? parsed : null;
  }
  return null;
}

const ByModelOutputSchema = z
  .object({
    year: z.number().int(),
    month: z.number().int().min(1).max(12),
    brand: z.string().trim().min(1),
    model: z.string().trim().min(1),
    body_type: z.string().nullable(),
    registrations: z.number().int().nonnegative(),
    count_basis: z.string().trim().min(1),
    evchu_url: z.string().nullable(),
  })
  .strict();

const MonthlyTotalOutputSchema = z
  .object({
    year: z.number().int(),
    month: z.number().int().min(1).max(12),
    bev_registrations: z.number().int().nonnegative(),
    passenger_car_registrations: z.number().int().nonnegative(),
    bev_share_pct: z.number().nullable(),
    bev_change_vs_prev_month_pct: z.number().nullable(),
    bev_change_vs_same_month_last_year_pct: z.number().nullable(),
  })
  .strict();

async function fetchCsvWithRetry(url: string): Promise<string> {
  let lastError: unknown;
  for (let attempt = 1; attempt <= MAX_RETRIES; attempt++) {
    try {
      const response = await axios.get<string>(url, {
        responseType: 'text',
        timeout: 30_000,
        headers: {
          'User-Agent': USER_AGENT,
          Accept: 'text/csv,text/plain,*/*',
        },
      });
      if (typeof response.data !== 'string' || response.data.trim().length === 0) {
        throw new Error(`Empty CSV response from ${url}`);
      }
      return response.data;
    } catch (error) {
      lastError = error;
      if (attempt < MAX_RETRIES) {
        await new Promise((resolve) =>
          setTimeout(resolve, RETRY_BASE_DELAY_MS * attempt)
        );
      }
    }
  }
  throw lastError;
}

function parseCsvRows(csvText: string, expectedHeader: string): RawCsvRow[] {
  const firstLine = csvText.split(/\r?\n/, 1)[0] ?? '';
  if (!firstLine.includes(expectedHeader)) {
    throw new Error(
      `Unexpected CSV header (expected "${expectedHeader}", got "${firstLine.slice(0, 120)}")`
    );
  }
  const parsed = Papa.parse<RawCsvRow>(csvText, {
    header: true,
    skipEmptyLines: true,
  });
  if (parsed.errors.length > 0) {
    throw new Error(
      `CSV parse error: ${parsed.errors[0].message} (row ${parsed.errors[0].row})`
    );
  }
  return parsed.data;
}

// Data: Department of Land Transport (DLT), compiled by evchu (https://evchu.com/en/ev-sales), CC BY 4.0.
class Extractor extends MonthExtractor {
  constructor() {
    super({
      scope: 'thailand',
      topic: 'car_registrations',
      folders: ['car_registrations', 'countries', 'thailand'],
      source: 'evchu',
      fileext: 'json',
    });
  }

  async download(dateId: MonthDateId): Promise<Buffer | null> {
    const { year, month } = dateId;

    const [byModelCsv, totalsCsv] = await Promise.all([
      fetchCsvWithRetry(BY_MODEL_CSV_URL),
      fetchCsvWithRetry(MONTHLY_TOTALS_CSV_URL),
    ]);

    const byModelRows = parseCsvRows(byModelCsv, 'period,year,month,brand,model')
      .filter(
        (row) => Number(row.year) === year && Number(row.month) === month
      );

    if (byModelRows.length === 0) {
      return null;
    }

    const totalsRows = parseCsvRows(
      totalsCsv,
      'period,year,month,bev_registrations'
    );
    const monthlyTotal =
      totalsRows.find(
        (row) => Number(row.year) === year && Number(row.month) === month
      ) ?? null;

    if (year >= MONTHLY_TOTALS_START_YEAR && !monthlyTotal) {
      return null;
    }

    const payload: EvchuMonthPayload = {
      period: `${year}-${String(month).padStart(2, '0')}`,
      year,
      month,
      by_model: byModelRows,
      monthly_total: monthlyTotal,
    };

    return Buffer.from(`${JSON.stringify(payload, null, 2)}\n`, 'utf-8');
  }

  async transform(
    dateId: MonthDateId,
    fileData: FileData
  ): Promise<FileOuput[]> {
    const { year, month } = dateId;
    const payload = JSON.parse(
      fileData.data.toString('utf-8')
    ) as EvchuMonthPayload;

    if (payload.year !== year || payload.month !== month) {
      throw new Error(
        `Period mismatch in raw file: expected ${year}-${month}, got ${payload.year}-${payload.month}`
      );
    }

    if (!Array.isArray(payload.by_model) || payload.by_model.length === 0) {
      throw new Error(`No by_model rows found for ${year}-${month}`);
    }

    const registrationsByModel = payload.by_model.map((row) =>
      ByModelOutputSchema.parse({
        year: Number(row.year),
        month: Number(row.month),
        brand: row.brand,
        model: row.model,
        body_type: parseOptionalString(row.body_type),
        registrations: Number(row.registrations),
        count_basis: row.count_basis,
        evchu_url: parseOptionalString(row.evchu_url),
      })
    );

    const monthlyTotals = payload.monthly_total
      ? [
          MonthlyTotalOutputSchema.parse({
            year: Number(payload.monthly_total.year),
            month: Number(payload.monthly_total.month),
            bev_registrations: Number(payload.monthly_total.bev_registrations),
            passenger_car_registrations: Number(
              payload.monthly_total.passenger_car_registrations
            ),
            bev_share_pct: parseOptionalNumber(
              payload.monthly_total.bev_share_pct
            ),
            bev_change_vs_prev_month_pct: parseOptionalNumber(
              payload.monthly_total.bev_change_vs_prev_month_pct
            ),
            bev_change_vs_same_month_last_year_pct: parseOptionalNumber(
              payload.monthly_total.bev_change_vs_same_month_last_year_pct
            ),
          }),
        ]
      : [];

    return [
      {
        name: 'registrations_by_model',
        data: registrationsByModel,
        fields: [
          'year',
          'month',
          'brand',
          'model',
          'body_type',
          'registrations',
          'count_basis',
          'evchu_url',
        ],
      },
      {
        name: 'monthly_totals',
        data: monthlyTotals,
        fields: [
          'year',
          'month',
          'bev_registrations',
          'passenger_car_registrations',
          'bev_share_pct',
          'bev_change_vs_prev_month_pct',
          'bev_change_vs_same_month_last_year_pct',
        ],
      },
    ];
  }
}

export default new Extractor();
