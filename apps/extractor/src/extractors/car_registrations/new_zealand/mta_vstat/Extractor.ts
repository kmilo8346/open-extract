import axios, { AxiosError } from 'axios';
import z from 'zod';
import {
  FileData,
  FileOuput,
  MonthDateId,
  MonthExtractor,
} from '../../../../lib';

const EXTRACTOR_TAG = 'new_zealand/mta_vstat';
const BASE_URL = 'https://vstat.mta.org.nz';
const FIRST_AVAILABLE_YM = 202401;
const BUYER_MIX_TOTALS_START_YM = 202501;
const BUYER_MIX_MODELS_START_YM = 202508;

const MAX_RETRIES = 4;
const RETRY_BASE_DELAY_MS = 1500;
const USER_AGENT =
  'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';

const BUYER_TYPE_MAP: Record<string, string> = {
  I: 'INDIVIDUAL',
  C: 'COMPANY',
  R: 'RENTAL',
  O: 'OTHER',
};

const HEAVY_BODY_TYPE_MAP: Record<string, string> = {
  T: 'TRUCK',
  V: 'VAN',
  B: 'BUS',
  MH: 'MOTORHOME',
  U: 'UTILITY',
};

const RawMakeModelRowSchema = z.object({
  mk: z.string().trim().min(1),
  c: z.number().int().positive(),
  m: z.number().int(),
  mp: z.string().trim().min(1),
});

const RawHeavyTotalRowSchema = z.object({
  i: z.string().trim().min(1),
  bt: z.string().trim().min(1),
  m: z.number().int(),
  mp: z.string().trim().min(1),
  c: z.number().int().positive(),
});

const RawHeavyModelRowSchema = z.object({
  mk: z.string().trim().min(1),
  bt: z.string().trim().min(1),
  c: z.number().int().positive(),
  m: z.number().int(),
  mp: z.string().trim().min(1),
});

const RawBuyerMixTotalRowSchema = z.object({
  c: z.number().int().positive(),
  m: z.number().int(),
  mp: z.string().trim().min(1),
  o: z.string().trim().min(1),
});

const RawBuyerMixModelRowSchema = z.object({
  mk: z.string().trim().min(1),
  c: z.number().int().positive(),
  m: z.number().int(),
  mp: z.string().trim().min(1),
  o: z.string().trim().min(1),
});

const RawSegmentSchema = z.object({
  makes: z.array(RawMakeModelRowSchema),
  models: z.array(RawMakeModelRowSchema),
});

const RawPayloadSchema = z.object({
  period: z.string().regex(/^\d{4}-\d{2}$/),
  year: z.number().int(),
  month: z.number().int().min(1).max(12),
  source_url: z.string().url(),
  latest_available_ym: z.number().int(),
  new_passenger: RawSegmentSchema,
  new_commercial: RawSegmentSchema,
  used_passenger: RawSegmentSchema,
  used_commercial: RawSegmentSchema,
  motorcycles: RawSegmentSchema,
  heavy_totals: z.array(RawHeavyTotalRowSchema),
  heavy_models: z.array(RawHeavyModelRowSchema),
  buyer_mix_totals: z.array(RawBuyerMixTotalRowSchema),
  buyer_mix_models: z.array(RawBuyerMixModelRowSchema),
});

type RawMakeModelRow = z.infer<typeof RawMakeModelRowSchema>;
type RawHeavyTotalRow = z.infer<typeof RawHeavyTotalRowSchema>;
type RawHeavyModelRow = z.infer<typeof RawHeavyModelRowSchema>;
type RawBuyerMixTotalRow = z.infer<typeof RawBuyerMixTotalRowSchema>;
type RawBuyerMixModelRow = z.infer<typeof RawBuyerMixModelRowSchema>;
type RawPayload = z.infer<typeof RawPayloadSchema>;

interface CachedPages {
  latestAvailableYm: number;
  newPassenger: { makes: RawMakeModelRow[]; models: RawMakeModelRow[] };
  newCommercial: { makes: RawMakeModelRow[]; models: RawMakeModelRow[] };
  usedPassenger: { makes: RawMakeModelRow[]; models: RawMakeModelRow[] };
  usedCommercial: { makes: RawMakeModelRow[]; models: RawMakeModelRow[] };
  motorcycles: { makes: RawMakeModelRow[]; models: RawMakeModelRow[] };
  heavyTotals: RawHeavyTotalRow[];
  heavyModels: RawHeavyModelRow[];
  buyerMixTotals: RawBuyerMixTotalRow[];
  buyerMixModels: RawBuyerMixModelRow[];
}

const BrandOutputSchema = z
  .object({
    year: z.number().int(),
    month: z.number().int().min(1).max(12),
    import_status: z.enum(['NEW', 'USED']),
    segment: z.enum(['PASSENGER', 'LIGHT_COMMERCIAL', 'MOTORCYCLE']),
    brand: z.string().trim().min(1),
    fuel: z.string().trim().min(1),
    registrations: z.number().int().positive(),
  })
  .strict();

const ModelOutputSchema = z
  .object({
    year: z.number().int(),
    month: z.number().int().min(1).max(12),
    import_status: z.enum(['NEW', 'USED']),
    segment: z.enum(['PASSENGER', 'LIGHT_COMMERCIAL', 'MOTORCYCLE']),
    model: z.string().trim().min(1),
    fuel: z.string().trim().min(1),
    registrations: z.number().int().positive(),
  })
  .strict();

const HeavyModelOutputSchema = z
  .object({
    year: z.number().int(),
    month: z.number().int().min(1).max(12),
    body_type: z.string().trim().min(1),
    model: z.string().trim().min(1),
    fuel: z.string().trim().min(1),
    registrations: z.number().int().positive(),
  })
  .strict();

const BuyerMixFuelOutputSchema = z
  .object({
    year: z.number().int(),
    month: z.number().int().min(1).max(12),
    buyer_type: z.enum(['INDIVIDUAL', 'COMPANY', 'RENTAL', 'OTHER']),
    fuel: z.string().trim().min(1),
    registrations: z.number().int().positive(),
  })
  .strict();

const BuyerMixModelOutputSchema = z
  .object({
    year: z.number().int(),
    month: z.number().int().min(1).max(12),
    buyer_type: z.enum(['INDIVIDUAL', 'COMPANY', 'RENTAL', 'OTHER']),
    model: z.string().trim().min(1),
    fuel: z.string().trim().min(1),
    registrations: z.number().int().positive(),
  })
  .strict();

const MonthlyTotalOutputSchema = z
  .object({
    year: z.number().int(),
    month: z.number().int().min(1).max(12),
    new_passenger: z.number().int().nonnegative(),
    new_light_commercial: z.number().int().nonnegative(),
    new_light_total: z.number().int().nonnegative(),
    new_light_bev: z.number().int().nonnegative(),
    new_light_phev: z.number().int().nonnegative(),
    new_light_hybrid: z.number().int().nonnegative(),
    used_passenger: z.number().int().nonnegative(),
    used_light_commercial: z.number().int().nonnegative(),
    used_light_total: z.number().int().nonnegative(),
    heavy_new: z.number().int().nonnegative(),
    heavy_used: z.number().int().nonnegative(),
    motorcycles_total: z.number().int().nonnegative(),
  })
  .strict();

function formatPeriod(dateId: MonthDateId): string {
  return `${dateId.year}-${String(dateId.month).padStart(2, '0')}`;
}

function toYm(dateId: MonthDateId): number {
  return dateId.year * 100 + dateId.month;
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function fetchHtmlWithRetry(url: string, period: string): Promise<string> {
  let lastError: unknown;
  for (let attempt = 1; attempt <= MAX_RETRIES; attempt++) {
    try {
      const response = await axios.get<string>(url, {
        headers: {
          'User-Agent': USER_AGENT,
          Accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
        },
        responseType: 'text',
        timeout: 30_000,
      });
      if (typeof response.data !== 'string' || response.data.length < 1000) {
        throw new Error(
          `[${EXTRACTOR_TAG}] ${period} ${url}: respuesta HTML vacía o truncada (length=${String(response.data).length})`
        );
      }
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
    `[${EXTRACTOR_TAG}] ${period} ${url}: error al descargar página tras ${MAX_RETRIES} intentos: ${msg}`
  );
}

function extractRscText(html: string, url: string, period: string): string {
  const regex = /self\.__next_f\.push\(\[1,"([\s\S]*?)"\]\)/g;
  const parts: string[] = [];
  let match: RegExpExecArray | null;
  while ((match = regex.exec(html)) !== null) {
    parts.push(match[1]);
  }
  if (parts.length === 0) {
    throw new Error(
      `[${EXTRACTOR_TAG}] ${period} ${url}: no se encontraron bloques Next.js RSC (self.__next_f.push)`
    );
  }
  return parts.join('').replace(/\\"/g, '"');
}

function extractJsonArray(
  rscText: string,
  key: string,
  url: string,
  period: string
): unknown[] {
  const marker = `"${key}":[`;
  const idx = rscText.indexOf(marker);
  if (idx === -1) {
    throw new Error(
      `[${EXTRACTOR_TAG}] ${period} ${url}: no se encontró el arreglo "${key}" en el payload RSC`
    );
  }
  const start = idx + marker.length - 1;
  let depth = 0;
  let inStr = false;
  let esc = false;
  for (let i = start; i < rscText.length; i++) {
    const ch = rscText[i];
    if (inStr) {
      if (esc) {
        esc = false;
      } else if (ch === '\\') {
        esc = true;
      } else if (ch === '"') {
        inStr = false;
      }
    } else {
      if (ch === '"') {
        inStr = true;
      } else if (ch === '[') {
        depth++;
      } else if (ch === ']') {
        depth--;
        if (depth === 0) {
          const slice = rscText.slice(start, i + 1);
          try {
            const parsed = JSON.parse(slice);
            if (!Array.isArray(parsed)) {
              throw new Error('resultado no es un arreglo');
            }
            return parsed;
          } catch (err) {
            const msg = err instanceof Error ? err.message : String(err);
            throw new Error(
              `[${EXTRACTOR_TAG}] ${period} ${url}: JSON inválido en "${key}": ${msg}`
            );
          }
        }
      }
    }
  }
  throw new Error(
    `[${EXTRACTOR_TAG}] ${period} ${url}: corchete de cierre no encontrado para "${key}"`
  );
}

class Extractor extends MonthExtractor {
  private cachedPages: CachedPages | null = null;

  constructor() {
    super({
      scope: 'new_zealand',
      topic: 'car_registrations',
      folders: ['car_registrations', 'countries', 'new_zealand'],
      source: 'mta_vstat',
      fileext: 'json',
      disabled: false,
    });
  }

  private async loadPages(period: string): Promise<CachedPages> {
    if (this.cachedPages) {
      return this.cachedPages;
    }

    const paths = [
      '/new/passenger',
      '/new/commercial',
      '/used/passenger',
      '/used/commercial',
      '/heavy',
      '/motorcycles',
      '/buyer-mix',
    ] as const;

    const htmls = await Promise.all(
      paths.map((p) => fetchHtmlWithRetry(`${BASE_URL}${p}`, period))
    );

    const parseSegment = (
      html: string,
      path: string
    ): { makes: RawMakeModelRow[]; models: RawMakeModelRow[] } => {
      const url = `${BASE_URL}${path}`;
      const rsc = extractRscText(html, url, period);
      const makes = z
        .array(RawMakeModelRowSchema)
        .min(1)
        .parse(extractJsonArray(rsc, 'makesData', url, period));
      const models = z
        .array(RawMakeModelRowSchema)
        .min(1)
        .parse(extractJsonArray(rsc, 'modelsData', url, period));
      return { makes, models };
    };

    const newPassenger = parseSegment(htmls[0], paths[0]);
    const newCommercial = parseSegment(htmls[1], paths[1]);
    const usedPassenger = parseSegment(htmls[2], paths[2]);
    const usedCommercial = parseSegment(htmls[3], paths[3]);
    const motorcycles = parseSegment(htmls[5], paths[5]);

    const heavyUrl = `${BASE_URL}/heavy`;
    const heavyRsc = extractRscText(htmls[4], heavyUrl, period);
    const heavyTotals = z
      .array(RawHeavyTotalRowSchema)
      .min(1)
      .parse(extractJsonArray(heavyRsc, 'heavyTotalsData', heavyUrl, period));
    const heavyModels = z
      .array(RawHeavyModelRowSchema)
      .min(1)
      .parse(
        extractJsonArray(heavyRsc, 'heavyMakesModelsData', heavyUrl, period)
      );

    const buyerUrl = `${BASE_URL}/buyer-mix`;
    const buyerRsc = extractRscText(htmls[6], buyerUrl, period);
    const buyerMixTotals = z
      .array(RawBuyerMixTotalRowSchema)
      .min(1)
      .parse(extractJsonArray(buyerRsc, 'totals', buyerUrl, period));
    const buyerMixModels = z
      .array(RawBuyerMixModelRowSchema)
      .min(1)
      .parse(extractJsonArray(buyerRsc, 'models', buyerUrl, period));

    const latestAvailableYm = Math.max(...newPassenger.makes.map((r) => r.m));

    this.cachedPages = {
      latestAvailableYm,
      newPassenger,
      newCommercial,
      usedPassenger,
      usedCommercial,
      motorcycles,
      heavyTotals,
      heavyModels,
      buyerMixTotals,
      buyerMixModels,
    };

    return this.cachedPages;
  }

  async download(dateId: MonthDateId): Promise<Buffer | null> {
    const period = formatPeriod(dateId);
    const ym = toYm(dateId);

    if (ym < FIRST_AVAILABLE_YM) {
      return null;
    }

    const pages = await this.loadPages(period);
    if (ym > pages.latestAvailableYm) {
      return null;
    }

    const filterYm = <T extends { m?: number }>(rows: T[]): T[] =>
      rows.filter((r) => r.m === ym);

    const payload: RawPayload = {
      period,
      year: dateId.year,
      month: dateId.month,
      source_url: BASE_URL,
      latest_available_ym: pages.latestAvailableYm,
      new_passenger: {
        makes: filterYm(pages.newPassenger.makes),
        models: filterYm(pages.newPassenger.models),
      },
      new_commercial: {
        makes: filterYm(pages.newCommercial.makes),
        models: filterYm(pages.newCommercial.models),
      },
      used_passenger: {
        makes: filterYm(pages.usedPassenger.makes),
        models: filterYm(pages.usedPassenger.models),
      },
      used_commercial: {
        makes: filterYm(pages.usedCommercial.makes),
        models: filterYm(pages.usedCommercial.models),
      },
      motorcycles: {
        makes: filterYm(pages.motorcycles.makes),
        models: filterYm(pages.motorcycles.models),
      },
      heavy_totals: filterYm(pages.heavyTotals),
      heavy_models: filterYm(pages.heavyModels),
      buyer_mix_totals: filterYm(pages.buyerMixTotals),
      buyer_mix_models: filterYm(pages.buyerMixModels),
    };

    if (
      payload.new_passenger.makes.length === 0 ||
      payload.new_passenger.models.length === 0 ||
      payload.new_commercial.makes.length === 0 ||
      payload.used_passenger.makes.length === 0 ||
      payload.used_commercial.makes.length === 0 ||
      payload.motorcycles.makes.length === 0 ||
      payload.heavy_totals.length === 0
    ) {
      throw new Error(
        `[${EXTRACTOR_TAG}] ${period} ${BASE_URL}: faltan datos para un período ya publicado (latest_available_ym=${pages.latestAvailableYm})`
      );
    }

    if (ym >= BUYER_MIX_TOTALS_START_YM && payload.buyer_mix_totals.length === 0) {
      throw new Error(
        `[${EXTRACTOR_TAG}] ${period} ${BASE_URL}/buyer-mix: buyer_mix_totals vacío para período >= ${BUYER_MIX_TOTALS_START_YM}`
      );
    }

    if (ym >= BUYER_MIX_MODELS_START_YM && payload.buyer_mix_models.length === 0) {
      throw new Error(
        `[${EXTRACTOR_TAG}] ${period} ${BASE_URL}/buyer-mix: buyer_mix_models vacío para período >= ${BUYER_MIX_MODELS_START_YM}`
      );
    }

    return Buffer.from(JSON.stringify(payload, null, 2), 'utf-8');
  }

  async transform(
    dateId: MonthDateId,
    fileData: FileData
  ): Promise<FileOuput[]> {
    const period = formatPeriod(dateId);
    const { year, month } = dateId;
    const ym = toYm(dateId);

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

    const byBrand: z.infer<typeof BrandOutputSchema>[] = [];
    const byModel: z.infer<typeof ModelOutputSchema>[] = [];

    const segments: Array<{
      import_status: 'NEW' | 'USED';
      segment: 'PASSENGER' | 'LIGHT_COMMERCIAL' | 'MOTORCYCLE';
      data: { makes?: RawMakeModelRow[]; models?: RawMakeModelRow[] };
    }> = [
      { import_status: 'NEW', segment: 'PASSENGER', data: payload.new_passenger },
      {
        import_status: 'NEW',
        segment: 'LIGHT_COMMERCIAL',
        data: payload.new_commercial,
      },
      {
        import_status: 'USED',
        segment: 'PASSENGER',
        data: payload.used_passenger,
      },
      {
        import_status: 'USED',
        segment: 'LIGHT_COMMERCIAL',
        data: payload.used_commercial,
      },
      {
        import_status: 'NEW',
        segment: 'MOTORCYCLE',
        data: payload.motorcycles,
      },
    ];

    const segmentTotals: Record<string, number> = {};

    for (const seg of segments) {
      const brandMap = new Map<string, { name: string; fuel: string; count: number }>();
      for (const row of seg.data.makes) {
        const key = `${row.mk}\u0000${row.mp}`;
        const existing = brandMap.get(key);
        if (existing) {
          existing.count += row.c;
        } else {
          brandMap.set(key, { name: row.mk, fuel: row.mp, count: row.c });
        }
      }

      const modelMap = new Map<string, { name: string; fuel: string; count: number }>();
      for (const row of seg.data.models) {
        const key = `${row.mk}\u0000${row.mp}`;
        const existing = modelMap.get(key);
        if (existing) {
          existing.count += row.c;
        } else {
          modelMap.set(key, { name: row.mk, fuel: row.mp, count: row.c });
        }
      }

      let brandSum = 0;
      for (const item of brandMap.values()) {
        brandSum += item.count;
        byBrand.push(
          BrandOutputSchema.parse({
            year,
            month,
            import_status: seg.import_status,
            segment: seg.segment,
            brand: item.name,
            fuel: item.fuel,
            registrations: item.count,
          })
        );
      }

      let modelSum = 0;
      for (const item of modelMap.values()) {
        modelSum += item.count;
        byModel.push(
          ModelOutputSchema.parse({
            year,
            month,
            import_status: seg.import_status,
            segment: seg.segment,
            model: item.name,
            fuel: item.fuel,
            registrations: item.count,
          })
        );
      }

      if (brandSum === 0 || brandSum !== modelSum) {
        throw new Error(
          `[${EXTRACTOR_TAG}] ${period} ${fileData.path}: desajuste en ${seg.import_status}/${seg.segment}: sum(by_brand)=${brandSum} vs sum(by_model)=${modelSum}`
        );
      }

      segmentTotals[`${seg.import_status}_${seg.segment}`] = brandSum;
    }

    // Heavy vehicles
    let heavyNew = 0;
    let heavyUsed = 0;
    for (const row of payload.heavy_totals) {
      if (row.i === 'NEW') {
        heavyNew += row.c;
      } else if (row.i === 'USED') {
        heavyUsed += row.c;
      } else {
        throw new Error(
          `[${EXTRACTOR_TAG}] ${period} ${fileData.path}: import_status desconocido en heavy_totals: "${row.i}"`
        );
      }
    }

    const heavyModelMap = new Map<
      string,
      { body_type: string; model: string; fuel: string; count: number }
    >();
    for (const row of payload.heavy_models) {
      const bodyType = HEAVY_BODY_TYPE_MAP[row.bt];
      if (!bodyType) {
        throw new Error(
          `[${EXTRACTOR_TAG}] ${period} ${fileData.path}: body_type desconocido en heavy_models: "${row.bt}"`
        );
      }
      const key = `${bodyType}\u0000${row.mk}\u0000${row.mp}`;
      const existing = heavyModelMap.get(key);
      if (existing) {
        existing.count += row.c;
      } else {
        heavyModelMap.set(key, {
          body_type: bodyType,
          model: row.mk,
          fuel: row.mp,
          count: row.c,
        });
      }
    }

    const heavyByModel: z.infer<typeof HeavyModelOutputSchema>[] = [];
    let heavyModelSum = 0;
    for (const item of heavyModelMap.values()) {
      heavyModelSum += item.count;
      heavyByModel.push(
        HeavyModelOutputSchema.parse({
          year,
          month,
          body_type: item.body_type,
          model: item.model,
          fuel: item.fuel,
          registrations: item.count,
        })
      );
    }

    if (heavyModelSum !== heavyNew) {
      throw new Error(
        `[${EXTRACTOR_TAG}] ${period} ${fileData.path}: desajuste en heavy: sum(heavy_models)=${heavyModelSum} vs heavy_totals(NEW)=${heavyNew}`
      );
    }

    // Buyer mix by fuel (from 2025-01)
    const buyerFuelMap = new Map<
      string,
      { buyer_type: 'INDIVIDUAL' | 'COMPANY' | 'RENTAL' | 'OTHER'; fuel: string; count: number }
    >();
    for (const row of payload.buyer_mix_totals) {
      const buyerType = BUYER_TYPE_MAP[row.o] as
        | 'INDIVIDUAL'
        | 'COMPANY'
        | 'RENTAL'
        | 'OTHER'
        | undefined;
      if (!buyerType) {
        throw new Error(
          `[${EXTRACTOR_TAG}] ${period} ${fileData.path}: buyer_type desconocido en buyer_mix_totals: "${row.o}"`
        );
      }
      const key = `${buyerType}\u0000${row.mp}`;
      const existing = buyerFuelMap.get(key);
      if (existing) {
        existing.count += row.c;
      } else {
        buyerFuelMap.set(key, { buyer_type: buyerType, fuel: row.mp, count: row.c });
      }
    }

    const buyerMixByFuel: z.infer<typeof BuyerMixFuelOutputSchema>[] = [];
    let buyerFuelSum = 0;
    for (const item of buyerFuelMap.values()) {
      buyerFuelSum += item.count;
      buyerMixByFuel.push(
        BuyerMixFuelOutputSchema.parse({
          year,
          month,
          buyer_type: item.buyer_type,
          fuel: item.fuel,
          registrations: item.count,
        })
      );
    }

    // Buyer mix by model (from 2025-08)
    const buyerModelMap = new Map<
      string,
      {
        buyer_type: 'INDIVIDUAL' | 'COMPANY' | 'RENTAL' | 'OTHER';
        model: string;
        fuel: string;
        count: number;
      }
    >();
    for (const row of payload.buyer_mix_models) {
      const buyerType = BUYER_TYPE_MAP[row.o] as
        | 'INDIVIDUAL'
        | 'COMPANY'
        | 'RENTAL'
        | 'OTHER'
        | undefined;
      if (!buyerType) {
        throw new Error(
          `[${EXTRACTOR_TAG}] ${period} ${fileData.path}: buyer_type desconocido en buyer_mix_models: "${row.o}"`
        );
      }
      const key = `${buyerType}\u0000${row.mk}\u0000${row.mp}`;
      const existing = buyerModelMap.get(key);
      if (existing) {
        existing.count += row.c;
      } else {
        buyerModelMap.set(key, {
          buyer_type: buyerType,
          model: row.mk,
          fuel: row.mp,
          count: row.c,
        });
      }
    }

    const buyerMixByModel: z.infer<typeof BuyerMixModelOutputSchema>[] = [];
    let buyerModelSum = 0;
    for (const item of buyerModelMap.values()) {
      buyerModelSum += item.count;
      buyerMixByModel.push(
        BuyerMixModelOutputSchema.parse({
          year,
          month,
          buyer_type: item.buyer_type,
          model: item.model,
          fuel: item.fuel,
          registrations: item.count,
        })
      );
    }

    const newPassenger = segmentTotals['NEW_PASSENGER'];
    const newLightCommercial = segmentTotals['NEW_LIGHT_COMMERCIAL'];
    const newLightTotal = newPassenger + newLightCommercial;
    const usedPassenger = segmentTotals['USED_PASSENGER'];
    const usedLightCommercial = segmentTotals['USED_LIGHT_COMMERCIAL'];
    const usedLightTotal = usedPassenger + usedLightCommercial;
    const motorcyclesTotal = segmentTotals['NEW_MOTORCYCLE'];

    if (ym >= BUYER_MIX_TOTALS_START_YM && buyerFuelSum !== newLightTotal) {
      console.warn(
        `[${EXTRACTOR_TAG}] ${period} ${fileData.path}: diferencia menor en buyer_mix_by_fuel (${buyerFuelSum}) vs new_light_total (${newLightTotal}), diff=${buyerFuelSum - newLightTotal}`
      );
    }

    if (ym >= BUYER_MIX_MODELS_START_YM && buyerModelSum !== buyerFuelSum) {
      throw new Error(
        `[${EXTRACTOR_TAG}] ${period} ${fileData.path}: desajuste en buyer_mix: sum(by_model)=${buyerModelSum} vs sum(by_fuel)=${buyerFuelSum}`
      );
    }

    let newLightBev = 0;
    let newLightPhev = 0;
    let newLightHybrid = 0;
    for (const row of byBrand) {
      if (
        row.import_status === 'NEW' &&
        (row.segment === 'PASSENGER' || row.segment === 'LIGHT_COMMERCIAL')
      ) {
        if (row.fuel === 'BEV') newLightBev += row.registrations;
        else if (row.fuel === 'PHEV') newLightPhev += row.registrations;
        else if (row.fuel === 'Hybrid') newLightHybrid += row.registrations;
      }
    }

    const monthlyTotal = MonthlyTotalOutputSchema.parse({
      year,
      month,
      new_passenger: newPassenger,
      new_light_commercial: newLightCommercial,
      new_light_total: newLightTotal,
      new_light_bev: newLightBev,
      new_light_phev: newLightPhev,
      new_light_hybrid: newLightHybrid,
      used_passenger: usedPassenger,
      used_light_commercial: usedLightCommercial,
      used_light_total: usedLightTotal,
      heavy_new: heavyNew,
      heavy_used: heavyUsed,
      motorcycles_total: motorcyclesTotal,
    });

    return [
      { name: 'registrations_by_brand', data: byBrand },
      { name: 'registrations_by_model', data: byModel },
      { name: 'heavy_registrations_by_model', data: heavyByModel },
      { name: 'buyer_mix_by_fuel', data: buyerMixByFuel },
      { name: 'buyer_mix_by_model', data: buyerMixByModel },
      { name: 'monthly_totals', data: [monthlyTotal] },
    ];
  }
}

export default new Extractor();
