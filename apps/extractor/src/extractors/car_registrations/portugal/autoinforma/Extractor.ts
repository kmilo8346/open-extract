import axios, { AxiosError } from 'axios';
import z from 'zod';
import {
  FileData,
  FileOuput,
  MonthDateId,
  MonthExtractor,
} from '../../../../lib';

const EXTRACTOR_TAG = 'portugal/autoinforma';
const CHARTS_PAGE_URL = 'https://motordata.pt/autoinforma/charts1t.php';
const DATA_ENDPOINT_URL = 'https://motordata.pt/autoinforma/chartdata_novo.php';

const MAX_RETRIES = 4;
const RETRY_BASE_DELAY_MS = 1200;
const REQUEST_TIMEOUT_MS = 30_000;
const FUEL_CONCURRENCY = 4;

const USER_AGENT =
  'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';

const PT_MONTHS: Record<string, number> = {
  janeiro: 1,
  fevereiro: 2,
  marco: 3,
  março: 3,
  abril: 4,
  maio: 5,
  junho: 6,
  julho: 7,
  agosto: 8,
  setembro: 9,
  outubro: 10,
  novembro: 11,
  dezembro: 12,
};

interface VehicleCategoryDef {
  id: number;
  name: string;
}

interface FuelDef {
  id: number;
  name: string;
}

const VEHICLE_CATEGORIES: readonly VehicleCategoryDef[] = [
  { id: 0, name: 'LIGEIROS DE PASSAGEIROS' },
  { id: 1, name: 'LIGEIROS DE MERCADORIAS' },
  { id: 2, name: 'PESADOS DE PASSAGEIROS' },
  { id: 3, name: 'PESADOS DE MERCADORIAS' },
  { id: 4, name: 'CICLOMOTORES' },
  { id: 5, name: 'MOTOCICLOS' },
  { id: 6, name: 'TRICICLO' },
  { id: 7, name: 'QUADRICICLO' },
];

// All 12 fuels from charts1t.php dropdown plus 2 undocumented MotorData codes
// (20 = Gasóleo variant in Ligeiros de Mercadorias, 23 = GPL/Gasolina variant in Dacia)
// needed so fuel breakdowns reconcile 100% with category totals and ACAP PDFs.
const FUELS: readonly FuelDef[] = [
  { id: 1, name: 'Gasolina' },
  { id: 2, name: 'Gasóleo' },
  { id: 7, name: 'Elétrico (BEV)' },
  { id: 9, name: 'GNC' },
  { id: 10, name: 'GPL/Gasolina' },
  { id: 12, name: 'GNC/Gasolina' },
  { id: 14, name: 'PHEV/Gasolina' },
  { id: 15, name: 'PHEV/Gasóleo' },
  { id: 17, name: 'HEV/Gasolina' },
  { id: 18, name: 'HEV/Gasóleo' },
  { id: 20, name: 'Gasóleo' },
  { id: 23, name: 'GPL/Gasolina' },
  { id: 25, name: 'GNL' },
  { id: 27, name: 'GNL/Gasóleo' },
];

const ResultRowSchema = z.object({
  Marca: z.string(),
  Mensal: z.union([z.string(), z.number()]),
  Acumulado: z.union([z.string(), z.number()]),
  varAcumulado: z.union([z.string(), z.number()]).nullable().optional(),
  varMensal: z.union([z.string(), z.number()]).nullable().optional(),
});

const EndpointResponseSchema = z.object({
  lastyear: z.array(z.union([z.string(), z.number()])),
  thisyear: z.array(z.union([z.string(), z.number()])),
  result_table: z.array(ResultRowSchema),
});

const RawPayloadSchema = z.object({
  period: z.string().regex(/^\d{4}-\d{2}$/),
  year: z.number().int(),
  month: z.number().int().min(1).max(12),
  source_url: z.string().url(),
  fetched_at: z.string().min(10),
  categories: z
    .array(
      z.object({
        id: z.number().int(),
        name: z.string().min(1),
        total: EndpointResponseSchema,
        fuels: z.array(
          z.object({
            id: z.number().int(),
            name: z.string().min(1),
            data: EndpointResponseSchema,
          })
        ),
      })
    )
    .min(1),
});

type EndpointResponse = z.infer<typeof EndpointResponseSchema>;
type RawPayload = z.infer<typeof RawPayloadSchema>;

function formatPeriod(dateId: MonthDateId): string {
  return `${dateId.year}-${String(dateId.month).padStart(2, '0')}`;
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function parseIntStrict(
  raw: string | number,
  context: string
): number {
  const str = String(raw).replace(/\s+/g, '').trim();
  if (!/^-?\d+$/.test(str)) {
    throw new Error(`[${EXTRACTOR_TAG}] Invalid integer "${raw}" (${context})`);
  }
  return Number.parseInt(str, 10);
}

function parseOptionalPct(
  raw: string | number | null | undefined,
  context: string
): number | null {
  if (raw === null || raw === undefined) return null;
  const str = String(raw).trim().toLowerCase();
  if (
    str === '' ||
    str === 'nan' ||
    str === 'inf' ||
    str === '-inf' ||
    str === '-'
  ) {
    return null;
  }
  const compact = str.replace(/\s+/g, '');
  // MotorData formats large percentages with comma as both thousands and decimal separator (e.g. "21,750,0" -> 21750.0).
  const commaParts = compact.split(',');
  const normalized =
    commaParts.length > 2
      ? `${commaParts.slice(0, -1).join('')}.${commaParts[commaParts.length - 1]}`
      : compact.replace(',', '.');
  const num = Number(normalized);
  if (!Number.isFinite(num)) {
    throw new Error(
      `[${EXTRACTOR_TAG}] Invalid percentage "${raw}" (${context})`
    );
  }
  return num;
}

async function withRetries<T>(
  fn: () => Promise<T>,
  context: string
): Promise<T> {
  let lastError: unknown;
  for (let attempt = 1; attempt <= MAX_RETRIES; attempt++) {
    try {
      return await fn();
    } catch (err) {
      lastError = err;
      const status = (err as AxiosError)?.response?.status;
      const retryable =
        !status || status >= 500 || status === 429 || status === 408;
      if (!retryable || attempt === MAX_RETRIES) {
        break;
      }
      await sleep(RETRY_BASE_DELAY_MS * attempt);
    }
  }
  throw new Error(
    `[${EXTRACTOR_TAG}] Request failed after ${MAX_RETRIES} attempts (${context}): ${
      lastError instanceof Error ? lastError.message : String(lastError)
    }`
  );
}

async function mapWithConcurrency<T, R>(
  items: readonly T[],
  concurrency: number,
  fn: (item: T) => Promise<R>
): Promise<R[]> {
  const results = new Array<R>(items.length);
  let nextIndex = 0;

  async function worker() {
    while (nextIndex < items.length) {
      const idx = nextIndex++;
      results[idx] = await fn(items[idx]);
    }
  }

  const workers = Array.from(
    { length: Math.min(concurrency, items.length) },
    () => worker()
  );
  await Promise.all(workers);
  return results;
}

function parsePublishedPeriodFromHtml(
  html: string,
  period: string
): { year: number; month: number } {
  const yearMatch = html.match(
    /Mercado\s+Autom[oó]vel\s*-\s*Matr[ií]culas\s+em\s+(\d{4})/i
  );
  if (!yearMatch) {
    throw new Error(
      `[${EXTRACTOR_TAG}] (${period}) Could not parse published year from ${CHARTS_PAGE_URL}`
    );
  }
  const year = Number.parseInt(yearMatch[1], 10);

  const theadMatch = html.match(
    /<table[^>]*id=["']tablebrand2["'][\s\S]*?<thead>([\s\S]*?)<\/thead>/i
  );
  if (!theadMatch) {
    throw new Error(
      `[${EXTRACTOR_TAG}] (${period}) Could not locate #tablebrand2 thead in ${CHARTS_PAGE_URL}`
    );
  }

  const thTexts = Array.from(
    theadMatch[1].matchAll(/<th[^>]*>([\s\S]*?)<\/th>/gi)
  ).map((m) => m[1].replace(/<[^>]+>/g, '').trim().toLowerCase());

  const monthName = thTexts[1];
  const month = monthName ? PT_MONTHS[monthName] : undefined;
  if (!month) {
    throw new Error(
      `[${EXTRACTOR_TAG}] (${period}) Could not parse published month "${monthName ?? ''}" from ${CHARTS_PAGE_URL} (headers=${JSON.stringify(thTexts)})`
    );
  }

  return { year, month };
}

async function fetchChartData(
  categoryId: number,
  fuelId: number | null,
  period: string
): Promise<EndpointResponse> {
  const params = new URLSearchParams({
    list_combustivel: fuelId === null ? '' : `,${fuelId}`,
    list_catveiculo: `,${categoryId}`,
  });

  const raw = await withRetries(async () => {
    const res = await axios.post(DATA_ENDPOINT_URL, params.toString(), {
      timeout: REQUEST_TIMEOUT_MS,
      headers: {
        accept: '*/*',
        'accept-language': 'pt-PT,pt;q=0.9,en;q=0.8',
        'content-type': 'application/x-www-form-urlencoded; charset=UTF-8',
        origin: 'https://motordata.pt',
        referer: CHARTS_PAGE_URL,
        'user-agent': USER_AGENT,
        'x-requested-with': 'XMLHttpRequest',
      },
    });
    return typeof res.data === 'string' ? JSON.parse(res.data) : res.data;
  }, `${period} cat=${categoryId} fuel=${fuelId ?? 'ALL'} ${DATA_ENDPOINT_URL}`);

  const parsed = EndpointResponseSchema.safeParse(raw);
  if (!parsed.success) {
    throw new Error(
      `[${EXTRACTOR_TAG}] (${period}) Unexpected JSON shape from ${DATA_ENDPOINT_URL} (cat=${categoryId}, fuel=${fuelId ?? 'ALL'}): ${parsed.error.message}`
    );
  }
  return parsed.data;
}

class Extractor extends MonthExtractor {
  constructor() {
    super({
      scope: 'portugal',
      topic: 'car_registrations',
      folders: ['car_registrations', 'countries', 'portugal'],
      source: 'autoinforma',
      disabled: false,
      fileext: 'json',
      published_day: 2,
    });
  }

  async download(dateId: MonthDateId): Promise<Buffer | null> {
    const period = formatPeriod(dateId);

    const chartsHtml = await withRetries(async () => {
      const res = await axios.get<string>(CHARTS_PAGE_URL, {
        timeout: REQUEST_TIMEOUT_MS,
        responseType: 'text',
        headers: {
          accept: 'text/html,application/xhtml+xml,*/*',
          'accept-language': 'pt-PT,pt;q=0.9,en;q=0.8',
          'user-agent': USER_AGENT,
        },
      });
      return res.data;
    }, `${period} GET ${CHARTS_PAGE_URL}`);

    const published = parsePublishedPeriodFromHtml(chartsHtml, period);
    if (dateId.year !== published.year || dateId.month !== published.month) {
      // MotorData only serves the latest published month (no historical selector).
      return null;
    }

    const categories: RawPayload['categories'] = [];
    for (const cat of VEHICLE_CATEGORIES) {
      const total = await fetchChartData(cat.id, null, period);
      if (total.thisyear.length !== published.month) {
        throw new Error(
          `[${EXTRACTOR_TAG}] (${period}) cat=${cat.id} (${cat.name}) thisyear.length=${total.thisyear.length} does not match published month ${published.month} (${DATA_ENDPOINT_URL})`
        );
      }

      const fuelResults = await mapWithConcurrency(
        FUELS,
        FUEL_CONCURRENCY,
        async (fuel) => {
          const data = await fetchChartData(cat.id, fuel.id, period);
          return { id: fuel.id, name: fuel.name, data };
        }
      );

      const totalMonth = parseIntStrict(
        total.thisyear[published.month - 1],
        `${period} cat=${cat.id} total.thisyear`
      );
      const totalTableSum = total.result_table.reduce(
        (acc, r) =>
          acc + parseIntStrict(r.Mensal, `${period} cat=${cat.id} ${r.Marca}`),
        0
      );
      if (totalTableSum !== totalMonth) {
        throw new Error(
          `[${EXTRACTOR_TAG}] (${period}) cat=${cat.id} (${cat.name}) result_table sum=${totalTableSum} !== thisyear[${published.month - 1}]=${totalMonth} (${DATA_ENDPOINT_URL})`
        );
      }

      const fuelMonthSum = fuelResults.reduce(
        (acc, f) =>
          acc +
          f.data.result_table.reduce(
            (s, r) =>
              s +
              parseIntStrict(
                r.Mensal,
                `${period} cat=${cat.id} fuel=${f.id} ${r.Marca}`
              ),
            0
          ),
        0
      );
      if (fuelMonthSum !== totalMonth) {
        throw new Error(
          `[${EXTRACTOR_TAG}] (${period}) cat=${cat.id} (${cat.name}) fuel breakdown sum=${fuelMonthSum} !== category total=${totalMonth} (${DATA_ENDPOINT_URL}) — a new fuel code may have appeared`
        );
      }

      categories.push({
        id: cat.id,
        name: cat.name,
        total,
        fuels: fuelResults,
      });
    }

    const payload: RawPayload = {
      period,
      year: published.year,
      month: published.month,
      source_url: DATA_ENDPOINT_URL,
      fetched_at: new Date().toISOString(),
      categories,
    };

    return Buffer.from(JSON.stringify(payload, null, 2));
  }

  async transform(
    dateId: MonthDateId,
    fileData: FileData
  ): Promise<FileOuput[]> {
    const period = formatPeriod(dateId);
    const parsedJson = JSON.parse(fileData.data.toString('utf8'));
    const payloadResult = RawPayloadSchema.safeParse(parsedJson);
    if (!payloadResult.success) {
      throw new Error(
        `[${EXTRACTOR_TAG}] (${period}) Invalid raw JSON in ${fileData.path}: ${payloadResult.error.message}`
      );
    }

    const payload = payloadResult.data;
    if (payload.year !== dateId.year || payload.month !== dateId.month) {
      throw new Error(
        `[${EXTRACTOR_TAG}] (${period}) Period mismatch in ${fileData.path}: file has ${payload.year}-${payload.month}`
      );
    }

    const RegistrationRowSchema = z
      .object({
        year: z.number().int(),
        month: z.number().int().min(1).max(12),
        vehicle_category_id: z.number().int(),
        vehicle_category: z.string().min(1),
        brand: z.string().trim().min(1),
        fuel_id: z.number().int(),
        fuel: z.string().min(1),
        registrations: z.number().int().nonnegative(),
        ytd_registrations: z.number().int().nonnegative(),
        yoy_monthly_pct: z.number().nullable(),
        yoy_ytd_pct: z.number().nullable(),
      })
      .strict();

    const CategoryTotalSchema = z
      .object({
        year: z.number().int(),
        month: z.number().int().min(1).max(12),
        vehicle_category_id: z.number().int(),
        vehicle_category: z.string().min(1),
        registrations: z.number().int().nonnegative(),
        prev_year_registrations: z.number().int().nonnegative(),
        ytd_registrations: z.number().int().nonnegative(),
        prev_year_ytd_registrations: z.number().int().nonnegative(),
      })
      .strict();

    const registrations: z.infer<typeof RegistrationRowSchema>[] = [];
    const categoryTotals: z.infer<typeof CategoryTotalSchema>[] = [];

    for (const cat of payload.categories) {
      const monthIdx = payload.month - 1;
      const catReg = parseIntStrict(
        cat.total.thisyear[monthIdx],
        `${period} cat=${cat.id} thisyear`
      );
      const catPrevReg = parseIntStrict(
        cat.total.lastyear[monthIdx],
        `${period} cat=${cat.id} lastyear`
      );
      const catYtd = cat.total.thisyear.reduce<number>(
        (acc, v) => acc + parseIntStrict(v, `${period} cat=${cat.id} ytd`),
        0
      );
      const catPrevYtd = cat.total.lastyear.reduce<number>(
        (acc, v) => acc + parseIntStrict(v, `${period} cat=${cat.id} prevYtd`),
        0
      );

      categoryTotals.push(
        CategoryTotalSchema.parse({
          year: payload.year,
          month: payload.month,
          vehicle_category_id: cat.id,
          vehicle_category: cat.name,
          registrations: catReg,
          prev_year_registrations: catPrevReg,
          ytd_registrations: catYtd,
          prev_year_ytd_registrations: catPrevYtd,
        })
      );

      let catFuelMonthSum = 0;
      for (const fuel of cat.fuels) {
        for (const row of fuel.data.result_table) {
          const brand = row.Marca.trim().toUpperCase();
          if (!brand) {
            throw new Error(
              `[${EXTRACTOR_TAG}] (${period}) Empty brand in ${fileData.path} (cat=${cat.id}, fuel=${fuel.id})`
            );
          }
          const mensal = parseIntStrict(
            row.Mensal,
            `${period} cat=${cat.id} fuel=${fuel.id} ${brand} Mensal`
          );
          const acumulado = parseIntStrict(
            row.Acumulado,
            `${period} cat=${cat.id} fuel=${fuel.id} ${brand} Acumulado`
          );
          if (mensal === 0 && acumulado === 0) {
            continue;
          }
          catFuelMonthSum += mensal;

          registrations.push(
            RegistrationRowSchema.parse({
              year: payload.year,
              month: payload.month,
              vehicle_category_id: cat.id,
              vehicle_category: cat.name,
              brand,
              fuel_id: fuel.id,
              fuel: fuel.name,
              registrations: mensal,
              ytd_registrations: acumulado,
              yoy_monthly_pct: parseOptionalPct(
                row.varMensal,
                `${period} cat=${cat.id} fuel=${fuel.id} ${brand} varMensal`
              ),
              yoy_ytd_pct: parseOptionalPct(
                row.varAcumulado,
                `${period} cat=${cat.id} fuel=${fuel.id} ${brand} varAcumulado`
              ),
            })
          );
        }
      }

      if (catFuelMonthSum !== catReg) {
        throw new Error(
          `[${EXTRACTOR_TAG}] (${period}) Reconciliation failed in ${fileData.path} for cat=${cat.id} (${cat.name}): sum(registrations)=${catFuelMonthSum} !== category_total=${catReg}`
        );
      }
    }

    if (registrations.length === 0 || categoryTotals.length === 0) {
      throw new Error(
        `[${EXTRACTOR_TAG}] (${period}) Empty transform output for ${fileData.path}`
      );
    }

    return [
      { name: 'registrations', data: registrations },
      { name: 'category_totals', data: categoryTotals },
    ];
  }
}

export default new Extractor();
