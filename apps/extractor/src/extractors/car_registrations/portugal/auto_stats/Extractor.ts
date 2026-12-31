import axios, { AxiosError } from 'axios';
import z from 'zod';
import {
  FileData,
  FileOuput,
  MonthDateId,
  MonthExtractor,
} from '../../../../lib';

const EXTRACTOR_TAG = 'portugal/auto_stats';
const BASE_URL = 'https://auto-stats.eu/data/pt';
const FIRST_YEAR = 2023;
const FIRST_MONTH = 12;

const MAX_RETRIES = 4;
const RETRY_BASE_DELAY_MS = 1200;
const REQUEST_TIMEOUT_MS = 30_000;

const USER_AGENT =
  'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';

const NullableNum = z.number().nullable().optional();
const NullableInt = z.number().int().nullable().optional();
const NullableStr = z.string().nullable().optional();

const CarsKpisSchema = z.object({
  month: z.string(),
  total: z.number().int(),
  new: z.number().int(),
  used: z.number().int(),
  petrol: NullableInt,
  diesel: NullableInt,
  hybrid: NullableInt,
  phev: NullableInt,
  bev: NullableInt,
  gas: NullableInt,
  other: NullableInt,
  fuel_total: NullableInt,
  fuel_origin: NullableStr,
  used_petrol: NullableInt,
  used_diesel: NullableInt,
  used_hybrid: NullableInt,
  used_phev: NullableInt,
  used_bev: NullableInt,
  used_gas: NullableInt,
  used_other: NullableInt,
  assoc_total: NullableInt,
  brand_origin: NullableStr,
  ytd: NullableInt,
  ytd_new: NullableInt,
  ytd_used: NullableInt,
  new_share_pct: NullableNum,
  used_share_pct: NullableNum,
  bev_share_pct: NullableNum,
  phev_share_pct: NullableNum,
  hybrid_share_pct: NullableNum,
  diesel_share_pct: NullableNum,
  petrol_share_pct: NullableNum,
  used_bev_share_pct: NullableNum,
  used_phev_share_pct: NullableNum,
  used_hybrid_share_pct: NullableNum,
  used_diesel_share_pct: NullableNum,
  used_petrol_share_pct: NullableNum,
  mom_pct: NullableNum,
  yoy_pct: NullableNum,
});

const CarsMakeSchema = z.object({
  month: z.string().optional(),
  make: z.string().min(1),
  total: z.number().int(),
  prev_year: NullableInt,
  share_pct: NullableNum,
  mom_pct: NullableNum,
  yoy_pct: NullableNum,
  rank: NullableInt,
  rank_change: NullableInt,
});

const CarsPayloadSchema = z.object({
  month: z.string(),
  kpis: CarsKpisSchema,
  makes: z.array(CarsMakeSchema),
});

const VansKpisSchema = z.object({
  month: z.string(),
  total: z.number().int(),
  new: z.number().int(),
  used: NullableInt,
  py_total: NullableInt,
  yoy_pct: NullableNum,
  ytd: NullableInt,
  ytd_new: NullableInt,
  ytd_used: NullableInt,
  new_share_pct: NullableNum,
});

const VansMakeSchema = z.object({
  make: z.string().min(1),
  total: z.number().int(),
  new: NullableInt,
  py_total: NullableInt,
  yoy_pct: NullableNum,
  share_pct: NullableNum,
  rank: NullableInt,
});

const VansPayloadSchema = z.object({
  month: z.string(),
  kpis: VansKpisSchema,
  makes: z.array(VansMakeSchema),
});

const RawPayloadSchema = z.object({
  period: z.string().regex(/^\d{4}-\d{2}$/),
  year: z.number().int(),
  month: z.number().int().min(1).max(12),
  cars_url: z.string().url(),
  vans_url: z.string().url(),
  fetched_at: z.string().min(10),
  cars: CarsPayloadSchema,
  vans: VansPayloadSchema.nullable(),
});

type RawPayload = z.infer<typeof RawPayloadSchema>;

function formatPeriod(dateId: MonthDateId): string {
  return `${dateId.year}-${String(dateId.month).padStart(2, '0')}`;
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function fetchJsonOrNull(
  url: string,
  period: string
): Promise<unknown | null> {
  let lastError: unknown;
  for (let attempt = 1; attempt <= MAX_RETRIES; attempt++) {
    try {
      const res = await axios.get(url, {
        timeout: REQUEST_TIMEOUT_MS,
        headers: {
          accept: 'application/json',
          'user-agent': USER_AGENT,
        },
        validateStatus: (status) => status === 200 || status === 404,
      });
      if (res.status === 404) {
        return null;
      }
      return typeof res.data === 'string' ? JSON.parse(res.data) : res.data;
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
    `[${EXTRACTOR_TAG}] (${period}) Request failed for ${url} after ${MAX_RETRIES} attempts: ${
      lastError instanceof Error ? lastError.message : String(lastError)
    }`
  );
}

class Extractor extends MonthExtractor {
  constructor() {
    super({
      scope: 'portugal',
      topic: 'car_registrations',
      folders: ['car_registrations', 'countries', 'portugal'],
      source: 'auto_stats',
      disabled: false,
      fileext: 'json',
      published_day: 11,
    });
  }

  async download(dateId: MonthDateId): Promise<Buffer | null> {
    const period = formatPeriod(dateId);
    if (
      dateId.year < FIRST_YEAR ||
      (dateId.year === FIRST_YEAR && dateId.month < FIRST_MONTH)
    ) {
      return null;
    }

    const carsUrl = `${BASE_URL}/${period}.json`;
    const vansUrl = `${BASE_URL}/vans/${period}.json`;

    const rawCars = await fetchJsonOrNull(carsUrl, period);
    if (rawCars === null) {
      return null;
    }

    const carsParsed = CarsPayloadSchema.safeParse(rawCars);
    if (!carsParsed.success) {
      throw new Error(
        `[${EXTRACTOR_TAG}] (${period}) Invalid cars JSON from ${carsUrl}: ${carsParsed.error.message}`
      );
    }
    if (carsParsed.data.month !== period) {
      throw new Error(
        `[${EXTRACTOR_TAG}] (${period}) Month mismatch in ${carsUrl}: got "${carsParsed.data.month}"`
      );
    }

    const rawVans = await fetchJsonOrNull(vansUrl, period);
    let vansData: z.infer<typeof VansPayloadSchema> | null = null;
    if (rawVans === null) {
      console.warn(
        `[${EXTRACTOR_TAG}] (${period}) Vans JSON not found at ${vansUrl} (HTTP 404); storing passenger cars only`
      );
    } else {
      const vansParsed = VansPayloadSchema.safeParse(rawVans);
      if (!vansParsed.success) {
        throw new Error(
          `[${EXTRACTOR_TAG}] (${period}) Invalid vans JSON from ${vansUrl}: ${vansParsed.error.message}`
        );
      }
      if (vansParsed.data.month !== period) {
        throw new Error(
          `[${EXTRACTOR_TAG}] (${period}) Month mismatch in ${vansUrl}: got "${vansParsed.data.month}"`
        );
      }
      vansData = vansParsed.data;
    }

    const payload: RawPayload = {
      period,
      year: dateId.year,
      month: dateId.month,
      cars_url: carsUrl,
      vans_url: vansUrl,
      fetched_at: new Date().toISOString(),
      cars: carsParsed.data,
      vans: vansData,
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

    const BrandRowSchema = z
      .object({
        year: z.number().int(),
        month: z.number().int().min(1).max(12),
        vehicle_type: z.enum(['passenger_cars', 'vans']),
        brand: z.string().trim().min(1),
        registrations: z.number().int().nonnegative(),
        prev_year_registrations: z.number().int().nullable(),
        share_pct: z.number().nullable(),
        mom_pct: z.number().nullable(),
        yoy_pct: z.number().nullable(),
        rank: z.number().int().nullable(),
        rank_change: z.number().int().nullable(),
      })
      .strict();

    const FuelRowSchema = z
      .object({
        year: z.number().int(),
        month: z.number().int().min(1).max(12),
        condition: z.enum(['new', 'used_import']),
        fuel: z.enum([
          'petrol',
          'diesel',
          'hybrid',
          'phev',
          'bev',
          'gas',
          'other',
        ]),
        registrations: z.number().int().nonnegative(),
        share_pct: z.number().nullable(),
      })
      .strict();

    const MonthlyTotalSchema = z
      .object({
        year: z.number().int(),
        month: z.number().int().min(1).max(12),
        vehicle_type: z.enum(['passenger_cars', 'vans']),
        total_registrations: z.number().int().nonnegative(),
        new_registrations: z.number().int().nonnegative(),
        used_import_registrations: z.number().int().nonnegative().nullable(),
        ytd_total: z.number().int().nullable(),
        ytd_new: z.number().int().nullable(),
        ytd_used_import: z.number().int().nullable(),
        new_share_pct: z.number().nullable(),
        used_share_pct: z.number().nullable(),
        mom_pct: z.number().nullable(),
        yoy_pct: z.number().nullable(),
        brand_origin: z.string().nullable(),
        fuel_origin: z.string().nullable(),
      })
      .strict();

    const byBrand: z.infer<typeof BrandRowSchema>[] = [];
    const byFuel: z.infer<typeof FuelRowSchema>[] = [];
    const monthlyTotals: z.infer<typeof MonthlyTotalSchema>[] = [];

    const ck = payload.cars.kpis;
    if (ck.new + ck.used !== ck.total) {
      throw new Error(
        `[${EXTRACTOR_TAG}] (${period}) Cars total mismatch in ${fileData.path}: new(${ck.new}) + used(${ck.used}) !== total(${ck.total})`
      );
    }

    monthlyTotals.push(
      MonthlyTotalSchema.parse({
        year: payload.year,
        month: payload.month,
        vehicle_type: 'passenger_cars',
        total_registrations: ck.total,
        new_registrations: ck.new,
        used_import_registrations: ck.used,
        ytd_total: ck.ytd ?? null,
        ytd_new: ck.ytd_new ?? null,
        ytd_used_import: ck.ytd_used ?? null,
        new_share_pct: ck.new_share_pct ?? null,
        used_share_pct: ck.used_share_pct ?? null,
        mom_pct: ck.mom_pct ?? null,
        yoy_pct: ck.yoy_pct ?? null,
        brand_origin: ck.brand_origin ?? null,
        fuel_origin: ck.fuel_origin ?? null,
      })
    );

    if (payload.cars.makes.length === 0) {
      console.warn(
        `[${EXTRACTOR_TAG}] (${period}) Passenger-car brand table missing in source (${payload.cars_url}, brand_origin=${ck.brand_origin ?? 'null'})`
      );
    } else {
      let sumCarsMakes = 0;
      for (const m of payload.cars.makes) {
        sumCarsMakes += m.total;
        byBrand.push(
          BrandRowSchema.parse({
            year: payload.year,
            month: payload.month,
            vehicle_type: 'passenger_cars',
            brand: m.make.trim().toUpperCase(),
            registrations: m.total,
            prev_year_registrations: m.prev_year ?? null,
            share_pct: m.share_pct ?? null,
            mom_pct: m.mom_pct ?? null,
            yoy_pct: m.yoy_pct ?? null,
            rank: m.rank ?? null,
            rank_change: m.rank_change ?? null,
          })
        );
      }
      const diff = Math.abs(sumCarsMakes - ck.new);
      if (diff > 2) {
        throw new Error(
          `[${EXTRACTOR_TAG}] (${period}) Passenger-car makes sum=${sumCarsMakes} !== kpis.new=${ck.new} in ${fileData.path}`
        );
      } else if (diff > 0) {
        console.warn(
          `[${EXTRACTOR_TAG}] (${period}) Passenger-car makes sum=${sumCarsMakes} differs by ${sumCarsMakes - ck.new} from kpis.new=${ck.new} in ${fileData.path} (preserving exact source figures)`
        );
      }
    }

    // New passenger cars by fuel
    if (ck.fuel_total === null || ck.fuel_total === undefined) {
      console.warn(
        `[${EXTRACTOR_TAG}] (${period}) New passenger-car fuel mix missing in source (${payload.cars_url}, fuel_origin=${ck.fuel_origin ?? 'null'})`
      );
    } else {
      const newFuelEntries: Array<{
        fuel: z.infer<typeof FuelRowSchema>['fuel'];
        val: number | null | undefined;
        share: number | null | undefined;
      }> = [
        { fuel: 'petrol', val: ck.petrol, share: ck.petrol_share_pct },
        { fuel: 'diesel', val: ck.diesel, share: ck.diesel_share_pct },
        { fuel: 'hybrid', val: ck.hybrid, share: ck.hybrid_share_pct },
        { fuel: 'phev', val: ck.phev, share: ck.phev_share_pct },
        { fuel: 'bev', val: ck.bev, share: ck.bev_share_pct },
        { fuel: 'gas', val: ck.gas, share: null },
        { fuel: 'other', val: ck.other, share: null },
      ];
      let newFuelSum = 0;
      for (const e of newFuelEntries) {
        if (e.val === null || e.val === undefined) {
          throw new Error(
            `[${EXTRACTOR_TAG}] (${period}) Missing new fuel "${e.fuel}" when fuel_total=${ck.fuel_total} in ${fileData.path}`
          );
        }
        newFuelSum += e.val;
        byFuel.push(
          FuelRowSchema.parse({
            year: payload.year,
            month: payload.month,
            condition: 'new',
            fuel: e.fuel,
            registrations: e.val,
            share_pct: e.share ?? null,
          })
        );
      }
      if (newFuelSum !== ck.fuel_total) {
        throw new Error(
          `[${EXTRACTOR_TAG}] (${period}) New fuel sum=${newFuelSum} !== fuel_total=${ck.fuel_total} in ${fileData.path}`
        );
      }
    }

    // Used-import passenger cars by fuel
    const usedFuelEntries: Array<{
      fuel: z.infer<typeof FuelRowSchema>['fuel'];
      val: number | null | undefined;
      share: number | null | undefined;
    }> = [
      { fuel: 'petrol', val: ck.used_petrol, share: ck.used_petrol_share_pct },
      { fuel: 'diesel', val: ck.used_diesel, share: ck.used_diesel_share_pct },
      { fuel: 'hybrid', val: ck.used_hybrid, share: ck.used_hybrid_share_pct },
      { fuel: 'phev', val: ck.used_phev, share: ck.used_phev_share_pct },
      { fuel: 'bev', val: ck.used_bev, share: ck.used_bev_share_pct },
      { fuel: 'gas', val: ck.used_gas, share: null },
      { fuel: 'other', val: ck.used_other, share: null },
    ];
    const hasUsedFuel = usedFuelEntries.some(
      (e) => e.val !== null && e.val !== undefined
    );
    if (!hasUsedFuel) {
      console.warn(
        `[${EXTRACTOR_TAG}] (${period}) Used-import fuel mix missing in source (${payload.cars_url})`
      );
    } else {
      let usedFuelSum = 0;
      for (const e of usedFuelEntries) {
        if (e.val === null || e.val === undefined) {
          throw new Error(
            `[${EXTRACTOR_TAG}] (${period}) Missing used fuel "${e.fuel}" in ${fileData.path}`
          );
        }
        usedFuelSum += e.val;
        byFuel.push(
          FuelRowSchema.parse({
            year: payload.year,
            month: payload.month,
            condition: 'used_import',
            fuel: e.fuel,
            registrations: e.val,
            share_pct: e.share ?? null,
          })
        );
      }
      if (usedFuelSum !== ck.used) {
        throw new Error(
          `[${EXTRACTOR_TAG}] (${period}) Used-import fuel sum=${usedFuelSum} !== kpis.used=${ck.used} in ${fileData.path}`
        );
      }
    }

    // Vans (Ligeiros de Mercadorias)
    if (payload.vans) {
      const vk = payload.vans.kpis;
      monthlyTotals.push(
        MonthlyTotalSchema.parse({
          year: payload.year,
          month: payload.month,
          vehicle_type: 'vans',
          total_registrations: vk.total,
          new_registrations: vk.new,
          used_import_registrations: vk.used ?? null,
          ytd_total: vk.ytd ?? null,
          ytd_new: vk.ytd_new ?? null,
          ytd_used_import: vk.ytd_used ?? null,
          new_share_pct: vk.new_share_pct ?? null,
          used_share_pct: null,
          mom_pct: null,
          yoy_pct: vk.yoy_pct ?? null,
          brand_origin: null,
          fuel_origin: null,
        })
      );

      if (payload.vans.makes.length === 0) {
        console.warn(
          `[${EXTRACTOR_TAG}] (${period}) Vans brand table missing in source (${payload.vans_url})`
        );
      } else {
        let sumVansMakes = 0;
        for (const m of payload.vans.makes) {
          sumVansMakes += m.total;
          byBrand.push(
            BrandRowSchema.parse({
              year: payload.year,
              month: payload.month,
              vehicle_type: 'vans',
              brand: m.make.trim().toUpperCase(),
              registrations: m.total,
              prev_year_registrations: m.py_total ?? null,
              share_pct: m.share_pct ?? null,
              mom_pct: null,
              yoy_pct: m.yoy_pct ?? null,
              rank: m.rank ?? null,
              rank_change: null,
            })
          );
        }
        const diff = Math.abs(sumVansMakes - vk.new);
        if (diff > 2) {
          throw new Error(
            `[${EXTRACTOR_TAG}] (${period}) Vans makes sum=${sumVansMakes} !== kpis.new=${vk.new} in ${fileData.path}`
          );
        } else if (diff > 0) {
          console.warn(
            `[${EXTRACTOR_TAG}] (${period}) Vans makes sum=${sumVansMakes} differs by ${sumVansMakes - vk.new} from kpis.new=${vk.new} in ${fileData.path} (preserving exact source figures)`
          );
        }
      }
    }

    if (monthlyTotals.length === 0) {
      throw new Error(
        `[${EXTRACTOR_TAG}] (${period}) Empty transform output for ${fileData.path}`
      );
    }

    return [
      { name: 'registrations_by_brand', data: byBrand },
      { name: 'registrations_by_fuel', data: byFuel },
      { name: 'monthly_totals', data: monthlyTotals },
    ];
  }
}

export default new Extractor();
