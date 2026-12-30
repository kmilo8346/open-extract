import axios, { AxiosError } from 'axios';
import z from 'zod';
import {
  FileData,
  FileOuput,
  MonthDateId,
  MonthExtractor,
} from '../../../../lib';

const EXTRACTOR_TAG = 'finland/traficom';
const PXWEB_BASE_URL =
  'https://trafi2.stat.fi/PXWeb/api/v1/en/TraFi/Ensirekisteroinnit';

const TABLE_010 = '010_ensirek_tau_101.px';
const TABLE_040 = '040_ensirek_tau_104.px';
const TABLE_050 = '050_ensirek_tau_105.px';
const TABLE_080 = '080_ensirek_tau_108.px';

const FIRST_AVAILABLE_PERIOD = '2019-01'; // 080 (WLTP CO2) starts 2019M01

const USER_AGENT =
  'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';

const MAX_RETRIES = 5;
const RETRY_BASE_DELAY_MS = 1500;
const REQUEST_SPACING_MS = 250;

const PxVariableMetaSchema = z.object({
  code: z.string(),
  text: z.string(),
  values: z.array(z.string()),
  valueTexts: z.array(z.string()),
});

const PxTableMetaSchema = z.object({
  title: z.string(),
  variables: z.array(PxVariableMetaSchema),
});

const PxListItemSchema = z.object({
  id: z.string(),
  type: z.string(),
  text: z.string(),
  updated: z.string().optional(),
});

const JsonStatDimensionSchema = z.object({
  label: z.string().optional(),
  category: z.object({
    index: z.record(z.string(), z.number().int()),
    label: z.record(z.string(), z.string()),
  }),
});

const JsonStat2Schema = z.object({
  id: z.array(z.string()),
  size: z.array(z.number().int().nonnegative()),
  dimension: z.record(z.string(), JsonStatDimensionSchema),
  value: z.array(z.number().nullable()),
  updated: z.string().optional(),
});

type JsonStat2 = z.infer<typeof JsonStat2Schema>;

const RawPayloadSchema = z.object({
  period: z.string().regex(/^\d{4}-\d{2}$/),
  year: z.number().int(),
  month: z.number().int().min(1).max(12),
  source_url: z.string().url(),
  updated: z.object({
    table_010: z.string().nullable(),
    table_040: z.string().nullable(),
    table_050: z.string().nullable(),
    table_080: z.string().nullable(),
  }),
  brand_fuel_010: JsonStat2Schema,
  region_fuel_010: JsonStat2Schema,
  model_fuel_050: JsonStat2Schema,
  vehicle_class_fuel_040: JsonStat2Schema,
  fuel_co2_080: JsonStat2Schema,
});

type RawPayload = z.infer<typeof RawPayloadSchema>;

const ByBrandOutputSchema = z
  .object({
    year: z.number().int(),
    month: z.number().int().min(1).max(12),
    brand_code: z.string().trim().min(1),
    brand: z.string().trim().min(1),
    driving_power_code: z.string().trim().min(1),
    driving_power: z.string().trim().min(1),
    registrations: z.number().int().positive(),
  })
  .strict();

const ByModelOutputSchema = z
  .object({
    year: z.number().int(),
    month: z.number().int().min(1).max(12),
    brand: z.string().trim().min(1),
    model_code: z.string().trim().min(1),
    model: z.string().trim().min(1),
    driving_power_code: z.string().trim().min(1),
    driving_power: z.string().trim().min(1),
    registrations: z.number().int().positive(),
  })
  .strict();

const ByFuelOutputSchema = z
  .object({
    year: z.number().int(),
    month: z.number().int().min(1).max(12),
    driving_power_code: z.string().trim().min(1),
    driving_power: z.string().trim().min(1),
    registrations: z.number().int().positive(),
    share_pct: z.number().nonnegative(),
    co2_wltp_g_km: z.number().nonnegative().nullable(),
  })
  .strict();

const ByRegionOutputSchema = z
  .object({
    year: z.number().int(),
    month: z.number().int().min(1).max(12),
    region_code: z.string().trim().min(1),
    region: z.string().trim().min(1),
    driving_power_code: z.string().trim().min(1),
    driving_power: z.string().trim().min(1),
    registrations: z.number().int().positive(),
  })
  .strict();

const ByVehicleClassOutputSchema = z
  .object({
    year: z.number().int(),
    month: z.number().int().min(1).max(12),
    vehicle_class_code: z.string().trim().min(1),
    vehicle_class: z.string().trim().min(1),
    driving_power_code: z.string().trim().min(1),
    driving_power: z.string().trim().min(1),
    registrations: z.number().int().positive(),
  })
  .strict();

const MonthlyTotalsOutputSchema = z
  .object({
    year: z.number().int(),
    month: z.number().int().min(1).max(12),
    passenger_cars_total: z.number().int().positive(),
    campervans: z.number().int().nonnegative(),
    passenger_cars_excl_campervans: z.number().int().nonnegative(),
    bev_registrations: z.number().int().nonnegative(),
    bev_share_pct: z.number().nonnegative(),
    phev_registrations: z.number().int().nonnegative(),
    phev_share_pct: z.number().nonnegative(),
    co2_wltp_g_km: z.number().nonnegative().nullable(),
    vans_total: z.number().int().nonnegative(),
    vans_bev: z.number().int().nonnegative(),
    all_vehicles_total: z.number().int().positive(),
  })
  .strict();

const MAX_010_TOLERANCE = 10;

function formatPeriod({ year, month }: MonthDateId): string {
  return `${year}-${String(month).padStart(2, '0')}`;
}

function formatPxMonth({ year, month }: MonthDateId): string {
  return `${year}M${String(month).padStart(2, '0')}`;
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function roundPct(part: number, total: number): number {
  if (total === 0) return 0;
  return Number(((part / total) * 100).toFixed(4));
}

function parseRetryAfterMs(header: unknown): number | null {
  if (typeof header !== 'string' && typeof header !== 'number') return null;
  const raw = String(header).trim();
  if (!raw) return null;
  const seconds = Number(raw);
  if (Number.isFinite(seconds) && seconds >= 0) {
    return Math.ceil(seconds * 1000);
  }
  const dateMs = Date.parse(raw);
  if (!Number.isNaN(dateMs)) {
    return Math.max(0, dateMs - Date.now());
  }
  return null;
}

function orderedCategoryEntries(
  stat: JsonStat2,
  dimId: string,
  period: string,
  context: string
): { code: string; label: string }[] {
  const dim = stat.dimension[dimId];
  if (!dim) {
    throw new Error(
      `[${EXTRACTOR_TAG}] ${period}: dimensión "${dimId}" faltante en ${context} (presentes: ${stat.id.join(', ')})`
    );
  }
  const entries = Object.entries(dim.category.index)
    .sort((a, b) => a[1] - b[1])
    .map(([code]) => ({
      code,
      label: (dim.category.label[code] ?? code).trim(),
    }));

  const expectedDimPos = stat.id.indexOf(dimId);
  if (expectedDimPos === -1 || stat.size[expectedDimPos] !== entries.length) {
    throw new Error(
      `[${EXTRACTOR_TAG}] ${period}: tamaño inconsistente para dimensión "${dimId}" en ${context}`
    );
  }
  return entries;
}

function getValue2D(
  stat: JsonStat2,
  rowDim: string,
  colDim: string,
  rowIdx: number,
  colIdx: number,
  period: string,
  context: string
): number | null {
  const rowPos = stat.id.indexOf(rowDim);
  const colPos = stat.id.indexOf(colDim);
  if (rowPos === -1 || colPos === -1) {
    throw new Error(
      `[${EXTRACTOR_TAG}] ${period}: dimensiones (${rowDim}, ${colDim}) faltantes en ${context}`
    );
  }
  // Ensure all other dimensions have size 1
  for (let i = 0; i < stat.id.length; i++) {
    if (i !== rowPos && i !== colPos && stat.size[i] !== 1) {
      throw new Error(
        `[${EXTRACTOR_TAG}] ${period}: dimensión extra "${stat.id[i]}" con tamaño ${stat.size[i]} en ${context}`
      );
    }
  }
  const strideRow = rowPos < colPos ? stat.size[colPos] : 1;
  const strideCol = colPos < rowPos ? stat.size[rowPos] : 1;
  const flatIdx = rowIdx * strideRow + colIdx * strideCol;
  if (flatIdx < 0 || flatIdx >= stat.value.length) {
    throw new Error(
      `[${EXTRACTOR_TAG}] ${period}: índice fuera de rango (${flatIdx}/${stat.value.length}) en ${context}`
    );
  }
  return stat.value[flatIdx];
}

class Extractor extends MonthExtractor {
  constructor() {
    super({
      scope: 'finland',
      topic: 'car_registrations',
      folders: ['car_registrations', 'countries', 'finland'],
      source: 'traficom',
      disabled: false,
      fileext: 'json',
    });
  }

  private async requestJson<T>(
    method: 'GET' | 'POST',
    url: string,
    period: string,
    body?: unknown
  ): Promise<T> {
    let lastError: unknown;

    for (let attempt = 1; attempt <= MAX_RETRIES; attempt++) {
      try {
        const response = await axios.request<T>({
          method,
          url,
          data: body,
          timeout: 30_000,
          headers: {
            'User-Agent': USER_AGENT,
            Accept: 'application/json',
            ...(method === 'POST' ? { 'Content-Type': 'application/json' } : {}),
          },
        });
        if (attempt > 1) {
          console.warn(
            `[${EXTRACTOR_TAG}] ${period}: ${method} ${url} respondió tras ${attempt} intentos`
          );
        }
        return response.data;
      } catch (err) {
        lastError = err;
        const status = err instanceof AxiosError ? err.response?.status : undefined;
        const retryable =
          status === 429 ||
          status === 408 ||
          (status !== undefined && status >= 500) ||
          status === undefined;

        if (!retryable || attempt === MAX_RETRIES) {
          break;
        }

        const retryAfterMs =
          err instanceof AxiosError
            ? parseRetryAfterMs(err.response?.headers?.['retry-after'])
            : null;
        const delayMs = retryAfterMs ?? RETRY_BASE_DELAY_MS * attempt;
        console.warn(
          `[${EXTRACTOR_TAG}] ${period}: intento ${attempt}/${MAX_RETRIES} falló (${status ?? 'network'}) en ${url}; reintentando en ${delayMs}ms`
        );
        await sleep(delayMs);
      }
    }

    const message =
      lastError instanceof Error ? lastError.message : String(lastError);
    throw new Error(
      `[${EXTRACTOR_TAG}] ${period}: error en ${method} ${url}: ${message}`
    );
  }

  private async queryPxTable(
    table: string,
    query: { code: string; selection: { filter: 'item' | 'all'; values: string[] } }[],
    period: string
  ): Promise<JsonStat2> {
    const url = `${PXWEB_BASE_URL}/${table}`;
    const data = await this.requestJson<unknown>('POST', url, period, {
      query,
      response: { format: 'json-stat2' },
    });
    const parsed = JsonStat2Schema.safeParse(data);
    if (!parsed.success) {
      throw new Error(
        `[${EXTRACTOR_TAG}] ${period}: respuesta json-stat2 inválida en ${url}: ${parsed.error.message}`
      );
    }
    return parsed.data;
  }

  async download(dateId: MonthDateId): Promise<Buffer | null> {
    const { year, month } = dateId;
    const period = formatPeriod(dateId);
    const pxMonth = formatPxMonth(dateId);
    const yearStr = String(year);
    const monthStr = String(month).padStart(2, '0');

    if (period < FIRST_AVAILABLE_PERIOD) {
      return null;
    }

    // 1. Check directory listing for table updated timestamps
    const listRaw = await this.requestJson<unknown>(
      'GET',
      `${PXWEB_BASE_URL}/`,
      period
    );
    const listParsed = z.array(PxListItemSchema).safeParse(listRaw);
    if (!listParsed.success) {
      throw new Error(
        `[${EXTRACTOR_TAG}] ${period}: listado inválido en ${PXWEB_BASE_URL}/: ${listParsed.error.message}`
      );
    }
    const updatedMap = new Map(
      listParsed.data.map((item) => [item.id, item.updated ?? null])
    );

    // 2. Check metadata of the 4 monthly tables to see if period is published in all of them
    const meta010 = PxTableMetaSchema.parse(
      await this.requestJson<unknown>('GET', `${PXWEB_BASE_URL}/${TABLE_010}`, period)
    );
    await sleep(REQUEST_SPACING_MS);
    const meta040 = PxTableMetaSchema.parse(
      await this.requestJson<unknown>('GET', `${PXWEB_BASE_URL}/${TABLE_040}`, period)
    );
    await sleep(REQUEST_SPACING_MS);
    const meta050 = PxTableMetaSchema.parse(
      await this.requestJson<unknown>('GET', `${PXWEB_BASE_URL}/${TABLE_050}`, period)
    );
    await sleep(REQUEST_SPACING_MS);
    const meta080 = PxTableMetaSchema.parse(
      await this.requestJson<unknown>('GET', `${PXWEB_BASE_URL}/${TABLE_080}`, period)
    );

    const requireMetaVar = (
      meta: z.infer<typeof PxTableMetaSchema>,
      varCode: string,
      table: string
    ) => {
      const variable = meta.variables.find((v) => v.code === varCode);
      if (!variable) {
        throw new Error(
          `[${EXTRACTOR_TAG}] ${period}: dimensión "${varCode}" no encontrada en metadata de ${table} (presentes: ${meta.variables.map((v) => v.code).join(', ')})`
        );
      }
      return variable;
    };

    const has010Year = requireMetaVar(meta010, 'Vuosi', TABLE_010).values.includes(
      yearStr
    );
    const has040Month = requireMetaVar(
      meta040,
      'Kuukausi',
      TABLE_040
    ).values.includes(pxMonth);
    const has050Month = requireMetaVar(
      meta050,
      'Kuukausi',
      TABLE_050
    ).values.includes(pxMonth);
    const has080Month = requireMetaVar(
      meta080,
      'Kuukausi',
      TABLE_080
    ).values.includes(pxMonth);

    const publishedFlags = [has010Year, has040Month, has050Month, has080Month];
    if (publishedFlags.every((f) => !f)) {
      return null;
    }
    if (!publishedFlags.every((f) => f)) {
      // One or more tables haven't published this period yet (e.g. during 1st-of-month rollout)
      if (!has040Month && !has050Month && !has080Month) {
        // Year exists in 010 (current year), but month not yet published in 040/050/080
        return null;
      }
      console.warn(
        `[${EXTRACTOR_TAG}] ${period}: publicación parcial en Traficom (010_year=${has010Year}, 040=${has040Month}, 050=${has050Month}, 080=${has080Month}); esperando a que las 4 tablas estén publicadas`
      );
      return null;
    }

    // 3. Query all 5 slices (4 tables, same monthly release)
    await sleep(REQUEST_SPACING_MS);
    const brandFuel010 = await this.queryPxTable(
      TABLE_010,
      [
        { code: 'Maakunta', selection: { filter: 'item', values: ['MA1'] } },
        { code: 'Merkki', selection: { filter: 'all', values: ['*'] } },
        { code: 'Käyttövoima', selection: { filter: 'all', values: ['*'] } },
        { code: 'Vuosi', selection: { filter: 'item', values: [yearStr] } },
        { code: 'Kuukausi', selection: { filter: 'item', values: [monthStr] } },
      ],
      period
    );

    // Verify 010 actually has non-null total for this month
    const makes010 = orderedCategoryEntries(brandFuel010, 'Merkki', period, TABLE_010);
    const fuels010 = orderedCategoryEntries(
      brandFuel010,
      'Käyttövoima',
      period,
      TABLE_010
    );
    const yhMakeIdx = makes010.findIndex((m) => m.code === 'YH');
    const yhFuelIdx = fuels010.findIndex((f) => f.code === 'YH');
    if (yhMakeIdx === -1 || yhFuelIdx === -1) {
      throw new Error(
        `[${EXTRACTOR_TAG}] ${period}: códigos totales YH faltantes en ${TABLE_010}`
      );
    }
    const total010 = getValue2D(
      brandFuel010,
      'Merkki',
      'Käyttövoima',
      yhMakeIdx,
      yhFuelIdx,
      period,
      TABLE_010
    );
    if (total010 === null || total010 === 0) {
      console.warn(
        `[${EXTRACTOR_TAG}] ${period}: ${TABLE_010} aún sin total publicado (${total010}); esperando publicación completa`
      );
      return null;
    }

    await sleep(REQUEST_SPACING_MS);
    const regionFuel010 = await this.queryPxTable(
      TABLE_010,
      [
        { code: 'Maakunta', selection: { filter: 'all', values: ['*'] } },
        { code: 'Merkki', selection: { filter: 'item', values: ['YH'] } },
        { code: 'Käyttövoima', selection: { filter: 'all', values: ['*'] } },
        { code: 'Vuosi', selection: { filter: 'item', values: [yearStr] } },
        { code: 'Kuukausi', selection: { filter: 'item', values: [monthStr] } },
      ],
      period
    );

    await sleep(REQUEST_SPACING_MS);
    const modelFuel050 = await this.queryPxTable(
      TABLE_050,
      [
        { code: 'Alue', selection: { filter: 'item', values: ['MA1'] } },
        { code: 'Mallisarja', selection: { filter: 'all', values: ['*'] } },
        { code: 'Käyttövoima', selection: { filter: 'all', values: ['*'] } },
        { code: 'Kuukausi', selection: { filter: 'item', values: [pxMonth] } },
      ],
      period
    );

    await sleep(REQUEST_SPACING_MS);
    const vehicleClassFuel040 = await this.queryPxTable(
      TABLE_040,
      [
        { code: 'Maakunta', selection: { filter: 'item', values: ['MA1'] } },
        { code: 'Ajoneuvoluokka', selection: { filter: 'all', values: ['*'] } },
        { code: 'Käyttövoima', selection: { filter: 'all', values: ['*'] } },
        { code: 'Kuukausi', selection: { filter: 'item', values: [pxMonth] } },
      ],
      period
    );

    await sleep(REQUEST_SPACING_MS);
    const fuelCo2080 = await this.queryPxTable(
      TABLE_080,
      [
        { code: 'Alue', selection: { filter: 'item', values: ['MA1'] } },
        { code: 'Käyttövoima', selection: { filter: 'all', values: ['*'] } },
        { code: 'Kuukausi', selection: { filter: 'item', values: [pxMonth] } },
        { code: 'Tieto', selection: { filter: 'all', values: ['*'] } },
      ],
      period
    );

    const payload: RawPayload = {
      period,
      year,
      month,
      source_url: `${PXWEB_BASE_URL}/`,
      updated: {
        table_010: updatedMap.get(TABLE_010) ?? brandFuel010.updated ?? null,
        table_040: updatedMap.get(TABLE_040) ?? vehicleClassFuel040.updated ?? null,
        table_050: updatedMap.get(TABLE_050) ?? modelFuel050.updated ?? null,
        table_080: updatedMap.get(TABLE_080) ?? fuelCo2080.updated ?? null,
      },
      brand_fuel_010: brandFuel010,
      region_fuel_010: regionFuel010,
      model_fuel_050: modelFuel050,
      vehicle_class_fuel_040: vehicleClassFuel040,
      fuel_co2_080: fuelCo2080,
    };

    RawPayloadSchema.parse(payload);
    return Buffer.from(JSON.stringify(payload, null, 2), 'utf-8');
  }

  async transform(
    dateId: MonthDateId,
    fileData: FileData
  ): Promise<FileOuput[]> {
    const { year, month } = dateId;
    const period = formatPeriod(dateId);

    let json: unknown;
    try {
      json = JSON.parse(fileData.data.toString('utf-8'));
    } catch (err) {
      throw new Error(
        `[${EXTRACTOR_TAG}] ${period}: archivo JSON inválido (${fileData.path}): ${
          err instanceof Error ? err.message : String(err)
        }`
      );
    }

    const parsed = RawPayloadSchema.safeParse(json);
    if (!parsed.success) {
      throw new Error(
        `[${EXTRACTOR_TAG}] ${period}: payload crudo inválido (${fileData.path}): ${parsed.error.message}`
      );
    }
    const payload = parsed.data;

    if (
      payload.period !== period ||
      payload.year !== year ||
      payload.month !== month
    ) {
      throw new Error(
        `[${EXTRACTOR_TAG}] ${period}: período en archivo (${payload.period}) no coincide con dateId (${period})`
      );
    }

    // 1. registrations_by_brand (from 010)
    const makes010 = orderedCategoryEntries(
      payload.brand_fuel_010,
      'Merkki',
      period,
      TABLE_010
    );
    const fuels010 = orderedCategoryEntries(
      payload.brand_fuel_010,
      'Käyttövoima',
      period,
      TABLE_010
    );
    const yhMakeIdx = makes010.findIndex((m) => m.code === 'YH');
    const yhFuel010Idx = fuels010.findIndex((f) => f.code === 'YH');
    const bevFuel010Idx = fuels010.findIndex((f) => f.code === '04');

    if (yhMakeIdx === -1 || yhFuel010Idx === -1 || bevFuel010Idx === -1) {
      throw new Error(
        `[${EXTRACTOR_TAG}] ${period}: códigos esperados (YH/04) faltantes en ${TABLE_010}`
      );
    }

    const passengerCarsTotal010 =
      getValue2D(
        payload.brand_fuel_010,
        'Merkki',
        'Käyttövoima',
        yhMakeIdx,
        yhFuel010Idx,
        period,
        TABLE_010
      ) ?? 0;
    const bev010 =
      getValue2D(
        payload.brand_fuel_010,
        'Merkki',
        'Käyttövoima',
        yhMakeIdx,
        bevFuel010Idx,
        period,
        TABLE_010
      ) ?? 0;

    if (passengerCarsTotal010 <= 0) {
      throw new Error(
        `[${EXTRACTOR_TAG}] ${period}: total de autos de pasajeros inválido (${passengerCarsTotal010}) en ${TABLE_010}`
      );
    }

    const byBrand: z.infer<typeof ByBrandOutputSchema>[] = [];
    let brandSum = 0;
    for (let mi = 0; mi < makes010.length; mi++) {
      const make = makes010[mi];
      if (make.code === 'YH') continue;
      for (let fi = 0; fi < fuels010.length; fi++) {
        const fuel = fuels010[fi];
        if (fuel.code === 'YH') continue;
        const val =
          getValue2D(
            payload.brand_fuel_010,
            'Merkki',
            'Käyttövoima',
            mi,
            fi,
            period,
            TABLE_010
          ) ?? 0;
        if (val < 0) {
          throw new Error(
            `[${EXTRACTOR_TAG}] ${period}: valor negativo (${val}) en ${TABLE_010} (${make.label}, ${fuel.label})`
          );
        }
        if (val === 0) continue;
        brandSum += val;
        byBrand.push(
          ByBrandOutputSchema.parse({
            year,
            month,
            brand_code: make.code,
            brand: make.label,
            driving_power_code: fuel.code,
            driving_power: fuel.label,
            registrations: val,
          })
        );
      }
    }

    if (brandSum !== passengerCarsTotal010) {
      throw new Error(
        `[${EXTRACTOR_TAG}] ${period}: suma de marcas (${brandSum}) != total autos (${passengerCarsTotal010}) en ${TABLE_010}`
      );
    }

    // 2. registrations_by_region (from 010)
    const regions010 = orderedCategoryEntries(
      payload.region_fuel_010,
      'Maakunta',
      period,
      `${TABLE_010} (regions)`
    );
    const regionFuels010 = orderedCategoryEntries(
      payload.region_fuel_010,
      'Käyttövoima',
      period,
      `${TABLE_010} (regions)`
    );
    const byRegion: z.infer<typeof ByRegionOutputSchema>[] = [];
    let regionSum = 0;
    for (let ri = 0; ri < regions010.length; ri++) {
      const region = regions010[ri];
      if (region.code === 'MA1') continue;
      for (let fi = 0; fi < regionFuels010.length; fi++) {
        const fuel = regionFuels010[fi];
        if (fuel.code === 'YH') continue;
        const val =
          getValue2D(
            payload.region_fuel_010,
            'Maakunta',
            'Käyttövoima',
            ri,
            fi,
            period,
            `${TABLE_010} (regions)`
          ) ?? 0;
        if (val < 0) {
          throw new Error(
            `[${EXTRACTOR_TAG}] ${period}: valor negativo (${val}) en regiones (${region.label}, ${fuel.label})`
          );
        }
        if (val === 0) continue;
        regionSum += val;
        byRegion.push(
          ByRegionOutputSchema.parse({
            year,
            month,
            region_code: region.code,
            region: region.label,
            driving_power_code: fuel.code,
            driving_power: fuel.label,
            registrations: val,
          })
        );
      }
    }

    if (regionSum !== passengerCarsTotal010) {
      throw new Error(
        `[${EXTRACTOR_TAG}] ${period}: suma de regiones (${regionSum}) != total autos (${passengerCarsTotal010}) en ${TABLE_010}`
      );
    }

    // 3. registrations_by_model (from 050)
    const models050 = orderedCategoryEntries(
      payload.model_fuel_050,
      'Mallisarja',
      period,
      TABLE_050
    );
    const fuels050 = orderedCategoryEntries(
      payload.model_fuel_050,
      'Käyttövoima',
      period,
      TABLE_050
    );
    const ssssIdx = models050.findIndex((m) => m.code === 'SSSS');
    const matkModelIdx = models050.findIndex((m) => m.code === 'MATK');
    const yhFuel050Idx = fuels050.findIndex((f) => f.code === 'YH');
    const bevFuel050Idx = fuels050.findIndex((f) => f.code === '04');
    if (ssssIdx === -1 || yhFuel050Idx === -1 || bevFuel050Idx === -1) {
      throw new Error(
        `[${EXTRACTOR_TAG}] ${period}: códigos esperados (SSSS/YH/04) faltantes en ${TABLE_050}`
      );
    }

    const passengerCarsTotal050 =
      getValue2D(
        payload.model_fuel_050,
        'Mallisarja',
        'Käyttövoima',
        ssssIdx,
        yhFuel050Idx,
        period,
        TABLE_050
      ) ?? 0;
    const campervans050 =
      matkModelIdx !== -1
        ? getValue2D(
            payload.model_fuel_050,
            'Mallisarja',
            'Käyttövoima',
            matkModelIdx,
            yhFuel050Idx,
            period,
            TABLE_050
          ) ?? 0
        : 0;
    const bev050 =
      getValue2D(
        payload.model_fuel_050,
        'Mallisarja',
        'Käyttövoima',
        ssssIdx,
        bevFuel050Idx,
        period,
        TABLE_050
      ) ?? 0;

    const diff010Vs050 = Math.abs(passengerCarsTotal050 - passengerCarsTotal010);
    const bevDiff010Vs050 = Math.abs(bev050 - bev010);
    if (
      diff010Vs050 > MAX_010_TOLERANCE ||
      bevDiff010Vs050 > MAX_010_TOLERANCE
    ) {
      throw new Error(
        `[${EXTRACTOR_TAG}] ${period}: desfase excesivo entre ${TABLE_010} (total=${passengerCarsTotal010}, bev=${bev010}) y ${TABLE_050} (total=${passengerCarsTotal050}, bev=${bev050})`
      );
    }
    if (passengerCarsTotal050 !== passengerCarsTotal010 || bev050 !== bev010) {
      console.warn(
        `[${EXTRACTOR_TAG}] ${period}: ligera diferencia en fuente Traficom entre ${TABLE_010} (total=${passengerCarsTotal010}, bev=${bev010}) y ${TABLE_050} (total=${passengerCarsTotal050}, bev=${bev050}); se conservan cifras exactas de cada tabla y se usa ${TABLE_050}/${TABLE_080} como total canónico`
      );
    }

    const byModel: z.infer<typeof ByModelOutputSchema>[] = [];
    let modelSum = 0;
    let currentBrand: string | null = null;

    for (let mi = 0; mi < models050.length; mi++) {
      const entry = models050[mi];
      if (entry.code === 'SSSS') continue;

      // 6-digit numeric codes are brand subtotal headers (e.g. 205500 -> "TESLA MOTORS total")
      if (/^\d{6}$/.test(entry.code)) {
        if (!entry.label.toLowerCase().endsWith(' total')) {
          throw new Error(
            `[${EXTRACTOR_TAG}] ${period}: encabezado de marca inesperado en ${TABLE_050}: ${entry.code} (${entry.label})`
          );
        }
        currentBrand = entry.label.slice(0, -' total'.length).trim();
        continue;
      }

      let brand: string;
      let modelLabel = entry.label;
      if (entry.code === 'MUUT') {
        brand = 'OTHERS';
        modelLabel = 'Others';
      } else if (entry.code === 'MATK') {
        brand = 'CAMPERVANS';
        modelLabel = 'Campervans';
      } else {
        if (!currentBrand) {
          throw new Error(
            `[${EXTRACTOR_TAG}] ${period}: modelo "${entry.label}" (${entry.code}) sin marca previa en ${TABLE_050}`
          );
        }
        brand = currentBrand;
      }

      for (let fi = 0; fi < fuels050.length; fi++) {
        const fuel = fuels050[fi];
        if (fuel.code === 'YH') continue;
        const val =
          getValue2D(
            payload.model_fuel_050,
            'Mallisarja',
            'Käyttövoima',
            mi,
            fi,
            period,
            TABLE_050
          ) ?? 0;
        if (val < 0) {
          throw new Error(
            `[${EXTRACTOR_TAG}] ${period}: valor negativo (${val}) en ${TABLE_050} (${entry.label}, ${fuel.label})`
          );
        }
        if (val === 0) continue;
        modelSum += val;
        byModel.push(
          ByModelOutputSchema.parse({
            year,
            month,
            brand,
            model_code: entry.code,
            model: modelLabel,
            driving_power_code: fuel.code,
            driving_power: fuel.label,
            registrations: val,
          })
        );
      }
    }

    if (modelSum !== passengerCarsTotal050) {
      throw new Error(
        `[${EXTRACTOR_TAG}] ${period}: suma de modelos (${modelSum}) != total autos (${passengerCarsTotal050}) en ${TABLE_050}`
      );
    }

    // 4. registrations_by_fuel (from 080, includes WLTP CO2 g/km)
    const fuels080 = orderedCategoryEntries(
      payload.fuel_co2_080,
      'Käyttövoima',
      period,
      TABLE_080
    );
    const tieto080 = orderedCategoryEntries(
      payload.fuel_co2_080,
      'Tieto',
      period,
      TABLE_080
    );
    const nIdx = tieto080.findIndex((t) => t.code === 'N');
    const co2Idx = tieto080.findIndex((t) => t.code === 'Co2_wltp');
    const yhFuel080Idx = fuels080.findIndex((f) => f.code === 'YH');
    const bevFuel080Idx = fuels080.findIndex((f) => f.code === '04');

    if (nIdx === -1 || co2Idx === -1 || yhFuel080Idx === -1 || bevFuel080Idx === -1) {
      throw new Error(
        `[${EXTRACTOR_TAG}] ${period}: códigos esperados (N/Co2_wltp/YH/04) faltantes en ${TABLE_080}`
      );
    }

    const passengerCarsTotal080 =
      getValue2D(
        payload.fuel_co2_080,
        'Käyttövoima',
        'Tieto',
        yhFuel080Idx,
        nIdx,
        period,
        TABLE_080
      ) ?? 0;
    const overallCo2Wltp = getValue2D(
      payload.fuel_co2_080,
      'Käyttövoima',
      'Tieto',
      yhFuel080Idx,
      co2Idx,
      period,
      TABLE_080
    );
    const bev080 =
      getValue2D(
        payload.fuel_co2_080,
        'Käyttövoima',
        'Tieto',
        bevFuel080Idx,
        nIdx,
        period,
        TABLE_080
      ) ?? 0;

    if (passengerCarsTotal080 !== passengerCarsTotal050 || bev080 !== bev050) {
      throw new Error(
        `[${EXTRACTOR_TAG}] ${period}: desfase entre ${TABLE_050} (total=${passengerCarsTotal050}, bev=${bev050}) y ${TABLE_080} (total=${passengerCarsTotal080}, bev=${bev080})`
      );
    }

    const byFuel: z.infer<typeof ByFuelOutputSchema>[] = [];
    let fuelSum = 0;
    let phevRegistrations = 0;
    for (let fi = 0; fi < fuels080.length; fi++) {
      const fuel = fuels080[fi];
      if (fuel.code === 'YH') continue;
      const val =
        getValue2D(
          payload.fuel_co2_080,
          'Käyttövoima',
          'Tieto',
          fi,
          nIdx,
          period,
          TABLE_080
        ) ?? 0;
      const co2 = getValue2D(
        payload.fuel_co2_080,
        'Käyttövoima',
        'Tieto',
        fi,
        co2Idx,
        period,
        TABLE_080
      );
      if (val < 0) {
        throw new Error(
          `[${EXTRACTOR_TAG}] ${period}: valor negativo (${val}) en ${TABLE_080} (${fuel.label})`
        );
      }
      if (val === 0) continue;
      fuelSum += val;
      if (fuel.code === '39' || fuel.code === '44') {
        phevRegistrations += val;
      }
      byFuel.push(
        ByFuelOutputSchema.parse({
          year,
          month,
          driving_power_code: fuel.code,
          driving_power: fuel.label,
          registrations: val,
          share_pct: roundPct(val, passengerCarsTotal080),
          co2_wltp_g_km: co2,
        })
      );
    }

    if (fuelSum !== passengerCarsTotal080) {
      throw new Error(
        `[${EXTRACTOR_TAG}] ${period}: suma de combustibles (${fuelSum}) != total autos (${passengerCarsTotal080}) en ${TABLE_080}`
      );
    }

    // 5. registrations_by_vehicle_class (from 040)
    const classes040 = orderedCategoryEntries(
      payload.vehicle_class_fuel_040,
      'Ajoneuvoluokka',
      period,
      TABLE_040
    );
    const fuels040 = orderedCategoryEntries(
      payload.vehicle_class_fuel_040,
      'Käyttövoima',
      period,
      TABLE_040
    );
    const yhClassIdx = classes040.findIndex((c) => c.code === 'YH');
    const pcClassIdx = classes040.findIndex((c) => c.code === '01');
    const vanClassIdx = classes040.findIndex((c) => c.code === '02');
    const yhFuel040Idx = fuels040.findIndex((f) => f.code === 'YH');
    const bevFuel040Idx = fuels040.findIndex((f) => f.code === '04');

    if (
      yhClassIdx === -1 ||
      pcClassIdx === -1 ||
      vanClassIdx === -1 ||
      yhFuel040Idx === -1 ||
      bevFuel040Idx === -1
    ) {
      throw new Error(
        `[${EXTRACTOR_TAG}] ${period}: códigos esperados (YH/01/02/04) faltantes en ${TABLE_040}`
      );
    }

    const allVehiclesTotal =
      getValue2D(
        payload.vehicle_class_fuel_040,
        'Ajoneuvoluokka',
        'Käyttövoima',
        yhClassIdx,
        yhFuel040Idx,
        period,
        TABLE_040
      ) ?? 0;
    const passengerCarsTotal040 =
      getValue2D(
        payload.vehicle_class_fuel_040,
        'Ajoneuvoluokka',
        'Käyttövoima',
        pcClassIdx,
        yhFuel040Idx,
        period,
        TABLE_040
      ) ?? 0;
    const bev040 =
      getValue2D(
        payload.vehicle_class_fuel_040,
        'Ajoneuvoluokka',
        'Käyttövoima',
        pcClassIdx,
        bevFuel040Idx,
        period,
        TABLE_040
      ) ?? 0;
    const vansTotal =
      getValue2D(
        payload.vehicle_class_fuel_040,
        'Ajoneuvoluokka',
        'Käyttövoima',
        vanClassIdx,
        yhFuel040Idx,
        period,
        TABLE_040
      ) ?? 0;
    const vansBev =
      getValue2D(
        payload.vehicle_class_fuel_040,
        'Ajoneuvoluokka',
        'Käyttövoima',
        vanClassIdx,
        bevFuel040Idx,
        period,
        TABLE_040
      ) ?? 0;

    const diff040Vs050 = Math.abs(passengerCarsTotal040 - passengerCarsTotal050);
    const bevDiff040Vs050 = Math.abs(bev040 - bev050);
    if (
      diff040Vs050 > MAX_010_TOLERANCE ||
      bevDiff040Vs050 > MAX_010_TOLERANCE
    ) {
      throw new Error(
        `[${EXTRACTOR_TAG}] ${period}: desfase excesivo entre ${TABLE_050} (total=${passengerCarsTotal050}, bev=${bev050}) y ${TABLE_040} (total=${passengerCarsTotal040}, bev=${bev040})`
      );
    }
    if (passengerCarsTotal040 !== passengerCarsTotal050 || bev040 !== bev050) {
      console.warn(
        `[${EXTRACTOR_TAG}] ${period}: ligera diferencia en fuente Traficom entre ${TABLE_050} (total=${passengerCarsTotal050}, bev=${bev050}) y ${TABLE_040} (total=${passengerCarsTotal040}, bev=${bev040}); se conservan cifras exactas de cada tabla y se usa ${TABLE_050}/${TABLE_080} como total canónico`
      );
    }

    const byVehicleClass: z.infer<typeof ByVehicleClassOutputSchema>[] = [];
    let vehicleClassSum = 0;
    for (let ci = 0; ci < classes040.length; ci++) {
      const vc = classes040[ci];
      // YH = Total all vehicles, 00 = subtotal "All automobiles" (01+02+03+04)
      if (vc.code === 'YH' || vc.code === '00') continue;
      for (let fi = 0; fi < fuels040.length; fi++) {
        const fuel = fuels040[fi];
        if (fuel.code === 'YH') continue;
        const val =
          getValue2D(
            payload.vehicle_class_fuel_040,
            'Ajoneuvoluokka',
            'Käyttövoima',
            ci,
            fi,
            period,
            TABLE_040
          ) ?? 0;
        if (val < 0) {
          throw new Error(
            `[${EXTRACTOR_TAG}] ${period}: valor negativo (${val}) en ${TABLE_040} (${vc.label}, ${fuel.label})`
          );
        }
        if (val === 0) continue;
        vehicleClassSum += val;
        byVehicleClass.push(
          ByVehicleClassOutputSchema.parse({
            year,
            month,
            vehicle_class_code: vc.code,
            vehicle_class: vc.label,
            driving_power_code: fuel.code,
            driving_power: fuel.label,
            registrations: val,
          })
        );
      }
    }

    if (vehicleClassSum !== allVehiclesTotal) {
      throw new Error(
        `[${EXTRACTOR_TAG}] ${period}: suma de clases de vehículo (${vehicleClassSum}) != total vehículos (${allVehiclesTotal}) en ${TABLE_040}`
      );
    }

    // 6. monthly_totals (canonical totals and campervans from 050/080)
    const monthlyTotals = [
      MonthlyTotalsOutputSchema.parse({
        year,
        month,
        passenger_cars_total: passengerCarsTotal080,
        campervans: campervans050,
        passenger_cars_excl_campervans: passengerCarsTotal080 - campervans050,
        bev_registrations: bev080,
        bev_share_pct: roundPct(bev080, passengerCarsTotal080),
        phev_registrations: phevRegistrations,
        phev_share_pct: roundPct(phevRegistrations, passengerCarsTotal080),
        co2_wltp_g_km: overallCo2Wltp,
        vans_total: vansTotal,
        vans_bev: vansBev,
        all_vehicles_total: allVehiclesTotal,
      }),
    ];

    if (
      byBrand.length === 0 ||
      byModel.length === 0 ||
      byFuel.length === 0 ||
      byRegion.length === 0 ||
      byVehicleClass.length === 0
    ) {
      throw new Error(
        `[${EXTRACTOR_TAG}] ${period}: alguna tabla quedó vacía (brand=${byBrand.length}, model=${byModel.length}, fuel=${byFuel.length}, region=${byRegion.length}, vehicle_class=${byVehicleClass.length})`
      );
    }

    return [
      { name: 'registrations_by_brand', data: byBrand },
      { name: 'registrations_by_model', data: byModel },
      { name: 'registrations_by_fuel', data: byFuel },
      { name: 'registrations_by_region', data: byRegion },
      { name: 'registrations_by_vehicle_class', data: byVehicleClass },
      { name: 'monthly_totals', data: monthlyTotals },
    ];
  }
}

export default new Extractor();
