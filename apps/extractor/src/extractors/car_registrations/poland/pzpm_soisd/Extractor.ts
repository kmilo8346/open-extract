import { AxiosError } from 'axios';
import * as cheerio from 'cheerio';
import xlsx from 'xlsx';
import z from 'zod';
import {
  FileData,
  FileOuput,
  MonthDateId,
  MonthExtractor,
} from '../../../../lib';
import {
  fetchPzpm,
  isExcelBuffer,
  matchesMonthAndYear,
  normalizeKey,
  normalizeText,
  parseNullableInt,
  parsePctFromRatio,
  parseRequiredInt,
  toAbsolutePzpmUrl,
} from '../pzpmUtils';

const LOG_PREFIX = 'poland/pzpm_soisd';
const BASE_PATH =
  '/pl/Rynek-motoryzacyjny/Rejestracje-Pojazdow/OSOBOWE-i-DOSTAWCZE';
const ROOT_URL = `https://www1.pzpm.org.pl${BASE_PATH}`;

const MonthlyTotalSchema = z
  .object({
    year: z.number().int(),
    month: z.number().int(),
    vehicle_type: z.enum([
      'pc',
      'lcv',
      'lcv_truck',
      'lcv_special',
      'pc_and_lcv',
    ]),
    registrations: z.number().int().nonnegative(),
    prev_year_registrations: z.number().int().nonnegative().nullable(),
    yoy_change_pct: z.number().nullable(),
    ytd_registrations: z.number().int().nonnegative(),
    prev_year_ytd_registrations: z.number().int().nonnegative().nullable(),
    ytd_yoy_change_pct: z.number().nullable(),
  })
  .strict();

const BrandRankingSchema = z
  .object({
    year: z.number().int(),
    month: z.number().int(),
    period_type: z.enum(['month', 'ytd']),
    rank: z.number().int().positive().nullable(),
    brand: z.string().min(1),
    is_other: z.boolean(),
    registrations: z.number().int(),
    market_share: z.number(),
    prev_year_registrations: z.number().int().nullable(),
    yoy_change_pct: z.number().nullable(),
  })
  .strict();

const ModelRankingSchema = z
  .object({
    year: z.number().int(),
    month: z.number().int(),
    period_type: z.enum(['month', 'ytd']),
    rank: z.number().int().positive().nullable(),
    model: z.string().min(1),
    is_other: z.boolean(),
    registrations: z.number().int(),
    market_share: z.number(),
    prev_year_registrations: z.number().int().nullable(),
    yoy_change_pct: z.number().nullable(),
  })
  .strict();

const BuyerBrandRankingSchema = BrandRankingSchema.extend({
  buyer_type: z.enum(['individual', 'business']),
}).strict();

const BuyerModelRankingSchema = ModelRankingSchema.extend({
  buyer_type: z.enum(['individual', 'business']),
}).strict();

interface ParsedRankingEntry {
  period_type: 'month' | 'ytd';
  rank: number | null;
  name: string;
  is_other: boolean;
  registrations: number;
  market_share: number;
  prev_year_registrations: number | null;
  yoy_change_pct: number | null;
}

function findSheet(
  wb: xlsx.WorkBook,
  targetName: string,
  context: string
): xlsx.WorkSheet {
  const target = normalizeKey(targetName);
  const matchedName = wb.SheetNames.find((n) => normalizeKey(n) === target);
  if (!matchedName) {
    throw new Error(
      `[${LOG_PREFIX}] ${context}: hoja "${targetName}" no encontrada (disponibles: ${wb.SheetNames.join(
        ', '
      )})`
    );
  }
  return wb.Sheets[matchedName];
}

function parseIntOrDash(
  value: unknown,
  field: string,
  context: string
): number {
  if (normalizeText(value) === '-') return 0;
  return parseRequiredInt(value, field, LOG_PREFIX, context);
}

/**
 * Parses a ranking subtable given:
 * - posCol: column of "Pozycja" (rank)
 * - nameCol: column of "Marka" / "Model"
 * - regCol: column of current registrations (share = regCol+1, prevReg = regCol+2, yoy = regCol+4)
 */
function parseRankingSubtable(
  rows: unknown[][],
  headerRowIdx: number,
  endRow: number,
  posCol: number,
  nameCol: number,
  regCol: number,
  periodType: 'month' | 'ytd',
  sheetLabel: string,
  context: string,
  uppercaseName: boolean
): { entries: ParsedRankingEntry[]; total: number } {
  const shareCol = regCol + 1;
  const prevRegCol = regCol + 2;
  const yoyCol = regCol + 4;

  // Find first data row (rank === 1) within 10 rows below headerRowIdx
  let startRow = -1;
  for (
    let r = headerRowIdx + 1;
    r < Math.min(endRow, headerRowIdx + 12);
    r++
  ) {
    const posVal = parseNullableInt(rows[r]?.[posCol]);
    const nameVal = normalizeText(rows[r]?.[nameCol]);
    if (posVal === 1 && nameVal) {
      startRow = r;
      break;
    }
  }

  if (startRow < 0) {
    throw new Error(
      `[${LOG_PREFIX}] ${context} (${sheetLabel}/${periodType}): no se encontró fila inicial (rank=1) tras encabezado en fila ${
        headerRowIdx + 1
      }`
    );
  }

  const entries: ParsedRankingEntry[] = [];
  let lastRank = 0;
  let rankedSum = 0;
  let othersReg = 0;
  let reportedSubtotal: number | null = null;
  let reportedTotal: number | null = null;

  for (let r = startRow; r < endRow; r++) {
    const row = rows[r] || [];
    const posKey = normalizeKey(row[posCol]);
    const nameText = normalizeText(row[nameCol]);

    if (
      posKey.startsWith('*') ||
      posKey.startsWith('rejestracje') ||
      posKey.startsWith('registrations') ||
      posKey.startsWith('zrodlo') ||
      posKey === 'pozycja'
    ) {
      break;
    }

    if (posKey.startsWith('razem 1-') || posKey.startsWith('razem 1 -')) {
      reportedSubtotal = parseIntOrDash(
        row[regCol],
        `${sheetLabel}/${periodType} subtotal`,
        context
      );
      continue;
    }

    if (posKey.startsWith('pozostale') || posKey.includes('others')) {
      const reg = parseIntOrDash(
        row[regCol],
        `${sheetLabel}/${periodType} others`,
        context
      );
      const share = parsePctFromRatio(row[shareCol]) ?? 0;
      const prevReg = parseNullableInt(row[prevRegCol]);
      const yoy = parsePctFromRatio(row[yoyCol]);
      if (reg < 0 || (prevReg !== null && prevReg < 0)) {
        console.warn(
          `[${LOG_PREFIX}] ${context} (${sheetLabel}/${periodType}): valor negativo en Pozostałe/Others (reg=${reg}, prev=${prevReg}) en Excel PZPM`
        );
      }
      othersReg = reg;
      entries.push({
        period_type: periodType,
        rank: null,
        name: 'OTHERS',
        is_other: true,
        registrations: reg,
        market_share: share,
        prev_year_registrations: prevReg,
        yoy_change_pct: yoy,
      });
      continue;
    }

    if (
      posKey.startsWith('razem / total') ||
      posKey === 'razem' ||
      posKey === 'total' ||
      posKey.startsWith('razem/')
    ) {
      reportedTotal = parseIntOrDash(
        row[regCol],
        `${sheetLabel}/${periodType} total`,
        context
      );
      break;
    }

    if (!nameText) {
      continue;
    }

    const parsedRank = parseNullableInt(row[posCol]);
    const rank =
      parsedRank !== null && parsedRank > 0 ? parsedRank : lastRank;
    if (rank <= 0) {
      throw new Error(
        `[${LOG_PREFIX}] ${context} (${sheetLabel}/${periodType}): rank inválido en fila ${
          r + 1
        } para "${nameText}"`
      );
    }
    lastRank = rank;

    const reg = parseIntOrDash(
      row[regCol],
      `${sheetLabel}/${periodType} "${nameText}"`,
      context
    );
    const share = parsePctFromRatio(row[shareCol]) ?? 0;
    const prevReg = parseNullableInt(row[prevRegCol]);
    const yoy = parsePctFromRatio(row[yoyCol]);

    rankedSum += reg;
    entries.push({
      period_type: periodType,
      rank,
      name: uppercaseName ? nameText.toUpperCase() : nameText,
      is_other: false,
      registrations: reg,
      market_share: share,
      prev_year_registrations: prevReg,
      yoy_change_pct: yoy,
    });
  }

  if (entries.filter((e) => !e.is_other).length === 0) {
    throw new Error(
      `[${LOG_PREFIX}] ${context} (${sheetLabel}/${periodType}): no se extrajo ninguna fila de ranking`
    );
  }
  const effectiveTotal =
    reportedTotal !== null ? reportedTotal : rankedSum + othersReg;
  if (reportedSubtotal !== null && rankedSum !== reportedSubtotal) {
    console.warn(
      `[${LOG_PREFIX}] ${context} (${sheetLabel}/${periodType}): suma Top N (${rankedSum}) != RAZEM 1-N (${reportedSubtotal}) en Excel PZPM`
    );
  }
  if (reportedTotal !== null && rankedSum + othersReg !== reportedTotal) {
    console.warn(
      `[${LOG_PREFIX}] ${context} (${sheetLabel}/${periodType}): suma Top N + Others (${
        rankedSum + othersReg
      }) != TOTAL (${reportedTotal}) en Excel PZPM`
    );
  }

  return { entries, total: effectiveTotal };
}

function parseBlock(
  rows: unknown[][],
  headerRowIdx: number,
  endRow: number,
  posCols: number[],
  sheetLabel: string,
  context: string,
  uppercaseName: boolean
): {
  entries: ParsedRankingEntry[];
  monthTotal: number;
  ytdTotal: number;
} {
  const leftPosCol = posCols[0];
  const monthRes = parseRankingSubtable(
    rows,
    headerRowIdx,
    endRow,
    leftPosCol,
    leftPosCol + 1,
    leftPosCol + 2,
    'month',
    sheetLabel,
    context,
    uppercaseName
  );

  // Case 1: 2 separate "Pozycja" columns (month on left, ytd on right)
  if (posCols.length >= 2) {
    const rightPosCol = posCols[1];
    // In some January sheets (e.g. 2019-01 REGON), the right YTD header is an empty placeholder
    let rightHasData = false;
    for (let r = headerRowIdx + 1; r < Math.min(endRow, headerRowIdx + 12); r++) {
      if (
        parseNullableInt(rows[r]?.[rightPosCol]) === 1 &&
        normalizeText(rows[r]?.[rightPosCol + 1])
      ) {
        rightHasData = true;
        break;
      }
    }
    if (rightHasData) {
      const ytdRes = parseRankingSubtable(
        rows,
        headerRowIdx,
        endRow,
        rightPosCol,
        rightPosCol + 1,
        rightPosCol + 2,
        'ytd',
        sheetLabel,
        context,
        uppercaseName
      );
      return {
        entries: [...monthRes.entries, ...ytdRes.entries],
        monthTotal: monthRes.total,
        ytdTotal: ytdRes.total,
      };
    }
    const ytdClone: ParsedRankingEntry[] = monthRes.entries.map((e) => ({
      ...e,
      period_type: 'ytd',
    }));
    return {
      entries: [...monthRes.entries, ...ytdClone],
      monthTotal: monthRes.total,
      ytdTotal: monthRes.total,
    };
  }

  // Case 2: 1 "Pozycja" column with a "Rok narastająco" / "YTD" column on the same row (2019–2024 brands)
  const headerRow = rows[headerRowIdx] || [];
  let ytdCol = -1;
  for (let c = leftPosCol + 3; c < headerRow.length; c++) {
    const k = normalizeKey(headerRow[c]);
    if (k.includes('narastajaco') || k.includes('ytd')) {
      ytdCol = c;
      break;
    }
  }

  if (ytdCol >= 0) {
    const ytdRes = parseRankingSubtable(
      rows,
      headerRowIdx,
      endRow,
      leftPosCol,
      leftPosCol + 1,
      ytdCol,
      'ytd',
      sheetLabel,
      context,
      uppercaseName
    );
    // In single-"Pozycja" tables (2019–2024 brands), the published Pozycja column
    // is the YTD rank; recompute monthly rank from monthly registrations so
    // period_type='month' is accurately ranked.
    const rankedMonth = monthRes.entries
      .filter((e) => !e.is_other)
      .sort((a, b) => b.registrations - a.registrations)
      .map((e, idx) => ({ ...e, rank: idx + 1 }));
    const otherMonth = monthRes.entries.filter((e) => e.is_other);
    return {
      entries: [...rankedMonth, ...otherMonth, ...ytdRes.entries],
      monthTotal: monthRes.total,
      ytdTotal: ytdRes.total,
    };
  }

  // Case 3: January report (month === ytd, single table without separate YTD column)
  const ytdClone: ParsedRankingEntry[] = monthRes.entries.map((e) => ({
    ...e,
    period_type: 'ytd',
  }));
  return {
    entries: [...monthRes.entries, ...ytdClone],
    monthTotal: monthRes.total,
    ytdTotal: monthRes.total,
  };
}

function parseBrandAndModelBlocks(
  sheet: xlsx.WorkSheet,
  sheetLabel: string,
  context: string
): {
  brands: ParsedRankingEntry[];
  models: ParsedRankingEntry[];
  monthTotal: number;
  ytdTotal: number;
} {
  const rows = xlsx.utils.sheet_to_json<unknown[]>(sheet, {
    header: 1,
    defval: '',
  });

  // Locate header rows containing at least 1 "Pozycja" cell
  const headerRows: { rowIdx: number; posCols: number[] }[] = [];
  for (let r = 0; r < rows.length; r++) {
    const row = rows[r] || [];
    const posCols: number[] = [];
    for (let c = 0; c < row.length; c++) {
      if (normalizeKey(row[c]) === 'pozycja') {
        posCols.push(c);
      }
    }
    if (posCols.length >= 1) {
      headerRows.push({ rowIdx: r, posCols });
    }
  }

  if (headerRows.length < 2) {
    throw new Error(
      `[${LOG_PREFIX}] ${context} (${sheetLabel}): se esperaban 2 bloques (marcas y modelos) con encabezado "Pozycja", encontrados ${headerRows.length}`
    );
  }

  const brandBlock = parseBlock(
    rows,
    headerRows[0].rowIdx,
    headerRows[1].rowIdx,
    headerRows[0].posCols,
    `${sheetLabel}/brands`,
    context,
    true
  );

  const modelBlock = parseBlock(
    rows,
    headerRows[1].rowIdx,
    rows.length,
    headerRows[1].posCols,
    `${sheetLabel}/models`,
    context,
    false
  );

  if (brandBlock.monthTotal !== modelBlock.monthTotal) {
    console.warn(
      `[${LOG_PREFIX}] ${context} (${sheetLabel}): total mensual marcas (${brandBlock.monthTotal}) != modelos (${modelBlock.monthTotal}) en Excel PZPM`
    );
  }
  if (brandBlock.ytdTotal !== modelBlock.ytdTotal) {
    console.warn(
      `[${LOG_PREFIX}] ${context} (${sheetLabel}): total YTD marcas (${brandBlock.ytdTotal}) != modelos (${modelBlock.ytdTotal}) en Excel PZPM`
    );
  }

  return {
    brands: brandBlock.entries,
    models: modelBlock.entries,
    monthTotal: brandBlock.monthTotal,
    ytdTotal: brandBlock.ytdTotal,
  };
}

function extractExcelHrefsFromHtml(html: string): string[] {
  const $ = cheerio.load(html);
  const hrefs: string[] = [];
  $('a[href]').each((_, el) => {
    const href = $(el).attr('href');
    if (href && /\/content\/download\/.+\.(xlsx|xls)$/i.test(href)) {
      if (!hrefs.includes(href)) hrefs.push(href);
    }
  });
  return hrefs;
}

function pickSoisdExcel(hrefs: string[]): string | null {
  return hrefs.find((h) => /soisd/i.test(h)) || hrefs[0] || null;
}

function fileMatchesMonth(href: string, year: number, month: number): boolean {
  const mm = String(month).padStart(2, '0');
  const re = new RegExp(`(?:_|\\.|\\s|-)${mm}(?:_|\\.|\\s|-)${year}`, 'i');
  return re.test(href);
}

function fileMentionsDifferentMonth(
  href: string,
  year: number,
  month: number
): boolean {
  const m = href.match(/(?:_|\.)(\d{2})(?:_|\.)(\d{4})/);
  if (!m) return false;
  const fMonth = Number(m[1]);
  const fYear = Number(m[2]);
  return fYear === year && fMonth >= 1 && fMonth <= 12 && fMonth !== month;
}

class Extractor extends MonthExtractor {
  constructor() {
    super({
      scope: 'poland',
      topic: 'car_registrations',
      folders: ['car_registrations', 'countries', 'poland'],
      source: 'pzpm_soisd',
      disabled: false,
      fileext: 'xlsx',
    });
  }

  async download(dateId: MonthDateId): Promise<Buffer | null> {
    const { year, month } = dateId;
    const period = dateId.toString();

    const rootHtml = await fetchPzpm<string>(
      ROOT_URL,
      'text',
      LOG_PREFIX,
      period
    );
    const $root = cheerio.load(rootHtml);

    const yearRe = new RegExp(`^${BASE_PATH}/Rok-${year}\\d*$`, 'i');
    const anyYearRe = new RegExp(`^${BASE_PATH}/Rok-\\d{4}`, 'i');
    let anyYearFound = false;
    let yearHref: string | null = null;

    $root('a[href]').each((_, el) => {
      const href = $root(el).attr('href');
      if (!href) return;
      if (anyYearRe.test(href)) anyYearFound = true;
      if (!yearHref && yearRe.test(href)) {
        yearHref = href;
      }
    });

    if (!anyYearFound) {
      throw new Error(
        `[${LOG_PREFIX}] ${period}: no se encontraron enlaces Rok-YYYY en ${ROOT_URL}; posible cambio de HTML`
      );
    }

    if (!yearHref) {
      return null;
    }

    const yearUrl = toAbsolutePzpmUrl(yearHref);
    let yearHtml: string;
    try {
      yearHtml = await fetchPzpm<string>(yearUrl, 'text', LOG_PREFIX, period);
    } catch (error) {
      const e = error as AxiosError;
      if (e.response?.status === 404 || e.response?.status === 401) {
        return null;
      }
      throw error;
    }

    const $year = cheerio.load(yearHtml);
    const yearPrefix = (yearHref as string).replace(/\/$/, '');
    const allMonthHrefs: string[] = [];
    let monthHref: string | null = null;

    $year('a[href]').each((_, el) => {
      const href = $year(el).attr('href');
      if (!href || !href.startsWith(`${yearPrefix}/`)) return;
      const rest = href.slice(yearPrefix.length + 1);
      if (rest.includes('/')) return;
      if (!allMonthHrefs.includes(href)) allMonthHrefs.push(href);
      if (!monthHref && matchesMonthAndYear(rest, year, month)) {
        monthHref = href;
      }
    });

    if (!monthHref) {
      return null;
    }

    const monthUrl = toAbsolutePzpmUrl(monthHref);
    const monthHtml = await fetchPzpm<string>(
      monthUrl,
      'text',
      LOG_PREFIX,
      period
    );
    let fileHref = pickSoisdExcel(extractExcelHrefsFromHtml(monthHtml));

    // Guard against PZPM swapping two month pages (e.g. Styczen-2023r <-> Luty-2023r)
    if (fileHref && fileMentionsDifferentMonth(fileHref, year, month)) {
      console.warn(
        `[${LOG_PREFIX}] ${period}: archivo en ${monthUrl} apunta a otro mes (${fileHref}); buscando en otras páginas de ${year}`
      );
      let correctedHref: string | null = null;
      for (const candidateMonthHref of allMonthHrefs) {
        if (candidateMonthHref === monthHref) continue;
        const candHtml = await fetchPzpm<string>(
          toAbsolutePzpmUrl(candidateMonthHref),
          'text',
          LOG_PREFIX,
          period
        );
        const candExcels = extractExcelHrefsFromHtml(candHtml);
        const hit = candExcels.find((h) => fileMatchesMonth(h, year, month));
        if (hit) {
          correctedHref = hit;
          break;
        }
      }
      if (!correctedHref) {
        throw new Error(
          `[${LOG_PREFIX}] ${period}: archivo en ${monthUrl} corresponde a otro mes (${fileHref}) y no se encontró el archivo correcto en ${yearUrl}`
        );
      }
      fileHref = correctedHref;
    }

    if (!fileHref) {
      throw new Error(
        `[${LOG_PREFIX}] ${period}: página del mes encontrada (${monthUrl}) pero sin enlace .xlsx/.xls`
      );
    }

    const fileUrl = toAbsolutePzpmUrl(fileHref);
    const arrayBuffer = await fetchPzpm<ArrayBuffer>(
      fileUrl,
      'arraybuffer',
      LOG_PREFIX,
      period
    );
    const buffer = Buffer.from(arrayBuffer);

    if (!isExcelBuffer(buffer)) {
      throw new Error(
        `[${LOG_PREFIX}] ${period}: archivo descargado desde ${fileUrl} no es un Excel válido (${buffer.length} bytes)`
      );
    }

    return buffer;
  }

  async transform(
    dateId: MonthDateId,
    fileData: FileData
  ): Promise<FileOuput[]> {
    const { year, month } = dateId;
    const context = `${dateId.toString()} (${fileData.path})`;
    const wb = xlsx.read(fileData.data, { type: 'buffer' });

    // 1. Summary sheet -> monthly_totals
    const summarySheet = findSheet(wb, 'Tabele zbiorcze i wykresy', context);
    const summaryRows = xlsx.utils.sheet_to_json<unknown[]>(summarySheet, {
      header: 1,
      defval: '',
    });

    const segmentMatchers: {
      vehicle_type: z.infer<typeof MonthlyTotalSchema>['vehicle_type'];
      match: (key: string) => boolean;
    }[] = [
      {
        vehicle_type: 'pc',
        match: (k) => k === 'samochody osobowe',
      },
      {
        vehicle_type: 'lcv',
        match: (k) =>
          k === 'samochody dostawcze' ||
          k.startsWith('samochody dostawcze - razem'),
      },
      {
        vehicle_type: 'lcv_truck',
        match: (k) => k.includes('ciezarowe') && k.includes('3,5'),
      },
      {
        vehicle_type: 'lcv_special',
        match: (k) => k.includes('specjalne') && k.includes('3,5'),
      },
      {
        vehicle_type: 'pc_and_lcv',
        match: (k) =>
          k.includes('osobowe i dostawcze') && !k.includes('pierwsze'),
      },
    ];

    const monthlyTotals: z.infer<typeof MonthlyTotalSchema>[] = [];
    for (const sm of segmentMatchers) {
      let found: z.infer<typeof MonthlyTotalSchema> | null = null;
      for (const row of summaryRows) {
        const labelIdx = row.findIndex((cell) =>
          sm.match(normalizeKey(cell).replace(/\*+$/, '').trim())
        );
        if (labelIdx < 0) continue;

        const reg = parseIntOrDash(
          row[labelIdx + 1],
          `${sm.vehicle_type} registrations`,
          context
        );
        const prevReg = parseNullableInt(row[labelIdx + 2]);
        const yoy = parsePctFromRatio(row[labelIdx + 3]);

        // In January files, PZPM omits separate YTD columns because YTD === Month
        const hasYtdCol = normalizeText(row[labelIdx + 4]) !== '';
        const ytdReg = hasYtdCol
          ? parseIntOrDash(
              row[labelIdx + 4],
              `${sm.vehicle_type} ytd_registrations`,
              context
            )
          : reg;
        const prevYtdReg = hasYtdCol
          ? parseNullableInt(row[labelIdx + 5])
          : prevReg;
        const ytdYoy = hasYtdCol ? parsePctFromRatio(row[labelIdx + 6]) : yoy;

        found = MonthlyTotalSchema.parse({
          year,
          month,
          vehicle_type: sm.vehicle_type,
          registrations: reg,
          prev_year_registrations: prevReg,
          yoy_change_pct: yoy,
          ytd_registrations: ytdReg,
          prev_year_ytd_registrations: prevYtdReg,
          ytd_yoy_change_pct: ytdYoy,
        });
        break;
      }
      if (!found) {
        throw new Error(
          `[${LOG_PREFIX}] ${context}: no se encontró fila "${sm.vehicle_type}" en "Tabele zbiorcze i wykresy"`
        );
      }
      monthlyTotals.push(found);
    }

    const bySeg = new Map(monthlyTotals.map((t) => [t.vehicle_type, t]));
    const pcTotal = bySeg.get('pc');
    const lcvTotal = bySeg.get('lcv');
    const lcvTruck = bySeg.get('lcv_truck');
    const lcvSpecial = bySeg.get('lcv_special');
    const combined = bySeg.get('pc_and_lcv');

    if (!pcTotal || !lcvTotal || !lcvTruck || !lcvSpecial || !combined) {
      throw new Error(
        `[${LOG_PREFIX}] ${context}: faltan segmentos esperados en "Tabele zbiorcze i wykresy"`
      );
    }

    if (pcTotal.registrations + lcvTotal.registrations !== combined.registrations) {
      throw new Error(
        `[${LOG_PREFIX}] ${context}: PC (${pcTotal.registrations}) + LCV (${lcvTotal.registrations}) != PC+LCV (${combined.registrations})`
      );
    }
    if (lcvTruck.registrations + lcvSpecial.registrations !== lcvTotal.registrations) {
      console.warn(
        `[${LOG_PREFIX}] ${context}: LCV truck (${lcvTruck.registrations}) + special (${lcvSpecial.registrations}) != LCV (${lcvTotal.registrations}) en Excel PZPM`
      );
    }

    // 2. Passenger cars -> pc_by_brand, pc_by_model
    const pcSheet = findSheet(wb, 'Samochody osobowe', context);
    const pcParsed = parseBrandAndModelBlocks(
      pcSheet,
      'Samochody osobowe',
      context
    );
    if (pcParsed.monthTotal !== pcTotal.registrations) {
      console.warn(
        `[${LOG_PREFIX}] ${context}: Samochody osobowe total mes (${pcParsed.monthTotal}) != resumen (${pcTotal.registrations})`
      );
    }

    const pcByBrand = pcParsed.brands.map((e) =>
      BrandRankingSchema.parse({
        year,
        month,
        period_type: e.period_type,
        rank: e.rank,
        brand: e.name,
        is_other: e.is_other,
        registrations: e.registrations,
        market_share: e.market_share,
        prev_year_registrations: e.prev_year_registrations,
        yoy_change_pct: e.yoy_change_pct,
      })
    );

    const pcByModel = pcParsed.models.map((e) =>
      ModelRankingSchema.parse({
        year,
        month,
        period_type: e.period_type,
        rank: e.rank,
        model: e.name,
        is_other: e.is_other,
        registrations: e.registrations,
        market_share: e.market_share,
        prev_year_registrations: e.prev_year_registrations,
        yoy_change_pct: e.yoy_change_pct,
      })
    );

    // 3. Buyer breakdown (INDYW = individual, REGON = business)
    const indywSheet = findSheet(wb, 'Samochody osobowe INDYW', context);
    const indywParsed = parseBrandAndModelBlocks(
      indywSheet,
      'Samochody osobowe INDYW',
      context
    );
    const regonSheet = findSheet(wb, 'Samochody osobowe REGON', context);
    const regonParsed = parseBrandAndModelBlocks(
      regonSheet,
      'Samochody osobowe REGON',
      context
    );

    if (indywParsed.monthTotal + regonParsed.monthTotal !== pcTotal.registrations) {
      console.warn(
        `[${LOG_PREFIX}] ${context}: INDYW (${indywParsed.monthTotal}) + REGON (${regonParsed.monthTotal}) != PC total (${pcTotal.registrations})`
      );
    }

    const pcByBuyerBrand = [
      ...indywParsed.brands.map((e) =>
        BuyerBrandRankingSchema.parse({
          year,
          month,
          period_type: e.period_type,
          buyer_type: 'individual',
          rank: e.rank,
          brand: e.name,
          is_other: e.is_other,
          registrations: e.registrations,
          market_share: e.market_share,
          prev_year_registrations: e.prev_year_registrations,
          yoy_change_pct: e.yoy_change_pct,
        })
      ),
      ...regonParsed.brands.map((e) =>
        BuyerBrandRankingSchema.parse({
          year,
          month,
          period_type: e.period_type,
          buyer_type: 'business',
          rank: e.rank,
          brand: e.name,
          is_other: e.is_other,
          registrations: e.registrations,
          market_share: e.market_share,
          prev_year_registrations: e.prev_year_registrations,
          yoy_change_pct: e.yoy_change_pct,
        })
      ),
    ];

    const pcByBuyerModel = [
      ...indywParsed.models.map((e) =>
        BuyerModelRankingSchema.parse({
          year,
          month,
          period_type: e.period_type,
          buyer_type: 'individual',
          rank: e.rank,
          model: e.name,
          is_other: e.is_other,
          registrations: e.registrations,
          market_share: e.market_share,
          prev_year_registrations: e.prev_year_registrations,
          yoy_change_pct: e.yoy_change_pct,
        })
      ),
      ...regonParsed.models.map((e) =>
        BuyerModelRankingSchema.parse({
          year,
          month,
          period_type: e.period_type,
          buyer_type: 'business',
          rank: e.rank,
          model: e.name,
          is_other: e.is_other,
          registrations: e.registrations,
          market_share: e.market_share,
          prev_year_registrations: e.prev_year_registrations,
          yoy_change_pct: e.yoy_change_pct,
        })
      ),
    ];

    // 4. LCV -> lcv_by_brand, lcv_by_model
    const lcvSheet = findSheet(wb, 'Samochody dostawcze', context);
    const lcvParsed = parseBrandAndModelBlocks(
      lcvSheet,
      'Samochody dostawcze',
      context
    );
    if (lcvParsed.monthTotal !== lcvTotal.registrations) {
      console.warn(
        `[${LOG_PREFIX}] ${context}: Samochody dostawcze total mes (${lcvParsed.monthTotal}) != resumen (${lcvTotal.registrations})`
      );
    }

    const lcvByBrand = lcvParsed.brands.map((e) =>
      BrandRankingSchema.parse({
        year,
        month,
        period_type: e.period_type,
        rank: e.rank,
        brand: e.name,
        is_other: e.is_other,
        registrations: e.registrations,
        market_share: e.market_share,
        prev_year_registrations: e.prev_year_registrations,
        yoy_change_pct: e.yoy_change_pct,
      })
    );

    const lcvByModel = lcvParsed.models.map((e) =>
      ModelRankingSchema.parse({
        year,
        month,
        period_type: e.period_type,
        rank: e.rank,
        model: e.name,
        is_other: e.is_other,
        registrations: e.registrations,
        market_share: e.market_share,
        prev_year_registrations: e.prev_year_registrations,
        yoy_change_pct: e.yoy_change_pct,
      })
    );

    return [
      { name: 'monthly_totals', data: monthlyTotals },
      { name: 'pc_by_brand', data: pcByBrand },
      { name: 'pc_by_model', data: pcByModel },
      { name: 'pc_by_buyer_brand', data: pcByBuyerBrand },
      { name: 'pc_by_buyer_model', data: pcByBuyerModel },
      { name: 'lcv_by_brand', data: lcvByBrand },
      { name: 'lcv_by_model', data: lcvByModel },
    ];
  }
}

export default new Extractor();
