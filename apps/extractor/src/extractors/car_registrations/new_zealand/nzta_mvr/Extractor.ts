import axios, { AxiosError } from 'axios';
import z from 'zod';
import {
  FileData,
  FileOuput,
  MonthDateId,
  MonthExtractor,
} from '../../../../lib';

const EXTRACTOR_TAG = 'new_zealand/nzta_mvr';
const ARCGIS_ITEM_ID = '7b4df667d5014f1a93e6050b31d18407';
const ARCGIS_ITEM_URL = `https://www.arcgis.com/sharing/rest/content/items/${ARCGIS_ITEM_ID}?f=json`;
const FIRST_AVAILABLE_YEAR = 2000;
const PAGE_SIZE = 2000;
const MAX_RETRIES = 4;
const RETRY_BASE_DELAY_MS = 1500;
const USER_AGENT =
  'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';

interface ServiceMeta {
  tableUrl: string;
  snapshotUpdatedAt: string;
  lastEditYear: number;
  lastEditMonth: number;
}

interface ArcGisQueryResponse {
  count?: number;
  exceededTransferLimit?: boolean;
  features?: Array<{ attributes: Record<string, string | number | null> }>;
  error?: { code?: number; message?: string; details?: string[] };
}

const RawModelRowSchema = z.object({
  import_status: z.string().trim().min(1),
  vehicle_type: z.string().trim().min(1),
  body_type: z.string().trim().min(1).nullable(),
  brand: z.string().trim().min(1).nullable(),
  model: z.string().trim().min(1).nullable(),
  motive_power: z.string().trim().min(1).nullable(),
  registrations: z.number().int().positive(),
});

const RawRegionRowSchema = z.object({
  import_status: z.string().trim().min(1),
  vehicle_type: z.string().trim().min(1),
  region: z.string().trim().min(1).nullable(),
  motive_power: z.string().trim().min(1).nullable(),
  registrations: z.number().int().positive(),
});

const RawUsageRowSchema = z.object({
  import_status: z.string().trim().min(1),
  vehicle_type: z.string().trim().min(1),
  vehicle_usage: z.string().trim().min(1).nullable(),
  motive_power: z.string().trim().min(1).nullable(),
  registrations: z.number().int().positive(),
});

const RawOriginRowSchema = z.object({
  import_status: z.string().trim().min(1),
  vehicle_type: z.string().trim().min(1),
  original_country: z.string().trim().min(1).nullable(),
  previous_country: z.string().trim().min(1).nullable(),
  registrations: z.number().int().positive(),
});

const RawPayloadSchema = z.object({
  period: z.string().regex(/^\d{4}-\d{2}$/),
  year: z.number().int(),
  month: z.number().int().min(1).max(12),
  source_url: z.string().url(),
  arcgis_item_id: z.string().min(1),
  snapshot_updated_at: z.string().min(10),
  month_total: z.number().int().positive(),
  by_model: z.array(RawModelRowSchema).min(1),
  by_region: z.array(RawRegionRowSchema).min(1),
  by_usage: z.array(RawUsageRowSchema).min(1),
  by_origin: z.array(RawOriginRowSchema).min(1),
});

type RawPayload = z.infer<typeof RawPayloadSchema>;

const ModelOutputSchema = RawModelRowSchema.extend({
  year: z.number().int(),
  month: z.number().int().min(1).max(12),
}).strict();

const RegionOutputSchema = RawRegionRowSchema.extend({
  year: z.number().int(),
  month: z.number().int().min(1).max(12),
}).strict();

const UsageOutputSchema = RawUsageRowSchema.extend({
  year: z.number().int(),
  month: z.number().int().min(1).max(12),
}).strict();

const OriginOutputSchema = RawOriginRowSchema.extend({
  year: z.number().int(),
  month: z.number().int().min(1).max(12),
}).strict();

const MonthlyTotalOutputSchema = z
  .object({
    year: z.number().int(),
    month: z.number().int().min(1).max(12),
    total_registrations: z.number().int().positive(),
    new_total: z.number().int().nonnegative(),
    used_total: z.number().int().nonnegative(),
    passenger_new: z.number().int().nonnegative(),
    passenger_used: z.number().int().nonnegative(),
    passenger_new_bev: z.number().int().nonnegative(),
    passenger_new_phev: z.number().int().nonnegative(),
    passenger_new_bev_share_pct: z.number().nullable(),
    goods_new: z.number().int().nonnegative(),
    goods_used: z.number().int().nonnegative(),
    snapshot_updated_at: z.string().min(10),
  })
  .strict();

function formatPeriod(dateId: MonthDateId): string {
  return `${dateId.year}-${String(dateId.month).padStart(2, '0')}`;
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function normalizeNullable(val: unknown): string | null {
  if (val === null || val === undefined) return null;
  const trimmed = String(val).trim();
  return trimmed.length === 0 ? null : trimmed;
}

function normalizeRequired(
  val: unknown,
  field: string,
  period: string,
  url: string
): string {
  const normalized = normalizeNullable(val);
  if (!normalized) {
    throw new Error(
      `[${EXTRACTOR_TAG}] ${period} ${url}: valor vacío inesperado en campo requerido "${field}"`
    );
  }
  return normalized;
}

async function getJsonWithRetry<T>(
  url: string,
  params: Record<string, string | number> | undefined,
  period: string
): Promise<T> {
  let lastError: unknown;
  for (let attempt = 1; attempt <= MAX_RETRIES; attempt++) {
    try {
      const response = await axios.get<T>(url, {
        params,
        headers: { 'User-Agent': USER_AGENT, Accept: 'application/json' },
        timeout: 45_000,
      });
      return response.data;
    } catch (err) {
      lastError = err;
      const axiosErr = err as AxiosError;
      const status = axiosErr.response?.status;
      const retryable =
        !status || status >= 500 || status === 429 || status === 408;
      if (!retryable || attempt === MAX_RETRIES) {
        break;
      }
      await sleep(RETRY_BASE_DELAY_MS * attempt);
    }
  }
  const msg = lastError instanceof Error ? lastError.message : String(lastError);
  throw new Error(
    `[${EXTRACTOR_TAG}] ${period} ${url}: error HTTP tras ${MAX_RETRIES} intentos: ${msg}`
  );
}

class Extractor extends MonthExtractor {
  private cachedMeta: ServiceMeta | null = null;

  constructor() {
    super({
      scope: 'new_zealand',
      topic: 'car_registrations',
      folders: ['car_registrations', 'countries', 'new_zealand'],
      source: 'nzta_mvr',
      fileext: 'json',
      disabled: false,
    });
  }

  private async resolveServiceMeta(period: string): Promise<ServiceMeta> {
    if (this.cachedMeta) {
      return this.cachedMeta;
    }

    const item = await getJsonWithRetry<{
      url?: string;
      modified?: number;
      error?: { message?: string };
    }>(ARCGIS_ITEM_URL, undefined, period);

    if (item.error || !item.url) {
      throw new Error(
        `[${EXTRACTOR_TAG}] ${period} ${ARCGIS_ITEM_URL}: no se pudo resolver el FeatureServer del ítem ${ARCGIS_ITEM_ID}: ${JSON.stringify(item.error ?? item)}`
      );
    }

    const serviceBase = item.url.replace(/\/$/, '');
    const tableUrl = `${serviceBase}/0`;

    const layer = await getJsonWithRetry<{
      editingInfo?: { dataLastEditDate?: number; lastEditDate?: number };
      supportsStatistics?: boolean;
      error?: { message?: string };
    }>(`${tableUrl}?f=json`, undefined, period);

    if (layer.error || !layer.supportsStatistics) {
      throw new Error(
        `[${EXTRACTOR_TAG}] ${period} ${tableUrl}: metadata de capa inválida o sin supportsStatistics: ${JSON.stringify(layer.error ?? layer)}`
      );
    }

    const editMs =
      layer.editingInfo?.dataLastEditDate ??
      layer.editingInfo?.lastEditDate ??
      item.modified;
    if (!editMs || !Number.isFinite(editMs)) {
      throw new Error(
        `[${EXTRACTOR_TAG}] ${period} ${tableUrl}: no se encontró fecha de actualización (editingInfo.dataLastEditDate)`
      );
    }

    const editDate = new Date(editMs);
    this.cachedMeta = {
      tableUrl,
      snapshotUpdatedAt: editDate.toISOString(),
      lastEditYear: editDate.getUTCFullYear(),
      lastEditMonth: editDate.getUTCMonth() + 1,
    };

    return this.cachedMeta;
  }

  private async queryCount(
    tableUrl: string,
    where: string,
    period: string
  ): Promise<number> {
    const queryUrl = `${tableUrl}/query`;
    const data = await getJsonWithRetry<ArcGisQueryResponse>(
      queryUrl,
      { where, returnCountOnly: 'true', f: 'json' },
      period
    );
    if (data.error || typeof data.count !== 'number') {
      throw new Error(
        `[${EXTRACTOR_TAG}] ${period} ${queryUrl}: error en returnCountOnly: ${JSON.stringify(data.error ?? data)}`
      );
    }
    return data.count;
  }

  private async queryGrouped(
    tableUrl: string,
    where: string,
    groupByFields: string[],
    period: string
  ): Promise<Array<Record<string, string | number | null>>> {
    const queryUrl = `${tableUrl}/query`;
    const outStatistics = JSON.stringify([
      {
        statisticType: 'count',
        onStatisticField: 'OBJECTID',
        outStatisticFieldName: 'cnt',
      },
    ]);
    const groupBy = groupByFields.join(',');
    const rows: Array<Record<string, string | number | null>> = [];
    let offset = 0;

    for (let page = 0; page < 50; page++) {
      const data = await getJsonWithRetry<ArcGisQueryResponse>(
        queryUrl,
        {
          where,
          groupByFieldsForStatistics: groupBy,
          outStatistics,
          orderByFields: groupBy,
          resultOffset: offset,
          resultRecordCount: PAGE_SIZE,
          f: 'json',
        },
        period
      );

      if (data.error || !Array.isArray(data.features)) {
        throw new Error(
          `[${EXTRACTOR_TAG}] ${period} ${queryUrl}: error en query agrupada (${groupBy}, offset=${offset}): ${JSON.stringify(data.error ?? data)}`
        );
      }

      for (const feat of data.features) {
        rows.push(feat.attributes);
      }

      if (!data.exceededTransferLimit || data.features.length === 0) {
        return rows;
      }

      offset += data.features.length;
    }

    throw new Error(
      `[${EXTRACTOR_TAG}] ${period} ${queryUrl}: se excedió el límite de paginación (50 páginas) para ${groupBy}`
    );
  }

  async download(dateId: MonthDateId): Promise<Buffer | null> {
    const period = formatPeriod(dateId);
    const { year, month } = dateId;

    if (year < FIRST_AVAILABLE_YEAR) {
      return null;
    }

    const meta = await this.resolveServiceMeta(period);

    // El snapshot de NZTA se publica ~día 10 con datos cerrados hasta el mes anterior
    const requestedYm = year * 100 + month;
    const lastEditYm = meta.lastEditYear * 100 + meta.lastEditMonth;
    if (requestedYm >= lastEditYm) {
      return null;
    }

    const where = `FIRST_NZ_REGISTRATION_YEAR=${year} AND FIRST_NZ_REGISTRATION_MONTH=${month}`;
    const monthTotal = await this.queryCount(meta.tableUrl, where, period);

    if (monthTotal === 0) {
      // Si es el mes inmediatamente anterior al lastEditMonth y aún no se cargó, es no publicado
      const prevEditDate = new Date(
        Date.UTC(meta.lastEditYear, meta.lastEditMonth - 2, 1)
      );
      const prevEditYm =
        prevEditDate.getUTCFullYear() * 100 + (prevEditDate.getUTCMonth() + 1);
      if (requestedYm >= prevEditYm) {
        return null;
      }
      throw new Error(
        `[${EXTRACTOR_TAG}] ${period} ${meta.tableUrl}: count=0 para un período histórico ya publicado (snapshot=${meta.snapshotUpdatedAt})`
      );
    }

    const [rawModel, rawRegion, rawUsage, rawOrigin] = await Promise.all([
      this.queryGrouped(
        meta.tableUrl,
        where,
        [
          'IMPORT_STATUS',
          'VEHICLE_TYPE',
          'BODY_TYPE',
          'MAKE',
          'MODEL',
          'MOTIVE_POWER',
        ],
        period
      ),
      this.queryGrouped(
        meta.tableUrl,
        where,
        ['IMPORT_STATUS', 'VEHICLE_TYPE', 'TLA', 'MOTIVE_POWER'],
        period
      ),
      this.queryGrouped(
        meta.tableUrl,
        where,
        ['IMPORT_STATUS', 'VEHICLE_TYPE', 'VEHICLE_USAGE', 'MOTIVE_POWER'],
        period
      ),
      this.queryGrouped(
        meta.tableUrl,
        where,
        [
          'IMPORT_STATUS',
          'VEHICLE_TYPE',
          'ORIGINAL_COUNTRY',
          'PREVIOUS_COUNTRY',
        ],
        period
      ),
    ]);

    const parseCount = (val: unknown, label: string): number => {
      const n = Number(val);
      if (!Number.isInteger(n) || n <= 0) {
        throw new Error(
          `[${EXTRACTOR_TAG}] ${period} ${meta.tableUrl}: conteo inválido en ${label}: ${String(val)}`
        );
      }
      return n;
    };

    const by_model = rawModel.map((r) => ({
      import_status: normalizeRequired(
        r['IMPORT_STATUS'],
        'IMPORT_STATUS',
        period,
        meta.tableUrl
      ),
      vehicle_type: normalizeRequired(
        r['VEHICLE_TYPE'],
        'VEHICLE_TYPE',
        period,
        meta.tableUrl
      ),
      body_type: normalizeNullable(r['BODY_TYPE']),
      brand: normalizeNullable(r['MAKE']),
      model: normalizeNullable(r['MODEL']),
      motive_power: normalizeNullable(r['MOTIVE_POWER']),
      registrations: parseCount(r['cnt'], 'by_model'),
    }));

    const by_region = rawRegion.map((r) => ({
      import_status: normalizeRequired(
        r['IMPORT_STATUS'],
        'IMPORT_STATUS',
        period,
        meta.tableUrl
      ),
      vehicle_type: normalizeRequired(
        r['VEHICLE_TYPE'],
        'VEHICLE_TYPE',
        period,
        meta.tableUrl
      ),
      region: normalizeNullable(r['TLA']),
      motive_power: normalizeNullable(r['MOTIVE_POWER']),
      registrations: parseCount(r['cnt'], 'by_region'),
    }));

    const by_usage = rawUsage.map((r) => ({
      import_status: normalizeRequired(
        r['IMPORT_STATUS'],
        'IMPORT_STATUS',
        period,
        meta.tableUrl
      ),
      vehicle_type: normalizeRequired(
        r['VEHICLE_TYPE'],
        'VEHICLE_TYPE',
        period,
        meta.tableUrl
      ),
      vehicle_usage: normalizeNullable(r['VEHICLE_USAGE']),
      motive_power: normalizeNullable(r['MOTIVE_POWER']),
      registrations: parseCount(r['cnt'], 'by_usage'),
    }));

    const by_origin = rawOrigin.map((r) => ({
      import_status: normalizeRequired(
        r['IMPORT_STATUS'],
        'IMPORT_STATUS',
        period,
        meta.tableUrl
      ),
      vehicle_type: normalizeRequired(
        r['VEHICLE_TYPE'],
        'VEHICLE_TYPE',
        period,
        meta.tableUrl
      ),
      original_country: normalizeNullable(r['ORIGINAL_COUNTRY']),
      previous_country: normalizeNullable(r['PREVIOUS_COUNTRY']),
      registrations: parseCount(r['cnt'], 'by_origin'),
    }));

    const payload: RawPayload = {
      period,
      year,
      month,
      source_url: meta.tableUrl,
      arcgis_item_id: ARCGIS_ITEM_ID,
      snapshot_updated_at: meta.snapshotUpdatedAt,
      month_total: monthTotal,
      by_model,
      by_region,
      by_usage,
      by_origin,
    };

    const sum = (arr: Array<{ registrations?: number }>): number =>
      arr.reduce((acc, r) => acc + (r.registrations ?? 0), 0);

    for (const [label, arr] of [
      ['by_model', by_model],
      ['by_region', by_region],
      ['by_usage', by_usage],
      ['by_origin', by_origin],
    ] as const) {
      const s = sum(arr);
      if (s !== monthTotal) {
        throw new Error(
          `[${EXTRACTOR_TAG}] ${period} ${meta.tableUrl}: desajuste en ${label}: sum=${s} vs month_total=${monthTotal}`
        );
      }
    }

    return Buffer.from(JSON.stringify(payload, null, 2), 'utf-8');
  }

  async transform(
    dateId: MonthDateId,
    fileData: FileData
  ): Promise<FileOuput[]> {
    const period = formatPeriod(dateId);
    const { year, month } = dateId;

    let rawJson: unknown;
    try {
      rawJson = JSON.parse(fileData.data.toString('utf-8'));
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      throw new Error(
        `[${EXTRACTOR_TAG}] ${period} ${fileData.path}: archivo JSON inválido: ${msg}`
      );
    }

    const payload = RawPayloadSchema.parse(rawJson);
    if (payload.year !== year || payload.month !== month) {
      throw new Error(
        `[${EXTRACTOR_TAG}] ${period} ${fileData.path}: período del archivo (${payload.period}) no coincide con dateId (${period})`
      );
    }

    const aggregate = <T extends { registrations?: number }>(
      rows: T[],
      keyFn: (row: T) => string
    ): T[] => {
      const map = new Map<string, T>();
      for (const row of rows) {
        const key = keyFn(row);
        const existing = map.get(key);
        if (existing) {
          existing.registrations =
            (existing.registrations ?? 0) + (row.registrations ?? 0);
        } else {
          map.set(key, { ...row });
        }
      }
      return Array.from(map.values());
    };

    const byModel = aggregate(
      payload.by_model.map((r) =>
        ModelOutputSchema.parse({ year, month, ...r })
      ),
      (r) =>
        [
          r.import_status,
          r.vehicle_type,
          r.body_type ?? '',
          r.brand ?? '',
          r.model ?? '',
          r.motive_power ?? '',
        ].join('\u0000')
    );
    const byRegion = aggregate(
      payload.by_region.map((r) =>
        RegionOutputSchema.parse({ year, month, ...r })
      ),
      (r) =>
        [
          r.import_status,
          r.vehicle_type,
          r.region ?? '',
          r.motive_power ?? '',
        ].join('\u0000')
    );
    const byUsage = aggregate(
      payload.by_usage.map((r) =>
        UsageOutputSchema.parse({ year, month, ...r })
      ),
      (r) =>
        [
          r.import_status,
          r.vehicle_type,
          r.vehicle_usage ?? '',
          r.motive_power ?? '',
        ].join('\u0000')
    );
    const byOrigin = aggregate(
      payload.by_origin.map((r) =>
        OriginOutputSchema.parse({ year, month, ...r })
      ),
      (r) =>
        [
          r.import_status,
          r.vehicle_type,
          r.original_country ?? '',
          r.previous_country ?? '',
        ].join('\u0000')
    );

    const sum = (arr: Array<{ registrations?: number }>): number =>
      arr.reduce((acc, r) => acc + (r.registrations ?? 0), 0);

    for (const [label, arr] of [
      ['registrations_by_model', byModel],
      ['registrations_by_region', byRegion],
      ['registrations_by_usage', byUsage],
      ['registrations_by_origin', byOrigin],
    ] as const) {
      const s = sum(arr);
      if (s !== payload.month_total) {
        throw new Error(
          `[${EXTRACTOR_TAG}] ${period} ${fileData.path}: desajuste en ${label}: sum=${s} vs month_total=${payload.month_total}`
        );
      }
    }

    let newTotal = 0;
    let usedTotal = 0;
    let passengerNew = 0;
    let passengerUsed = 0;
    let passengerNewBev = 0;
    let passengerNewPhev = 0;
    let goodsNew = 0;
    let goodsUsed = 0;

    for (const row of byModel) {
      if (row.import_status === 'NEW') newTotal += row.registrations;
      else if (row.import_status === 'USED') usedTotal += row.registrations;

      if (row.vehicle_type === 'PASSENGER CAR/VAN') {
        if (row.import_status === 'NEW') {
          passengerNew += row.registrations;
          if (row.motive_power === 'ELECTRIC') {
            passengerNewBev += row.registrations;
          } else if (
            row.motive_power === 'PLUGIN PETROL HYBRID' ||
            row.motive_power === 'PLUGIN DIESEL HYBRID' ||
            row.motive_power === 'ELECTRIC [PETROL EXTENDED]'
          ) {
            passengerNewPhev += row.registrations;
          }
        } else if (row.import_status === 'USED') {
          passengerUsed += row.registrations;
        }
      } else if (row.vehicle_type === 'GOODS VAN/TRUCK/UTILITY') {
        if (row.import_status === 'NEW') goodsNew += row.registrations;
        else if (row.import_status === 'USED') goodsUsed += row.registrations;
      }
    }

    const bevSharePct =
      passengerNew > 0
        ? Number(((passengerNewBev / passengerNew) * 100).toFixed(2))
        : null;

    const monthlyTotal = MonthlyTotalOutputSchema.parse({
      year,
      month,
      total_registrations: payload.month_total,
      new_total: newTotal,
      used_total: usedTotal,
      passenger_new: passengerNew,
      passenger_used: passengerUsed,
      passenger_new_bev: passengerNewBev,
      passenger_new_phev: passengerNewPhev,
      passenger_new_bev_share_pct: bevSharePct,
      goods_new: goodsNew,
      goods_used: goodsUsed,
      snapshot_updated_at: payload.snapshot_updated_at,
    });

    return [
      { name: 'registrations_by_model', data: byModel },
      { name: 'registrations_by_region', data: byRegion },
      { name: 'registrations_by_usage', data: byUsage },
      { name: 'registrations_by_origin', data: byOrigin },
      { name: 'monthly_totals', data: [monthlyTotal] },
    ];
  }
}

export default new Extractor();
