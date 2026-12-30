import axios from 'axios';
import * as cheerio from 'cheerio';
import xlsx from 'xlsx';
import z from 'zod';
import {
  DateId,
  DayDateId,
  DayExtractor,
  FileData,
  FileOuput,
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

const PROVISIONAL_LINK_REGEX =
  /^Tabelle:\s*Vorläufige\s+Kfz-Neuzulassungen\s+1\.\s+bis\s+(\d{1,2})\.\s+([A-Za-zÄÖÜäöüß]+)\s+(\d{4})\s+nach\s+Marke\s*\(\.ods\)$/;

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
          `[austria/statistik_provisional] ${context}: intento ${attempt}/${MAX_RETRIES} falló para ${url} (${
            error instanceof Error ? error.message : String(error)
          }); reintentando en ${delayMs}ms`
        );
        await new Promise((resolve) => setTimeout(resolve, delayMs));
      }
    }
  }
  throw new Error(
    `[austria/statistik_provisional] ${context}: falló descarga tras ${MAX_RETRIES} intentos (${url}): ${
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

function cellText(value: unknown): string {
  return String(value ?? '')
    .replace(/\s+/g, ' ')
    .trim();
}

function isDash(value: unknown): boolean {
  const txt = cellText(value);
  return txt === '-' || txt === '' || txt === '.';
}

class Extractor extends DayExtractor {
  constructor() {
    super({
      scope: 'austria',
      topic: 'car_registrations',
      folders: ['car_registrations', 'countries', 'austria'],
      source: 'statistik_provisional',
      disabled: false,
      fileext: 'ods',
    });
  }

  /**
   * Cortes provisionales publicados por Statistik Austria:
   * - 1..9 del mes -> cierre del mes anterior (1..28/29/30/31)
   * - 10..19 del mes -> mes actual 1..10
   * - >= 20 del mes -> mes actual 1..20
   */
  async resolveId(): Promise<DateId> {
    const tmpDate = new Date();
    const day = tmpDate.getDate();
    if (day <= 9) {
      tmpDate.setDate(0);
      return new DayDateId(
        tmpDate.getFullYear(),
        tmpDate.getMonth() + 1,
        tmpDate.getDate()
      );
    } else if (day <= 19) {
      return new DayDateId(tmpDate.getFullYear(), tmpDate.getMonth() + 1, 10);
    } else {
      return new DayDateId(tmpDate.getFullYear(), tmpDate.getMonth() + 1, 20);
    }
  }

  async download(dateId: DayDateId): Promise<Buffer | null> {
    const { year, month, day } = dateId;
    const period = dateId.toString();

    const html = await fetchWithRetry<string>(SOURCE_URL, 'text', period);
    const $ = cheerio.load(html);

    let provisionalLinksFound = 0;
    let matchedHref: string | null = null;
    const expectedMonthName = MONTH_MAP[month].toLowerCase();

    $('a[href]').each((_, element) => {
      const href = $(element).attr('href');
      if (!href) return;
      const text = (
        $(element).find('span.ce-uploads__text').text() || $(element).text()
      )
        .replace(/\s+/g, ' ')
        .trim();
      const match = text.match(PROVISIONAL_LINK_REGEX);
      if (!match) return;

      provisionalLinksFound++;
      const linkDay = Number(match[1]);
      const linkMonthName = match[2].toLowerCase();
      const linkYear = Number(match[3]);

      if (
        linkYear === year &&
        linkMonthName === expectedMonthName &&
        linkDay === day
      ) {
        matchedHref = href;
      }
    });

    if (provisionalLinksFound === 0) {
      throw new Error(
        `[austria/statistik_provisional] ${period}: no se encontró ningún enlace "Tabelle: Vorläufige Kfz-Neuzulassungen ... (.ods)" en ${SOURCE_URL}; posible cambio en el HTML`
      );
    }

    if (!matchedHref) {
      return null;
    }

    const fileUrl = matchedHref.startsWith('http')
      ? matchedHref
      : `https://www.statistik.at${matchedHref}`;

    const arrayBuffer = await fetchWithRetry<ArrayBuffer>(
      fileUrl,
      'arraybuffer',
      period
    );
    const buffer = Buffer.from(arrayBuffer);

    if (!isZipBuffer(buffer)) {
      throw new Error(
        `[austria/statistik_provisional] ${period}: archivo descargado desde ${fileUrl} no es un .ods válido (${buffer.length} bytes)`
      );
    }

    return buffer;
  }

  async transform(dateId: DayDateId, fileData: FileData): Promise<FileOuput[]> {
    const { year, month, day } = dateId;
    const period = dateId.toString();
    const context = `${period} (${fileData.path})`;

    const workbook = xlsx.read(fileData.data, { type: 'buffer' });
    const sheetName =
      workbook.SheetNames.find((n) => n.trim().toLowerCase() === 'pkw') ||
      workbook.SheetNames[0];
    if (!sheetName) {
      throw new Error(
        `[austria/statistik_provisional] ${context}: el archivo .ods no contiene hojas`
      );
    }

    const sheet = workbook.Sheets[sheetName];
    const rows = xlsx.utils.sheet_to_json<unknown[]>(sheet, {
      header: 1,
      defval: '',
    });

    const title = cellText(rows[0]?.[0]);
    const expectedTitleFragment = `1. bis ${day}. ${MONTH_MAP[month]} ${year}`;
    if (!title.includes(expectedTitleFragment)) {
      throw new Error(
        `[austria/statistik_provisional] ${context}: título de hoja "${title}" no coincide con período esperado "${expectedTitleFragment}"`
      );
    }

    const headerIdx = rows.findIndex(
      (r) =>
        cellText(r[0]) === 'Marke' &&
        cellText(r[2]).toLowerCase() === 'anteil in %'
    );
    if (headerIdx < 0) {
      throw new Error(
        `[austria/statistik_provisional] ${context}: encabezado "Marke / Anteil in %" no encontrado`
      );
    }

    const endIdx = rows.findIndex(
      (r, idx) =>
        idx > headerIdx && cellText(r[0]).toUpperCase() === 'PKW INSGESAMT'
    );
    if (endIdx < 0) {
      throw new Error(
        `[austria/statistik_provisional] ${context}: fila "PKW INSGESAMT" no encontrada`
      );
    }

    const reportedTotal = rows[endIdx][1];
    if (typeof reportedTotal !== 'number' || !Number.isFinite(reportedTotal)) {
      throw new Error(
        `[austria/statistik_provisional] ${context}: total "PKW INSGESAMT" inválido: ${JSON.stringify(
          reportedTotal
        )}`
      );
    }

    const Schema = z
      .object({
        year: z.number().int(),
        month: z.number().int(),
        day: z.number().int(),
        brand: z.string().min(1),
        registrations: z.number().int().nonnegative(),
        market_share: z.number(),
      })
      .strict();

    const registrations: z.infer<typeof Schema>[] = [];
    let sum = 0;

    for (let i = headerIdx + 1; i < endIdx; i++) {
      const brand = cellText(rows[i][0]);
      if (!brand || isDash(rows[i][1])) continue;
      const count = rows[i][1];
      const share = rows[i][2];
      if (
        typeof count !== 'number' ||
        !Number.isFinite(count) ||
        typeof share !== 'number' ||
        !Number.isFinite(share)
      ) {
        throw new Error(
          `[austria/statistik_provisional] ${context}: fila inválida para marca "${brand}": ${JSON.stringify(
            rows[i].slice(0, 3)
          )}`
        );
      }

      const roundedCount = Math.round(count);
      sum += roundedCount;
      registrations.push(
        Schema.parse({
          year,
          month,
          day,
          brand: brand.toUpperCase(),
          registrations: roundedCount,
          market_share: parseFloat(share.toFixed(2)),
        })
      );
    }

    if (registrations.length === 0) {
      throw new Error(
        `[austria/statistik_provisional] ${context}: no se extrajo ninguna marca`
      );
    }
    if (sum !== Math.round(reportedTotal)) {
      throw new Error(
        `[austria/statistik_provisional] ${context}: suma de marcas (${sum}) no cuadra con PKW INSGESAMT (${reportedTotal})`
      );
    }

    return [
      {
        name: 'registrations_by_brand',
        data: registrations,
      },
    ];
  }
}

export default new Extractor();
