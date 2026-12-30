import axios from 'axios';
import { z } from 'zod';
import { MonthDateId } from '../../../../lib';
import {
  translateBrand,
  translateSeries,
} from './translations';

const RANK_DATA_URL = 'https://www.dongchedi.com/motor/pc/car/rank_data';
const PAGE_SIZE = 100;
const MAX_PAGES = 30;
const MIN_EXPECTED_MODELS = 50;

const HEADERS = {
  'User-Agent':
    'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
  Referer: 'https://www.dongchedi.com/sales',
  Accept: 'application/json, text/plain, */*',
};

export type EnergyType = 'BEV' | 'PHEV' | 'EREV' | 'NEV_MULTI' | 'ICE';

const ENERGY_FILTERS: ReadonlyArray<{ type: Exclude<EnergyType, 'ICE'>; param: string }> = [
  { type: 'BEV', param: '1' },
  { type: 'PHEV', param: '2' },
  { type: 'EREV', param: '3' },
  { type: 'NEV_MULTI', param: '4' },
];

const RawRankItemSchema = z.object({
  series_id: z.number().int().positive(),
  series_name: z.string().min(1),
  brand_id: z.number().int().nonnegative(),
  brand_name: z.string().min(1),
  sub_brand_name: z.string().optional().default(''),
  count: z.number().int().nonnegative(),
  rank: z.number().int().positive().optional(),
  min_price: z.number().optional(),
  max_price: z.number().optional(),
});

export type RawRankItem = z.infer<typeof RawRankItemSchema>;

const RawPayloadSchema = z.object({
  rankDataType: z.number().int().positive(),
  month: z.number().int().positive(),
  latestPublishedMonth: z.number().int().positive(),
  items: z.array(RawRankItemSchema),
  energySeriesIds: z.object({
    BEV: z.array(z.number().int().positive()),
    PHEV: z.array(z.number().int().positive()),
    EREV: z.array(z.number().int().positive()),
    NEV_MULTI: z.array(z.number().int().positive()),
  }),
});

export type DongchediRawPayload = z.infer<typeof RawPayloadSchema>;

interface DongchediApiResponse {
  status: number;
  message?: string;
  data?: {
    list?: unknown[];
    paging?: {
      has_more?: boolean;
      offset?: number;
      count?: number;
      total?: number;
    };
    sells_rank_month?: Array<{ text?: string; month?: number }>;
  };
}

async function fetchRankPage(
  rankDataType: number,
  month: number,
  offset: number,
  count: number,
  newEnergyType = '',
  source = 'dongchedi',
  period = ''
): Promise<DongchediApiResponse> {
  let lastError: unknown;
  for (let attempt = 1; attempt <= 3; attempt++) {
    try {
      const response = await axios.get<DongchediApiResponse>(RANK_DATA_URL, {
        params: {
          aid: 1839,
          app_name: 'auto_web_pc',
          count,
          month,
          rank_data_type: rankDataType,
          new_energy_type: newEnergyType,
          offset,
        },
        headers: HEADERS,
        timeout: 20000,
      });

      if (response.data?.status !== 0 || !response.data?.data) {
        throw new Error(
          `[${source}] ${period} (${RANK_DATA_URL}): Unexpected API status=${response.data?.status} message=${response.data?.message ?? 'none'}`
        );
      }
      return response.data;
    } catch (err) {
      lastError = err;
      if (attempt < 3) {
        console.warn(
          `[${source}] ${period} (rdt=${rankDataType}, net=${newEnergyType || 'all'}, offset=${offset}): attempt ${attempt} failed, retrying...`
        );
        await new Promise((r) => setTimeout(r, 800 * attempt));
      }
    }
  }
  throw lastError;
}

function getTopSignature(list: unknown[]): string {
  return list
    .slice(0, 5)
    .map((item) => {
      const rec = item as { series_id?: unknown; count?: unknown };
      return `${rec.series_id}:${rec.count}`;
    })
    .join(',');
}

function extractLatestPublishedMonth(
  months: Array<{ text?: string; month?: number }> | undefined,
  source: string,
  period: string
): number {
  const valid = (months ?? [])
    .map((m) => m.month)
    .filter((m): m is number => typeof m === 'number' && m >= 202001 && m <= 210012);
  if (valid.length === 0) {
    throw new Error(
      `[${source}] ${period} (${RANK_DATA_URL}): Missing sells_rank_month metadata in API response`
    );
  }
  return Math.max(...valid);
}

async function fetchAllPages(
  rankDataType: number,
  month: number,
  newEnergyType: string,
  source: string,
  period: string
): Promise<RawRankItem[]> {
  const items: RawRankItem[] = [];
  const seen = new Set<number>();
  let offset = 0;

  let completed = false;
  for (let page = 0; page < MAX_PAGES; page++) {
    const res = await fetchRankPage(
      rankDataType,
      month,
      offset,
      PAGE_SIZE,
      newEnergyType,
      source,
      period
    );
    const list = res.data?.list ?? [];
    const hasMore = res.data?.paging?.has_more;
    if (typeof hasMore !== 'boolean') {
      throw new Error(
        `[${source}] ${period} (rdt=${rankDataType}, net=${newEnergyType || 'all'}, offset=${offset}): Missing boolean paging.has_more in API response`
      );
    }
    if (list.length === 0) {
      if (hasMore) {
        throw new Error(
          `[${source}] ${period} (rdt=${rankDataType}, net=${newEnergyType || 'all'}, offset=${offset}): Empty page returned while has_more=true`
        );
      }
      completed = true;
      break;
    }
    for (const raw of list) {
      const parsed = RawRankItemSchema.parse(raw);
      if (!seen.has(parsed.series_id)) {
        seen.add(parsed.series_id);
        items.push(parsed);
      }
    }
    if (!hasMore) {
      completed = true;
      break;
    }
    offset += list.length;
  }

  if (!completed) {
    throw new Error(
      `[${source}] ${period} (rdt=${rankDataType}, net=${newEnergyType || 'all'}): Pagination exceeded MAX_PAGES=${MAX_PAGES} with has_more=true`
    );
  }

  return items;
}

export async function downloadDongchediMonth(
  dateId: MonthDateId,
  rankDataType: number,
  source: string
): Promise<Buffer | null> {
  const period = dateId.toString();
  const monthNum = dateId.year * 100 + dateId.month;

  // Probe the requested month first to read latestPublishedMonth and top-5 signature
  const probe = await fetchRankPage(
    rankDataType,
    monthNum,
    0,
    10,
    '',
    source,
    period
  );
  const latestPublishedMonth = extractLatestPublishedMonth(
    probe.data?.sells_rank_month,
    source,
    period
  );

  // Month not published yet
  if (monthNum > latestPublishedMonth) {
    return null;
  }

  const probeList = probe.data?.list ?? [];
  if (probeList.length === 0) {
    return null;
  }

  // Dongchedi silently returns latestPublishedMonth when a historical month is outside its window
  if (monthNum < latestPublishedMonth) {
    const latestProbe = await fetchRankPage(
      rankDataType,
      latestPublishedMonth,
      0,
      10,
      '',
      source,
      period
    );
    const requestedSig = getTopSignature(probeList);
    const latestSig = getTopSignature(latestProbe.data?.list ?? []);
    if (requestedSig && requestedSig === latestSig) {
      return null;
    }
  }

  const items = await fetchAllPages(rankDataType, monthNum, '', source, period);
  if (items.length < MIN_EXPECTED_MODELS) {
    throw new Error(
      `[${source}] ${period} (${RANK_DATA_URL}): Expected at least ${MIN_EXPECTED_MODELS} models, got ${items.length}`
    );
  }

  const energySeriesIds: DongchediRawPayload['energySeriesIds'] = {
    BEV: [],
    PHEV: [],
    EREV: [],
    NEV_MULTI: [],
  };

  for (const filter of ENERGY_FILTERS) {
    const filtered = await fetchAllPages(
      rankDataType,
      monthNum,
      filter.param,
      source,
      period
    );
    energySeriesIds[filter.type] = filtered.map((item) => item.series_id);
  }

  const payload: DongchediRawPayload = {
    rankDataType,
    month: monthNum,
    latestPublishedMonth,
    items,
    energySeriesIds,
  };

  return Buffer.from(JSON.stringify(payload), 'utf-8');
}

function wanRmbToRmb(value: number | undefined): number | null {
  if (typeof value !== 'number' || !Number.isFinite(value) || value <= 0) {
    return null;
  }
  return Math.round(value * 10000);
}

export interface DongchediModelSalesRow {
  year: number;
  month: number;
  series_id: number;
  brand_id: number;
  brand_name: string;
  brand_name_en: string | null;
  sub_brand_name: string | null;
  series_name: string;
  series_name_en: string | null;
  energy_type: EnergyType;
  min_price_rmb: number | null;
  max_price_rmb: number | null;
  sales: number;
  rank: number | null;
}

export function transformDongchediMonth(
  dateId: MonthDateId,
  rawBuffer: Buffer,
  expectedRankDataType: number,
  source: string
): DongchediModelSalesRow[] {
  const period = dateId.toString();
  const parsed = RawPayloadSchema.parse(JSON.parse(rawBuffer.toString('utf-8')));

  if (parsed.rankDataType !== expectedRankDataType) {
    throw new Error(
      `[${source}] ${period}: Unexpected rankDataType=${parsed.rankDataType}, expected ${expectedRankDataType}`
    );
  }
  const expectedMonth = dateId.year * 100 + dateId.month;
  if (parsed.month !== expectedMonth) {
    throw new Error(
      `[${source}] ${period}: Payload month=${parsed.month} does not match requested ${expectedMonth}`
    );
  }
  if (parsed.items.length < MIN_EXPECTED_MODELS) {
    throw new Error(
      `[${source}] ${period}: Too few models in raw payload (${parsed.items.length})`
    );
  }

  const energyBySeriesId = new Map<number, EnergyType>();
  for (const type of ['BEV', 'PHEV', 'EREV', 'NEV_MULTI'] as const) {
    for (const seriesId of parsed.energySeriesIds[type]) {
      const existing = energyBySeriesId.get(seriesId);
      if (existing && existing !== type) {
        console.warn(
          `[${source}] ${period}: series_id=${seriesId} matched multiple energy types (${existing}, ${type})`
        );
      }
      energyBySeriesId.set(seriesId, type);
    }
  }

  const seenSeries = new Set<number>();
  const rows: DongchediModelSalesRow[] = [];

  for (const item of parsed.items) {
    if (seenSeries.has(item.series_id)) {
      console.warn(
        `[${source}] ${period}: Duplicate series_id=${item.series_id} (${item.series_name}) skipped`
      );
      continue;
    }
    seenSeries.add(item.series_id);

    const brandNameEn = translateBrand(item.brand_name, period, source);
    const seriesNameEn = translateSeries(
      item.series_name,
      item.brand_name,
      brandNameEn,
      period,
      source
    );

    rows.push({
      year: dateId.year,
      month: dateId.month,
      series_id: item.series_id,
      brand_id: item.brand_id,
      brand_name: item.brand_name,
      brand_name_en: brandNameEn,
      sub_brand_name: item.sub_brand_name || null,
      series_name: item.series_name,
      series_name_en: seriesNameEn,
      energy_type: energyBySeriesId.get(item.series_id) ?? 'ICE',
      min_price_rmb: wanRmbToRmb(item.min_price),
      max_price_rmb: wanRmbToRmb(item.max_price),
      sales: item.count,
      rank: item.rank ?? null,
    });
  }

  return rows;
}
