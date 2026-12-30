import axios from 'axios';
import * as cheerio from 'cheerio';
import xlsx from 'xlsx';
import z from 'zod';
import {
  FileData,
  FileOuput,
  MonthDateId,
  MonthExtractor,
} from '../../../../lib';

const SOURCE_URL =
  'https://www.statistik.at/statistiken/tourismus-und-verkehr/fahrzeuge/kfz-neuzulassungen';
const USER_AGENT =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';
const MAX_RETRIES = 3;

const MONTH_MAP: Record<number, string> = {
  1: 'Jänner',
  2: 'Februar',
  3: 'März',
  4: 'April',
  5: 'Mai',
  6: 'Juni',
  7: 'Juli',
  8: 'August',
  9: 'September',
  10: 'Oktober',
  11: 'November',
  12: 'Dezember',
};

const MONTH_NAME_TO_NUMBER: Record<string, number> = Object.fromEntries(
  Object.entries(MONTH_MAP).map(([num, name]) => [
    name.toLowerCase(),
    Number(num),
  ])
);

const FILE_LINK_REGEX =
  /^Tabelle:\s*Fahrzeug-Neuzulassungen\s+Jänner\s+bis\s+([A-Za-zÄÖÜäöüß]+)\s+(\d{4})\s*\(\.ods\)$/;

async function fetchWithRetry<T>(
  url: string,
  responseType: 'text' | 'arraybuffer',
  context: string
): Promise<T> {
  let lastError: unknown;
  for (let attempt = 1; attempt <= MAX_RETRIES; attempt++) {
    try {
      const response = await axios.get<T>(url, {
        responseType,
        timeout: 30_000,
        headers: {
          'User-Agent': USER_AGENT,
          Accept:
            responseType === 'text'
              ? 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8'
              : '*/*',
        },
      });
      return response.data;
    } catch (error) {
      lastError = error;
      if (attempt < MAX_RETRIES) {
        const delayMs = attempt * 1500;
        console.warn(
          `[austria/statistik_total] ${context}: intento ${attempt}/${MAX_RETRIES} falló para ${url} (${
            error instanceof Error ? error.message : String(error)
          }); reintentando en ${delayMs}ms`
        );
        await new Promise((resolve) => setTimeout(resolve, delayMs));
      }
    }
  }
  throw new Error(
    `[austria/statistik_total] ${context}: falló descarga tras ${MAX_RETRIES} intentos (${url}): ${
      lastError instanceof Error ? lastError.message : String(lastError)
    }`
  );
}

function isZipBuffer(buf: Buffer): boolean {
  return (
    buf.length >= 4 &&
    buf[0] === 0x50 &&
    buf[1] === 0x4b &&
    buf[2] === 0x03 &&
    buf[3] === 0x04
  );
}

function parsePositiveInt(
  value: unknown,
  label: string,
  context: string
): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    throw new Error(
      `[austria/statistik_total] ${context}: valor numérico inválido en "${label}": ${JSON.stringify(
        value
      )}`
    );
  }
  const rounded = Math.round(value);
  if (Math.abs(value - rounded) > 1e-6 || rounded < 0) {
    throw new Error(
      `[austria/statistik_total] ${context}: se esperaba entero >= 0 en "${label}", recibido ${value}`
    );
  }
  return rounded;
}

function parseShare(value: unknown, label: string, context: string): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    throw new Error(
      `[austria/statistik_total] ${context}: porcentaje inválido en "${label}": ${JSON.stringify(
        value
      )}`
    );
  }
  return parseFloat(value.toFixed(2));
}

function cellText(value: unknown): string {
  return String(value ?? '')
    .replace(/\s+/g, ' ')
    .trim();
}

function isDash(value: unknown): boolean {
  const txt = cellText(value);
  return txt === '-' || txt === '' || txt === '.';
}

class Extractor extends MonthExtractor {
  constructor() {
    super({
      scope: 'austria',
      topic: 'car_registrations',
      folders: ['car_registrations', 'countries', 'austria'],
      source: 'statistik_total',
      disabled: false,
      fileext: 'ods',
    });
  }

  async download(dateId: MonthDateId): Promise<Buffer | null> {
    const { year, month } = dateId;
    const period = dateId.toString();

    const html = await fetchWithRetry<string>(SOURCE_URL, 'text', period);
    const $ = cheerio.load(html);

    interface PublishedFile {
      year: number;
      maxMonth: number;
      href: string;
      text: string;
    }

    const published: PublishedFile[] = [];
    $('a[href]').each((_, element) => {
      const href = $(element).attr('href');
      if (!href) return;
      const text = (
        $(element).find('span.ce-uploads__text').text() || $(element).text()
      )
        .replace(/\s+/g, ' ')
        .trim();
      const match = text.match(FILE_LINK_REGEX);
      if (!match) return;

      const fileMonth = MONTH_NAME_TO_NUMBER[match[1].toLowerCase()];
      const fileYear = Number(match[2]);
      if (!fileMonth || !Number.isInteger(fileYear)) return;

      published.push({
        year: fileYear,
        maxMonth: fileMonth,
        href,
        text,
      });
    });

    if (published.length === 0) {
      throw new Error(
        `[austria/statistik_total] ${period}: no se encontró ningún enlace "Tabelle: Fahrzeug-Neuzulassungen Jänner bis ... (.ods)" en ${SOURCE_URL}; posible cambio en el HTML`
      );
    }

    const yearMatches = published
      .filter((item) => item.year === year && item.maxMonth >= month)
      .sort((a, b) => b.maxMonth - a.maxMonth);

    if (yearMatches.length === 0) {
      const latest = published.reduce((best, cur) =>
        cur.year * 100 + cur.maxMonth > best.year * 100 + best.maxMonth
          ? cur
          : best
      );
      const earliestYear = Math.min(...published.map((item) => item.year));

      if (year * 100 + month > latest.year * 100 + latest.maxMonth) {
        return null;
      }
      if (year < earliestYear) {
        console.warn(
          `[austria/statistik_total] ${period}: año anterior al archivo más antiguo disponible en ${SOURCE_URL} (${earliestYear})`
        );
        return null;
      }

      throw new Error(
        `[austria/statistik_total] ${period}: hueco inesperado en ${SOURCE_URL}; no hay archivo que cubra ${period} (disponible ${earliestYear}..${latest.year}-${String(
          latest.maxMonth
        ).padStart(2, '0')})`
      );
    }

    const chosen = yearMatches[0];
    const fileUrl = chosen.href.startsWith('http')
      ? chosen.href
      : `https://www.statistik.at${chosen.href}`;

    const arrayBuffer = await fetchWithRetry<ArrayBuffer>(
      fileUrl,
      'arraybuffer',
      period
    );
    const buffer = Buffer.from(arrayBuffer);

    if (!isZipBuffer(buffer)) {
      throw new Error(
        `[austria/statistik_total] ${period}: archivo descargado desde ${fileUrl} no es un .ods válido (${buffer.length} bytes)`
      );
    }

    return buffer;
  }

  async transform(
    dateId: MonthDateId,
    fileData: FileData
  ): Promise<FileOuput[]> {
    const { year, month } = dateId;
    const period = dateId.toString();
    const expectedMonthName = MONTH_MAP[month];

    const workbook = xlsx.read(fileData.data, { type: 'buffer' });
    const sheetName = workbook.SheetNames.find(
      (name) => name.trim() === expectedMonthName
    );
    if (!sheetName) {
      throw new Error(
        `[austria/statistik_total] ${period}: hoja "${expectedMonthName}" no encontrada en ${
          fileData.path
        } (hojas disponibles: ${workbook.SheetNames.join(', ')})`
      );
    }

    const sheet = workbook.Sheets[sheetName];
    const rows = xlsx.utils.sheet_to_json<unknown[]>(sheet, {
      header: 1,
      defval: '',
    });

    const context = `${period} (${fileData.path} / ${sheetName})`;
    const expectedPeriodHeader = `${expectedMonthName} ${year}`;

    const findRowIndex = (
      predicate: (row: unknown[]) => boolean,
      startIdx: number,
      description: string
    ): number => {
      for (let i = startIdx; i < rows.length; i++) {
        if (predicate(rows[i])) return i;
      }
      throw new Error(
        `[austria/statistik_total] ${context}: no se encontró "${description}" a partir de la fila ${startIdx}`
      );
    };

    const verifyHeaderPeriod = (headerRow: unknown[], tableName: string) => {
      const col1 = cellText(headerRow[1]);
      if (col1 !== expectedPeriodHeader) {
        throw new Error(
          `[austria/statistik_total] ${context}: encabezado inesperado en ${tableName}; se esperaba "${expectedPeriodHeader}", recibido "${col1}"`
        );
      }
    };

    // 1. Tabelle 2: Pkw-Neuzulassungen nach Kraftstoffart bzw. Energiequelle
    const fuelTitleIdx = findRowIndex(
      (r) =>
        cellText(r[0]) ===
        'Tabelle 2: Pkw-Neuzulassungen nach Kraftstoffart bzw. Energiequelle',
      0,
      'Tabelle 2: Pkw-Neuzulassungen nach Kraftstoffart bzw. Energiequelle'
    );
    const fuelHeaderIdx = fuelTitleIdx + 1;
    verifyHeaderPeriod(rows[fuelHeaderIdx], 'Tabelle 2');
    const fuelEndIdx = findRowIndex(
      (r) => cellText(r[0]) === 'Pkw insgesamt',
      fuelHeaderIdx + 1,
      'Pkw insgesamt (Tabelle 2)'
    );

    const officialPkwTotal = parsePositiveInt(
      rows[fuelEndIdx][1],
      'Pkw insgesamt (Tabelle 2)',
      context
    );

    const FuelSchema = z
      .object({
        year: z.number().int(),
        month: z.number().int(),
        fuel_type: z.string().min(1),
        is_sub_category: z.boolean(),
        registrations: z.number().int().nonnegative(),
        market_share: z.number(),
      })
      .strict();

    const registrationsByFuel: z.infer<typeof FuelSchema>[] = [];
    let officialEvTotal: number | null = null;
    let fuelMainSum = 0;

    for (let i = fuelHeaderIdx + 1; i < fuelEndIdx; i++) {
      const rawLabel = cellText(rows[i][0]);
      if (!rawLabel) continue;
      if (isDash(rows[i][1])) continue;

      const isSub = rawLabel.toLowerCase().startsWith('darunter ');
      const cleanedLabel = rawLabel.replace(/Plug-In\d+$/, 'Plug-In');
      const registrations = parsePositiveInt(rows[i][1], rawLabel, context);
      const market_share = parseShare(rows[i][2], rawLabel, context);

      if (!isSub) {
        fuelMainSum += registrations;
      }
      if (cleanedLabel === 'Elektro') {
        officialEvTotal = registrations;
      }

      registrationsByFuel.push(
        FuelSchema.parse({
          year,
          month,
          fuel_type: cleanedLabel,
          is_sub_category: isSub,
          registrations,
          market_share,
        })
      );
    }

    if (registrationsByFuel.length === 0) {
      throw new Error(
        `[austria/statistik_total] ${context}: Tabelle 2 (combustibles) quedó vacía`
      );
    }
    if (fuelMainSum !== officialPkwTotal) {
      throw new Error(
        `[austria/statistik_total] ${context}: suma de combustibles (${fuelMainSum}) no cuadra con Pkw insgesamt (${officialPkwTotal})`
      );
    }
    if (officialEvTotal === null) {
      throw new Error(
        `[austria/statistik_total] ${context}: fila "Elektro" no encontrada en Tabelle 2`
      );
    }

    // 2. Tabelle 6: Pkw-Neuzulassungen nach TOP 20 Typen
    const top20TitleIdx = findRowIndex(
      (r) =>
        cellText(r[0]) === 'Tabelle 6: Pkw-Neuzulassungen nach TOP 20 Typen',
      fuelEndIdx,
      'Tabelle 6: Pkw-Neuzulassungen nach TOP 20 Typen'
    );
    const top20HeaderIdx = top20TitleIdx + 1;
    verifyHeaderPeriod(rows[top20HeaderIdx], 'Tabelle 6');
    const top20EndIdx = findRowIndex(
      (r) => cellText(r[0]) === 'Pkw insgesamt',
      top20HeaderIdx + 1,
      'Pkw insgesamt (Tabelle 6)'
    );
    const top20ReportedTotal = parsePositiveInt(
      rows[top20EndIdx][1],
      'Pkw insgesamt (Tabelle 6)',
      context
    );

    const ModelSchema = z
      .object({
        year: z.number().int(),
        month: z.number().int(),
        model: z.string().min(1),
        registrations: z.number().int().nonnegative(),
        market_share: z.number(),
      })
      .strict();

    const top20ByModel: z.infer<typeof ModelSchema>[] = [];
    let top20Sum = 0;

    for (let i = top20HeaderIdx + 1; i < top20EndIdx; i++) {
      const label = cellText(rows[i][0]);
      if (!label || isDash(rows[i][1])) continue;
      const registrations = parsePositiveInt(rows[i][1], label, context);
      const market_share = parseShare(rows[i][2], label, context);
      top20Sum += registrations;
      top20ByModel.push(
        ModelSchema.parse({
          year,
          month,
          model: label.toUpperCase(),
          registrations,
          market_share,
        })
      );
    }

    if (top20Sum !== top20ReportedTotal || top20ReportedTotal !== officialPkwTotal) {
      throw new Error(
        `[austria/statistik_total] ${context}: suma TOP 20 modelos (${top20Sum}) / total tabla (${top20ReportedTotal}) no cuadra con Pkw insgesamt (${officialPkwTotal})`
      );
    }

    // 3. Tabelle 7: Pkw-Neuzulassungen nach TOP 10 Marken und Typen mit Elektroantrieb
    const evTitleIdx = findRowIndex(
      (r) =>
        cellText(r[0]) ===
        'Tabelle 7: Pkw-Neuzulassungen nach TOP 10 Marken und Typen mit Elektroantrieb',
      top20EndIdx,
      'Tabelle 7: Pkw-Neuzulassungen nach TOP 10 Marken und Typen mit Elektroantrieb'
    );
    const evBrandHeaderIdx = evTitleIdx + 1;
    verifyHeaderPeriod(rows[evBrandHeaderIdx], 'Tabelle 7');
    const evModelHeaderIdx = findRowIndex(
      (r) => cellText(r[0]) === 'Marke/Type',
      evBrandHeaderIdx + 1,
      'Marke/Type (Tabelle 7)'
    );
    const evEndIdx = findRowIndex(
      (r) => cellText(r[0]) === 'Pkw mit Elektroantrieb insgesamt',
      evModelHeaderIdx + 1,
      'Pkw mit Elektroantrieb insgesamt (Tabelle 7)'
    );
    const evReportedTotal = parsePositiveInt(
      rows[evEndIdx][1],
      'Pkw mit Elektroantrieb insgesamt (Tabelle 7)',
      context
    );

    const BrandSchema = z
      .object({
        year: z.number().int(),
        month: z.number().int(),
        brand: z.string().min(1),
        registrations: z.number().int().nonnegative(),
        market_share: z.number(),
      })
      .strict();

    const top10EvByBrand: z.infer<typeof BrandSchema>[] = [];
    let evBrandSum = 0;
    for (let i = evBrandHeaderIdx + 1; i < evModelHeaderIdx; i++) {
      const label = cellText(rows[i][0]);
      if (!label || isDash(rows[i][1])) continue;
      const registrations = parsePositiveInt(rows[i][1], label, context);
      const market_share = parseShare(rows[i][2], label, context);
      evBrandSum += registrations;
      top10EvByBrand.push(
        BrandSchema.parse({
          year,
          month,
          brand: label.toUpperCase(),
          registrations,
          market_share,
        })
      );
    }

    const top10EvByModel: z.infer<typeof ModelSchema>[] = [];
    let evModelSum = 0;
    for (let i = evModelHeaderIdx + 1; i < evEndIdx; i++) {
      const label = cellText(rows[i][0]);
      if (!label || isDash(rows[i][1])) continue;
      const registrations = parsePositiveInt(rows[i][1], label, context);
      const market_share = parseShare(rows[i][2], label, context);
      evModelSum += registrations;
      top10EvByModel.push(
        ModelSchema.parse({
          year,
          month,
          model: label.toUpperCase(),
          registrations,
          market_share,
        })
      );
    }

    if (
      evBrandSum !== evReportedTotal ||
      evModelSum !== evReportedTotal ||
      evReportedTotal !== officialEvTotal
    ) {
      throw new Error(
        `[austria/statistik_total] ${context}: suma EV marcas (${evBrandSum}) / EV modelos (${evModelSum}) / total tabla (${evReportedTotal}) no cuadra con Elektro de Tabelle 2 (${officialEvTotal})`
      );
    }

    // 4. Tabelle 8 (enero) / Tabelle 15 (feb-dic): Pkw-Neuzulassungen nach Marke(n)
    const brandTitleIdx = findRowIndex(
      (r) => /:\s*Pkw-Neuzulassungen nach Marken?$/.test(cellText(r[0])),
      evEndIdx,
      'Tabelle 8/15: Pkw-Neuzulassungen nach Marke'
    );
    const brandHeaderIdx = brandTitleIdx + 1;
    verifyHeaderPeriod(rows[brandHeaderIdx], 'Tabelle 8/15');
    const brandEndIdx = findRowIndex(
      (r) => cellText(r[0]) === 'Pkw insgesamt',
      brandHeaderIdx + 1,
      'Pkw insgesamt (Tabelle 8/15)'
    );
    const brandReportedTotal = parsePositiveInt(
      rows[brandEndIdx][1],
      'Pkw insgesamt (Tabelle 8/15)',
      context
    );

    const registrationsByBrand: z.infer<typeof BrandSchema>[] = [];
    let brandSum = 0;

    for (let i = brandHeaderIdx + 1; i < brandEndIdx; i++) {
      const label = cellText(rows[i][0]);
      if (!label || isDash(rows[i][1])) continue;
      const registrations = parsePositiveInt(rows[i][1], label, context);
      const market_share = parseShare(rows[i][2], label, context);
      brandSum += registrations;
      registrationsByBrand.push(
        BrandSchema.parse({
          year,
          month,
          brand: label.toUpperCase(),
          registrations,
          market_share,
        })
      );
    }

    if (registrationsByBrand.length === 0) {
      throw new Error(
        `[austria/statistik_total] ${context}: Tabelle 8/15 (marcas) quedó vacía`
      );
    }
    if (brandSum !== brandReportedTotal || brandReportedTotal !== officialPkwTotal) {
      throw new Error(
        `[austria/statistik_total] ${context}: suma marcas (${brandSum}) / total tabla (${brandReportedTotal}) no cuadra con Pkw insgesamt (${officialPkwTotal})`
      );
    }

    return [
      {
        name: 'registrations_by_brand',
        data: registrationsByBrand,
      },
      {
        name: 'registrations_by_fuel',
        data: registrationsByFuel,
      },
      {
        name: 'top_10_ev_by_brand',
        data: top10EvByBrand,
      },
      {
        name: 'top_10_ev_by_model',
        data: top10EvByModel,
      },
      {
        name: 'top_20_by_model',
        data: top20ByModel,
      },
    ];
  }
}

export default new Extractor();
