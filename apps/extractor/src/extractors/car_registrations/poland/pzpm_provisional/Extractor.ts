import { AxiosError } from 'axios';
import * as cheerio from 'cheerio';
import PDFParser from 'pdf2json';
import z from 'zod';
import {
  DateId,
  DayDateId,
  DayExtractor,
  FileData,
  FileOuput,
} from '../../../../lib';
import {
  fetchPzpm,
  isPdfBuffer,
  normalizeKey,
  parseNullableNumber,
  toAbsolutePzpmUrl,
} from '../pzpmUtils';

const LOG_PREFIX = 'poland/pzpm_provisional';
const BASE_PATH =
  '/pl/Rynek-motoryzacyjny/Rejestracje-Pojazdow/DANE-CZASTKOWE-10-20-dni-bm.-OSOBOWE-CIEZAROWE-JEDNOSLADY';

const PartialTotalSchema = z
  .object({
    year: z.number().int(),
    month: z.number().int(),
    day: z.number().int(),
    vehicle_type: z.enum(['pc', 'lcv', 'pc_and_lcv', 'cv_over_3_5t']),
    registrations: z.number().int().nonnegative(),
    prev_year_registrations: z.number().int().nonnegative().nullable(),
    yoy_change_pct: z.number().nullable(),
    prev_month_registrations: z.number().int().nonnegative().nullable(),
    mom_change_pct: z.number().nullable(),
    daily_average: z.number().nullable(),
    prev_year_daily_average: z.number().nullable(),
    daily_average_yoy_change_pct: z.number().nullable(),
    business_days_in_month: z.number().int().positive().nullable(),
    business_days_in_period: z.number().int().positive().nullable(),
  })
  .strict();

interface PdfToken {
  x: number;
  y: number;
  text: string;
}

function extractPdfTokens(buffer: Buffer): Promise<PdfToken[]> {
  return new Promise((resolve, reject) => {
    const parser = new PDFParser();
    parser.on('pdfParser_dataError', (err: { parserError?: Error } | Error) => {
      reject(
        err instanceof Error
          ? err
          : err?.parserError || new Error('PDF parse error')
      );
    });
    parser.on('pdfParser_dataReady', (data: { Pages?: { Texts?: { x: number; y: number; R?: { T?: string }[] }[] }[] }) => {
      const tokens: PdfToken[] = [];
      for (const page of data.Pages || []) {
        for (const t of page.Texts || []) {
          const raw = (t.R || []).map((r) => r.T || '').join('');
          let decoded = raw;
          try {
            decoded = decodeURIComponent(raw);
          } catch {
            decoded = raw;
          }
          const text = decoded.replace(/\s+/g, ' ').trim();
          if (text) {
            tokens.push({ x: t.x, y: t.y, text });
          }
        }
      }
      resolve(tokens);
    });
    parser.parseBuffer(buffer);
  });
}

function groupRowsByY(tokens: PdfToken[], yTolerance = 0.6): PdfToken[][] {
  const sorted = [...tokens].sort((a, b) => a.y - b.y || a.x - b.x);
  const rows: PdfToken[][] = [];
  for (const tok of sorted) {
    const last = rows[rows.length - 1];
    if (last && Math.abs(last[0].y - tok.y) <= yTolerance) {
      last.push(tok);
    } else {
      rows.push([tok]);
    }
  }
  for (const r of rows) {
    r.sort((a, b) => a.x - b.x);
  }
  return rows;
}

class CutDateId extends DayDateId {
  static fromText(text: string): CutDateId {
    const [year, month, day] = text.split(/[-_]/).map((x) => parseInt(x));
    return new CutDateId(year, month, day);
  }

  toPeriodFilter(): Record<string, number> {
    return { year: this.year, month: this.month, day: this.day };
  }
}

class Extractor extends DayExtractor {
  constructor() {
    super({
      scope: 'poland',
      topic: 'car_registrations',
      folders: ['car_registrations', 'countries', 'poland'],
      source: 'pzpm_provisional',
      disabled: false,
      fileext: 'pdf',
    });
  }

  /**
   * Cortes provisionales publicados por PZPM:
   * - días 1..10 del mes -> corte de 20 días del mes anterior
   * - días 11..20 del mes -> corte de 10 días del mes actual
   * - días >= 21 del mes -> corte de 20 días del mes actual
   */
  async resolveId(): Promise<DateId> {
    const now = new Date();
    const day = now.getDate();
    if (day <= 10) {
      const prev = new Date(now.getFullYear(), now.getMonth() - 1, 20);
      return new CutDateId(prev.getFullYear(), prev.getMonth() + 1, 20);
    }
    if (day <= 20) {
      return new CutDateId(now.getFullYear(), now.getMonth() + 1, 10);
    }
    return new CutDateId(now.getFullYear(), now.getMonth() + 1, 20);
  }

  async resolveIdFromText(text: string): Promise<DateId> {
    return CutDateId.fromText(text);
  }

  async download(dateId: DayDateId): Promise<Buffer | null> {
    const { year, month, day } = dateId;
    const period = dateId.toString();

    if (day !== 10 && day !== 20) {
      return null;
    }

    const yearUrl = toAbsolutePzpmUrl(`${BASE_PATH}/${year}`);
    let html: string;
    try {
      html = await fetchPzpm<string>(yearUrl, 'text', LOG_PREFIX, period);
    } catch (error) {
      const e = error as AxiosError;
      if (e.response?.status === 404 || e.response?.status === 401) {
        return null;
      }
      throw error;
    }

    const $ = cheerio.load(html);
    const mm = String(month).padStart(2, '0');
    const filePattern = new RegExp(
      `PC_LCV_CV_VOLUMES?_${day}d_${mm}_${year}\\.pdf$`,
      'i'
    );

    let anyPdfCount = 0;
    let matchedHref: string | null = null;
    $('a[href]').each((_, el) => {
      const href = $(el).attr('href');
      if (!href || !/\/content\/download\/.+\.pdf$/i.test(href)) return;
      anyPdfCount++;
      if (!matchedHref && filePattern.test(href)) {
        matchedHref = href;
      }
    });

    if (anyPdfCount === 0) {
      throw new Error(
        `[${LOG_PREFIX}] ${period}: no se encontró ningún PDF en ${yearUrl}; posible cambio de HTML`
      );
    }

    if (!matchedHref) {
      return null;
    }

    const fileUrl = toAbsolutePzpmUrl(matchedHref);
    const arrayBuffer = await fetchPzpm<ArrayBuffer>(
      fileUrl,
      'arraybuffer',
      LOG_PREFIX,
      period
    );
    const buffer = Buffer.from(arrayBuffer);

    if (!isPdfBuffer(buffer)) {
      throw new Error(
        `[${LOG_PREFIX}] ${period}: archivo descargado desde ${fileUrl} no es un PDF válido (${buffer.length} bytes)`
      );
    }

    return buffer;
  }

  async transform(dateId: DayDateId, fileData: FileData): Promise<FileOuput[]> {
    const { year, month, day } = dateId;
    const context = `${dateId.toString()} (${fileData.path})`;
    const tokens = await extractPdfTokens(fileData.data);
    if (tokens.length === 0) {
      throw new Error(`[${LOG_PREFIX}] ${context}: PDF sin tokens de texto`);
    }

    // Validate period mentioned in title
    const fullText = normalizeKey(tokens.map((t) => t.text).join(' '));
    if (!fullText.includes(String(year)) || !fullText.includes(`${day} dniach`)) {
      throw new Error(
        `[${LOG_PREFIX}] ${context}: título del PDF no coincide con corte ${day}d/${year}`
      );
    }

    // Find split X between left table (totals) and right table (daily averages)
    // using the second "SO" label token
    const soTokens = tokens
      .filter((t) => normalizeKey(t.text) === 'so')
      .sort((a, b) => a.x - b.x);
    const maxX = Math.max(...tokens.map((t) => t.x));
    const midX = soTokens.length >= 2 ? soTokens[1].x : maxX * 0.55;

    const rows = groupRowsByY(tokens, 0.7);

    // Extract business days
    let businessDaysInMonth: number | null = null;
    let businessDaysInPeriod: number | null = null;

    for (const r of rows) {
      const leftText = normalizeKey(
        r
          .filter((t) => t.x < midX)
          .map((t) => t.text)
          .join(' ')
      );
      const rightText = normalizeKey(
        r
          .filter((t) => t.x >= midX)
          .map((t) => t.text)
          .join(' ')
      );

      if (leftText.includes('dni rob') && businessDaysInMonth === null) {
        const nums = r
          .filter((t) => t.x < midX)
          .map((t) => parseNullableNumber(t.text))
          .filter((n): n is number => n !== null && n >= 15 && n <= 25);
        if (nums.length > 0) businessDaysInMonth = Math.round(nums[0]);
      }

      if (
        (rightText.includes('10/20') || leftText.includes('kalendarzowych')) &&
        businessDaysInPeriod === null
      ) {
        const rightNums = r
          .filter((t) => t.x >= midX)
          .map((t) => parseNullableNumber(t.text))
          .filter((n): n is number => n !== null && n >= 1 && n <= 20);
        if (rightNums.length > 0) {
          businessDaysInPeriod = Math.round(rightNums[0]);
        }
      }
    }

    // Fallback by Y-proximity to the "10/20" label token when the multi-line
    // label wraps slightly higher than the numeric cells (e.g. 2026-08-10, 2026-11-10)
    if (businessDaysInPeriod === null) {
      const periodLabelToken = tokens.find(
        (t) => t.x >= midX && normalizeKey(t.text).includes('10/20')
      );
      if (periodLabelToken) {
        const nearbyNums = tokens
          .filter(
            (t) =>
              t.x >= midX &&
              t.x > periodLabelToken.x &&
              Math.abs(t.y - periodLabelToken.y) <= 0.6
          )
          .sort((a, b) => a.x - b.x)
          .map((t) => parseNullableNumber(t.text))
          .filter((n): n is number => n !== null && n >= 1 && n <= 20);
        if (nearbyNums.length > 0) {
          businessDaysInPeriod = Math.round(nearbyNums[0]);
        }
      }
    }

    // Locate the 4 vehicle rows by their Polish label token on the left side
    const targets: {
      vehicle_type: z.infer<typeof PartialTotalSchema>['vehicle_type'];
      matchLabel: (k: string) => boolean;
    }[] = [
      { vehicle_type: 'pc', matchLabel: (k) => k === 'so' || k === 'so pc' },
      { vehicle_type: 'lcv', matchLabel: (k) => k === 'sd' || k === 'sd lcv' },
      {
        vehicle_type: 'pc_and_lcv',
        matchLabel: (k) => k === 'so i sd' || k === 'so i sd pc&lcv',
      },
      {
        vehicle_type: 'cv_over_3_5t',
        matchLabel: (k) => k.startsWith('sc>3,5t') || k.startsWith('sc >3,5t'),
      },
    ];

    // Find label Y positions on the left half
    const results: z.infer<typeof PartialTotalSchema>[] = [];
    for (const target of targets) {
      const labelTok = tokens.find(
        (t) => t.x < midX * 0.35 && target.matchLabel(normalizeKey(t.text))
      );
      if (!labelTok) {
        throw new Error(
          `[${LOG_PREFIX}] ${context}: no se encontró etiqueta para "${target.vehicle_type}" en el PDF`
        );
      }

      // Numbers for this row sit within y +/- 1.2 of the label (label is 2 lines: "SO" / "PC")
      const band = tokens
        .filter((t) => Math.abs(t.y - labelTok.y) <= 1.2)
        .sort((a, b) => a.x - b.x);

      const leftNums = band
        .filter((t) => t.x > labelTok.x + 1 && t.x < midX)
        .map((t) => parseNullableNumber(t.text))
        .filter((n): n is number => n !== null);

      const rightNums = band
        .filter((t) => t.x >= midX + 3)
        .map((t) => parseNullableNumber(t.text))
        .filter((n): n is number => n !== null);

      if (leftNums.length < 5) {
        throw new Error(
          `[${LOG_PREFIX}] ${context}: se esperaban 5 números en tabla izquierda para "${
            target.vehicle_type
          }", obtenidos ${JSON.stringify(leftNums)}`
        );
      }

      results.push(
        PartialTotalSchema.parse({
          year,
          month,
          day,
          vehicle_type: target.vehicle_type,
          registrations: Math.round(leftNums[0]),
          prev_year_registrations: Math.round(leftNums[1]),
          yoy_change_pct: leftNums[2],
          prev_month_registrations: Math.round(leftNums[3]),
          mom_change_pct: leftNums[4],
          daily_average: rightNums[0] ?? null,
          prev_year_daily_average: rightNums[1] ?? null,
          daily_average_yoy_change_pct: rightNums[2] ?? null,
          business_days_in_month: businessDaysInMonth,
          business_days_in_period: businessDaysInPeriod,
        })
      );
    }

    const byType = new Map(results.map((r) => [r.vehicle_type, r]));
    const pc = byType.get('pc');
    const lcv = byType.get('lcv');
    const pcAndLcv = byType.get('pc_and_lcv');

    if (!pc || !lcv || !pcAndLcv) {
      throw new Error(
        `[${LOG_PREFIX}] ${context}: faltan filas PC/LCV/PC&LCV tras parsear el PDF`
      );
    }

    if (pc.registrations + lcv.registrations !== pcAndLcv.registrations) {
      throw new Error(
        `[${LOG_PREFIX}] ${context}: PC (${pc.registrations}) + LCV (${lcv.registrations}) != PC&LCV (${pcAndLcv.registrations})`
      );
    }

    return [{ name: 'partial_totals', data: results }];
  }
}

export default new Extractor();
