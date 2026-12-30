import axios from 'axios';
import * as cheerio from 'cheerio';
import z from 'zod';
import {
  FileData,
  FileOuput,
  MonthDateId,
  MonthExtractor,
} from '../../../../lib';

const HOME_URL = 'https://thedriven.io/';
const ALLOWED_HOSTS = new Set(['thedriven.io', 'www.thedriven.io']);
const MIN_YEAR = 2024;
const MODELS_START_YEAR = 2025;
const GROUPS_START_YEAR = 2026;

const HISTORICAL_YEAR_URLS: Record<number, string> = {
  2024: 'https://thedriven.io/2025/01/03/australian-electric-vehicle-sales-by-month-and-by-model-in-2024/',
  2025: 'https://thedriven.io/2026/01/06/australian-electric-vehicle-sales-by-month-and-by-model-in-2025-2-2/',
};

const MONTH_ABBR: Record<number, string> = {
  1: 'Jan',
  2: 'Feb',
  3: 'Mar',
  4: 'Apr',
  5: 'May',
  6: 'Jun',
  7: 'Jul',
  8: 'Aug',
  9: 'Sep',
  10: 'Oct',
  11: 'Nov',
  12: 'Dec',
};

const KNOWN_MULTIWORD_BRANDS = [
  'Omoda Jaecoo',
  'Mercedes-Benz',
  'Rolls-Royce',
  'Land Rover',
  'Alfa Romeo',
  'Aston Martin',
  'Isuzu Ute',
  'Great Wall',
];

const USER_AGENT =
  'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';

const MAX_RETRIES = 3;
const RETRY_BASE_DELAY_MS = 1000;
const MAX_MODEL_SUM_WARNING_RATIO = 0.05;

interface RawEntry {
  name: string;
  raw_value: string;
}

interface RawMonthlyTotals {
  fcai_evc_bev_total: string | null;
  models_reported_total: string | null;
  brands_reported_total: string | null;
  groups_reported_total: string | null;
  gap_vs_official: string | null;
}

interface TheDrivenMonthPayload {
  period: string;
  year: number;
  month: number;
  source_url: string;
  brands: RawEntry[];
  models: RawEntry[];
  groups: RawEntry[];
  totals: RawMonthlyTotals;
}

interface ParsedTable {
  headers: string[];
  rows: string[][];
}

const ByBrandSchema = z
  .object({
    year: z.number().int(),
    month: z.number().int().min(1).max(12),
    brand: z.string().trim().min(1),
    registrations: z.number().int().nonnegative(),
  })
  .strict();

const ByModelSchema = z
  .object({
    year: z.number().int(),
    month: z.number().int().min(1).max(12),
    brand: z.string().trim().min(1),
    model: z.string().trim().min(1),
    model_raw: z.string().trim().min(1),
    registrations: z.number().int().nonnegative().nullable(),
    is_estimated: z.boolean(),
  })
  .strict();

const ByGroupSchema = z
  .object({
    year: z.number().int(),
    month: z.number().int().min(1).max(12),
    oem_group: z.string().trim().min(1),
    registrations: z.number().int().nonnegative(),
  })
  .strict();

const MonthlyTotalSchema = z
  .object({
    year: z.number().int(),
    month: z.number().int().min(1).max(12),
    fcai_evc_bev_total: z.number().int().nonnegative().nullable(),
    models_reported_total: z.number().int().nonnegative().nullable(),
    models_sum_calculated: z.number().int().nonnegative().nullable(),
    brands_reported_total: z.number().int().nonnegative().nullable(),
    groups_reported_total: z.number().int().nonnegative().nullable(),
    gap_vs_official: z.number().int().nullable(),
    source_url: z.string().trim().min(1),
  })
  .strict();

function parseAllowedTheDrivenUrl(rawUrl: string): string | null {
  try {
    const parsed = new URL(rawUrl, HOME_URL);
    if (
      parsed.protocol !== 'https:' ||
      !ALLOWED_HOSTS.has(parsed.hostname.toLowerCase())
    ) {
      return null;
    }
    return parsed.toString();
  } catch {
    return null;
  }
}

function assertAllowedTheDrivenUrl(rawUrl: string): string {
  const safeUrl = parseAllowedTheDrivenUrl(rawUrl);
  if (!safeUrl) {
    throw new Error(`Disallowed URL outside thedriven.io: "${rawUrl}"`);
  }
  return safeUrl;
}

async function fetchHtmlWithRetry(
  url: string
): Promise<{ html: string; finalUrl: string }> {
  const safeUrl = assertAllowedTheDrivenUrl(url);
  let lastError: unknown;
  for (let attempt = 1; attempt <= MAX_RETRIES; attempt++) {
    try {
      const response = await axios.get<string>(safeUrl, {
        responseType: 'text',
        timeout: 30_000,
        maxRedirects: 5,
        beforeRedirect: (options: { href?: string; protocol?: string; hostname?: string }) => {
          const target =
            options.href ||
            `${options.protocol || ''}//${options.hostname || ''}`;
          assertAllowedTheDrivenUrl(target);
        },
        headers: {
          'User-Agent': USER_AGENT,
          Accept:
            'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
          'Accept-Language': 'en-AU,en;q=0.9',
        },
      });
      if (
        typeof response.data !== 'string' ||
        response.data.trim().length === 0
      ) {
        throw new Error(`Empty HTML response from ${safeUrl}`);
      }
      const finalUrl: string = assertAllowedTheDrivenUrl(
        (response.request as { res?: { responseUrl?: string } })?.res
          ?.responseUrl || safeUrl
      );
      return { html: response.data, finalUrl };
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

function parseTable(
  $: cheerio.CheerioAPI,
  table: ReturnType<cheerio.CheerioAPI>
): ParsedTable {
  const trs = table.find('tr').toArray();
  if (trs.length === 0) {
    return { headers: [], rows: [] };
  }
  const headers = $(trs[0])
    .find('th,td')
    .map((_, cell) => $(cell).text().trim())
    .get();
  const rows = trs.slice(1).map((tr) =>
    $(tr)
      .find('th,td')
      .map((_, cell) => $(cell).text().trim())
      .get()
  );
  return { headers, rows };
}

function findFirstTableByHeader(
  $: cheerio.CheerioAPI,
  firstHeader: string
): ParsedTable | null {
  const target = firstHeader.toLowerCase();
  const tables = $('table').toArray();
  for (const tableEl of tables) {
    const parsed = parseTable($, $(tableEl));
    if (
      parsed.headers.length > 0 &&
      parsed.headers[0].toLowerCase() === target
    ) {
      return parsed;
    }
  }
  return null;
}

function findMonthColumnIndex(headers: string[], month: number): number {
  const abbr = MONTH_ABBR[month].toLowerCase();
  return headers.findIndex((h) => h.trim().toLowerCase() === abbr);
}

function isMissingCell(raw: string): boolean {
  const trimmed = raw.trim();
  return (
    trimmed === '' || trimmed === '-' || trimmed === '–' || trimmed === '—'
  );
}

function parseStrictInt(
  raw: string,
  context: string,
  allowNegative = false
): number {
  const cleaned = raw.trim().replace(/,/g, '');
  const pattern = allowNegative ? /^-?\d+$/ : /^\d+$/;
  if (!pattern.test(cleaned)) {
    throw new Error(`${context}: unexpected integer value "${raw}"`);
  }
  const parsed = Number.parseInt(cleaned, 10);
  if (!Number.isSafeInteger(parsed)) {
    throw new Error(`${context}: unsafe integer value "${raw}"`);
  }
  return parsed;
}

function parseOptionalInt(
  raw: string | null,
  context: string,
  allowNegative = false
): number | null {
  if (raw === null || isMissingCell(raw)) {
    return null;
  }
  return parseStrictInt(raw, context, allowNegative);
}

function splitBrandAndModel(
  modelRaw: string,
  knownBrands: string[]
): { brand: string; model: string; isEstimated: boolean } {
  const isEstimated = /\*\s*$/.test(modelRaw);
  const cleaned = modelRaw.replace(/\*\s*$/, '').trim();

  const brandCandidates = Array.from(
    new Set([...knownBrands, ...KNOWN_MULTIWORD_BRANDS])
  ).sort((a, b) => b.length - a.length);

  for (const candidate of brandCandidates) {
    const lowerCleaned = cleaned.toLowerCase();
    const lowerCandidate = candidate.toLowerCase();
    if (lowerCleaned.startsWith(`${lowerCandidate} `)) {
      const rest = cleaned.slice(candidate.length).trim();
      if (rest.length > 0) {
        return { brand: candidate, model: rest, isEstimated };
      }
    }
  }

  const firstSpace = cleaned.indexOf(' ');
  if (firstSpace === -1) {
    return { brand: cleaned, model: cleaned, isEstimated };
  }
  return {
    brand: cleaned.slice(0, firstSpace).trim(),
    model: cleaned.slice(firstSpace + 1).trim(),
    isEstimated,
  };
}

// Data: FCAI VFACTS + Electric Vehicle Council (EVC), compiled by The Driven (https://thedriven.io/).
class Extractor extends MonthExtractor {
  private readonly pageCache = new Map<
    number,
    { html: string; finalUrl: string } | null
  >();

  constructor() {
    super({
      scope: 'australia',
      topic: 'car_registrations',
      folders: ['car_registrations', 'countries', 'australia'],
      source: 'thedriven',
      fileext: 'json',
    });
  }

  private async fetchYearPage(
    year: number,
    periodLabel: string
  ): Promise<{ html: string; finalUrl: string } | null> {
    if (this.pageCache.has(year)) {
      return this.pageCache.get(year) ?? null;
    }

    if (HISTORICAL_YEAR_URLS[year]) {
      const page = await fetchHtmlWithRetry(HISTORICAL_YEAR_URLS[year]);
      this.pageCache.set(year, page);
      return page;
    }

    const { html: homeHtml } = await fetchHtmlWithRetry(HOME_URL);
    const $home = cheerio.load(homeHtml);

    let currentSalesUrl: string | null = null;
    $home('a').each((_, el) => {
      if (currentSalesUrl) return;
      const text = $home(el).text().trim();
      const href = $home(el).attr('href') || '';
      const allowedUrl = parseAllowedTheDrivenUrl(href);
      if (
        allowedUrl &&
        /ev sales data/i.test(text) &&
        /australian-electric-vehicle-sales-by-month/i.test(allowedUrl)
      ) {
        currentSalesUrl = allowedUrl;
      }
    });

    if (!currentSalesUrl) {
      throw new Error(
        `[australia/thedriven ${periodLabel}] Could not find "EV Sales Data" article link on ${HOME_URL}`
      );
    }

    const currentPage = await fetchHtmlWithRetry(currentSalesUrl);
    const $current = cheerio.load(currentPage.html);
    const title = ($current('h1').first().text() || $current('title').text())
      .trim();

    if (title.includes(String(year))) {
      this.pageCache.set(year, currentPage);
      return currentPage;
    }

    let linkedYearUrl: string | null = null;
    $current('article a, .entry-content a').each((_, el) => {
      if (linkedYearUrl) return;
      const text = $current(el).text().trim();
      const href = $current(el).attr('href') || '';
      const allowedUrl = parseAllowedTheDrivenUrl(href);
      if (
        allowedUrl &&
        text === String(year) &&
        /australian-electric-vehicle-sales-by-month/i.test(allowedUrl)
      ) {
        linkedYearUrl = allowedUrl;
      }
    });

    if (linkedYearUrl) {
      const linkedPage = await fetchHtmlWithRetry(linkedYearUrl);
      this.pageCache.set(year, linkedPage);
      return linkedPage;
    }

    // Requested year is not published yet (e.g. early January of a new year)
    this.pageCache.set(year, null);
    return null;
  }

  async download(dateId: MonthDateId): Promise<Buffer | null> {
    const { year, month } = dateId;
    const period = `${year}-${String(month).padStart(2, '0')}`;

    if (year < MIN_YEAR) {
      return null;
    }

    const page = await this.fetchYearPage(year, period);
    if (!page) {
      return null;
    }

    const $ = cheerio.load(page.html);
    const brandTable = findFirstTableByHeader($, 'Brand Name');
    if (!brandTable) {
      throw new Error(
        `[australia/thedriven ${period}] Brand Name table not found at ${page.finalUrl}`
      );
    }

    const brandMonthIdx = findMonthColumnIndex(brandTable.headers, month);
    if (brandMonthIdx === -1) {
      return null;
    }

    const brands: RawEntry[] = [];
    let brandsReportedTotal: string | null = null;
    for (const row of brandTable.rows) {
      const name = (row[0] || '').trim();
      const rawValue = (row[brandMonthIdx] ?? '').trim();
      if (!name) continue;
      if (/^total from above$/i.test(name)) {
        if (brandsReportedTotal === null) {
          brandsReportedTotal = rawValue;
        }
        continue;
      }
      if (/^(total|gap)\b/i.test(name)) {
        continue;
      }
      brands.push({ name, raw_value: rawValue });
    }

    if (brands.length === 0) {
      throw new Error(
        `[australia/thedriven ${period}] Brand Name table has 0 data rows at ${page.finalUrl}`
      );
    }

    const hasAnyBrandValue = brands.some((b) => !isMissingCell(b.raw_value));
    if (!hasAnyBrandValue) {
      return null;
    }

    const models: RawEntry[] = [];
    let modelsReportedTotal: string | null = null;
    let fcaiEvcBevTotal: string | null = null;
    let gapVsOfficial: string | null = null;

    if (year >= MODELS_START_YEAR) {
      const modelTable = findFirstTableByHeader($, 'Model Name');
      if (!modelTable) {
        throw new Error(
          `[australia/thedriven ${period}] Model Name table not found at ${page.finalUrl}`
        );
      }
      const modelMonthIdx = findMonthColumnIndex(modelTable.headers, month);
      if (modelMonthIdx === -1) {
        return null;
      }
      for (const row of modelTable.rows) {
        const name = (row[0] || '').trim();
        const rawValue = (row[modelMonthIdx] ?? '').trim();
        if (!name) continue;
        if (/^total from above$/i.test(name)) {
          modelsReportedTotal = rawValue;
          continue;
        }
        if (/^total fcai \+ evc bev sales$/i.test(name)) {
          fcaiEvcBevTotal = rawValue;
          continue;
        }
        if (/^gap between totals$/i.test(name)) {
          gapVsOfficial = rawValue;
          continue;
        }
        models.push({ name, raw_value: rawValue });
      }
      if (models.length === 0) {
        throw new Error(
          `[australia/thedriven ${period}] Model Name table has 0 data rows at ${page.finalUrl}`
        );
      }
    }

    const groups: RawEntry[] = [];
    let groupsReportedTotal: string | null = null;

    if (year >= GROUPS_START_YEAR) {
      const groupTable = findFirstTableByHeader($, 'Group Name');
      if (!groupTable) {
        throw new Error(
          `[australia/thedriven ${period}] Group Name table not found at ${page.finalUrl}`
        );
      }
      const groupMonthIdx = findMonthColumnIndex(groupTable.headers, month);
      if (groupMonthIdx === -1) {
        return null;
      }
      for (const row of groupTable.rows) {
        const name = (row[0] || '').trim();
        const rawValue = (row[groupMonthIdx] ?? '').trim();
        if (!name) continue;
        if (/^total from above$/i.test(name)) {
          groupsReportedTotal = rawValue;
          continue;
        }
        if (/^(total|gap)\b/i.test(name)) {
          continue;
        }
        groups.push({ name, raw_value: rawValue });
      }
      if (groups.length === 0) {
        throw new Error(
          `[australia/thedriven ${period}] Group Name table has 0 data rows at ${page.finalUrl}`
        );
      }
    }

    const payload: TheDrivenMonthPayload = {
      period,
      year,
      month,
      source_url: page.finalUrl,
      brands,
      models,
      groups,
      totals: {
        fcai_evc_bev_total: fcaiEvcBevTotal,
        models_reported_total: modelsReportedTotal,
        brands_reported_total: brandsReportedTotal,
        groups_reported_total: groupsReportedTotal,
        gap_vs_official: gapVsOfficial,
      },
    };

    return Buffer.from(`${JSON.stringify(payload, null, 2)}\n`, 'utf-8');
  }

  async transform(
    dateId: MonthDateId,
    fileData: FileData
  ): Promise<FileOuput[]> {
    const { year, month } = dateId;
    const period = `${year}-${String(month).padStart(2, '0')}`;
    const payload = JSON.parse(
      fileData.data.toString('utf-8')
    ) as TheDrivenMonthPayload;

    if (payload.year !== year || payload.month !== month) {
      throw new Error(
        `[australia/thedriven ${period}] Period mismatch in raw file: got ${payload.year}-${payload.month} (${payload.source_url})`
      );
    }

    const ctx = `[australia/thedriven ${period} ${payload.source_url}]`;

    if (!Array.isArray(payload.brands) || payload.brands.length === 0) {
      throw new Error(`${ctx} Missing brands data`);
    }

    const registrationsByBrand = payload.brands.map((entry) =>
      ByBrandSchema.parse({
        year,
        month,
        brand: entry.name.replace(/\*\s*$/, '').trim(),
        registrations: parseStrictInt(
          entry.raw_value,
          `${ctx} brand "${entry.name}"`
        ),
      })
    );

    const brandsSum = registrationsByBrand.reduce(
      (acc, row) => acc + row.registrations,
      0
    );
    const brandsReportedTotal = parseOptionalInt(
      payload.totals.brands_reported_total,
      `${ctx} brands_reported_total`
    );
    if (brandsReportedTotal !== null && brandsSum !== brandsReportedTotal) {
      throw new Error(
        `${ctx} Brand sum mismatch: calculated ${brandsSum} vs reported ${brandsReportedTotal}`
      );
    }

    const knownBrands = registrationsByBrand.map((b) => b.brand);

    if (
      year >= MODELS_START_YEAR &&
      (!Array.isArray(payload.models) || payload.models.length === 0)
    ) {
      throw new Error(`${ctx} Missing models data for year >= ${MODELS_START_YEAR}`);
    }

    const registrationsByModel = (payload.models || []).map((entry) => {
      const { brand, model, isEstimated } = splitBrandAndModel(
        entry.name,
        knownBrands
      );
      const registrations = isMissingCell(entry.raw_value)
        ? null
        : parseStrictInt(entry.raw_value, `${ctx} model "${entry.name}"`);
      return ByModelSchema.parse({
        year,
        month,
        brand,
        model,
        model_raw: entry.name,
        registrations,
        is_estimated: isEstimated,
      });
    });

    const modelsSumCalculated =
      registrationsByModel.length > 0
        ? registrationsByModel.reduce(
            (acc, row) => acc + (row.registrations ?? 0),
            0
          )
        : null;
    const modelsReportedTotal = parseOptionalInt(
      payload.totals.models_reported_total,
      `${ctx} models_reported_total`
    );

    if (
      modelsSumCalculated !== null &&
      modelsReportedTotal !== null &&
      modelsSumCalculated !== modelsReportedTotal
    ) {
      const diff = Math.abs(modelsSumCalculated - modelsReportedTotal);
      const ratio = modelsReportedTotal > 0 ? diff / modelsReportedTotal : 1;
      if (ratio > MAX_MODEL_SUM_WARNING_RATIO) {
        throw new Error(
          `${ctx} Model sum mismatch exceeds tolerance: calculated ${modelsSumCalculated} vs reported ${modelsReportedTotal}`
        );
      }
      console.warn(
        `${ctx} WARNING: Model sum (${modelsSumCalculated}) differs from source "Total from above" (${modelsReportedTotal}), diff=${modelsSumCalculated - modelsReportedTotal}`
      );
    }

    if (
      year >= GROUPS_START_YEAR &&
      (!Array.isArray(payload.groups) || payload.groups.length === 0)
    ) {
      throw new Error(`${ctx} Missing groups data for year >= ${GROUPS_START_YEAR}`);
    }

    const registrationsByGroup = (payload.groups || []).map((entry) =>
      ByGroupSchema.parse({
        year,
        month,
        oem_group: entry.name,
        registrations: parseStrictInt(
          entry.raw_value,
          `${ctx} group "${entry.name}"`
        ),
      })
    );

    const groupsSum = registrationsByGroup.reduce(
      (acc, row) => acc + row.registrations,
      0
    );
    const groupsReportedTotal = parseOptionalInt(
      payload.totals.groups_reported_total,
      `${ctx} groups_reported_total`
    );
    if (groupsReportedTotal !== null && groupsSum !== groupsReportedTotal) {
      throw new Error(
        `${ctx} Group sum mismatch: calculated ${groupsSum} vs reported ${groupsReportedTotal}`
      );
    }

    const fcaiEvcBevTotal = parseOptionalInt(
      payload.totals.fcai_evc_bev_total,
      `${ctx} fcai_evc_bev_total`
    );
    const gapVsOfficial = parseOptionalInt(
      payload.totals.gap_vs_official,
      `${ctx} gap_vs_official`,
      true
    );

    const monthlyTotals = [
      MonthlyTotalSchema.parse({
        year,
        month,
        fcai_evc_bev_total: fcaiEvcBevTotal,
        models_reported_total: modelsReportedTotal,
        models_sum_calculated: modelsSumCalculated,
        brands_reported_total: brandsReportedTotal,
        groups_reported_total: groupsReportedTotal,
        gap_vs_official: gapVsOfficial,
        source_url: payload.source_url,
      }),
    ];

    return [
      {
        name: 'registrations_by_brand',
        data: registrationsByBrand,
        fields: ['year', 'month', 'brand', 'registrations'],
      },
      {
        name: 'registrations_by_model',
        data: registrationsByModel,
        fields: [
          'year',
          'month',
          'brand',
          'model',
          'model_raw',
          'registrations',
          'is_estimated',
        ],
      },
      {
        name: 'registrations_by_group',
        data: registrationsByGroup,
        fields: ['year', 'month', 'oem_group', 'registrations'],
      },
      {
        name: 'monthly_totals',
        data: monthlyTotals,
        fields: [
          'year',
          'month',
          'fcai_evc_bev_total',
          'models_reported_total',
          'models_sum_calculated',
          'brands_reported_total',
          'groups_reported_total',
          'gap_vs_official',
          'source_url',
        ],
      },
    ];
  }
}

export default new Extractor();
