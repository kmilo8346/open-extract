import axios, { AxiosError } from 'axios';
import z from 'zod';
import {
  FileData,
  FileOuput,
  MonthDateId,
  MonthExtractor,
} from '../../../../lib';

const EXTRACTOR_TAG = 'ireland/cso';
const RPC_URL = 'https://ws.cso.ie/public/api.jsonrpc';
const USER_AGENT =
  'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';

const FIRST_AVAILABLE_YEAR = 2022;
const FIRST_TEM28_YEAR = 2024;
const MAX_RETRIES = 4;
const RETRY_BASE_DELAY_MS = 1500;
const MAX_DISCLOSURE_DIFF = 5;

const DIM_MONTH = 'TLIST(M1)';
const DIM_STATISTIC = 'STATISTIC';
const DIM_VEHICLE_TYPE = 'C02172V02618';
const DIM_FUEL = 'C01841V02268';
const DIM_MAKE = 'C02437V02947';
const DIM_MODEL = 'C03398V04090';
const DIM_ENGINE_CAPACITY = 'C01836V02262';
const DIM_EMISSION_BAND = 'C02517V03048';
const DIM_COUNTY = 'C01835V02260';

const ALL_CODE = '-';
const ALL_MODELS_CODE = 'ZZZ111';
const OTHER_MODELS_CODE = 'ZZZ001';
const NEW_PRIVATE_CARS_LABEL = 'New Private Cars';

const PREFIX_TO_BRAND: Record<string, string> = {
  ALF: 'Alfa Romeo',
  AUD: 'Audi',
  BMW: 'BMW',
  BYD: 'BYD',
  CIT: 'Citroen',
  CRP: 'Cupra',
  DAC: 'Dacia',
  FIA: 'Fiat',
  FOR: 'Ford',
  HON: 'Honda',
  HYU: 'Hyundai',
  JAG: 'Jaguar',
  JEE: 'Jeep',
  KIA: 'Kia',
  LAR: 'Land Rover',
  LEP: 'Leapmotor',
  LEX: 'Lexus',
  MAZ: 'Mazda',
  MER: 'Mercedes Benz',
  MGA: 'MG',
  MIN: 'Mini',
  MIT: 'Mitsubishi',
  NIS: 'Nissan',
  OPE: 'Opel',
  PEU: 'Peugeot',
  POR: 'Porsche',
  PSR: 'Polestar',
  REN: 'Renault',
  SEA: 'Seat',
  SKO: 'Skoda',
  SMA: 'Smart',
  SSA: 'Ssangyong',
  SUB: 'Subaru',
  SUZ: 'Suzuki',
  TES: 'Tesla',
  TOY: 'Toyota',
  VOL: 'Volkswagen',
  VOO: 'Volvo',
  XNG: 'Xpeng',
  ZZZ: 'Other',
};

const JsonStatDimensionSchema = z.object({
  label: z.string(),
  category: z.object({
    index: z.union([z.array(z.string()), z.record(z.number().int())]),
    label: z.record(z.string()),
  }),
});

const JsonStatDatasetSchema = z.object({
  class: z.literal('dataset'),
  updated: z.string().optional(),
  id: z.array(z.string()),
  size: z.array(z.number().int().nonnegative()),
  dimension: z.record(JsonStatDimensionSchema),
  value: z.union([
    z.array(z.number().nullable()),
    z.record(z.number().nullable()),
  ]),
});

const RpcResponseSchema = z.object({
  jsonrpc: z.literal('2.0'),
  result: JsonStatDatasetSchema.optional(),
  error: z
    .object({
      code: z.number(),
      message: z.string(),
    })
    .optional(),
});

type JsonStatDataset = z.infer<typeof JsonStatDatasetSchema>;

const BrandRawRowSchema = z.object({
  brand_code: z.string().min(1),
  brand: z.string().trim().min(1),
  registrations: z.number().int().nonnegative(),
});

const ModelRawRowSchema = z.object({
  model_code: z.string().min(1),
  make_model: z.string().trim().min(1),
  registrations: z.number().int().nonnegative(),
});

const ModelFuelRawRowSchema = z.object({
  model_code: z.string().min(1),
  make_model: z.string().trim().min(1),
  fuel_code: z.string().min(1),
  fuel: z.string().trim().min(1),
  registrations: z.number().int().nonnegative(),
});

const FuelRawRowSchema = z.object({
  fuel_code: z.string().min(1),
  fuel: z.string().trim().min(1),
  registrations: z.number().int().nonnegative(),
});

const RawPayloadSchema = z.object({
  period: z.string().regex(/^\d{4}-\d{2}$/),
  cso_month: z.string().regex(/^\d{6}$/),
  year: z.number().int(),
  month: z.number().int().min(1).max(12),
  source_url: z.string().url(),
  updated_at: z.string().min(1),
  declared_totals: z.object({
    tem12: z.number().int().nonnegative(),
    tem20: z.number().int().nonnegative(),
    tem24: z.number().int().nonnegative(),
    tem28: z.number().int().nonnegative().nullable(),
  }),
  by_brand: z.array(BrandRawRowSchema),
  by_model: z.array(ModelRawRowSchema),
  by_model_fuel: z.array(ModelFuelRawRowSchema).nullable(),
  by_fuel: z.array(FuelRawRowSchema),
});

type RawPayload = z.infer<typeof RawPayloadSchema>;

const ByBrandOutputSchema = z
  .object({
    year: z.number().int(),
    month: z.number().int().min(1).max(12),
    brand_code: z.string().min(1),
    brand: z.string().trim().min(1),
    registrations: z.number().int().nonnegative(),
    market_share: z.number().nullable(),
  })
  .strict();

const ByModelOutputSchema = z
  .object({
    year: z.number().int(),
    month: z.number().int().min(1).max(12),
    model_code: z.string().min(1),
    brand: z.string().trim().min(1),
    model: z.string().trim().min(1),
    make_model: z.string().trim().min(1),
    registrations: z.number().int().nonnegative(),
    market_share: z.number().nullable(),
  })
  .strict();

const ByModelFuelOutputSchema = z
  .object({
    year: z.number().int(),
    month: z.number().int().min(1).max(12),
    model_code: z.string().min(1),
    brand: z.string().trim().min(1),
    model: z.string().trim().min(1),
    make_model: z.string().trim().min(1),
    fuel_code: z.string().min(1),
    fuel: z.string().trim().min(1),
    registrations: z.number().int().nonnegative(),
  })
  .strict();

const ByFuelOutputSchema = z
  .object({
    year: z.number().int(),
    month: z.number().int().min(1).max(12),
    fuel_code: z.string().min(1),
    fuel: z.string().trim().min(1),
    registrations: z.number().int().nonnegative(),
    market_share: z.number().nullable(),
  })
  .strict();

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function formatPeriod(dateId: MonthDateId): string {
  return `${dateId.year}-${String(dateId.month).padStart(2, '0')}`;
}

function formatCsoMonth(dateId: MonthDateId): string {
  return `${dateId.year}${String(dateId.month).padStart(2, '0')}`;
}

function getCategoryKeys(
  dataset: JsonStatDataset,
  dimId: string,
  period: string,
  matrix: string
): string[] {
  const dim = dataset.dimension[dimId];
  if (!dim) {
    throw new Error(
      `[${EXTRACTOR_TAG}] ${period}: missing dimension ${dimId} in ${matrix} (${RPC_URL})`
    );
  }
  const idx = dim.category.index;
  if (Array.isArray(idx)) {
    return idx;
  }
  return Object.entries(idx)
    .sort((a, b) => a[1] - b[1])
    .map(([key]) => key);
}

function getValueAt(dataset: JsonStatDataset, flatIndex: number): number | null {
  if (Array.isArray(dataset.value)) {
    return dataset.value[flatIndex] ?? null;
  }
  return dataset.value[String(flatIndex)] ?? null;
}

function requireNonNegativeInt(
  val: number | null,
  context: string
): number {
  if (val === null || !Number.isInteger(val) || val < 0) {
    throw new Error(`[${EXTRACTOR_TAG}] ${context}: invalid integer value ${val}`);
  }
  return val;
}

function computeStrides(sizes: number[]): number[] {
  const strides = new Array<number>(sizes.length).fill(1);
  for (let i = sizes.length - 2; i >= 0; i--) {
    strides[i] = strides[i + 1] * sizes[i + 1];
  }
  return strides;
}

function computeMarketShare(registrations: number, total: number): number | null {
  if (total <= 0) {
    return null;
  }
  return Number(((registrations / total) * 100).toFixed(4));
}

function splitBrandAndModel(
  modelCode: string,
  makeModel: string,
  period: string
): { brand: string; model: string } {
  const trimmed = makeModel.trim();
  if (modelCode === OTHER_MODELS_CODE || trimmed.toLowerCase() === 'other') {
    return { brand: 'Other', model: 'Other' };
  }

  const prefixMatch = /^[A-Z]+/.exec(modelCode);
  const prefix = prefixMatch ? prefixMatch[0] : '';
  const mappedBrand = PREFIX_TO_BRAND[prefix];

  if (mappedBrand) {
    let model = trimmed;
    if (prefix === 'LAR') {
      model = trimmed.replace(/^land[\s-]*rover\b\s*/i, '').trim();
    } else if (prefix === 'MGA') {
      model = trimmed.replace(/^mg\s+/i, '').trim();
    } else if (prefix === 'VOL') {
      model = trimmed.replace(/^volks?wagen\b\s*/i, '').trim();
    } else {
      const escaped = mappedBrand
        .replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
        .replace(/\s+/g, '[\\s-]+');
      model = trimmed.replace(new RegExp(`^${escaped}\\b\\s*`, 'i'), '').trim();
    }
    return {
      brand: mappedBrand,
      model: model.length > 0 ? model : trimmed,
    };
  }

  console.warn(
    `[${EXTRACTOR_TAG}] ${period}: unknown CSO model_code prefix "${prefix}" for "${modelCode}" ("${trimmed}") at ${RPC_URL}; falling back to first-token brand split`
  );
  const parts = trimmed.split(/\s+/);
  if (parts.length <= 1) {
    return { brand: trimmed, model: trimmed };
  }
  return {
    brand: parts[0],
    model: parts.slice(1).join(' '),
  };
}

function validateSumAgainstDeclared(
  sum: number,
  declared: number,
  period: string,
  label: string
): void {
  const diff = Math.abs(sum - declared);
  if (diff === 0) {
    return;
  }
  if (diff <= MAX_DISCLOSURE_DIFF) {
    console.warn(
      `[${EXTRACTOR_TAG}] ${period}: ${label} sum=${sum} differs from declared=${declared} by ${diff} (CSO disclosure control) at ${RPC_URL}`
    );
    return;
  }
  throw new Error(
    `[${EXTRACTOR_TAG}] ${period}: ${label} sum=${sum} does not match declared=${declared} (diff=${diff}) at ${RPC_URL}`
  );
}

class Extractor extends MonthExtractor {
  constructor() {
    super({
      scope: 'ireland',
      topic: 'car_registrations',
      folders: ['car_registrations', 'countries', 'ireland'],
      source: 'cso',
      published_day: 10,
      fileext: 'json',
    });
  }

  private async readCsoDataset(
    matrix: string,
    dimensions: Record<string, string[]>,
    period: string
  ): Promise<JsonStatDataset> {
    const dimPayload: Record<string, { category: { index: string[] } }> = {};
    for (const [dimId, codes] of Object.entries(dimensions)) {
      dimPayload[dimId] = { category: { index: codes } };
    }

    const body = {
      jsonrpc: '2.0',
      method: 'PxStat.Data.Cube_API.ReadDataset',
      params: {
        class: 'query',
        id: Object.keys(dimensions),
        dimension: dimPayload,
        extension: {
          matrix,
          language: { code: 'en' },
          format: { type: 'JSON-stat', version: '2.0' },
        },
        version: '2.0',
      },
      id: 1,
    };

    let lastError: unknown;
    for (let attempt = 1; attempt <= MAX_RETRIES; attempt++) {
      try {
        const response = await axios.post(RPC_URL, body, {
          timeout: 30000,
          headers: {
            'Content-Type': 'application/json',
            Accept: 'application/json',
            'User-Agent': USER_AGENT,
          },
        });

        const parsed = RpcResponseSchema.parse(response.data);
        if (parsed.error) {
          throw new Error(
            `[${EXTRACTOR_TAG}] ${period}: CSO RPC error ${parsed.error.code} on ${matrix}: ${parsed.error.message} (${RPC_URL})`
          );
        }
        if (!parsed.result) {
          throw new Error(
            `[${EXTRACTOR_TAG}] ${period}: empty CSO RPC result on ${matrix} (${RPC_URL})`
          );
        }
        return parsed.result;
      } catch (err) {
        lastError = err;
        const status = (err as AxiosError)?.response?.status;
        const retryable =
          status === 429 ||
          (status !== undefined && status >= 500) ||
          status === undefined;
        if (!retryable || attempt === MAX_RETRIES) {
          break;
        }
        const delayMs = RETRY_BASE_DELAY_MS * attempt;
        console.warn(
          `[${EXTRACTOR_TAG}] ${period}: retry ${attempt}/${MAX_RETRIES} for ${matrix} after status=${status ?? 'network'} (${RPC_URL})`
        );
        await sleep(delayMs);
      }
    }

    throw new Error(
      `[${EXTRACTOR_TAG}] ${period}: failed querying ${matrix} at ${RPC_URL}: ${
        lastError instanceof Error ? lastError.message : String(lastError)
      }`
    );
  }

  private parseTem12(
    dataset: JsonStatDataset,
    csoMonth: string,
    period: string
  ): {
    declaredTotal: number;
    byFuel: z.infer<typeof FuelRawRowSchema>[];
  } {
    const months = getCategoryKeys(dataset, DIM_MONTH, period, 'TEM12');
    const monthPos = months.indexOf(csoMonth);
    if (monthPos === -1) {
      throw new Error(
        `[${EXTRACTOR_TAG}] ${period}: month ${csoMonth} missing in TEM12 response (${RPC_URL})`
      );
    }

    const vehicleKeys = getCategoryKeys(
      dataset,
      DIM_VEHICLE_TYPE,
      period,
      'TEM12'
    );
    const vehicleLabels = dataset.dimension[DIM_VEHICLE_TYPE].category.label;
    const carPos = vehicleKeys.findIndex(
      (k) => vehicleLabels[k] === NEW_PRIVATE_CARS_LABEL
    );
    if (carPos === -1) {
      throw new Error(
        `[${EXTRACTOR_TAG}] ${period}: "${NEW_PRIVATE_CARS_LABEL}" missing in TEM12 (${RPC_URL})`
      );
    }

    const fuelKeys = getCategoryKeys(dataset, DIM_FUEL, period, 'TEM12');
    const fuelLabels = dataset.dimension[DIM_FUEL].category.label;
    const allFuelPos = fuelKeys.indexOf(ALL_CODE);
    if (allFuelPos === -1) {
      throw new Error(
        `[${EXTRACTOR_TAG}] ${period}: all-fuels code "${ALL_CODE}" missing in TEM12 (${RPC_URL})`
      );
    }

    const strides = computeStrides(dataset.size);
    const dimIndex = (dimId: string): number => {
      const idx = dataset.id.indexOf(dimId);
      if (idx === -1) {
        throw new Error(
          `[${EXTRACTOR_TAG}] ${period}: dimension ${dimId} missing in TEM12 id list (${RPC_URL})`
        );
      }
      return idx;
    };

    const iMonth = dimIndex(DIM_MONTH);
    const iVeh = dimIndex(DIM_VEHICLE_TYPE);
    const iFuel = dimIndex(DIM_FUEL);

    const flat = (fPos: number) =>
      monthPos * strides[iMonth] + carPos * strides[iVeh] + fPos * strides[iFuel];

    const declaredTotal = requireNonNegativeInt(
      getValueAt(dataset, flat(allFuelPos)),
      `${period} TEM12 total`
    );

    const byFuel: z.infer<typeof FuelRawRowSchema>[] = [];
    for (let fPos = 0; fPos < fuelKeys.length; fPos++) {
      const fuelCode = fuelKeys[fPos];
      if (fuelCode === ALL_CODE) {
        continue;
      }
      const val = getValueAt(dataset, flat(fPos));
      if (val === null || val === 0) {
        continue;
      }
      byFuel.push({
        fuel_code: fuelCode,
        fuel: fuelLabels[fuelCode],
        registrations: requireNonNegativeInt(
          val,
          `${period} TEM12 fuel=${fuelCode}`
        ),
      });
    }

    return { declaredTotal, byFuel };
  }

  private parseTem24(
    dataset: JsonStatDataset,
    csoMonth: string,
    period: string
  ): {
    declaredTotal: number;
    byBrand: z.infer<typeof BrandRawRowSchema>[];
  } {
    const months = getCategoryKeys(dataset, DIM_MONTH, period, 'TEM24');
    const monthPos = months.indexOf(csoMonth);
    if (monthPos === -1) {
      throw new Error(
        `[${EXTRACTOR_TAG}] ${period}: month ${csoMonth} missing in TEM24 response (${RPC_URL})`
      );
    }

    const makeKeys = getCategoryKeys(dataset, DIM_MAKE, period, 'TEM24');
    const makeLabels = dataset.dimension[DIM_MAKE].category.label;
    const allMakePos = makeKeys.indexOf(ALL_CODE);
    if (allMakePos === -1) {
      throw new Error(
        `[${EXTRACTOR_TAG}] ${period}: all-makes code "${ALL_CODE}" missing in TEM24 (${RPC_URL})`
      );
    }

    const strides = computeStrides(dataset.size);
    const iMonth = dataset.id.indexOf(DIM_MONTH);
    const iMake = dataset.id.indexOf(DIM_MAKE);
    if (iMonth === -1 || iMake === -1) {
      throw new Error(
        `[${EXTRACTOR_TAG}] ${period}: missing month/make dimension in TEM24 (${RPC_URL})`
      );
    }

    const flat = (mPos: number) =>
      monthPos * strides[iMonth] + mPos * strides[iMake];

    const declaredTotal = requireNonNegativeInt(
      getValueAt(dataset, flat(allMakePos)),
      `${period} TEM24 total`
    );

    const byBrand: z.infer<typeof BrandRawRowSchema>[] = [];
    for (let mPos = 0; mPos < makeKeys.length; mPos++) {
      const brandCode = makeKeys[mPos];
      if (brandCode === ALL_CODE) {
        continue;
      }
      const val = getValueAt(dataset, flat(mPos));
      if (val === null || val === 0) {
        continue;
      }
      byBrand.push({
        brand_code: brandCode,
        brand: makeLabels[brandCode],
        registrations: requireNonNegativeInt(
          val,
          `${period} TEM24 brand=${brandCode}`
        ),
      });
    }

    return { declaredTotal, byBrand };
  }

  private parseTem20(
    dataset: JsonStatDataset,
    csoMonth: string,
    period: string
  ): {
    declaredTotal: number;
    byModel: z.infer<typeof ModelRawRowSchema>[];
  } {
    const months = getCategoryKeys(dataset, DIM_MONTH, period, 'TEM20');
    const monthPos = months.indexOf(csoMonth);
    if (monthPos === -1) {
      throw new Error(
        `[${EXTRACTOR_TAG}] ${period}: month ${csoMonth} missing in TEM20 response (${RPC_URL})`
      );
    }

    const modelKeys = getCategoryKeys(dataset, DIM_MODEL, period, 'TEM20');
    const modelLabels = dataset.dimension[DIM_MODEL].category.label;
    const allModelPos = modelKeys.indexOf(ALL_MODELS_CODE);
    if (allModelPos === -1) {
      throw new Error(
        `[${EXTRACTOR_TAG}] ${period}: all-models code "${ALL_MODELS_CODE}" missing in TEM20 (${RPC_URL})`
      );
    }

    const strides = computeStrides(dataset.size);
    const iMonth = dataset.id.indexOf(DIM_MONTH);
    const iModel = dataset.id.indexOf(DIM_MODEL);
    if (iMonth === -1 || iModel === -1) {
      throw new Error(
        `[${EXTRACTOR_TAG}] ${period}: missing month/model dimension in TEM20 (${RPC_URL})`
      );
    }

    const flat = (mPos: number) =>
      monthPos * strides[iMonth] + mPos * strides[iModel];

    const declaredTotal = requireNonNegativeInt(
      getValueAt(dataset, flat(allModelPos)),
      `${period} TEM20 total`
    );

    const byModel: z.infer<typeof ModelRawRowSchema>[] = [];
    for (let mPos = 0; mPos < modelKeys.length; mPos++) {
      const modelCode = modelKeys[mPos];
      if (modelCode === ALL_MODELS_CODE) {
        continue;
      }
      const val = getValueAt(dataset, flat(mPos));
      if (val === null || val === 0) {
        continue;
      }
      byModel.push({
        model_code: modelCode,
        make_model: modelLabels[modelCode],
        registrations: requireNonNegativeInt(
          val,
          `${period} TEM20 model=${modelCode}`
        ),
      });
    }

    return { declaredTotal, byModel };
  }

  private parseTem28(
    dataset: JsonStatDataset,
    csoMonth: string,
    period: string
  ): {
    declaredTotal: number;
    byModelFuel: z.infer<typeof ModelFuelRawRowSchema>[];
  } {
    const months = getCategoryKeys(dataset, DIM_MONTH, period, 'TEM28');
    const monthPos = months.indexOf(csoMonth);
    if (monthPos === -1) {
      throw new Error(
        `[${EXTRACTOR_TAG}] ${period}: month ${csoMonth} missing in TEM28 response (${RPC_URL})`
      );
    }

    const fuelKeys = getCategoryKeys(dataset, DIM_FUEL, period, 'TEM28');
    const fuelLabels = dataset.dimension[DIM_FUEL].category.label;
    const allFuelPos = fuelKeys.indexOf(ALL_CODE);

    const modelKeys = getCategoryKeys(dataset, DIM_MODEL, period, 'TEM28');
    const modelLabels = dataset.dimension[DIM_MODEL].category.label;
    const allModelPos = modelKeys.indexOf(ALL_MODELS_CODE);

    if (allFuelPos === -1 || allModelPos === -1) {
      throw new Error(
        `[${EXTRACTOR_TAG}] ${period}: missing total codes in TEM28 (${RPC_URL})`
      );
    }

    const strides = computeStrides(dataset.size);
    const iMonth = dataset.id.indexOf(DIM_MONTH);
    const iFuel = dataset.id.indexOf(DIM_FUEL);
    const iModel = dataset.id.indexOf(DIM_MODEL);
    if (iMonth === -1 || iFuel === -1 || iModel === -1) {
      throw new Error(
        `[${EXTRACTOR_TAG}] ${period}: missing month/fuel/model dimension in TEM28 (${RPC_URL})`
      );
    }

    const flat = (fPos: number, mPos: number) =>
      monthPos * strides[iMonth] + fPos * strides[iFuel] + mPos * strides[iModel];

    const declaredTotal = requireNonNegativeInt(
      getValueAt(dataset, flat(allFuelPos, allModelPos)),
      `${period} TEM28 total`
    );

    const byModelFuel: z.infer<typeof ModelFuelRawRowSchema>[] = [];
    for (let fPos = 0; fPos < fuelKeys.length; fPos++) {
      const fuelCode = fuelKeys[fPos];
      if (fuelCode === ALL_CODE) {
        continue;
      }
      for (let mPos = 0; mPos < modelKeys.length; mPos++) {
        const modelCode = modelKeys[mPos];
        if (modelCode === ALL_MODELS_CODE) {
          continue;
        }
        const val = getValueAt(dataset, flat(fPos, mPos));
        if (val === null || val === 0) {
          continue;
        }
        byModelFuel.push({
          model_code: modelCode,
          make_model: modelLabels[modelCode],
          fuel_code: fuelCode,
          fuel: fuelLabels[fuelCode],
          registrations: requireNonNegativeInt(
            val,
            `${period} TEM28 model=${modelCode} fuel=${fuelCode}`
          ),
        });
      }
    }

    return { declaredTotal, byModelFuel };
  }

  async download(dateId: MonthDateId): Promise<Buffer | null> {
    const period = formatPeriod(dateId);
    const csoMonth = formatCsoMonth(dateId);

    if (dateId.year < FIRST_AVAILABLE_YEAR) {
      console.warn(
        `[${EXTRACTOR_TAG}] ${period}: period precedes ${FIRST_AVAILABLE_YEAR}-01 (TEM24 start)`
      );
      return null;
    }

    // Check TEM12 first to detect unpublished months cleanly
    const tem12Dataset = await this.readCsoDataset(
      'TEM12',
      { [DIM_MONTH]: [csoMonth] },
      period
    );
    const tem12Months = getCategoryKeys(
      tem12Dataset,
      DIM_MONTH,
      period,
      'TEM12'
    );
    if (!tem12Months.includes(csoMonth)) {
      return null;
    }

    const tem12 = this.parseTem12(tem12Dataset, csoMonth, period);
    if (tem12.declaredTotal === 0 && tem12.byFuel.length === 0) {
      return null;
    }

    const [tem24Dataset, tem20Dataset, tem28Dataset] = await Promise.all([
      this.readCsoDataset(
        'TEM24',
        {
          [DIM_MONTH]: [csoMonth],
          [DIM_ENGINE_CAPACITY]: [ALL_CODE],
          [DIM_EMISSION_BAND]: [ALL_CODE],
          [DIM_COUNTY]: [ALL_CODE],
        },
        period
      ),
      this.readCsoDataset(
        'TEM20',
        {
          [DIM_MONTH]: [csoMonth],
          [DIM_STATISTIC]: ['TEM20C01'],
        },
        period
      ),
      dateId.year >= FIRST_TEM28_YEAR
        ? this.readCsoDataset('TEM28', { [DIM_MONTH]: [csoMonth] }, period)
        : Promise.resolve(null),
    ]);

    const tem24 = this.parseTem24(tem24Dataset, csoMonth, period);
    const tem20 = this.parseTem20(tem20Dataset, csoMonth, period);
    const tem28 = tem28Dataset
      ? this.parseTem28(tem28Dataset, csoMonth, period)
      : null;

    const payload: RawPayload = {
      period,
      cso_month: csoMonth,
      year: dateId.year,
      month: dateId.month,
      source_url: RPC_URL,
      updated_at: tem12Dataset.updated ?? new Date().toISOString(),
      declared_totals: {
        tem12: tem12.declaredTotal,
        tem20: tem20.declaredTotal,
        tem24: tem24.declaredTotal,
        tem28: tem28 ? tem28.declaredTotal : null,
      },
      by_brand: tem24.byBrand,
      by_model: tem20.byModel,
      by_model_fuel: tem28 ? tem28.byModelFuel : null,
      by_fuel: tem12.byFuel,
    };

    RawPayloadSchema.parse(payload);
    return Buffer.from(JSON.stringify(payload, null, 2), 'utf-8');
  }

  async transform(
    dateId: MonthDateId,
    fileData: FileData
  ): Promise<FileOuput[]> {
    const period = formatPeriod(dateId);
    const raw = RawPayloadSchema.parse(
      JSON.parse(fileData.data.toString('utf-8'))
    );

    if (raw.year !== dateId.year || raw.month !== dateId.month) {
      throw new Error(
        `[${EXTRACTOR_TAG}] ${period}: raw payload period ${raw.period} does not match expected ${period} (${fileData.path})`
      );
    }

    const total = raw.declared_totals.tem12;
    if (total <= 0) {
      throw new Error(
        `[${EXTRACTOR_TAG}] ${period}: declared total is ${total} (${fileData.path})`
      );
    }

    validateSumAgainstDeclared(
      raw.declared_totals.tem24,
      total,
      period,
      'TEM24 declared vs TEM12 declared'
    );
    validateSumAgainstDeclared(
      raw.declared_totals.tem20,
      total,
      period,
      'TEM20 declared vs TEM12 declared'
    );
    if (raw.declared_totals.tem28 !== null) {
      validateSumAgainstDeclared(
        raw.declared_totals.tem28,
        total,
        period,
        'TEM28 declared vs TEM12 declared'
      );
    }

    if (raw.by_brand.length === 0) {
      throw new Error(
        `[${EXTRACTOR_TAG}] ${period}: by_brand is empty (${fileData.path})`
      );
    }
    if (raw.by_model.length === 0) {
      throw new Error(
        `[${EXTRACTOR_TAG}] ${period}: by_model is empty (${fileData.path})`
      );
    }
    if (raw.by_fuel.length === 0) {
      throw new Error(
        `[${EXTRACTOR_TAG}] ${period}: by_fuel is empty (${fileData.path})`
      );
    }

    const brandSum = raw.by_brand.reduce((acc, r) => acc + r.registrations, 0);
    validateSumAgainstDeclared(
      brandSum,
      raw.declared_totals.tem24,
      period,
      'by_brand'
    );

    const modelSum = raw.by_model.reduce((acc, r) => acc + r.registrations, 0);
    validateSumAgainstDeclared(
      modelSum,
      raw.declared_totals.tem20,
      period,
      'by_model'
    );

    const fuelSum = raw.by_fuel.reduce((acc, r) => acc + r.registrations, 0);
    validateSumAgainstDeclared(
      fuelSum,
      raw.declared_totals.tem12,
      period,
      'by_fuel'
    );

    const byBrand = raw.by_brand.map((row) =>
      ByBrandOutputSchema.parse({
        year: dateId.year,
        month: dateId.month,
        brand_code: row.brand_code,
        brand: row.brand,
        registrations: row.registrations,
        market_share: computeMarketShare(
          row.registrations,
          raw.declared_totals.tem24
        ),
      })
    );

    const byModel = raw.by_model.map((row) => {
      const { brand, model } = splitBrandAndModel(
        row.model_code,
        row.make_model,
        period
      );
      return ByModelOutputSchema.parse({
        year: dateId.year,
        month: dateId.month,
        model_code: row.model_code,
        brand,
        model,
        make_model: row.make_model,
        registrations: row.registrations,
        market_share: computeMarketShare(
          row.registrations,
          raw.declared_totals.tem20
        ),
      });
    });

    const byFuel = raw.by_fuel.map((row) =>
      ByFuelOutputSchema.parse({
        year: dateId.year,
        month: dateId.month,
        fuel_code: row.fuel_code,
        fuel: row.fuel,
        registrations: row.registrations,
        market_share: computeMarketShare(
          row.registrations,
          raw.declared_totals.tem12
        ),
      })
    );

    const outputs: FileOuput[] = [
      {
        name: 'registrations_by_brand',
        data: byBrand,
      },
      {
        name: 'registrations_by_model',
        data: byModel,
      },
      {
        name: 'registrations_by_fuel',
        data: byFuel,
      },
    ];

    if (raw.by_model_fuel !== null) {
      if (raw.by_model_fuel.length === 0) {
        throw new Error(
          `[${EXTRACTOR_TAG}] ${period}: by_model_fuel is empty (${fileData.path})`
        );
      }
      const modelFuelSum = raw.by_model_fuel.reduce(
        (acc, r) => acc + r.registrations,
        0
      );
      validateSumAgainstDeclared(
        modelFuelSum,
        raw.declared_totals.tem28 ?? total,
        period,
        'by_model_fuel'
      );

      const byModelFuel = raw.by_model_fuel.map((row) => {
        const { brand, model } = splitBrandAndModel(
          row.model_code,
          row.make_model,
          period
        );
        return ByModelFuelOutputSchema.parse({
          year: dateId.year,
          month: dateId.month,
          model_code: row.model_code,
          brand,
          model,
          make_model: row.make_model,
          fuel_code: row.fuel_code,
          fuel: row.fuel,
          registrations: row.registrations,
        });
      });

      outputs.push({
        name: 'registrations_by_model_fuel',
        data: byModelFuel,
      });
    }

    return outputs;
  }
}

export default new Extractor();
