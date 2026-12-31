import AdmZip from 'adm-zip';
import axios, { AxiosError } from 'axios';
import Papa from 'papaparse';
import z from 'zod';
import {
  FileData,
  FileOuput,
  MonthDateId,
  MonthExtractor,
} from '../../../../lib';

const EXTRACTOR_TAG = 'singapore/lta';
const FIRST_AVAILABLE_PERIOD = '2016-01';
const IMPORTER_TYPE_START_PERIOD = '2023-01';

const USER_AGENT =
  'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';
const MAX_RETRIES = 4;
const RETRY_BASE_DELAY_MS = 1500;

interface DatasetSpec {
  id: 'm03' | 'm02' | 'm08' | 'm09' | 'm05';
  url: string;
  csvSuffix: string;
  requiredHeaders: readonly string[];
}

const DATASETS: Record<DatasetSpec['id'], DatasetSpec> = {
  m03: {
    id: 'm03',
    url: 'https://datamall.lta.gov.sg/content/dam/datamall/datasets/Facts_Figures/Vehicle%20Registration/Monthly%20New%20Registration%20of%20Cars%20by%20Make.zip',
    csvSuffix: 'M03-Car_Regn_by_make.csv',
    requiredHeaders: [
      'month',
      'make',
      'importer_type',
      'fuel_type',
      'vehicle_type',
      'number',
    ],
  },
  m02: {
    id: 'm02',
    url: 'https://datamall.lta.gov.sg/content/dam/datamall/datasets/Facts_Figures/Vehicle%20Registration/Monthly%20New%20Registration%20of%20Motor%20Vehicles%20by%20Vehicle%20Quota%20Categories.zip',
    csvSuffix: 'M02-New_Reg_by_Quota.csv',
    requiredHeaders: ['month', 'category', 'number'],
  },
  m08: {
    id: 'm08',
    url: 'https://datamall.lta.gov.sg/content/dam/datamall/datasets/Facts_Figures/Vehicle%20Registration/Monthly%20New%20Registration%20of%20Goods%20Vehicles%20%26%20Buses%20by%20Make.zip',
    csvSuffix: 'M08-CVS_Regn_by_make.csv',
    requiredHeaders: ['month', 'make', 'fuel_type', 'vehicle_type', 'number'],
  },
  m09: {
    id: 'm09',
    url: 'https://datamall.lta.gov.sg/content/dam/datamall/datasets/Facts_Figures/Vehicle%20Population/Monthly%20Motor%20Vehicle%20Population%20Statistics%20by%20Type%20of%20Fuel%20Used.zip',
    csvSuffix: 'M09-Vehs_by_Fuel_Type.csv',
    requiredHeaders: ['month', 'category', 'type', 'number'],
  },
  m05: {
    id: 'm05',
    url: 'https://datamall.lta.gov.sg/content/dam/datamall/datasets/Facts_Figures/Vehicle%20Registration/Monthly%20De-Registered%20Motor%20Vehicles%20under%20Vehicle%20Quota%20System%20(VQS).zip',
    csvSuffix: 'M05-Dereg_by_Quota.csv',
    requiredHeaders: ['month', 'category', 'number'],
  },
};

type FuelGroup =
  | 'BEV'
  | 'PHEV'
  | 'HEV'
  | 'PETROL'
  | 'DIESEL'
  | 'CNG'
  | 'OTHER';

const FUEL_TYPE_TO_GROUP: Record<string, FuelGroup> = {
  Electric: 'BEV',
  'Petrol-Electric (Plug-In)': 'PHEV',
  'Diesel-Electric (Plug-In)': 'PHEV',
  'Petrol-Electric': 'HEV',
  'Diesel-Electric': 'HEV',
  Petrol: 'PETROL',
  Diesel: 'DIESEL',
  CNG: 'CNG',
  'Petrol-CNG': 'CNG',
  Others: 'OTHER',
};

const KNOWN_IMPORTER_TYPES = new Set(['AMD', 'PI']);

const KNOWN_CAR_VEHICLE_TYPES = new Set([
  'Hatchback',
  'Sedan',
  'Sports Utility Vehicle',
  'Multi-purpose Vehicle',
  'Station-wagon',
  'Multi-purpose Vehicle/Station-wagon',
  'Coupe/ Convertible',
]);

const KNOWN_CVS_VEHICLE_TYPES = new Set([
  'Buses',
  'Goods cum Passenger Vehicles',
  'Heavy Goods Vehicles',
  'Light Goods Vehicles',
  'Very Heavy Goods Vehicles',
]);

const KNOWN_M02_CATEGORIES = new Set([
  'Category A',
  'Category B',
  'Category C',
  'Category C-ETS',
  'Category D',
  'Taxis',
  'Vehicles Exempted From VQS',
]);

const KNOWN_M05_CATEGORIES = new Set([
  'Category A',
  'Category B',
  'Category C',
  'Category D',
  'Taxis',
  'Vehicles Exempted From VQS',
]);

const KNOWN_M09_CATEGORIES = new Set([
  'Cars',
  'Taxis',
  'Motor-cycles',
  'Goods & Other Vehicles',
  'Buses',
]);

type CsvRow = Record<string, string>;

interface CachedDataset {
  rowsByMonth: Map<string, CsvRow[]>;
  latestMonth: string;
}

interface RawMonthlyPayload {
  source: 'lta_datamall';
  period: string;
  m03_cars_by_make: CsvRow[];
  m02_new_reg_by_quota: CsvRow[];
  m08_cvs_by_make: CsvRow[];
  m09_population_by_fuel: CsvRow[];
  m05_dereg_by_quota: CsvRow[];
}

const CarRegistrationSchema = z
  .object({
    year: z.number().int(),
    month: z.number().int().min(1).max(12),
    brand: z.string().trim().min(1),
    importer_type: z.enum(['AMD', 'PI']).nullable(),
    fuel_group: z.enum(['BEV', 'PHEV', 'HEV', 'PETROL', 'DIESEL', 'OTHER']),
    fuel_type: z.string().trim().min(1),
    vehicle_type: z.string().trim().min(1),
    registrations: z.number().int().positive(),
  })
  .strict();

const QuotaRegistrationSchema = z
  .object({
    year: z.number().int(),
    month: z.number().int().min(1).max(12),
    category: z.string().trim().min(1),
    registrations: z.number().int().nonnegative(),
  })
  .strict();

const CvsRegistrationSchema = z
  .object({
    year: z.number().int(),
    month: z.number().int().min(1).max(12),
    brand: z.string().trim().min(1),
    fuel_group: z.enum(['BEV', 'PHEV', 'HEV', 'PETROL', 'DIESEL', 'OTHER']),
    fuel_type: z.string().trim().min(1),
    vehicle_type: z.string().trim().min(1),
    registrations: z.number().int().positive(),
  })
  .strict();

const VehiclePopulationSchema = z
  .object({
    year: z.number().int(),
    month: z.number().int().min(1).max(12),
    category: z.string().trim().min(1),
    fuel_group: z.enum([
      'BEV',
      'PHEV',
      'HEV',
      'PETROL',
      'DIESEL',
      'CNG',
      'OTHER',
    ]),
    fuel_type: z.string().trim().min(1),
    population: z.number().int().nonnegative(),
  })
  .strict();

const QuotaDeregistrationSchema = z
  .object({
    year: z.number().int(),
    month: z.number().int().min(1).max(12),
    category: z.string().trim().min(1),
    deregistrations: z.number().int().nonnegative(),
  })
  .strict();

function formatPeriod(year: number, month: number): string {
  return `${year}-${month.toString().padStart(2, '0')}`;
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function isRetryableError(err: unknown): boolean {
  if (!axios.isAxiosError(err)) return false;
  const status = (err as AxiosError).response?.status;
  if (!status) return true;
  return status === 429 || status >= 500;
}

async function downloadBufferWithRetry(
  url: string,
  period: string
): Promise<Buffer> {
  let lastError: unknown;
  for (let attempt = 1; attempt <= MAX_RETRIES; attempt++) {
    try {
      const response = await axios.get<ArrayBuffer>(url, {
        responseType: 'arraybuffer',
        timeout: 60_000,
        headers: {
          'User-Agent': USER_AGENT,
        },
      });
      const buf = Buffer.from(response.data);
      if (buf.length === 0) {
        throw new Error('empty response body');
      }
      return buf;
    } catch (err) {
      lastError = err;
      if (!isRetryableError(err) || attempt === MAX_RETRIES) {
        break;
      }
      const delayMs = RETRY_BASE_DELAY_MS * Math.pow(2, attempt - 1);
      console.warn(
        `[${EXTRACTOR_TAG}] ${period} intento ${attempt}/${MAX_RETRIES} falló en ${url}, reintentando en ${delayMs}ms`
      );
      await sleep(delayMs);
    }
  }
  const msg =
    lastError instanceof Error ? lastError.message : String(lastError);
  throw new Error(
    `[${EXTRACTOR_TAG}] ${period} error descargando ${url}: ${msg}`
  );
}

function parseZipCsvDataset(
  spec: DatasetSpec,
  zipBuf: Buffer,
  period: string
): CachedDataset {
  let zip: AdmZip;
  try {
    zip = new AdmZip(zipBuf);
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    throw new Error(
      `[${EXTRACTOR_TAG}] ${period} ZIP inválido en ${spec.url}: ${msg}`
    );
  }

  const entry = zip
    .getEntries()
    .find((e) => !e.isDirectory && e.entryName.endsWith(spec.csvSuffix));
  if (!entry) {
    const entries = zip.getEntries().map((e) => e.entryName);
    throw new Error(
      `[${EXTRACTOR_TAG}] ${period} no se encontró "${spec.csvSuffix}" en ${spec.url} (entradas: ${entries.join(', ')})`
    );
  }

  const csvText = entry.getData().toString('utf-8').replace(/^\uFEFF/, '');
  const parsed = Papa.parse<CsvRow>(csvText, {
    header: true,
    skipEmptyLines: 'greedy',
    dynamicTyping: false,
  });

  if (parsed.errors.length > 0) {
    const first = parsed.errors[0];
    throw new Error(
      `[${EXTRACTOR_TAG}] ${period} error parseando CSV ${spec.csvSuffix} (${spec.url}): ${first.message} (fila ${first.row})`
    );
  }

  const fields = parsed.meta.fields ?? [];
  const missingHeaders = spec.requiredHeaders.filter((h) => !fields.includes(h));
  if (missingHeaders.length > 0) {
    throw new Error(
      `[${EXTRACTOR_TAG}] ${period} faltan columnas en ${spec.csvSuffix} (${spec.url}): ${missingHeaders.join(', ')} (encontradas: ${fields.join(', ')})`
    );
  }

  const rowsByMonth = new Map<string, CsvRow[]>();
  let latestMonth = '';

  for (const row of parsed.data) {
    const m = (row['month'] ?? '').trim();
    if (!/^\d{4}-\d{2}$/.test(m)) {
      throw new Error(
        `[${EXTRACTOR_TAG}] ${period} valor de month inválido en ${spec.csvSuffix} (${spec.url}): "${m}"`
      );
    }
    let bucket = rowsByMonth.get(m);
    if (!bucket) {
      bucket = [];
      rowsByMonth.set(m, bucket);
    }
    bucket.push(row);
    if (m > latestMonth) {
      latestMonth = m;
    }
  }

  if (!latestMonth) {
    throw new Error(
      `[${EXTRACTOR_TAG}] ${period} CSV vacío en ${spec.csvSuffix} (${spec.url})`
    );
  }

  return { rowsByMonth, latestMonth };
}

function parseCount(
  raw: string | undefined,
  context: string,
  allowCommas = false
): number {
  const trimmed = (raw ?? '').trim();
  if (trimmed === '' || trimmed === '-') {
    return 0;
  }
  if (/^\d+$/.test(trimmed)) {
    return Number(trimmed);
  }
  if (allowCommas && /^\d{1,3}(,\d{3})+$/.test(trimmed)) {
    return Number(trimmed.replace(/,/g, ''));
  }
  throw new Error(`${context} valor numérico inválido: "${raw}"`);
}

function mapFuelGroup(fuelType: string, context: string): FuelGroup {
  const group = FUEL_TYPE_TO_GROUP[fuelType];
  if (!group) {
    throw new Error(`${context} fuel_type desconocido: "${fuelType}"`);
  }
  return group;
}

class Extractor extends MonthExtractor {
  private datasetCache = new Map<DatasetSpec['id'], CachedDataset>();

  constructor() {
    super({
      scope: 'singapore',
      topic: 'car_registrations',
      folders: ['car_registrations', 'countries', 'singapore'],
      source: 'lta',
      fileext: 'json',
    });
  }

  private async loadDataset(
    id: DatasetSpec['id'],
    period: string
  ): Promise<CachedDataset> {
    const cached = this.datasetCache.get(id);
    if (cached) return cached;

    const spec = DATASETS[id];
    const zipBuf = await downloadBufferWithRetry(spec.url, period);
    const parsed = parseZipCsvDataset(spec, zipBuf, period);
    this.datasetCache.set(id, parsed);
    return parsed;
  }

  async download(dateId: MonthDateId): Promise<Buffer | null> {
    const period = formatPeriod(dateId.year, dateId.month);

    if (period < FIRST_AVAILABLE_PERIOD) {
      return null;
    }

    const m03 = await this.loadDataset('m03', period);
    const m03Rows = m03.rowsByMonth.get(period);
    if (!m03Rows) {
      if (period > m03.latestMonth) {
        return null;
      }
      throw new Error(
        `[${EXTRACTOR_TAG}] ${period} hueco inesperado en M03 (${DATASETS.m03.url}): último mes publicado ${m03.latestMonth}`
      );
    }

    const [m02, m08, m09, m05] = await Promise.all([
      this.loadDataset('m02', period),
      this.loadDataset('m08', period),
      this.loadDataset('m09', period),
      this.loadDataset('m05', period),
    ]);

    const companions: Array<{ spec: DatasetSpec; data: CachedDataset }> = [
      { spec: DATASETS.m02, data: m02 },
      { spec: DATASETS.m08, data: m08 },
      { spec: DATASETS.m09, data: m09 },
      { spec: DATASETS.m05, data: m05 },
    ];

    for (const { spec, data } of companions) {
      if (!data.rowsByMonth.has(period)) {
        if (period > data.latestMonth && period === m03.latestMonth) {
          console.warn(
            `[${EXTRACTOR_TAG}] ${period} ${spec.csvSuffix} aún no publicado (último: ${data.latestMonth}); esperando publicación completa`
          );
          return null;
        }
        throw new Error(
          `[${EXTRACTOR_TAG}] ${period} falta período en ${spec.csvSuffix} (${spec.url}); último mes disponible: ${data.latestMonth}`
        );
      }
    }

    const payload: RawMonthlyPayload = {
      source: 'lta_datamall',
      period,
      m03_cars_by_make: m03Rows,
      m02_new_reg_by_quota: m02.rowsByMonth.get(period) ?? [],
      m08_cvs_by_make: m08.rowsByMonth.get(period) ?? [],
      m09_population_by_fuel: m09.rowsByMonth.get(period) ?? [],
      m05_dereg_by_quota: m05.rowsByMonth.get(period) ?? [],
    };

    return Buffer.from(JSON.stringify(payload, null, 2));
  }

  async transform(
    dateId: MonthDateId,
    fileData: FileData
  ): Promise<FileOuput[]> {
    const { year, month } = dateId;
    const period = formatPeriod(year, month);
    const fileCtx = `[${EXTRACTOR_TAG}] ${period} (${fileData.path})`;

    let payload: RawMonthlyPayload;
    try {
      payload = JSON.parse(fileData.data.toString('utf-8')) as RawMonthlyPayload;
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      throw new Error(`${fileCtx} JSON crudo inválido: ${msg}`);
    }

    if (
      payload.source !== 'lta_datamall' ||
      payload.period !== period ||
      !Array.isArray(payload.m03_cars_by_make) ||
      !Array.isArray(payload.m02_new_reg_by_quota) ||
      !Array.isArray(payload.m08_cvs_by_make) ||
      !Array.isArray(payload.m09_population_by_fuel) ||
      !Array.isArray(payload.m05_dereg_by_quota)
    ) {
      throw new Error(
        `${fileCtx} estructura de payload crudo inválida (source=${String(payload.source)}, period=${String(payload.period)})`
      );
    }

    // 1. M03: Car registrations by make x importer_type x fuel_type x vehicle_type
    const carRegistrations: z.infer<typeof CarRegistrationSchema>[] = [];
    const m03Seen = new Set<string>();
    let m03Total = 0;

    for (const row of payload.m03_cars_by_make) {
      const rowMonth = (row['month'] ?? '').trim();
      if (rowMonth !== period) {
        throw new Error(
          `${fileCtx} [M03] fila con mes distinto al esperado: "${rowMonth}"`
        );
      }

      const brand = (row['make'] ?? '').trim().toUpperCase();
      if (!brand) {
        throw new Error(`${fileCtx} [M03] make vacío`);
      }

      const rawImporter = (row['importer_type'] ?? '').trim().toUpperCase();
      let importerType: 'AMD' | 'PI' | null;
      if (rawImporter === '') {
        if (period >= IMPORTER_TYPE_START_PERIOD) {
          throw new Error(
            `${fileCtx} [M03] importer_type vacío para ${brand} en período >= ${IMPORTER_TYPE_START_PERIOD}`
          );
        }
        importerType = null;
      } else if (KNOWN_IMPORTER_TYPES.has(rawImporter)) {
        importerType = rawImporter as 'AMD' | 'PI';
      } else {
        throw new Error(
          `${fileCtx} [M03] importer_type desconocido: "${rawImporter}"`
        );
      }

      const fuelType = (row['fuel_type'] ?? '').trim();
      const fuelGroup = mapFuelGroup(fuelType, `${fileCtx} [M03]`);
      if (fuelGroup === 'CNG') {
        throw new Error(
          `${fileCtx} [M03] fuel_type inesperado en M03: "${fuelType}"`
        );
      }

      const vehicleType = (row['vehicle_type'] ?? '').trim();
      if (!KNOWN_CAR_VEHICLE_TYPES.has(vehicleType)) {
        throw new Error(
          `${fileCtx} [M03] vehicle_type desconocido: "${vehicleType}"`
        );
      }

      const key = `${brand}|${importerType ?? ''}|${fuelType}|${vehicleType}`;
      if (m03Seen.has(key)) {
        throw new Error(`${fileCtx} [M03] clave duplicada: ${key}`);
      }
      m03Seen.add(key);

      const registrations = parseCount(row['number'], `${fileCtx} [M03]`);
      if (registrations === 0) continue;

      m03Total += registrations;
      carRegistrations.push(
        CarRegistrationSchema.parse({
          year,
          month,
          brand,
          importer_type: importerType,
          fuel_group: fuelGroup,
          fuel_type: fuelType,
          vehicle_type: vehicleType,
          registrations,
        })
      );
    }

    if (carRegistrations.length === 0 || m03Total === 0) {
      throw new Error(`${fileCtx} [M03] sin registros positivos tras transform`);
    }

    // 2. M02: New registrations by COE quota category
    const quotaRegistrations: z.infer<typeof QuotaRegistrationSchema>[] = [];
    const m02Seen = new Set<string>();
    let m02CatAB = 0;
    let m02Exempt = 0;

    for (const row of payload.m02_new_reg_by_quota) {
      const rowMonth = (row['month'] ?? '').trim();
      if (rowMonth !== period) {
        throw new Error(
          `${fileCtx} [M02] fila con mes distinto al esperado: "${rowMonth}"`
        );
      }

      const category = (row['category'] ?? '').trim();
      if (!KNOWN_M02_CATEGORIES.has(category)) {
        throw new Error(`${fileCtx} [M02] category desconocida: "${category}"`);
      }
      if (m02Seen.has(category)) {
        throw new Error(`${fileCtx} [M02] category duplicada: "${category}"`);
      }
      m02Seen.add(category);

      const registrations = parseCount(row['number'], `${fileCtx} [M02]`);
      if (category === 'Category A' || category === 'Category B') {
        m02CatAB += registrations;
      } else if (category === 'Vehicles Exempted From VQS') {
        m02Exempt += registrations;
      }

      quotaRegistrations.push(
        QuotaRegistrationSchema.parse({
          year,
          month,
          category,
          registrations,
        })
      );
    }

    if (quotaRegistrations.length === 0) {
      throw new Error(`${fileCtx} [M02] sin filas tras transform`);
    }

    // Cross-dataset consistency: M03 includes COE cars (Cat A+B) + tax-exempted cars (subset of Exempted), excludes taxis
    if (m03Total < m02CatAB || m03Total > m02CatAB + m02Exempt) {
      throw new Error(
        `${fileCtx} desfase entre M03 (${m03Total}) y M02 Cat A+B (${m02CatAB}) + Exempted (${m02Exempt})`
      );
    }

    // 3. M08: Goods vehicles & buses new registrations by make x fuel_type x vehicle_type
    const cvsRegistrations: z.infer<typeof CvsRegistrationSchema>[] = [];
    const m08Seen = new Set<string>();

    for (const row of payload.m08_cvs_by_make) {
      const rowMonth = (row['month'] ?? '').trim();
      if (rowMonth !== period) {
        throw new Error(
          `${fileCtx} [M08] fila con mes distinto al esperado: "${rowMonth}"`
        );
      }

      const brand = (row['make'] ?? '').trim().toUpperCase();
      if (!brand) {
        throw new Error(`${fileCtx} [M08] make vacío`);
      }

      const fuelType = (row['fuel_type'] ?? '').trim();
      const fuelGroup = mapFuelGroup(fuelType, `${fileCtx} [M08]`);
      if (fuelGroup === 'CNG') {
        throw new Error(
          `${fileCtx} [M08] fuel_type inesperado en M08: "${fuelType}"`
        );
      }

      const vehicleType = (row['vehicle_type'] ?? '').trim();
      if (!KNOWN_CVS_VEHICLE_TYPES.has(vehicleType)) {
        throw new Error(
          `${fileCtx} [M08] vehicle_type desconocido: "${vehicleType}"`
        );
      }

      const key = `${brand}|${fuelType}|${vehicleType}`;
      if (m08Seen.has(key)) {
        throw new Error(`${fileCtx} [M08] clave duplicada: ${key}`);
      }
      m08Seen.add(key);

      const registrations = parseCount(row['number'], `${fileCtx} [M08]`);
      if (registrations === 0) continue;

      cvsRegistrations.push(
        CvsRegistrationSchema.parse({
          year,
          month,
          brand,
          fuel_group: fuelGroup,
          fuel_type: fuelType,
          vehicle_type: vehicleType,
          registrations,
        })
      );
    }

    if (cvsRegistrations.length === 0) {
      throw new Error(`${fileCtx} [M08] sin registros positivos tras transform`);
    }

    // 4. M09: Monthly vehicle population by category x fuel_type
    const vehiclePopulation: z.infer<typeof VehiclePopulationSchema>[] = [];
    const m09Seen = new Set<string>();

    for (const row of payload.m09_population_by_fuel) {
      const rowMonth = (row['month'] ?? '').trim();
      if (rowMonth !== period) {
        throw new Error(
          `${fileCtx} [M09] fila con mes distinto al esperado: "${rowMonth}"`
        );
      }

      const category = (row['category'] ?? '').trim();
      if (!KNOWN_M09_CATEGORIES.has(category)) {
        throw new Error(`${fileCtx} [M09] category desconocida: "${category}"`);
      }

      const fuelType = (row['type'] ?? '').trim();
      const fuelGroup = mapFuelGroup(fuelType, `${fileCtx} [M09]`);

      const key = `${category}|${fuelType}`;
      if (m09Seen.has(key)) {
        throw new Error(`${fileCtx} [M09] clave duplicada: ${key}`);
      }
      m09Seen.add(key);

      const population = parseCount(row['number'], `${fileCtx} [M09]`, true);

      vehiclePopulation.push(
        VehiclePopulationSchema.parse({
          year,
          month,
          category,
          fuel_group: fuelGroup,
          fuel_type: fuelType,
          population,
        })
      );
    }

    if (vehiclePopulation.length === 0) {
      throw new Error(`${fileCtx} [M09] sin filas tras transform`);
    }

    // 5. M05: De-registrations by COE quota category
    const quotaDeregistrations: z.infer<typeof QuotaDeregistrationSchema>[] =
      [];
    const m05Seen = new Set<string>();

    for (const row of payload.m05_dereg_by_quota) {
      const rowMonth = (row['month'] ?? '').trim();
      if (rowMonth !== period) {
        throw new Error(
          `${fileCtx} [M05] fila con mes distinto al esperado: "${rowMonth}"`
        );
      }

      const category = (row['category'] ?? '').trim();
      if (!KNOWN_M05_CATEGORIES.has(category)) {
        throw new Error(`${fileCtx} [M05] category desconocida: "${category}"`);
      }
      if (m05Seen.has(category)) {
        throw new Error(`${fileCtx} [M05] category duplicada: "${category}"`);
      }
      m05Seen.add(category);

      const deregistrations = parseCount(row['number'], `${fileCtx} [M05]`);

      quotaDeregistrations.push(
        QuotaDeregistrationSchema.parse({
          year,
          month,
          category,
          deregistrations,
        })
      );
    }

    if (quotaDeregistrations.length === 0) {
      throw new Error(`${fileCtx} [M05] sin filas tras transform`);
    }

    return [
      {
        name: 'car_registrations',
        data: carRegistrations,
      },
      {
        name: 'registrations_by_quota',
        data: quotaRegistrations,
      },
      {
        name: 'cvs_registrations',
        data: cvsRegistrations,
      },
      {
        name: 'vehicle_population',
        data: vehiclePopulation,
      },
      {
        name: 'deregistrations_by_quota',
        data: quotaDeregistrations,
      },
    ];
  }

  async debug() {
    await this.reindex();
  }
}

export default new Extractor();
