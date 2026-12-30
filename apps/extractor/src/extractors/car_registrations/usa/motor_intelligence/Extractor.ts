import axios from 'axios';
import * as cheerio from 'cheerio';
import z from 'zod';
import {
  FileData,
  FileOuput,
  MonthDateId,
  MonthExtractor,
} from '../../../../lib';

const SOURCE_URL = 'https://motorintelligence.com/';
const USER_AGENT =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';
const REQUEST_TIMEOUT_MS = 30000;
const MAX_FETCH_ATTEMPTS = 4;

const MONTH_MAP: Record<number, string> = {
  1: 'JAN',
  2: 'FEB',
  3: 'MAR',
  4: 'APR',
  5: 'MAY',
  6: 'JUN',
  7: 'JUL',
  8: 'AUG',
  9: 'SEP',
  10: 'OCT',
  11: 'NOV',
  12: 'DEC',
};

const MONTH_NAME_TO_NUM: Record<string, number> = Object.fromEntries(
  Object.entries(MONTH_MAP).map(([num, name]) => [name, Number(num)])
);

const INT_REGEX = /^-?(?:\d{1,3}(?:,\d{3})*|\d+)$/;

const WAYBACK_URLS: Record<string, string> = {
  '2026-10':
    'https://web.archive.org/web/20261105091008id_/https://motorintelligence.com/',
  '2026-09':
    'https://web.archive.org/web/20261002131302id_/https://motorintelligence.com/',
  '2026-08':
    'https://web.archive.org/web/20260908072138id_/https://motorintelligence.com/',
  '2026-07':
    'https://web.archive.org/web/20260815122659id_/http://motorintelligence.com/',
  '2026-06':
    'https://web.archive.org/web/20260722111511id_/http://www.motorintelligence.com/',
  '2026-05':
    'https://web.archive.org/web/20260614001618id_/http://motorintelligence.com/',
  '2026-04':
    'https://web.archive.org/web/20260521160550id_/https://motorintelligence.com/',
  '2026-03':
    'https://web.archive.org/web/20260426091014id_/http://www.motorintelligence.com/',
  '2026-02':
    'https://web.archive.org/web/20260315012908id_/http://motorintelligence.com/',
  '2026-01':
    'https://web.archive.org/web/20260216084849id_/http://www.motorintelligence.com/',
  '2025-12':
    'https://web.archive.org/web/20260130110752id_/http://www.motorintelligence.com/',
  '2025-11':
    'https://web.archive.org/web/20251210200145id_/http://motorintelligence.com/',
  '2025-10':
    'https://web.archive.org/web/20251119073025id_/https://www.motorintelligence.com/',
  '2025-09':
    'https://web.archive.org/web/20251007045946id_/http://motorintelligence.com/',
  '2025-08':
    'https://web.archive.org/web/20250916093800id_/https://motorintelligence.com/',
  '2025-07':
    'https://web.archive.org/web/20250818082325id_/https://motorintelligence.com/',
  '2025-06':
    'https://web.archive.org/web/20250716150232id_/http://www.motorintelligence.com/',
  '2025-05':
    'https://web.archive.org/web/20250615215346id_/http://motorintelligence.com/',
  '2024-12':
    'https://web.archive.org/web/20250124032423id_/https://motorintelligence.com/',
  '2024-09':
    'https://web.archive.org/web/20241013125607id_/https://motorintelligence.com/',
  '2024-08':
    'https://web.archive.org/web/20241001100656id_/http://www.motorintelligence.com/',
  '2024-07':
    'https://web.archive.org/web/20240820141458id_/http://www.motorintelligence.com/',
  '2024-06':
    'https://web.archive.org/web/20240707013622id_/http://motorintelligence.com/',
  '2024-05':
    'https://web.archive.org/web/20240615033748id_/http://motorintelligence.com/',
  '2024-04':
    'https://web.archive.org/web/20240516111000id_/http://motorintelligence.com/',
  '2024-03':
    'https://web.archive.org/web/20240424161807id_/http://www.motorintelligence.com/',
  '2024-02':
    'https://web.archive.org/web/20240306130904id_/http://motorintelligence.com/',
  '2024-01':
    'https://web.archive.org/web/20240221073118id_/http://motorintelligence.com/',
  '2023-12':
    'https://web.archive.org/web/20240110083926id_/https://www.motorintelligence.com/',
  '2023-11':
    'https://web.archive.org/web/20231215233359id_/http://motorintelligence.com/',
  '2023-10':
    'https://web.archive.org/web/20231110191928id_/http://motorintelligence.com/',
  '2023-09':
    'https://web.archive.org/web/20231011163818id_/http://motorintelligence.com/',
  '2023-08':
    'https://web.archive.org/web/20230913092152id_/https://www.motorintelligence.com/',
  '2023-07':
    'https://web.archive.org/web/20230819233845id_/https://www.motorintelligence.com/',
  '2023-06':
    'https://web.archive.org/web/20230720001104id_/https://www.motorintelligence.com/',
  '2023-05':
    'https://web.archive.org/web/20230629211627id_/https://www.motorintelligence.com/',
  '2023-03':
    'https://web.archive.org/web/20230405030813id_/http://motorintelligence.com/',
  '2023-02':
    'https://web.archive.org/web/20230325031956id_/http://motorintelligence.com/',
  '2023-01':
    'https://web.archive.org/web/20230209091445id_/https://www.motorintelligence.com/',
};

const OUTPUT_FIELDS = [
  'year',
  'month',
  'brand',
  'car_registrations',
  'truck_registrations',
  'registrations',
  'is_estimated',
];

interface RawRegistrations {
  brand: string;
  car_registrations: string;
  truck_registrations: string;
  registrations: string;
  is_estimated: boolean;
}

function formatPeriod(dateId: MonthDateId): string {
  return `${dateId.year}-${String(dateId.month).padStart(2, '0')}`;
}

function parseStrictInteger(
  val: string,
  context: string
): number | undefined {
  const value = val.trim();
  if (value === '') {
    return undefined;
  }
  if (!INT_REGEX.test(value)) {
    throw new Error(
      `[usa/motor_intelligence] Valor numérico inesperado (${context}): "${val}"`
    );
  }
  return parseInt(value.replace(/,/g, ''), 10);
}

function parsePublishedTitle(
  rawTitle: string,
  period: string,
  url: string
): { year: number; month: number; normalized: string } {
  const normalized = rawTitle.replace(/\s+/g, ' ').trim().toUpperCase();
  const match = /^([A-Z]{3})\s+(\d{4})$/.exec(normalized);
  if (!match || !(match[1] in MONTH_NAME_TO_NUM)) {
    throw new Error(
      `[usa/motor_intelligence] ${period} (${url}): título de mes inesperado en la página: "${rawTitle}"`
    );
  }
  return {
    month: MONTH_NAME_TO_NUM[match[1]],
    year: parseInt(match[2], 10),
    normalized,
  };
}

async function fetchHtmlWithRetry(url: string, period: string): Promise<string> {
  let lastError: unknown;
  for (let attempt = 1; attempt <= MAX_FETCH_ATTEMPTS; attempt++) {
    try {
      const response = await axios.get<string>(url, {
        responseType: 'text',
        timeout: REQUEST_TIMEOUT_MS,
        headers: {
          'User-Agent': USER_AGENT,
          Accept:
            'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
          'Accept-Language': 'en-US,en;q=0.9',
        },
      });
      if (typeof response.data !== 'string' || response.data.trim() === '') {
        throw new Error(
          `[usa/motor_intelligence] ${period} (${url}): respuesta HTML vacía`
        );
      }
      return response.data;
    } catch (error) {
      lastError = error;
      const status = axios.isAxiosError(error)
        ? error.response?.status
        : undefined;
      const retryable =
        status === 429 ||
        (status !== undefined && status >= 500) ||
        status === undefined;
      if (!retryable || attempt === MAX_FETCH_ATTEMPTS) {
        break;
      }
      const delayMs = status === 429 ? attempt * 8000 : attempt * 2000;
      await new Promise((resolve) => setTimeout(resolve, delayMs));
    }
  }
  throw new Error(
    `[usa/motor_intelligence] ${period} (${url}): error al descargar HTML: ${
      lastError instanceof Error ? lastError.message : String(lastError)
    }`
  );
}

function extractRawTitle($: cheerio.CheerioAPI): string {
  const legacyTitle = $('#ContentPlaceHolder1_CurrentSales1_MonthSales')
    .first()
    .text()
    .trim();
  if (legacyTitle) {
    return legacyTitle;
  }
  return $('.leftColumn > .columnHeader:nth-of-type(2) span')
    .last()
    .text()
    .trim();
}

export function parseMotorIntelligenceHtml(
  html: string,
  dateId: MonthDateId,
  url: string
): RawRegistrations[] {
  const period = formatPeriod(dateId);
  const $ = cheerio.load(html);
  const rawTitle = extractRawTitle($);
  const published = parsePublishedTitle(rawTitle, period, url);
  const expectedTitle = `${MONTH_MAP[dateId.month]} ${dateId.year}`;

  if (published.normalized !== expectedTitle) {
    throw new Error(
      `[usa/motor_intelligence] ${period} (${url}): se esperaba "${expectedTitle}" pero la página muestra "${published.normalized}"`
    );
  }

  const tableElement = $(
    '#ContentPlaceHolder1_CurrentSales1_CurrentSalesGrid'
  );
  if (tableElement.length === 0) {
    throw new Error(
      `[usa/motor_intelligence] ${period} (${url}): no se encontró la tabla #ContentPlaceHolder1_CurrentSales1_CurrentSalesGrid`
    );
  }

  const rows = Array.from(tableElement.find('tr'));
  if (rows.length < 3) {
    throw new Error(
      `[usa/motor_intelligence] ${period} (${url}): tabla con filas insuficientes (${rows.length})`
    );
  }

  const headerCells = $(rows[0])
    .find('th, td')
    .map((_, cell) => $(cell).text().trim().toUpperCase())
    .get();
  if (
    headerCells.length !== 4 ||
    headerCells[0] !== 'BRAND' ||
    headerCells[1] !== 'CAR' ||
    headerCells[2] !== 'TRUCK' ||
    headerCells[3] !== 'ALL'
  ) {
    throw new Error(
      `[usa/motor_intelligence] ${period} (${url}): encabezados inesperados: ${JSON.stringify(
        headerCells
      )}`
    );
  }

  const footerCells = $(rows[rows.length - 1])
    .find('td, th')
    .map((_, cell) => $(cell).text())
    .get();
  if (
    footerCells.length !== 4 ||
    !footerCells[0].toLowerCase().includes('total')
  ) {
    throw new Error(
      `[usa/motor_intelligence] ${period} (${url}): fila footer de totales inesperada: ${JSON.stringify(
        footerCells
      )}`
    );
  }

  const registrations: RawRegistrations[] = [];
  let sumCar = 0;
  let sumTruck = 0;
  let sumAll = 0;

  for (let index = 1; index < rows.length - 1; index++) {
    const rowData: string[] = [];
    $(rows[index])
      .find('td')
      .each((_, cell) => {
        rowData.push($(cell).text());
      });

    if (rowData.length !== 4) {
      throw new Error(
        `[usa/motor_intelligence] ${period} (${url}): fila ${index} tiene ${rowData.length} columnas (esperadas 4): ${JSON.stringify(
          rowData
        )}`
      );
    }

    const brand = rowData[0];
    if (brand.trim() === '') {
      throw new Error(
        `[usa/motor_intelligence] ${period} (${url}): fila ${index} con marca vacía`
      );
    }

    const carVal = parseStrictInteger(
      rowData[1],
      `${period} ${url} brand=${brand} col=car`
    );
    const truckVal = parseStrictInteger(
      rowData[2],
      `${period} ${url} brand=${brand} col=truck`
    );
    const allVal = parseStrictInteger(
      rowData[3],
      `${period} ${url} brand=${brand} col=all`
    );

    if (
      carVal !== undefined &&
      truckVal !== undefined &&
      allVal !== undefined &&
      carVal + truckVal !== allVal
    ) {
      throw new Error(
        `[usa/motor_intelligence] ${period} (${url}): suma car+truck no cuadra para "${brand}" (${carVal} + ${truckVal} !== ${allVal})`
      );
    }

    sumCar += carVal ?? 0;
    sumTruck += truckVal ?? 0;
    sumAll += allVal ?? 0;

    registrations.push({
      brand,
      car_registrations: rowData[1],
      truck_registrations: rowData[2],
      registrations: rowData[3],
      is_estimated: brand.endsWith('*'),
    });
  }

  if (registrations.length === 0) {
    throw new Error(
      `[usa/motor_intelligence] ${period} (${url}): tabla sin filas de marcas`
    );
  }

  const footerCar = parseStrictInteger(
    footerCells[1],
    `${period} ${url} footer=car`
  );
  const footerTruck = parseStrictInteger(
    footerCells[2],
    `${period} ${url} footer=truck`
  );
  const footerAll = parseStrictInteger(
    footerCells[3],
    `${period} ${url} footer=all`
  );

  if (footerAll !== undefined && footerAll > 0) {
    const diffAll = Math.abs(footerAll - sumAll);
    if (diffAll / footerAll > 0.01) {
      throw new Error(
        `[usa/motor_intelligence] ${period} (${url}): suma de marcas (${sumAll}) difiere más de 1% del total publicado (${footerAll})`
      );
    }
    if (
      diffAll > 0 ||
      (footerCar !== undefined && footerCar !== sumCar) ||
      (footerTruck !== undefined && footerTruck !== sumTruck)
    ) {
      console.warn(
        `[usa/motor_intelligence] ${period} (${url}): diferencia menor entre suma de marcas (car=${sumCar}, truck=${sumTruck}, all=${sumAll}) y fila ***Total*** (car=${footerCar}, truck=${footerTruck}, all=${footerAll})`
      );
    }
  }

  return registrations;
}

class Extractor extends MonthExtractor {
  constructor() {
    super({
      scope: 'usa',
      topic: 'car_registrations',
      folders: ['car_registrations', 'countries', 'usa'],
      source: 'motor_intelligence',
      fileext: 'json',
    });
  }

  async download(dateId: MonthDateId): Promise<Buffer | null> {
    const { year, month } = dateId;
    const period = formatPeriod(dateId);

    const mainPage = await fetchHtmlWithRetry(SOURCE_URL, period);
    const $ = cheerio.load(mainPage);
    const rawTitle = extractRawTitle($);
    const published = parsePublishedTitle(rawTitle, period, SOURCE_URL);

    if (published.year === year && published.month === month) {
      const registrations = parseMotorIntelligenceHtml(
        mainPage,
        dateId,
        SOURCE_URL
      );
      return Buffer.from(JSON.stringify(registrations, null, 2), 'utf-8');
    }

    const requestedNum = year * 12 + month;
    const publishedNum = published.year * 12 + published.month;

    // Período futuro o aún no publicado en la fuente
    if (requestedNum > publishedNum) {
      return null;
    }

    // Período anterior al publicado en portada: usar snapshot verificado de Wayback Machine si existe
    const archiveUrl = this.getOldSourceUrl(dateId);
    if (!archiveUrl) {
      console.warn(
        `[usa/motor_intelligence] ${period} (${SOURCE_URL}): la portada ya muestra "${published.normalized}" y no hay snapshot registrado en Wayback Machine para este período`
      );
      return null;
    }

    const archivePage = await fetchHtmlWithRetry(archiveUrl, period);
    const registrations = parseMotorIntelligenceHtml(
      archivePage,
      dateId,
      archiveUrl
    );
    return Buffer.from(JSON.stringify(registrations, null, 2), 'utf-8');
  }

  async transform(
    dateId: MonthDateId,
    fileData: FileData
  ): Promise<FileOuput[]> {
    const { year, month } = dateId;
    const period = formatPeriod(dateId);

    let parsedJson: unknown;
    try {
      parsedJson = JSON.parse(fileData.data.toString('utf-8'));
    } catch (error) {
      throw new Error(
        `[usa/motor_intelligence] ${period} (${fileData.path}): JSON inválido: ${
          error instanceof Error ? error.message : String(error)
        }`
      );
    }

    if (!Array.isArray(parsedJson) || parsedJson.length === 0) {
      throw new Error(
        `[usa/motor_intelligence] ${period} (${fileData.path}): archivo crudo vacío o con estructura inesperada`
      );
    }

    const rawRegistrations = parsedJson as RawRegistrations[];

    const Schema = z
      .object({
        year: z.number(),
        month: z.number(),
        brand: z.preprocess(
          (val: unknown) =>
            typeof val === 'string'
              ? val.replace('*', '').trim().toUpperCase()
              : val,
          z.string().min(1)
        ),
        car_registrations: z.number().int().optional(),
        truck_registrations: z.number().int().optional(),
        registrations: z.number().int().optional(),
        is_estimated: z.boolean(),
      })
      .strict();
    type Registrations = z.infer<typeof Schema>;

    const registrations: Registrations[] = [];
    for (const rawRegs of rawRegistrations) {
      const car = parseStrictInteger(
        rawRegs.car_registrations,
        `${period} ${fileData.path} brand=${rawRegs.brand} col=car`
      );
      const truck = parseStrictInteger(
        rawRegs.truck_registrations,
        `${period} ${fileData.path} brand=${rawRegs.brand} col=truck`
      );
      const all = parseStrictInteger(
        rawRegs.registrations,
        `${period} ${fileData.path} brand=${rawRegs.brand} col=all`
      );

      if (
        car !== undefined &&
        truck !== undefined &&
        all !== undefined &&
        car + truck !== all
      ) {
        throw new Error(
          `[usa/motor_intelligence] ${period} (${fileData.path}): suma car+truck no cuadra para "${rawRegs.brand}" (${car} + ${truck} !== ${all})`
        );
      }

      const parsed = Schema.parse({
        year,
        month,
        brand: rawRegs.brand,
        car_registrations: car,
        truck_registrations: truck,
        registrations: all,
        is_estimated: rawRegs.is_estimated,
      });
      registrations.push(parsed);
    }

    return [
      {
        name: 'registrations_by_brand',
        data: registrations,
        fields: OUTPUT_FIELDS,
      },
    ];
  }

  /**
   * Snapshots verificados en archive.org para períodos anteriores al mes en portada.
   * Único hueco sin captura disponible: 2023_4.
   */
  getOldSourceUrl(dateId: MonthDateId): string | null {
    return WAYBACK_URLS[dateId.toString()] ?? null;
  }
}

export default new Extractor();
