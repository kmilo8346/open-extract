import axios, { AxiosError } from 'axios';
import z from 'zod';
import {
  FileData,
  FileOuput,
  MonthDateId,
  MonthExtractor,
} from '../../../../lib';

const EXTRACTOR_TAG = 'denmark/elbilstatistik';
const API_BASE_URL = 'https://api.elbilstatistik.dk/v1/stats/registrations';
const API_ROW_LIMIT = 10_000;
const FIRST_AVAILABLE_PERIOD = '2023-01';

const USER_AGENT =
  'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';

const MAX_RETRIES = 5;
const RETRY_BASE_DELAY_MS = 1500;

const TotalsSchema = z.object({
  new: z.number().int().nonnegative(),
  used_import: z.number().int().nonnegative(),
  total: z.number().int().nonnegative(),
});

const MonthRowSchema = z.object({
  month: z.string().regex(/^\d{4}-\d{2}$/),
  complete: z.boolean(),
  new: z.number().int().nonnegative(),
  used_import: z.number().int().nonnegative(),
  total: z.number().int().nonnegative(),
});

const FuelRowSchema = z.object({
  fuel: z.string().nullable(),
  new: z.number().int().nonnegative(),
  used_import: z.number().int().nonnegative(),
  total: z.number().int().nonnegative(),
});

const BrandFuelRowSchema = z.object({
  make: z.string().trim().min(1),
  make_slug: z.string().trim().min(1),
  fuel: z.string().nullable(),
  new: z.number().int().nonnegative(),
  used_import: z.number().int().nonnegative(),
  total: z.number().int().nonnegative(),
});

const ModelFuelRowSchema = z.object({
  make: z.string().trim().min(1),
  make_slug: z.string().trim().min(1),
  model: z.string().trim().min(1).nullable(),
  model_id: z.number().int(),
  model_slug: z.string().trim().min(1),
  fuel: z.string().nullable(),
  new: z.number().int().nonnegative(),
  used_import: z.number().int().nonnegative(),
  total: z.number().int().nonnegative(),
});

const ApiResponseSchema = <T extends z.ZodTypeAny>(rowSchema: T) =>
  z.object({
    data_date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
    vehicle_type: z.literal('Personbil'),
    available_from: z.string().regex(/^\d{4}-\d{2}$/),
    totals: TotalsSchema,
    total_rows: z.number().int().nonnegative(),
    rows: z.array(rowSchema),
  });

const RawPayloadSchema = z.object({
  period: z.string().regex(/^\d{4}-\d{2}$/),
  year: z.number().int(),
  month: z.number().int().min(1).max(12),
  data_date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  source_url: z.string().url(),
  totals: TotalsSchema,
  by_fuel: z.array(FuelRowSchema),
  by_brand_fuel: z.array(BrandFuelRowSchema),
  by_model_fuel: z.array(ModelFuelRowSchema),
});

type RawPayload = z.infer<typeof RawPayloadSchema>;
type Totals = z.infer<typeof TotalsSchema>;

const ByBrandOutputSchema = z
  .object({
    year: z.number().int(),
    month: z.number().int().min(1).max(12),
    brand: z.string().trim().min(1),
    brand_slug: z.string().trim().min(1),
    fuel: z.string().nullable(),
    new_registrations: z.number().int().nonnegative(),
    used_import_registrations: z.number().int().nonnegative(),
    total_registrations: z.number().int().nonnegative(),
  })
  .strict();

const ByModelOutputSchema = z
  .object({
    year: z.number().int(),
    month: z.number().int().min(1).max(12),
    brand: z.string().trim().min(1),
    brand_slug: z.string().trim().min(1),
    model: z.string().nullable(),
    model_id: z.number().int(),
    model_slug: z.string().trim().min(1),
    fuel: z.string().nullable(),
    new_registrations: z.number().int().nonnegative(),
    used_import_registrations: z.number().int().nonnegative(),
    total_registrations: z.number().int().nonnegative(),
  })
  .strict();

const ByFuelOutputSchema = z
  .object({
    year: z.number().int(),
    month: z.number().int().min(1).max(12),
    fuel: z.string().nullable(),
    new_registrations: z.number().int().nonnegative(),
    used_import_registrations: z.number().int().nonnegative(),
    total_registrations: z.number().int().nonnegative(),
  })
  .strict();

const MonthlyTotalOutputSchema = z
  .object({
    year: z.number().int(),
    month: z.number().int().min(1).max(12),
    new_registrations: z.number().int().nonnegative(),
    used_import_registrations: z.number().int().nonnegative(),
    total_registrations: z.number().int().nonnegative(),
    bev_new_registrations: z.number().int().nonnegative(),
    bev_used_import_registrations: z.number().int().nonnegative(),
    bev_total_registrations: z.number().int().nonnegative(),
    bev_new_share_pct: z.number().nullable(),
    data_date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  })
  .strict();

function formatPeriod(year: number, month: number): string {
  return `${year}-${String(month).padStart(2, '0')}`;
}

function buildRegistrationsUrl(period: string, groupBy: string): string {
  const params = new URLSearchParams({
    from: period,
    to: period,
    group_by: groupBy,
    limit: String(API_ROW_LIMIT),
  });
  return `${API_BASE_URL}?${params.toString()}`;
}

function parseRetryAfterMs(headerValue: unknown): number | null {
  if (typeof headerValue !== 'string' && typeof headerValue !== 'number') {
    return null;
  }
  const seconds = Number(headerValue);
  if (Number.isFinite(seconds) && seconds > 0) {
    return Math.ceil(seconds * 1000) + 250;
  }
  return null;
}

async function fetchJsonWithRetry(
  url: string,
  period: string
): Promise<unknown> {
  let lastError: unknown;
  for (let attempt = 1; attempt <= MAX_RETRIES; attempt++) {
    try {
      const response = await axios.get<unknown>(url, {
        responseType: 'json',
        timeout: 30_000,
        headers: {
          'User-Agent': USER_AGENT,
          Accept: 'application/json',
        },
      });
      if (!response.data || typeof response.data !== 'object') {
        throw new Error(
          `[${EXTRACTOR_TAG}] ${period} ${url}: empty or non-JSON response`
        );
      }
      return response.data;
    } catch (error) {
      lastError = error;
      const axiosErr = error as AxiosError;
      const status = axiosErr.response?.status;
      const retryable = !status || status === 429 || status >= 500;
      if (!retryable || attempt === MAX_RETRIES) {
        break;
      }
      const retryAfterMs =
        status === 429
          ? parseRetryAfterMs(axiosErr.response?.headers?.['retry-after'])
          : null;
      const delayMs = retryAfterMs ?? RETRY_BASE_DELAY_MS * attempt;
      console.warn(
        `[${EXTRACTOR_TAG}] ${period} ${url}: attempt ${attempt}/${MAX_RETRIES} failed (status=${status ?? 'network'}), retrying in ${delayMs}ms`
      );
      await new Promise((resolve) => setTimeout(resolve, delayMs));
    }
  }
  throw new Error(
    `[${EXTRACTOR_TAG}] ${period} ${url}: failed after ${MAX_RETRIES} attempts: ${
      lastError instanceof Error ? lastError.message : String(lastError)
    }`
  );
}

function assertTotalsMatch(
  label: string,
  rows: Array<{ new?: number; used_import?: number; total?: number }>,
  expected: Totals,
  period: string,
  context: string
): void {
  let sumNew = 0;
  let sumUsed = 0;
  let sumTotal = 0;
  for (const row of rows) {
    const rowNew = row.new ?? 0;
    const rowUsed = row.used_import ?? 0;
    const rowTotal = row.total ?? 0;
    if (rowNew + rowUsed !== rowTotal) {
      throw new Error(
        `[${EXTRACTOR_TAG}] ${period} (${context}): ${label} row mismatch new(${rowNew}) + used_import(${rowUsed}) !== total(${rowTotal})`
      );
    }
    sumNew += rowNew;
    sumUsed += rowUsed;
    sumTotal += rowTotal;
  }
  if (
    sumNew !== expected.new ||
    sumUsed !== expected.used_import ||
    sumTotal !== expected.total
  ) {
    throw new Error(
      `[${EXTRACTOR_TAG}] ${period} (${context}): ${label} sums (${sumNew}/${sumUsed}/${sumTotal}) do not match API totals (${expected.new}/${expected.used_import}/${expected.total})`
    );
  }
}

// Data: Motorstyrelsen DMR weekly extract via api.elbilstatistik.dk/v1/stats/registrations.
class Extractor extends MonthExtractor {
  constructor() {
    super({
      scope: 'denmark',
      topic: 'car_registrations',
      folders: ['car_registrations', 'countries', 'denmark'],
      source: 'elbilstatistik',
      fileext: 'json',
    });
  }

  async download(dateId: MonthDateId): Promise<Buffer | null> {
    const { year, month } = dateId;
    const period = formatPeriod(year, month);

    if (period < FIRST_AVAILABLE_PERIOD) {
      return null;
    }

    const monthUrl = buildRegistrationsUrl(period, 'month');
    const monthJson = await fetchJsonWithRetry(monthUrl, period);
    const monthParsed = ApiResponseSchema(MonthRowSchema).parse(monthJson);

    if (monthParsed.rows.length !== monthParsed.total_rows) {
      throw new Error(
        `[${EXTRACTOR_TAG}] ${period} ${monthUrl}: truncated month rows (${monthParsed.rows.length}/${monthParsed.total_rows})`
      );
    }

    if (monthParsed.rows.length === 0) {
      if (monthParsed.totals.total > 0) {
        throw new Error(
          `[${EXTRACTOR_TAG}] ${period} ${monthUrl}: empty month rows with non-zero totals (${monthParsed.totals.total})`
        );
      }
      return null;
    }

    if (monthParsed.rows.length !== 1) {
      throw new Error(
        `[${EXTRACTOR_TAG}] ${period} ${monthUrl}: expected 1 month row, got ${monthParsed.rows.length}`
      );
    }

    const monthRow = monthParsed.rows[0];
    if (monthRow.month !== period) {
      throw new Error(
        `[${EXTRACTOR_TAG}] ${period} ${monthUrl}: month mismatch, got ${monthRow.month}`
      );
    }

    if (!monthRow.complete) {
      return null;
    }

    const fuelUrl = buildRegistrationsUrl(period, 'fuel');
    const brandUrl = buildRegistrationsUrl(period, 'make,fuel');
    const modelUrl = buildRegistrationsUrl(period, 'model,fuel');

    const [fuelJson, brandJson, modelJson] = await Promise.all([
      fetchJsonWithRetry(fuelUrl, period),
      fetchJsonWithRetry(brandUrl, period),
      fetchJsonWithRetry(modelUrl, period),
    ]);

    const fuelParsed = ApiResponseSchema(FuelRowSchema).parse(fuelJson);
    const brandParsed = ApiResponseSchema(BrandFuelRowSchema).parse(brandJson);
    const modelParsed = ApiResponseSchema(ModelFuelRowSchema).parse(modelJson);

    for (const [name, url, parsed] of [
      ['by_fuel', fuelUrl, fuelParsed],
      ['by_brand_fuel', brandUrl, brandParsed],
      ['by_model_fuel', modelUrl, modelParsed],
    ] as const) {
      if (parsed.rows.length !== parsed.total_rows) {
        throw new Error(
          `[${EXTRACTOR_TAG}] ${period} ${url}: truncated ${name} rows (${parsed.rows.length}/${parsed.total_rows})`
        );
      }
      if (parsed.data_date !== monthParsed.data_date) {
        throw new Error(
          `[${EXTRACTOR_TAG}] ${period} ${url}: data_date mismatch (${parsed.data_date} vs ${monthParsed.data_date})`
        );
      }
    }

    const expectedTotals: Totals = {
      new: monthRow.new,
      used_import: monthRow.used_import,
      total: monthRow.total,
    };

    for (const [name, url, parsed] of [
      ['month', monthUrl, monthParsed],
      ['by_fuel', fuelUrl, fuelParsed],
      ['by_brand_fuel', brandUrl, brandParsed],
      ['by_model_fuel', modelUrl, modelParsed],
    ] as const) {
      if (
        parsed.totals.new !== expectedTotals.new ||
        parsed.totals.used_import !== expectedTotals.used_import ||
        parsed.totals.total !== expectedTotals.total
      ) {
        throw new Error(
          `[${EXTRACTOR_TAG}] ${period} ${url}: ${name} response totals (${parsed.totals.new}/${parsed.totals.used_import}/${parsed.totals.total}) do not match month row (${expectedTotals.new}/${expectedTotals.used_import}/${expectedTotals.total})`
        );
      }
    }

    assertTotalsMatch('by_fuel', fuelParsed.rows, expectedTotals, period, fuelUrl);
    assertTotalsMatch(
      'by_brand_fuel',
      brandParsed.rows,
      expectedTotals,
      period,
      brandUrl
    );
    assertTotalsMatch(
      'by_model_fuel',
      modelParsed.rows,
      expectedTotals,
      period,
      modelUrl
    );

    const payload: RawPayload = {
      period,
      year,
      month,
      data_date: monthParsed.data_date,
      source_url: monthUrl,
      totals: expectedTotals,
      by_fuel: fuelParsed.rows,
      by_brand_fuel: brandParsed.rows,
      by_model_fuel: modelParsed.rows,
    };

    return Buffer.from(`${JSON.stringify(payload, null, 2)}\n`, 'utf-8');
  }

  async transform(
    dateId: MonthDateId,
    fileData: FileData
  ): Promise<FileOuput[]> {
    const { year, month } = dateId;
    const period = formatPeriod(year, month);
    const fileLabel = fileData.path || `${year}_${month}.json`;

    const payload = RawPayloadSchema.parse(
      JSON.parse(fileData.data.toString('utf-8'))
    );

    if (
      payload.year !== year ||
      payload.month !== month ||
      payload.period !== period
    ) {
      throw new Error(
        `[${EXTRACTOR_TAG}] ${period} (${fileLabel}): period mismatch in raw file (${payload.period})`
      );
    }

    if (payload.totals.total === 0) {
      throw new Error(
        `[${EXTRACTOR_TAG}] ${period} (${fileLabel}): unexpected zero total registrations`
      );
    }

    assertTotalsMatch(
      'by_fuel',
      payload.by_fuel,
      payload.totals,
      period,
      fileLabel
    );
    assertTotalsMatch(
      'by_brand_fuel',
      payload.by_brand_fuel,
      payload.totals,
      period,
      fileLabel
    );
    assertTotalsMatch(
      'by_model_fuel',
      payload.by_model_fuel,
      payload.totals,
      period,
      fileLabel
    );

    const nullFuelModels = payload.by_model_fuel.filter((r) => r.fuel === null).length;
    const nullModelRows = payload.by_model_fuel.filter((r) => r.model === null).length;
    if (nullFuelModels > 0 || nullModelRows > 0) {
      console.warn(
        `[${EXTRACTOR_TAG}] ${period} (${fileLabel}): DMR null values preserved (null_model_rows=${nullModelRows}, null_fuel_model_rows=${nullFuelModels})`
      );
    }

    const registrationsByBrand = payload.by_brand_fuel.map((row) =>
      ByBrandOutputSchema.parse({
        year,
        month,
        brand: row.make,
        brand_slug: row.make_slug,
        fuel: row.fuel,
        new_registrations: row.new,
        used_import_registrations: row.used_import,
        total_registrations: row.total,
      })
    );

    const registrationsByModel = payload.by_model_fuel.map((row) =>
      ByModelOutputSchema.parse({
        year,
        month,
        brand: row.make,
        brand_slug: row.make_slug,
        model: row.model,
        model_id: row.model_id,
        model_slug: row.model_slug,
        fuel: row.fuel,
        new_registrations: row.new,
        used_import_registrations: row.used_import,
        total_registrations: row.total,
      })
    );

    const registrationsByFuel = payload.by_fuel.map((row) =>
      ByFuelOutputSchema.parse({
        year,
        month,
        fuel: row.fuel,
        new_registrations: row.new,
        used_import_registrations: row.used_import,
        total_registrations: row.total,
      })
    );

    const bevRow = payload.by_fuel.find(
      (row) => row.fuel?.toLowerCase() === 'el'
    );
    const bevNew = bevRow?.new ?? 0;
    const bevUsed = bevRow?.used_import ?? 0;
    const bevTotal = bevRow?.total ?? 0;
    const bevNewSharePct =
      payload.totals.new > 0
        ? Math.round((bevNew / payload.totals.new) * 10_000) / 100
        : null;

    const monthlyTotals = [
      MonthlyTotalOutputSchema.parse({
        year,
        month,
        new_registrations: payload.totals.new,
        used_import_registrations: payload.totals.used_import,
        total_registrations: payload.totals.total,
        bev_new_registrations: bevNew,
        bev_used_import_registrations: bevUsed,
        bev_total_registrations: bevTotal,
        bev_new_share_pct: bevNewSharePct,
        data_date: payload.data_date,
      }),
    ];

    return [
      {
        name: 'registrations_by_brand',
        data: registrationsByBrand,
        fields: [
          'year',
          'month',
          'brand',
          'brand_slug',
          'fuel',
          'new_registrations',
          'used_import_registrations',
          'total_registrations',
        ],
      },
      {
        name: 'registrations_by_model',
        data: registrationsByModel,
        fields: [
          'year',
          'month',
          'brand',
          'brand_slug',
          'model',
          'model_id',
          'model_slug',
          'fuel',
          'new_registrations',
          'used_import_registrations',
          'total_registrations',
        ],
      },
      {
        name: 'registrations_by_fuel',
        data: registrationsByFuel,
        fields: [
          'year',
          'month',
          'fuel',
          'new_registrations',
          'used_import_registrations',
          'total_registrations',
        ],
      },
      {
        name: 'monthly_totals',
        data: monthlyTotals,
        fields: [
          'year',
          'month',
          'new_registrations',
          'used_import_registrations',
          'total_registrations',
          'bev_new_registrations',
          'bev_used_import_registrations',
          'bev_total_registrations',
          'bev_new_share_pct',
          'data_date',
        ],
      },
    ];
  }
}

export default new Extractor();
