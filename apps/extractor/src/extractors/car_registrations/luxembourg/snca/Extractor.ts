import axios, { AxiosError } from 'axios';
import * as XLSX from 'xlsx';
import z from 'zod';
import {
  FileData,
  FileOuput,
  MonthDateId,
  MonthExtractor,
} from '../../../../lib';

const EXTRACTOR_TAG = 'luxembourg/snca';
const DATASET_API_URL =
  'https://data.public.lu/api/1/datasets/operations-delta-des-vehicules-au-luxembourg/';
const USER_AGENT =
  'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';

const MAX_RETRIES = 4;
const RETRY_BASE_DELAY_MS = 1500;
const FIRST_AVAILABLE_YM = 201708;

const KNOWN_OPERATIONS = new Set(['N', 'I', 'T', 'E', 'E1', 'H']);
const REQUIRED_COLUMNS = [
  'CODEOP',
  'CATSTC',
  'LIBMRQ',
  'TYPCOM',
  'CODCRB',
  'LIBCRB',
  'INFOUTI',
  'PKW',
] as const;

type VehicleClass =
  | 'CAR'
  | 'VAN'
  | 'TRUCK'
  | 'BUS'
  | 'MOTORCYCLE'
  | 'TRAILER'
  | 'OTHER';

type FuelGroup =
  | 'BEV'
  | 'PHEV'
  | 'HEV'
  | 'PETROL'
  | 'DIESEL'
  | 'OTHER'
  | 'NONE';

type BuyerType = 'PP' | 'PM' | 'NA';

interface DataPublicResource {
  title?: string;
  format?: string;
  url?: string;
  filesize?: number | null;
  last_modified?: string | null;
}

interface DataPublicDataset {
  resources?: DataPublicResource[];
}

interface GroupAccumulator {
  operation_code: 'N' | 'I';
  vehicle_class: VehicleClass;
  vehicle_category_code: string;
  brand: string;
  model: string | null;
  fuel_group: FuelGroup;
  fuel_code: string | null;
  fuel_label: string | null;
  buyer_type: BuyerType;
  registrations: number;
  co2Sum: number;
  co2Count: number;
  rangeSum: number;
  rangeCount: number;
  powerSum: number;
  powerCount: number;
}

const RegistrationOutputSchema = z
  .object({
    year: z.number().int(),
    month: z.number().int().min(1).max(12),
    operation_code: z.enum(['N', 'I']),
    vehicle_class: z.enum([
      'CAR',
      'VAN',
      'TRUCK',
      'BUS',
      'MOTORCYCLE',
      'TRAILER',
      'OTHER',
    ]),
    vehicle_category_code: z.string().trim().min(1),
    brand: z.string().trim().min(1),
    model: z.string().trim().min(1).nullable(),
    fuel_group: z.enum([
      'BEV',
      'PHEV',
      'HEV',
      'PETROL',
      'DIESEL',
      'OTHER',
      'NONE',
    ]),
    fuel_code: z.string().trim().min(1).nullable(),
    fuel_label: z.string().trim().min(1).nullable(),
    buyer_type: z.enum(['PP', 'PM', 'NA']),
    registrations: z.number().int().positive(),
    avg_co2_wltp_g_km: z.number().nonnegative().nullable(),
    avg_electric_range_km: z.number().nonnegative().nullable(),
    avg_power_kw: z.number().nonnegative().nullable(),
  })
  .strict();

const MonthlyTotalOutputSchema = z
  .object({
    year: z.number().int(),
    month: z.number().int().min(1).max(12),
    passenger_cars_new: z.number().int().positive(),
    passenger_cars_used_import: z.number().int().nonnegative(),
    passenger_cars_new_bev: z.number().int().nonnegative(),
    passenger_cars_new_bev_share_pct: z.number().min(0).max(100).nullable(),
    passenger_cars_new_phev: z.number().int().nonnegative(),
    passenger_cars_new_phev_share_pct: z.number().min(0).max(100).nullable(),
    passenger_cars_new_hev: z.number().int().nonnegative(),
    passenger_cars_new_private: z.number().int().nonnegative(),
    passenger_cars_new_corporate: z.number().int().nonnegative(),
    passenger_cars_new_avg_co2_wltp_g_km: z.number().nonnegative().nullable(),
    vans_new: z.number().int().nonnegative(),
    vans_new_bev: z.number().int().nonnegative(),
    all_vehicles_new: z.number().int().positive(),
    all_vehicles_used_import: z.number().int().nonnegative(),
    all_vehicles_transfers: z.number().int().nonnegative(),
    all_vehicles_exports: z.number().int().nonnegative(),
    all_vehicles_suspensions: z.number().int().nonnegative(),
  })
  .strict();

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function isRetryableError(err: unknown): boolean {
  if (!axios.isAxiosError(err)) return false;
  const status = (err as AxiosError).response?.status;
  if (!status) return true;
  return status === 429 || status >= 500;
}

async function fetchWithRetry<T>(
  url: string,
  period: string,
  responseType: 'json' | 'arraybuffer'
): Promise<T> {
  let lastError: unknown;
  for (let attempt = 1; attempt <= MAX_RETRIES; attempt++) {
    try {
      const response = await axios.get<T>(url, {
        responseType,
        timeout: 60_000,
        headers: {
          'User-Agent': USER_AGENT,
        },
      });
      return response.data;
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

function extractResourceInfo(
  resource: DataPublicResource
): { ym: number; version: number } | null {
  const candidates = [resource.title ?? '', resource.url ?? ''];
  for (const text of candidates) {
    const match = text.match(/operations?[_-]delta[_-](\d{6})(?:\.v(\d+))?\.xlsx/i);
    if (match) {
      return {
        ym: Number(match[1]),
        version: match[2] ? Number(match[2]) : 1,
      };
    }
  }
  return null;
}

function normalizeText(value: unknown): string {
  if (value === null || value === undefined) return '';
  return String(value).trim();
}

function parseOptionalNonNegativeNumber(value: unknown): number | null {
  const raw = normalizeText(value);
  if (!raw) return null;
  const num = Number(raw.replace(',', '.'));
  if (!Number.isFinite(num) || num < 0) return null;
  return num;
}

function round2(value: number): number {
  return Math.round(value * 100) / 100;
}

function mapVehicleClass(catCode: string, dateId: MonthDateId): VehicleClass {
  const ym = dateId.year * 100 + dateId.month;
  // SNCA migrated CATSTC from STATEC category codes to National Category Codes on 2023-11-01 (TRVIM migration)
  if (ym < 202311) {
    if (catCode === '5' || catCode === '6') return 'CAR';
    if (catCode === '11') return 'VAN';
    if (catCode === '12' || catCode === '21') return 'TRUCK';
    if (catCode === '9') return 'BUS';
    if (
      catCode === '1' ||
      catCode === '2' ||
      catCode === '51' ||
      catCode === '52' ||
      catCode === '53'
    ) {
      return 'MOTORCYCLE';
    }
    if (catCode === '41' || catCode === '42' || catCode === '59') {
      return 'TRAILER';
    }
    return 'OTHER';
  }

  if (catCode === '1') return 'CAR';
  if (catCode === '32' || catCode === '33') return 'VAN';
  if (
    catCode === '40' ||
    catCode === '41' ||
    catCode === '42' ||
    catCode === '44' ||
    catCode === '45' ||
    catCode === '93' ||
    catCode === '94' ||
    catCode === '95'
  ) {
    return 'TRUCK';
  }
  if (
    catCode === '71' ||
    catCode === '72' ||
    catCode === '73' ||
    catCode === '74' ||
    catCode === '75' ||
    catCode === '76'
  ) {
    return 'BUS';
  }
  if (
    catCode === '60' ||
    catCode === '61' ||
    catCode === '62' ||
    catCode === '65' ||
    catCode === '67' ||
    catCode === '68'
  ) {
    return 'MOTORCYCLE';
  }
  if (
    catCode === '52' ||
    catCode === '80' ||
    catCode === '81' ||
    catCode === '82' ||
    catCode === '83' ||
    catCode === '84' ||
    catCode === '85' ||
    catCode === '86' ||
    catCode === '87' ||
    catCode === '88' ||
    catCode === '89'
  ) {
    return 'TRAILER';
  }
  return 'OTHER';
}

function mapFuelGroup(
  fuelCodeRaw: string,
  fuelLabelRaw: string,
  dateId: MonthDateId
): FuelGroup {
  const code = fuelCodeRaw.toUpperCase();
  const label = fuelLabelRaw.toUpperCase();

  if (!code && !label) return 'NONE';
  if (code === '0' || label.includes('PAS DE CARBURANT')) return 'NONE';

  // Hydrogen fuel cell vehicles
  if (code.includes('FCHV') || label.includes('PILE A COMBUSTIBLE')) {
    return 'OTHER';
  }

  // Pure battery electric
  if (code === 'PEV' || code === '4') return 'BEV';

  // Plug-in hybrid (OVC = Off-Vehicle Charging)
  if (code.startsWith('OVC-HEV') || code === '13' || code === '18') {
    return 'PHEV';
  }

  // Non-plug-in hybrid (NOVC)
  if (
    code.startsWith('NOVC-HEV') ||
    code === '15' ||
    code === '21' ||
    (code === '10' && dateId.year * 100 + dateId.month < 202311)
  ) {
    return 'HEV';
  }

  // Pure petrol
  if (
    code === 'STD 10' ||
    code === '1' ||
    code === 'DUAL 10' ||
    (code === '10' && label === 'ESSENCE')
  ) {
    return 'PETROL';
  }

  // Pure diesel
  if (code === 'STD 20' || code === '2' || code === '20') {
    return 'DIESEL';
  }

  // Fallback by label for rare/new codes
  if (label.includes('PLUG-IN')) return 'PHEV';
  if (label.includes('HYBRIDE') || label.includes('HYB.')) {
    return label.includes('OVC') && !label.includes('NOVC') ? 'PHEV' : 'HEV';
  }
  if (label.includes('ELECTRIQUE') && !label.includes('HYBRID')) return 'BEV';

  return 'OTHER';
}

function mapBuyerType(
  raw: string,
  period: string,
  filePath: string
): BuyerType {
  const norm = raw.toUpperCase();
  if (norm === 'PP') return 'PP';
  if (norm === 'PM') return 'PM';
  if (norm === '' || norm === 'NA' || norm === 'N/A') return 'NA';
  throw new Error(
    `[${EXTRACTOR_TAG}] ${period} valor inesperado en INFOUTI="${raw}" en ${filePath}`
  );
}

class Extractor extends MonthExtractor {
  constructor() {
    super({
      scope: 'luxembourg',
      topic: 'car_registrations',
      folders: ['car_registrations', 'countries', 'luxembourg'],
      source: 'snca',
      fileext: 'xlsx',
      published_day: 7,
    });
  }

  async download(dateId: MonthDateId): Promise<Buffer | null> {
    const period = dateId.toString();
    const targetYm = dateId.year * 100 + dateId.month;

    if (targetYm < FIRST_AVAILABLE_YM) {
      return null;
    }

    const dataset = await fetchWithRetry<DataPublicDataset>(
      DATASET_API_URL,
      period,
      'json'
    );

    if (!dataset || !Array.isArray(dataset.resources)) {
      throw new Error(
        `[${EXTRACTOR_TAG}] ${period} estructura inesperada en ${DATASET_API_URL}: falta array resources`
      );
    }

    const xlsxResources = dataset.resources
      .filter((r) => (r.format ?? '').toLowerCase() === 'xlsx')
      .map((r) => {
        const info = extractResourceInfo(r);
        return info ? { resource: r, ym: info.ym, version: info.version } : null;
      })
      .filter(
        (
          entry
        ): entry is {
          resource: DataPublicResource;
          ym: number;
          version: number;
        } => entry !== null
      );

    if (xlsxResources.length === 0) {
      throw new Error(
        `[${EXTRACTOR_TAG}] ${period} no se encontraron recursos XLSX en ${DATASET_API_URL}`
      );
    }

    const matching = xlsxResources.filter((entry) => entry.ym === targetYm);
    if (matching.length === 0) {
      const maxYm = Math.max(...xlsxResources.map((e) => e.ym));
      const minYm = Math.min(...xlsxResources.map((e) => e.ym));
      if (targetYm > maxYm || targetYm < minYm) {
        return null;
      }
      console.warn(
        `[${EXTRACTOR_TAG}] ${period} hueco inesperado en ${DATASET_API_URL}: no existe recurso XLSX para ${targetYm} (rango disponible ${minYm}..${maxYm})`
      );
      return null;
    }

    matching.sort((a, b) => {
      if (b.version !== a.version) return b.version - a.version;
      return (b.resource.last_modified ?? '').localeCompare(
        a.resource.last_modified ?? ''
      );
    });
    const match = matching[0];

    const fileUrl = match.resource.url;
    if (!fileUrl) {
      throw new Error(
        `[${EXTRACTOR_TAG}] ${period} recurso XLSX sin URL en ${DATASET_API_URL} (title=${match.resource.title})`
      );
    }

    const arrayBuffer = await fetchWithRetry<ArrayBuffer>(
      fileUrl,
      period,
      'arraybuffer'
    );
    const buffer = Buffer.from(arrayBuffer);

    if (
      buffer.length < 4 ||
      buffer[0] !== 0x50 ||
      buffer[1] !== 0x4b ||
      buffer[2] !== 0x03 ||
      buffer[3] !== 0x04
    ) {
      throw new Error(
        `[${EXTRACTOR_TAG}] ${period} archivo descargado de ${fileUrl} no es un XLSX/ZIP válido (bytes=${buffer.length})`
      );
    }

    if (
      typeof match.resource.filesize === 'number' &&
      match.resource.filesize > 0 &&
      buffer.length !== match.resource.filesize
    ) {
      throw new Error(
        `[${EXTRACTOR_TAG}] ${period} descarga incompleta de ${fileUrl}: recibidos ${buffer.length} bytes, esperados ${match.resource.filesize}`
      );
    }

    return buffer;
  }

  async transform(
    dateId: MonthDateId,
    fileData: FileData
  ): Promise<FileOuput[]> {
    const period = dateId.toString();
    const workbook = XLSX.read(fileData.data, { type: 'buffer', dense: true });

    if (!workbook.SheetNames || workbook.SheetNames.length === 0) {
      throw new Error(
        `[${EXTRACTOR_TAG}] ${period} workbook sin hojas en ${fileData.path}`
      );
    }

    const sheet = workbook.Sheets[workbook.SheetNames[0]];
    const rawRows = XLSX.utils.sheet_to_json<unknown[]>(sheet, {
      header: 1,
      defval: '',
    });

    if (rawRows.length < 2) {
      throw new Error(
        `[${EXTRACTOR_TAG}] ${period} hoja vacía (${rawRows.length} filas) en ${fileData.path}`
      );
    }

    const headerRow = rawRows[0].map((cell) => normalizeText(cell));
    const colIndex: Record<string, number> = {};
    headerRow.forEach((name, idx) => {
      if (name) colIndex[name] = idx;
    });

    for (const requiredCol of REQUIRED_COLUMNS) {
      if (colIndex[requiredCol] === undefined) {
        throw new Error(
          `[${EXTRACTOR_TAG}] ${period} columna requerida "${requiredCol}" ausente en ${fileData.path} (headers=${headerRow.join(',')})`
        );
      }
    }

    const ym = dateId.year * 100 + dateId.month;
    const hasCo2WltpCol = colIndex['CO2WLTP'] !== undefined;
    const hasAutoElecCol = colIndex['AUTOELEC'] !== undefined;
    if (!hasCo2WltpCol) {
      if (ym >= 201807) {
        throw new Error(
          `[${EXTRACTOR_TAG}] ${period} columna "CO2WLTP" ausente en ${fileData.path} (esperada desde 2018-07)`
        );
      }
      console.warn(
        `[${EXTRACTOR_TAG}] ${period} columna "CO2WLTP" ausente en ${fileData.path} (histórico previo a 2018-07); avg_co2_wltp_g_km será null`
      );
    }
    if (!hasAutoElecCol) {
      if (ym >= 202002) {
        throw new Error(
          `[${EXTRACTOR_TAG}] ${period} columna "AUTOELEC" ausente en ${fileData.path} (esperada desde 2020-02)`
        );
      }
      console.warn(
        `[${EXTRACTOR_TAG}] ${period} columna "AUTOELEC" ausente en ${fileData.path} (histórico previo a 2020-02); avg_electric_range_km será null`
      );
    }

    const groups = new Map<string, GroupAccumulator>();

    let allVehiclesNew = 0;
    let allVehiclesUsedImport = 0;
    let allVehiclesTransfers = 0;
    let allVehiclesExports = 0;
    let allVehiclesSuspensions = 0;

    let passengerCarsNew = 0;
    let passengerCarsUsedImport = 0;
    let passengerCarsNewBev = 0;
    let passengerCarsNewPhev = 0;
    let passengerCarsNewHev = 0;
    let passengerCarsNewPrivate = 0;
    let passengerCarsNewCorporate = 0;
    let passengerCarsNewCo2Sum = 0;
    let passengerCarsNewCo2Count = 0;

    let vansNew = 0;
    let vansNewBev = 0;

    for (let i = 1; i < rawRows.length; i++) {
      const row = rawRows[i];
      if (!row || row.length === 0) continue;

      const op = normalizeText(row[colIndex['CODEOP']]).toUpperCase();
      if (!op) continue;

      if (!KNOWN_OPERATIONS.has(op)) {
        throw new Error(
          `[${EXTRACTOR_TAG}] ${period} CODEOP desconocido "${op}" en fila ${i + 1} de ${fileData.path}`
        );
      }

      if (op === 'T') {
        allVehiclesTransfers++;
        continue;
      }
      if (op === 'E' || op === 'E1') {
        allVehiclesExports++;
        continue;
      }
      if (op === 'H') {
        allVehiclesSuspensions++;
        continue;
      }

      const operationCode = op as 'N' | 'I';
      if (operationCode === 'N') allVehiclesNew++;
      else allVehiclesUsedImport++;

      const catCode = normalizeText(row[colIndex['CATSTC']]) || 'UNKNOWN';
      const vehicleClass = mapVehicleClass(catCode, dateId);

      const brand = normalizeText(row[colIndex['LIBMRQ']]) || 'UNKNOWN';
      const modelRaw = normalizeText(row[colIndex['TYPCOM']]);
      const model = modelRaw ? modelRaw : null;

      const fuelCodeRaw = normalizeText(row[colIndex['CODCRB']]);
      const fuelLabelRaw = normalizeText(row[colIndex['LIBCRB']]);
      const fuelCode = fuelCodeRaw ? fuelCodeRaw : null;
      const fuelLabel = fuelLabelRaw ? fuelLabelRaw : null;
      const fuelGroup = mapFuelGroup(fuelCodeRaw, fuelLabelRaw, dateId);

      const buyerType = mapBuyerType(
        normalizeText(row[colIndex['INFOUTI']]),
        period,
        fileData.path
      );

      const rawCo2 = hasCo2WltpCol
        ? parseOptionalNonNegativeNumber(row[colIndex['CO2WLTP']])
        : null;
      const co2 =
        rawCo2 !== null ? rawCo2 : hasCo2WltpCol && fuelGroup === 'BEV' ? 0 : null;
      const electricRange = hasAutoElecCol
        ? parseOptionalNonNegativeNumber(row[colIndex['AUTOELEC']])
        : null;
      const powerKw = parseOptionalNonNegativeNumber(row[colIndex['PKW']]);

      if (vehicleClass === 'CAR') {
        if (operationCode === 'N') {
          passengerCarsNew++;
          if (fuelGroup === 'BEV') passengerCarsNewBev++;
          else if (fuelGroup === 'PHEV') passengerCarsNewPhev++;
          else if (fuelGroup === 'HEV') passengerCarsNewHev++;

          if (buyerType === 'PP') passengerCarsNewPrivate++;
          else if (buyerType === 'PM') passengerCarsNewCorporate++;

          if (co2 !== null) {
            passengerCarsNewCo2Sum += co2;
            passengerCarsNewCo2Count++;
          }
        } else {
          passengerCarsUsedImport++;
        }
      } else if (vehicleClass === 'VAN' && operationCode === 'N') {
        vansNew++;
        if (fuelGroup === 'BEV') vansNewBev++;
      }

      const key = [
        operationCode,
        vehicleClass,
        catCode,
        brand,
        model ?? '',
        fuelGroup,
        fuelCode ?? '',
        fuelLabel ?? '',
        buyerType,
      ].join('\u001f');

      let acc = groups.get(key);
      if (!acc) {
        acc = {
          operation_code: operationCode,
          vehicle_class: vehicleClass,
          vehicle_category_code: catCode,
          brand,
          model,
          fuel_group: fuelGroup,
          fuel_code: fuelCode,
          fuel_label: fuelLabel,
          buyer_type: buyerType,
          registrations: 0,
          co2Sum: 0,
          co2Count: 0,
          rangeSum: 0,
          rangeCount: 0,
          powerSum: 0,
          powerCount: 0,
        };
        groups.set(key, acc);
      }

      acc.registrations++;
      if (co2 !== null) {
        acc.co2Sum += co2;
        acc.co2Count++;
      }
      if (electricRange !== null) {
        acc.rangeSum += electricRange;
        acc.rangeCount++;
      }
      if (powerKw !== null) {
        acc.powerSum += powerKw;
        acc.powerCount++;
      }
    }

    if (groups.size === 0 || passengerCarsNew === 0) {
      throw new Error(
        `[${EXTRACTOR_TAG}] ${period} transform vacío o sin autos nuevos (groups=${groups.size}, passengerCarsNew=${passengerCarsNew}) en ${fileData.path}`
      );
    }

    const registrationRows = Array.from(groups.values())
      .sort((a, b) => {
        return (
          a.operation_code.localeCompare(b.operation_code) ||
          a.vehicle_class.localeCompare(b.vehicle_class) ||
          a.vehicle_category_code.localeCompare(b.vehicle_category_code) ||
          a.brand.localeCompare(b.brand) ||
          (a.model ?? '').localeCompare(b.model ?? '') ||
          a.fuel_group.localeCompare(b.fuel_group) ||
          (a.fuel_code ?? '').localeCompare(b.fuel_code ?? '') ||
          a.buyer_type.localeCompare(b.buyer_type)
        );
      })
      .map((acc) =>
        RegistrationOutputSchema.parse({
          year: dateId.year,
          month: dateId.month,
          operation_code: acc.operation_code,
          vehicle_class: acc.vehicle_class,
          vehicle_category_code: acc.vehicle_category_code,
          brand: acc.brand,
          model: acc.model,
          fuel_group: acc.fuel_group,
          fuel_code: acc.fuel_code,
          fuel_label: acc.fuel_label,
          buyer_type: acc.buyer_type,
          registrations: acc.registrations,
          avg_co2_wltp_g_km:
            acc.co2Count > 0 ? round2(acc.co2Sum / acc.co2Count) : null,
          avg_electric_range_km:
            acc.rangeCount > 0 ? round2(acc.rangeSum / acc.rangeCount) : null,
          avg_power_kw:
            acc.powerCount > 0 ? round2(acc.powerSum / acc.powerCount) : null,
        })
      );

    // Cross-check internal sums
    const sumNew = registrationRows
      .filter((r) => r.operation_code === 'N')
      .reduce((acc, r) => acc + r.registrations, 0);
    const sumUsedImport = registrationRows
      .filter((r) => r.operation_code === 'I')
      .reduce((acc, r) => acc + r.registrations, 0);
    const sumCarsNew = registrationRows
      .filter((r) => r.operation_code === 'N' && r.vehicle_class === 'CAR')
      .reduce((acc, r) => acc + r.registrations, 0);

    if (
      sumNew !== allVehiclesNew ||
      sumUsedImport !== allVehiclesUsedImport ||
      sumCarsNew !== passengerCarsNew
    ) {
      throw new Error(
        `[${EXTRACTOR_TAG}] ${period} descuadre interno en ${fileData.path}: sumNew=${sumNew}/${allVehiclesNew}, sumUsedImport=${sumUsedImport}/${allVehiclesUsedImport}, sumCarsNew=${sumCarsNew}/${passengerCarsNew}`
      );
    }

    const monthlyTotal = MonthlyTotalOutputSchema.parse({
      year: dateId.year,
      month: dateId.month,
      passenger_cars_new: passengerCarsNew,
      passenger_cars_used_import: passengerCarsUsedImport,
      passenger_cars_new_bev: passengerCarsNewBev,
      passenger_cars_new_bev_share_pct:
        passengerCarsNew > 0
          ? round2((passengerCarsNewBev / passengerCarsNew) * 100)
          : null,
      passenger_cars_new_phev: passengerCarsNewPhev,
      passenger_cars_new_phev_share_pct:
        passengerCarsNew > 0
          ? round2((passengerCarsNewPhev / passengerCarsNew) * 100)
          : null,
      passenger_cars_new_hev: passengerCarsNewHev,
      passenger_cars_new_private: passengerCarsNewPrivate,
      passenger_cars_new_corporate: passengerCarsNewCorporate,
      passenger_cars_new_avg_co2_wltp_g_km:
        passengerCarsNewCo2Count > 0
          ? round2(passengerCarsNewCo2Sum / passengerCarsNewCo2Count)
          : null,
      vans_new: vansNew,
      vans_new_bev: vansNewBev,
      all_vehicles_new: allVehiclesNew,
      all_vehicles_used_import: allVehiclesUsedImport,
      all_vehicles_transfers: allVehiclesTransfers,
      all_vehicles_exports: allVehiclesExports,
      all_vehicles_suspensions: allVehiclesSuspensions,
    });

    return [
      {
        name: 'registrations',
        data: registrationRows,
      },
      {
        name: 'monthly_totals',
        data: [monthlyTotal],
      },
    ];
  }
}

export default new Extractor();
