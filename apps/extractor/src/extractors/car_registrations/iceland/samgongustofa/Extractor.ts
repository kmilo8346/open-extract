import axios, { AxiosError } from 'axios';
import z from 'zod';
import {
  FileData,
  FileOuput,
  MonthDateId,
  MonthExtractor,
} from '../../../../lib';

const EXTRACTOR_TAG = 'iceland/samgongustofa';

// Official Samgöngustofa (#nyskraningar) Power BI embed on bifreidatolur.samgongustofa.is
const POWERBI_RESOURCE_KEY = '0abe30d6-630e-4993-9548-82f9be334bd9';
const POWERBI_VIEW_URL =
  'https://app.powerbi.com/view?r=eyJrIjoiMGFiZTMwZDYtNjMwZS00OTkzLTk1NDgtODJmOWJlMzM0YmQ5IiwidCI6ImUxOGUxM2RjLWQ2MTUtNGUwNi1iNjBhLTkxYmNiMmY2YzRlMCIsImMiOjh9';
const POWERBI_API_BASE = 'https://wabi-europe-north-b-api.analysis.windows.net';

const WINDOW_ROW_LIMIT = 30_000;
const FIRST_AVAILABLE_YEAR = 2010;
const MAX_RETRIES = 4;
const RETRY_BASE_DELAY_MS = 1500;

const USER_AGENT =
  'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';

const MONTH_MAP: Record<number, string> = {
  1: '01-janúar',
  2: '02-febrúar',
  3: '03-mars',
  4: '04-apríl',
  5: '05-maí',
  6: '06-júní',
  7: '07-júlí',
  8: '08-ágúst',
  9: '09-september',
  10: '10-október',
  11: '11-nóvember',
  12: '12-desember',
};

const NEW_IMPORT_STATE = 'Nýtt';
const PASSENGER_CAR_CLASS = 'Fólksbifreið (M1)';
const BEV_FUEL = 'Rafmagn';

interface PowerBiModelMeta {
  modelId: number;
  datasetId: string;
  lastRefreshTime: string;
  lastRefreshYear: number;
  lastRefreshMonth: number;
}

interface DsrRow {
  S?: Array<{ N?: string; T?: number; DN?: string }>;
  C?: Array<string | number | null>;
  R?: number;
  Ø?: number;
}

interface DsrDataSet {
  PH?: Array<{ DM0?: DsrRow[] }>;
  IC?: boolean;
  RT?: unknown;
  ValueDicts?: Record<string, Array<string | number | null>>;
}

interface PowerBiQueryResponse {
  results?: Array<{
    result?: {
      data?: {
        dsr?: {
          DS?: DsrDataSet[];
          DataShapes?: Array<{ odata?: { error?: unknown } }>;
        };
      };
      error?: unknown;
    };
  }>;
}

const RawRegistrationRowSchema = z.object({
  import_state: z.string().trim().min(1),
  vehicle_class: z.string().trim().min(1),
  fuel: z.string().trim().min(1).nullable(),
  brand: z.string().trim().min(1).nullable(),
  model: z.string().trim().min(1).nullable(),
  registrations: z.number().int().positive(),
});

const RawPayloadSchema = z.object({
  period: z.string().regex(/^\d{4}-\d{2}$/),
  year: z.number().int(),
  month: z.number().int().min(1).max(12),
  source_url: z.string().url(),
  resource_key: z.string().uuid(),
  model_id: z.number().int().positive(),
  dataset_id: z.string().min(1),
  last_refresh_time: z.string().min(10),
  month_total: z.number().int().positive(),
  rows: z.array(RawRegistrationRowSchema).min(1),
});

type RawPayload = z.infer<typeof RawPayloadSchema>;

const RegistrationOutputSchema = z
  .object({
    year: z.number().int(),
    month: z.number().int().min(1).max(12),
    import_state: z.string().trim().min(1),
    vehicle_class: z.string().trim().min(1),
    fuel: z.string().trim().min(1).nullable(),
    brand: z.string().trim().min(1).nullable(),
    model: z.string().trim().min(1).nullable(),
    registrations: z.number().int().positive(),
  })
  .strict();

const MonthlyTotalOutputSchema = z
  .object({
    year: z.number().int(),
    month: z.number().int().min(1).max(12),
    total_registrations: z.number().int().nonnegative(),
    new_registrations: z.number().int().nonnegative(),
    used_registrations: z.number().int().nonnegative(),
    passenger_car_total_registrations: z.number().int().nonnegative(),
    passenger_car_new_registrations: z.number().int().nonnegative(),
    passenger_car_new_bev_registrations: z.number().int().nonnegative(),
    passenger_car_new_bev_share_pct: z.number().nullable(),
    last_refresh_time: z.string().min(10),
  })
  .strict();

function formatPeriod(dateId: MonthDateId): string {
  return `${dateId.year}-${String(dateId.month).padStart(2, '0')}`;
}

function normalizeNullableUpper(value: unknown): string | null {
  if (value === null || value === undefined) {
    return null;
  }
  const trimmed = String(value).trim();
  return trimmed.length > 0 ? trimmed.toUpperCase() : null;
}

function normalizeNullableText(value: unknown): string | null {
  if (value === null || value === undefined) {
    return null;
  }
  const trimmed = String(value).trim();
  return trimmed.length > 0 ? trimmed : null;
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function buildHierarchyExpr(level: 'Ár' | 'Mánuður') {
  return {
    HierarchyLevel: {
      Expression: {
        Hierarchy: {
          Expression: { SourceRef: { Source: 'q' } },
          Hierarchy: 'Nýskr. ísl.',
        },
      },
      Level: level,
    },
  };
}

function buildColumnExpr(property: string) {
  return {
    Column: {
      Expression: { SourceRef: { Source: 'q' } },
      Property: property,
    },
  };
}

function buildCountExpr() {
  return {
    Aggregation: {
      Expression: buildColumnExpr('Fastanr - Copy'),
      Function: 5,
    },
  };
}

function buildMonthWhere(dateId: MonthDateId) {
  const monthLabel = MONTH_MAP[dateId.month];
  if (!monthLabel) {
    throw new Error(
      `[${EXTRACTOR_TAG}] Invalid month in dateId: ${JSON.stringify(dateId)}`
    );
  }
  return [
    {
      Condition: {
        In: {
          Expressions: [buildHierarchyExpr('Ár')],
          Values: [[{ Literal: { Value: `${dateId.year}L` } }]],
        },
      },
    },
    {
      Condition: {
        In: {
          Expressions: [buildHierarchyExpr('Mánuður')],
          Values: [[{ Literal: { Value: `'${monthLabel}'` } }]],
        },
      },
    },
  ];
}

class Extractor extends MonthExtractor {
  private modelMetaCache: PowerBiModelMeta | null = null;

  constructor() {
    super({
      scope: 'iceland',
      topic: 'car_registrations',
      folders: ['car_registrations', 'countries', 'iceland'],
      source: 'samgongustofa',
      disabled: false,
      fileext: 'json',
      published_day: 2,
    });
  }

  async download(dateId: MonthDateId): Promise<Buffer | null> {
    const period = formatPeriod(dateId);

    if (dateId.year < FIRST_AVAILABLE_YEAR) {
      return null;
    }

    const meta = await this.getModelMeta(period);

    // Only extract months strictly before the month of LastRefreshTime so
    // an in-progress calendar month is never stored as final.
    const isClosedMonth =
      meta.lastRefreshYear > dateId.year ||
      (meta.lastRefreshYear === dateId.year &&
        meta.lastRefreshMonth > dateId.month);

    if (!isClosedMonth) {
      return null;
    }

    const monthTotal = await this.fetchMonthTotal(meta, dateId, period);
    if (monthTotal === null) {
      return null;
    }

    const rows = await this.fetchDetailedRows(meta, dateId, period);
    if (rows.length === 0) {
      throw new Error(
        `[${EXTRACTOR_TAG}] ${period}: detailed query returned 0 rows but month_total=${monthTotal} (${POWERBI_VIEW_URL})`
      );
    }

    const rowsSum = rows.reduce((acc, row) => acc + row.registrations, 0);
    if (rowsSum !== monthTotal) {
      throw new Error(
        `[${EXTRACTOR_TAG}] ${period}: detailed rows sum (${rowsSum}) does not match month_total (${monthTotal}) (${POWERBI_VIEW_URL})`
      );
    }

    const payload: RawPayload = RawPayloadSchema.parse({
      period,
      year: dateId.year,
      month: dateId.month,
      source_url: POWERBI_VIEW_URL,
      resource_key: POWERBI_RESOURCE_KEY,
      model_id: meta.modelId,
      dataset_id: meta.datasetId,
      last_refresh_time: meta.lastRefreshTime,
      month_total: monthTotal,
      rows,
    });

    return Buffer.from(JSON.stringify(payload, null, 2), 'utf-8');
  }

  async transform(
    dateId: MonthDateId,
    fileData: FileData
  ): Promise<FileOuput[]> {
    const period = formatPeriod(dateId);

    let parsedJson: unknown;
    try {
      parsedJson = JSON.parse(fileData.data.toString('utf-8'));
    } catch (err) {
      throw new Error(
        `[${EXTRACTOR_TAG}] ${period}: invalid JSON in raw file ${fileData.path}: ${(err as Error).message}`
      );
    }

    const raw = RawPayloadSchema.parse(parsedJson);

    if (raw.year !== dateId.year || raw.month !== dateId.month) {
      throw new Error(
        `[${EXTRACTOR_TAG}] ${period}: raw file period mismatch (file has ${raw.year}-${String(raw.month).padStart(2, '0')}, file=${fileData.path})`
      );
    }

    const seenKeys = new Set<string>();
    const registrations: Array<z.infer<typeof RegistrationOutputSchema>> = [];

    let totalRegistrations = 0;
    let newRegistrations = 0;
    let usedRegistrations = 0;
    let passengerCarTotal = 0;
    let passengerCarNew = 0;
    let passengerCarNewBev = 0;

    for (const row of raw.rows) {
      const normalized = RegistrationOutputSchema.parse({
        year: dateId.year,
        month: dateId.month,
        import_state: row.import_state,
        vehicle_class: row.vehicle_class,
        fuel: row.fuel,
        brand: normalizeNullableUpper(row.brand),
        model: normalizeNullableUpper(row.model),
        registrations: row.registrations,
      });

      const key = [
        normalized.import_state,
        normalized.vehicle_class,
        normalized.fuel ?? '__NULL__',
        normalized.brand ?? '__NULL__',
        normalized.model ?? '__NULL__',
      ].join('|');

      if (seenKeys.has(key)) {
        throw new Error(
          `[${EXTRACTOR_TAG}] ${period}: duplicate registration key "${key}" in ${fileData.path}`
        );
      }
      seenKeys.add(key);

      registrations.push(normalized);
      totalRegistrations += normalized.registrations;

      const isNew = normalized.import_state === NEW_IMPORT_STATE;
      if (isNew) {
        newRegistrations += normalized.registrations;
      } else {
        usedRegistrations += normalized.registrations;
      }

      if (normalized.vehicle_class === PASSENGER_CAR_CLASS) {
        passengerCarTotal += normalized.registrations;
        if (isNew) {
          passengerCarNew += normalized.registrations;
          if (normalized.fuel === BEV_FUEL) {
            passengerCarNewBev += normalized.registrations;
          }
        }
      }
    }

    if (totalRegistrations !== raw.month_total) {
      throw new Error(
        `[${EXTRACTOR_TAG}] ${period}: transformed total (${totalRegistrations}) does not match raw month_total (${raw.month_total}) in ${fileData.path}`
      );
    }

    const bevSharePct =
      passengerCarNew > 0
        ? Math.round((passengerCarNewBev / passengerCarNew) * 10000) / 100
        : null;

    const monthlyTotal = MonthlyTotalOutputSchema.parse({
      year: dateId.year,
      month: dateId.month,
      total_registrations: totalRegistrations,
      new_registrations: newRegistrations,
      used_registrations: usedRegistrations,
      passenger_car_total_registrations: passengerCarTotal,
      passenger_car_new_registrations: passengerCarNew,
      passenger_car_new_bev_registrations: passengerCarNewBev,
      passenger_car_new_bev_share_pct: bevSharePct,
      last_refresh_time: raw.last_refresh_time,
    });

    return [
      {
        name: 'registrations',
        data: registrations,
      },
      {
        name: 'monthly_totals',
        data: [monthlyTotal],
      },
    ];
  }

  private async getModelMeta(period: string): Promise<PowerBiModelMeta> {
    if (this.modelMetaCache) {
      return this.modelMetaCache;
    }

    const url = `${POWERBI_API_BASE}/public/reports/${POWERBI_RESOURCE_KEY}/modelsAndExploration?preferReadOnlySession=true`;
    const data = await this.requestWithRetry<{
      models?: Array<{
        id?: number;
        dbName?: string;
        LastRefreshTime?: string;
      }>;
    }>(period, url, async () => {
      const response = await axios.get(url, {
        headers: {
          'User-Agent': USER_AGENT,
          'X-PowerBI-ResourceKey': POWERBI_RESOURCE_KEY,
          Accept: 'application/json',
        },
        timeout: 30_000,
      });
      return response.data;
    });

    const model = data.models?.[0];
    if (!model || !model.id || !model.dbName || !model.LastRefreshTime) {
      throw new Error(
        `[${EXTRACTOR_TAG}] ${period}: unexpected modelsAndExploration payload from ${url}: ${JSON.stringify(data.models ?? null)}`
      );
    }

    const match = /^(\d{4})-(\d{2})-(\d{2})/.exec(model.LastRefreshTime);
    if (!match) {
      throw new Error(
        `[${EXTRACTOR_TAG}] ${period}: unparseable LastRefreshTime "${model.LastRefreshTime}" from ${url}`
      );
    }

    const meta: PowerBiModelMeta = {
      modelId: model.id,
      datasetId: model.dbName,
      lastRefreshTime: model.LastRefreshTime,
      lastRefreshYear: Number(match[1]),
      lastRefreshMonth: Number(match[2]),
    };

    this.modelMetaCache = meta;
    return meta;
  }

  private async fetchMonthTotal(
    meta: PowerBiModelMeta,
    dateId: MonthDateId,
    period: string
  ): Promise<number | null> {
    const selects = [
      { ...buildHierarchyExpr('Mánuður'), Name: 'Month' },
      { ...buildCountExpr(), Name: 'Total' },
    ];
    const ds = await this.queryPowerBi(
      meta,
      selects,
      buildMonthWhere(dateId),
      period,
      50
    );
    const rows = this.decodeDsr(ds, 2, period);
    if (rows.length === 0) {
      return null;
    }
    if (rows.length !== 1) {
      throw new Error(
        `[${EXTRACTOR_TAG}] ${period}: expected 1 row for month total, got ${rows.length} (${JSON.stringify(rows)})`
      );
    }
    const total = Number(rows[0][1]);
    if (!Number.isInteger(total) || total <= 0) {
      throw new Error(
        `[${EXTRACTOR_TAG}] ${period}: invalid month total value ${JSON.stringify(rows[0][1])}`
      );
    }
    return total;
  }

  private async fetchDetailedRows(
    meta: PowerBiModelMeta,
    dateId: MonthDateId,
    period: string
  ): Promise<Array<z.infer<typeof RawRegistrationRowSchema>>> {
    const selects = [
      { ...buildColumnExpr('Nýtt / Notað'), Name: 'ImportState' },
      { ...buildColumnExpr('Ökutækisflokkur'), Name: 'VehicleClass' },
      { ...buildColumnExpr('Orkugjafi'), Name: 'Fuel' },
      { ...buildColumnExpr('Tegund'), Name: 'Brand' },
      { ...buildColumnExpr('Undirtegund'), Name: 'Model' },
      { ...buildCountExpr(), Name: 'Count' },
    ];

    const ds = await this.queryPowerBi(
      meta,
      selects,
      buildMonthWhere(dateId),
      period,
      WINDOW_ROW_LIMIT
    );

    if (ds.IC !== true || ds.RT !== undefined) {
      throw new Error(
        `[${EXTRACTOR_TAG}] ${period}: Power BI response was truncated (IC=${String(ds.IC)}, hasRT=${String(ds.RT !== undefined)})`
      );
    }

    const decoded = this.decodeDsr(ds, 6, period);
    if (decoded.length >= WINDOW_ROW_LIMIT) {
      throw new Error(
        `[${EXTRACTOR_TAG}] ${period}: detailed query reached WINDOW_ROW_LIMIT (${WINDOW_ROW_LIMIT})`
      );
    }

    return decoded.map((cols, idx) => {
      const count = Number(cols[5]);
      if (!Number.isInteger(count) || count <= 0) {
        throw new Error(
          `[${EXTRACTOR_TAG}] ${period}: invalid registration count at row ${idx}: ${JSON.stringify(cols)}`
        );
      }

      const importState = normalizeNullableText(cols[0]);
      const vehicleClass = normalizeNullableText(cols[1]);
      if (!importState || !vehicleClass) {
        throw new Error(
          `[${EXTRACTOR_TAG}] ${period}: missing import_state or vehicle_class at row ${idx}: ${JSON.stringify(cols)}`
        );
      }

      return RawRegistrationRowSchema.parse({
        import_state: importState,
        vehicle_class: vehicleClass,
        fuel: normalizeNullableText(cols[2]),
        brand: normalizeNullableUpper(cols[3]),
        model: normalizeNullableUpper(cols[4]),
        registrations: count,
      });
    });
  }

  private async queryPowerBi(
    meta: PowerBiModelMeta,
    selects: Array<Record<string, unknown>>,
    where: Array<Record<string, unknown>>,
    period: string,
    windowCount: number
  ): Promise<DsrDataSet> {
    const url = `${POWERBI_API_BASE}/public/reports/querydata?synchronous=true`;
    const payload = {
      version: '1.0.0',
      queries: [
        {
          Query: {
            Commands: [
              {
                SemanticQueryDataShapeCommand: {
                  Query: {
                    Version: 2,
                    From: [{ Name: 'q', Entity: 'Query1', Type: 0 }],
                    Select: selects,
                    Where: where,
                  },
                  Binding: {
                    Primary: {
                      Groupings: [
                        {
                          Projections: selects.map((_, i) => i),
                        },
                      ],
                    },
                    DataReduction: {
                      DataVolume: 4,
                      Primary: { Window: { Count: windowCount } },
                    },
                    Version: 1,
                  },
                  ExecutionMetricsKind: 1,
                },
              },
            ],
          },
          QueryId: '',
          ApplicationContext: { DatasetId: meta.datasetId },
        },
      ],
      cancelQueries: [],
      modelId: meta.modelId,
    };

    const data = await this.requestWithRetry<PowerBiQueryResponse>(
      period,
      url,
      async () => {
        const response = await axios.post(url, payload, {
          headers: {
            'Content-Type': 'application/json;charset=UTF-8',
            'X-PowerBI-ResourceKey': POWERBI_RESOURCE_KEY,
            'User-Agent': USER_AGENT,
          },
          timeout: 30_000,
        });
        return response.data;
      }
    );

    const firstResult = data.results?.[0]?.result;
    if (firstResult?.error) {
      throw new Error(
        `[${EXTRACTOR_TAG}] ${period}: Power BI querydata error from ${url}: ${JSON.stringify(firstResult.error)}`
      );
    }

    const ds = firstResult?.data?.dsr?.DS?.[0];
    if (!ds) {
      throw new Error(
        `[${EXTRACTOR_TAG}] ${period}: missing DSR dataset in Power BI response from ${url}`
      );
    }

    return ds;
  }

  private decodeDsr(
    ds: DsrDataSet,
    numCols: number,
    period: string
  ): Array<Array<string | number | null>> {
    if (!Array.isArray(ds.PH) || ds.PH.length === 0 || !Array.isArray(ds.PH[0]?.DM0)) {
      throw new Error(
        `[${EXTRACTOR_TAG}] ${period}: unexpected DSR structure (missing PH[0].DM0 array)`
      );
    }

    const dm0 = ds.PH[0].DM0;
    if (dm0.length === 0) {
      return [];
    }

    const valueDicts = ds.ValueDicts ?? {};
    const schema = dm0[0].S ?? [];
    const dictMap: Array<string | undefined> = Array.from(
      { length: numCols },
      (_, i) => schema[i]?.DN
    );

    const rows: Array<Array<string | number | null>> = [];
    let prev: Array<string | number | null> = Array(numCols).fill(null);

    for (let rowIdx = 0; rowIdx < dm0.length; rowIdx++) {
      const entry = dm0[rowIdx];
      const compressed = entry.C ?? [];
      const repeatMask = entry.R ?? 0;
      const nullMask = entry.Ø ?? 0;

      const rawVals: Array<string | number | null> = [];
      let ci = 0;

      for (let i = 0; i < numCols; i++) {
        if ((nullMask & (1 << i)) !== 0) {
          rawVals.push(null);
        } else if ((repeatMask & (1 << i)) !== 0) {
          rawVals.push(prev[i]);
        } else {
          if (ci >= compressed.length) {
            throw new Error(
              `[${EXTRACTOR_TAG}] ${period}: DSR decompression out of bounds at row ${rowIdx}, col ${i}`
            );
          }
          rawVals.push(compressed[ci]);
          ci += 1;
        }
      }

      prev = rawVals;

      const decodedRow = rawVals.map((val, i) => {
        const dictName = dictMap[i];
        if (dictName && typeof val === 'number' && valueDicts[dictName]) {
          return valueDicts[dictName][val] ?? null;
        }
        return val;
      });

      rows.push(decodedRow);
    }

    return rows;
  }

  private async requestWithRetry<T>(
    period: string,
    url: string,
    fn: () => Promise<T>
  ): Promise<T> {
    let lastError: unknown;

    for (let attempt = 1; attempt <= MAX_RETRIES; attempt++) {
      try {
        return await fn();
      } catch (err) {
        lastError = err;
        const axiosErr = err as AxiosError;
        const status = axiosErr.response?.status;
        const retryable =
          status === 429 ||
          (status !== undefined && status >= 500) ||
          status === undefined;

        if (!retryable || attempt === MAX_RETRIES) {
          break;
        }

        const delayMs = RETRY_BASE_DELAY_MS * attempt;
        console.warn(
          `[${EXTRACTOR_TAG}] ${period}: transient error (${status ?? axiosErr.code ?? 'network'}) calling ${url}, retrying ${attempt}/${MAX_RETRIES} in ${delayMs}ms`
        );
        await sleep(delayMs);
      }
    }

    throw new Error(
      `[${EXTRACTOR_TAG}] ${period}: request failed for ${url}: ${(lastError as Error)?.message ?? String(lastError)}`
    );
  }
}

export default new Extractor();
