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

const LOG_PREFIX = 'poland/pzpm_erejestracje';
const BASE_PATH = '/pl/Elektromobilnosc/eRejestracje';
const ROOT_URL = `https://www1.pzpm.org.pl${BASE_PATH}`;

const VehicleCategoryEnum = z.enum([
  'pc',
  'lcv',
  'truck_over_3_5t',
  'truck_from_6t',
  'truck_from_12t',
  'bus',
  'motorcycle',
  'moped',
]);

const FuelTypeEnum = z.enum([
  'total',
  'petrol',
  'diesel',
  'bev',
  'fcev',
  'phev',
  'hev',
  'hev_phev',
  'lpg',
  'cng_lng',
]);

const ByFuelSchema = z
  .object({
    year: z.number().int(),
    month: z.number().int(),
    vehicle_category: VehicleCategoryEnum,
    fuel_type: FuelTypeEnum,
    registrations: z.number().int().nonnegative(),
    market_share: z.number(),
    yoy_change_pct: z.number().nullable(),
    ytd_registrations: z.number().int().nonnegative(),
    ytd_market_share: z.number(),
    ytd_yoy_change_pct: z.number().nullable(),
  })
  .strict();

const PcEvBrandSchema = z
  .object({
    year: z.number().int(),
    month: z.number().int(),
    powertrain: z.enum(['bev', 'hev_mhev', 'phev_erev']),
    rank: z.number().int().positive().nullable(),
    brand: z.string().min(1),
    is_other: z.boolean(),
    ytd_registrations: z.number().int().nonnegative(),
    ytd_market_share: z.number(),
    prev_year_ytd_registrations: z.number().int().nonnegative().nullable(),
    ytd_yoy_change_pct: z.number().nullable(),
  })
  .strict();

const PcEvModelSchema = z
  .object({
    year: z.number().int(),
    month: z.number().int(),
    powertrain: z.enum(['bev', 'hev_mhev', 'phev_erev']),
    rank: z.number().int().positive().nullable(),
    model: z.string().min(1),
    is_other: z.boolean(),
    ytd_registrations: z.number().int().nonnegative(),
    ytd_market_share: z.number(),
    prev_year_ytd_registrations: z.number().int().nonnegative().nullable(),
    ytd_yoy_change_pct: z.number().nullable(),
  })
  .strict();

const LcvBevBrandSchema = z
  .object({
    year: z.number().int(),
    month: z.number().int(),
    rank: z.number().int().positive().nullable(),
    brand: z.string().min(1),
    is_other: z.boolean(),
    ytd_registrations: z.number().int().nonnegative(),
    ytd_market_share: z.number(),
    prev_year_ytd_registrations: z.number().int().nonnegative().nullable(),
    ytd_yoy_change_pct: z.number().nullable(),
  })
  .strict();

const LcvBevModelSchema = z
  .object({
    year: z.number().int(),
    month: z.number().int(),
    rank: z.number().int().positive().nullable(),
    model: z.string().min(1),
    is_other: z.boolean(),
    ytd_registrations: z.number().int().nonnegative(),
    ytd_market_share: z.number(),
    prev_year_ytd_registrations: z.number().int().nonnegative().nullable(),
    ytd_yoy_change_pct: z.number().nullable(),
  })
  .strict();

interface EvRankingItem {
  rank: number | null;
  name: string;
  is_other: boolean;
  ytd_registrations: number;
  ytd_market_share: number;
  prev_year_ytd_registrations: number | null;
  ytd_yoy_change_pct: number | null;
}

function getVisibleSheetNames(wb: xlsx.WorkBook): string[] {
  const meta = wb.Workbook?.Sheets;
  if (!meta || meta.length === 0) return wb.SheetNames;
  return wb.SheetNames.filter((_, idx) => !meta[idx]?.Hidden);
}

function findSheetByMatcher(
  wb: xlsx.WorkBook,
  matcher: (normalized: string) => boolean,
  label: string,
  context: string
): xlsx.WorkSheet {
  const visible = getVisibleSheetNames(wb);
  const name =
    visible.find((n) => matcher(normalizeKey(n))) ||
    wb.SheetNames.find((n) => matcher(normalizeKey(n)));
  if (!name) {
    throw new Error(
      `[${LOG_PREFIX}] ${context}: hoja "${label}" no encontrada (disponibles: ${wb.SheetNames.join(
        ', '
      )})`
    );
  }
  return wb.Sheets[name];
}

function matchCategory(
  key: string
): z.infer<typeof VehicleCategoryEnum> | null {
  if (key === 'osobowe' || key === 'samochody osobowe') return 'pc';
  if (key === 'samochody dostawcze' || key === 'dostawcze') return 'lcv';
  if (key.includes('ciezarowe') && key.includes('3,5'))
    return 'truck_over_3_5t';
  if (key.includes('ciezarowe') && key.includes('6t'))
    return 'truck_from_6t';
  if (key.includes('ciezarowe') && key.includes('12t'))
    return 'truck_from_12t';
  if (key === 'autobusy') return 'bus';
  if (key === 'motocykle') return 'motorcycle';
  if (key === 'motorowery') return 'moped';
  return null;
}

function matchFuel(key: string): z.infer<typeof FuelTypeEnum> | null {
  if (key === 'benzyna') return 'petrol';
  if (key === 'diesel') return 'diesel';
  if (key === 'elektryczne' || key === 'bev') return 'bev';
  if (key === 'wodorowe' || key === 'fcev') return 'fcev';
  if (key.includes('hybrydowe') && key.includes('/')) return 'hev_phev';
  if (key.includes('plug-in') || key === 'phev') return 'phev';
  if (key === 'hybrydowe' || key === 'hev') return 'hev';
  if (key === 'lpg') return 'lpg';
  if (key.includes('cng') || key.includes('lng')) return 'cng_lng';
  return null;
}

function parseEvRankingSubtable(
  rows: unknown[][],
  headerRowIdx: number,
  posCol: number,
  blockLabel: string,
  context: string,
  uppercaseName: boolean
): { entries: EvRankingItem[]; total: number } {
  const nameCol = posCol + 1;
  const regCol = nameCol + 1;
  const shareCol = nameCol + 2;
  const prevRegCol = nameCol + 3;
  const yoyCol = nameCol + 5;

  let startRow = -1;
  for (
    let r = headerRowIdx + 1;
    r < Math.min(rows.length, headerRowIdx + 8);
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
      `[${LOG_PREFIX}] ${context} (${blockLabel}): no se encontró fila inicial (rank=1) tras fila ${
        headerRowIdx + 1
      }`
    );
  }

  const entries: EvRankingItem[] = [];
  let lastRank = 0;
  let rankedSum = 0;
  let othersReg = 0;
  let reportedSubtotal: number | null = null;
  let reportedTotal: number | null = null;

  for (let r = startRow; r < rows.length; r++) {
    const row = rows[r] || [];
    const posKey = normalizeKey(row[posCol]);
    const nameText = normalizeText(row[nameCol]);

    if (posKey.startsWith('razem 1-') || posKey.startsWith('razem 1 -')) {
      reportedSubtotal = parseRequiredInt(
        row[regCol],
        `${blockLabel} subtotal`,
        LOG_PREFIX,
        context
      );
      continue;
    }

    if (posKey.startsWith('pozostale') || posKey.includes('others')) {
      const reg = parseRequiredInt(
        row[regCol],
        `${blockLabel} others`,
        LOG_PREFIX,
        context
      );
      const share = parsePctFromRatio(row[shareCol]) ?? 0;
      const prevReg = parseNullableInt(row[prevRegCol]);
      const yoy = parsePctFromRatio(row[yoyCol]);
      othersReg = reg;
      entries.push({
        rank: null,
        name: 'OTHERS',
        is_other: true,
        ytd_registrations: reg,
        ytd_market_share: share,
        prev_year_ytd_registrations: prevReg,
        ytd_yoy_change_pct: yoy,
      });
      continue;
    }

    if (
      posKey === 'razem' ||
      posKey === 'ogolem' ||
      posKey.startsWith('razem /') ||
      posKey.startsWith('ogolem /')
    ) {
      reportedTotal = parseRequiredInt(
        row[regCol],
        `${blockLabel} total`,
        LOG_PREFIX,
        context
      );
      break;
    }

    if (!nameText) continue;

    const parsedRank = parseNullableInt(row[posCol]);
    const rank = parsedRank !== null ? parsedRank : lastRank;
    if (rank <= 0) {
      throw new Error(
        `[${LOG_PREFIX}] ${context} (${blockLabel}): rank inválido en fila ${
          r + 1
        } para "${nameText}"`
      );
    }
    lastRank = rank;

    const reg = parseRequiredInt(
      row[regCol],
      `${blockLabel} "${nameText}"`,
      LOG_PREFIX,
      context
    );
    const share = parsePctFromRatio(row[shareCol]) ?? 0;
    const prevReg = parseNullableInt(row[prevRegCol]);
    const yoy = parsePctFromRatio(row[yoyCol]);

    rankedSum += reg;
    entries.push({
      rank,
      name: uppercaseName ? nameText.toUpperCase() : nameText,
      is_other: false,
      ytd_registrations: reg,
      ytd_market_share: share,
      prev_year_ytd_registrations: prevReg,
      ytd_yoy_change_pct: yoy,
    });
  }

  if (entries.filter((e) => !e.is_other).length === 0) {
    throw new Error(
      `[${LOG_PREFIX}] ${context} (${blockLabel}): no se extrajo ninguna fila`
    );
  }
  if (reportedTotal === null) {
    throw new Error(
      `[${LOG_PREFIX}] ${context} (${blockLabel}): no se encontró fila "Razem"`
    );
  }
  if (reportedSubtotal !== null && rankedSum !== reportedSubtotal) {
    console.warn(
      `[${LOG_PREFIX}] ${context} (${blockLabel}): suma Top N (${rankedSum}) != Razem 1-N (${reportedSubtotal}) en Excel PZPM`
    );
  }
  if (rankedSum + othersReg !== reportedTotal) {
    console.warn(
      `[${LOG_PREFIX}] ${context} (${blockLabel}): suma Top N + Pozostałe (${
        rankedSum + othersReg
      }) != Razem (${reportedTotal}) en Excel PZPM`
    );
  }

  return { entries, total: reportedTotal };
}

class Extractor extends MonthExtractor {
  constructor() {
    super({
      scope: 'poland',
      topic: 'car_registrations',
      folders: ['car_registrations', 'countries', 'poland'],
      source: 'pzpm_erejestracje',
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

    let rootSubLinks = 0;
    let monthHref: string | null = null;
    let yearArchiveHref: string | null = null;
    const yearArchiveRe = new RegExp(`^${BASE_PATH}/${year}\\d*$`, 'i');

    $root('a[href]').each((_, el) => {
      const href = $root(el).attr('href');
      if (!href || !href.startsWith(`${BASE_PATH}/`)) return;
      const rest = href.slice(BASE_PATH.length + 1);
      if (rest.includes('/')) return;
      rootSubLinks++;

      if (!monthHref && matchesMonthAndYear(rest, year, month)) {
        monthHref = href;
      }
      if (!yearArchiveHref && yearArchiveRe.test(href)) {
        yearArchiveHref = href;
      }
    });

    if (rootSubLinks === 0) {
      throw new Error(
        `[${LOG_PREFIX}] ${period}: no se encontraron enlaces bajo ${BASE_PATH} en ${ROOT_URL}; posible cambio de HTML`
      );
    }

    if (!monthHref && yearArchiveHref) {
      const yearUrl = toAbsolutePzpmUrl(yearArchiveHref);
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
      const yearPrefix = (yearArchiveHref as string).replace(/\/$/, '');
      $year('a[href]').each((_, el) => {
        if (monthHref) return;
        const href = $year(el).attr('href');
        if (!href || !href.startsWith(`${yearPrefix}/`)) return;
        const rest = href.slice(yearPrefix.length + 1);
        if (rest.includes('/')) return;
        if (matchesMonthAndYear(rest, year, month)) {
          monthHref = href;
        }
      });
    }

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
    const $month = cheerio.load(monthHtml);

    const excelHrefs: string[] = [];
    $month('a[href]').each((_, el) => {
      const href = $month(el).attr('href');
      if (!href) return;
      if (/\/content\/download\/.+\.(xlsx|xls)$/i.test(href)) {
        if (!excelHrefs.includes(href)) {
          excelHrefs.push(href);
        }
      }
    });

    // Prefer main "tabele" file and exclude AFIR supplemental tables
    const fileHref =
      excelHrefs.find((h) => /tabele/i.test(h) && !/afir/i.test(h)) ||
      excelHrefs.find((h) => !/afir/i.test(h)) ||
      null;

    if (!fileHref) {
      throw new Error(
        `[${LOG_PREFIX}] ${period}: página del mes encontrada (${monthUrl}) pero sin archivo Excel de tablas`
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

    // 1. Sheet 'Ogółem' / 'Total' -> by_fuel
    const totalSheet = findSheetByMatcher(
      wb,
      (k) => k === 'ogolem' || k === 'total',
      'Ogółem/Total',
      context
    );
    const totalRows = xlsx.utils.sheet_to_json<unknown[]>(totalSheet, {
      header: 1,
      defval: '',
    });

    // Locate label column from the OSOBOWE row
    let labelCol = -1;
    for (const row of totalRows) {
      const idx = row.findIndex((c) => matchCategory(normalizeKey(c)) === 'pc');
      if (idx >= 0) {
        labelCol = idx;
        break;
      }
    }
    if (labelCol < 0) {
      throw new Error(
        `[${LOG_PREFIX}] ${context}: no se encontró fila "OSOBOWE" en hoja Ogółem/Total`
      );
    }

    const byFuel: z.infer<typeof ByFuelSchema>[] = [];
    let currentCategory: z.infer<typeof VehicleCategoryEnum> | null = null;

    for (const row of totalRows) {
      const key = normalizeKey(row[labelCol]);
      if (!key || key === 'w tym:' || key.startsWith('zrodlo') || key.startsWith('source')) {
        continue;
      }

      const cat = matchCategory(key);
      if (cat) {
        currentCategory = cat;
        const reg = parseRequiredInt(
          row[labelCol + 1],
          `${cat}/total registrations`,
          LOG_PREFIX,
          context
        );
        const share = parsePctFromRatio(row[labelCol + 2]) ?? 100;
        const yoy = parsePctFromRatio(row[labelCol + 3]);
        const ytdReg = parseRequiredInt(
          row[labelCol + 4],
          `${cat}/total ytd_registrations`,
          LOG_PREFIX,
          context
        );
        const ytdShare = parsePctFromRatio(row[labelCol + 5]) ?? 100;
        const ytdYoy = parsePctFromRatio(row[labelCol + 6]);

        byFuel.push(
          ByFuelSchema.parse({
            year,
            month,
            vehicle_category: cat,
            fuel_type: 'total',
            registrations: reg,
            market_share: share,
            yoy_change_pct: yoy,
            ytd_registrations: ytdReg,
            ytd_market_share: ytdShare,
            ytd_yoy_change_pct: ytdYoy,
          })
        );
        continue;
      }

      if (!currentCategory) continue;
      const fuel = matchFuel(key);
      if (!fuel) continue;

      const reg =
        normalizeText(row[labelCol + 1]) === '-'
          ? 0
          : parseRequiredInt(
              row[labelCol + 1],
              `${currentCategory}/${fuel} registrations`,
              LOG_PREFIX,
              context
            );
      const share = parsePctFromRatio(row[labelCol + 2]) ?? 0;
      const yoy = parsePctFromRatio(row[labelCol + 3]);
      const ytdReg =
        normalizeText(row[labelCol + 4]) === '-'
          ? 0
          : parseRequiredInt(
              row[labelCol + 4],
              `${currentCategory}/${fuel} ytd_registrations`,
              LOG_PREFIX,
              context
            );
      const ytdShare = parsePctFromRatio(row[labelCol + 5]) ?? 0;
      const ytdYoy = parsePctFromRatio(row[labelCol + 6]);

      byFuel.push(
        ByFuelSchema.parse({
          year,
          month,
          vehicle_category: currentCategory,
          fuel_type: fuel,
          registrations: reg,
          market_share: share,
          yoy_change_pct: yoy,
          ytd_registrations: ytdReg,
          ytd_market_share: ytdShare,
          ytd_yoy_change_pct: ytdYoy,
        })
      );
    }

    if (byFuel.length === 0) {
      throw new Error(
        `[${LOG_PREFIX}] ${context}: no se extrajo ninguna fila de by_fuel`
      );
    }

    // Validate PC fuels sum vs PC total (warn if small residual like CNG/other exists)
    const pcTotalRow = byFuel.find(
      (r) => r.vehicle_category === 'pc' && r.fuel_type === 'total'
    );
    if (!pcTotalRow) {
      throw new Error(
        `[${LOG_PREFIX}] ${context}: falta fila total de PC en by_fuel`
      );
    }
    const pcFuelSum = byFuel
      .filter((r) => r.vehicle_category === 'pc' && r.fuel_type !== 'total')
      .reduce((acc, r) => acc + r.registrations, 0);
    if (pcFuelSum !== pcTotalRow.registrations) {
      console.warn(
        `[${LOG_PREFIX}] ${context}: suma combustibles PC (${pcFuelSum}) != total PC (${pcTotalRow.registrations}), diff=${
          pcTotalRow.registrations - pcFuelSum
        }`
      );
    }

    // 2. Sheet 'Osobowe - rankingi' / 'SOsobowe - rankingi'
    const pcRankSheet = findSheetByMatcher(
      wb,
      (k) => k.includes('osobowe') && k.includes('rankingi'),
      'Osobowe - rankingi',
      context
    );
    const pcRankRows = xlsx.utils.sheet_to_json<unknown[]>(pcRankSheet, {
      header: 1,
      defval: '',
    });

    const pcHeaders: { rowIdx: number; leftCol: number; rightCol: number }[] =
      [];
    for (let r = 0; r < pcRankRows.length; r++) {
      const row = pcRankRows[r] || [];
      const posCols: number[] = [];
      for (let c = 0; c < row.length; c++) {
        if (normalizeKey(row[c]) === 'pozycja') posCols.push(c);
      }
      if (posCols.length >= 2) {
        pcHeaders.push({ rowIdx: r, leftCol: posCols[0], rightCol: posCols[1] });
      }
    }

    if (pcHeaders.length < 3) {
      throw new Error(
        `[${LOG_PREFIX}] ${context}: se esperaban 3 bloques (BEV, HEV+MHEV, PHEV+EREV) en Osobowe - rankingi, encontrados ${pcHeaders.length}`
      );
    }

    const powertrains: ('bev' | 'hev_mhev' | 'phev_erev')[] = [
      'bev',
      'hev_mhev',
      'phev_erev',
    ];
    const fuelKeyMap: Record<
      'bev' | 'hev_mhev' | 'phev_erev',
      z.infer<typeof FuelTypeEnum>
    > = {
      bev: 'bev',
      hev_mhev: 'hev',
      phev_erev: 'phev',
    };

    const pcEvByBrand: z.infer<typeof PcEvBrandSchema>[] = [];
    const pcEvByModel: z.infer<typeof PcEvModelSchema>[] = [];

    for (let i = 0; i < 3; i++) {
      const pt = powertrains[i];
      const hdr = pcHeaders[i];
      const brandRes = parseEvRankingSubtable(
        pcRankRows,
        hdr.rowIdx,
        hdr.leftCol,
        `PC/${pt}/brand`,
        context,
        true
      );
      const modelRes = parseEvRankingSubtable(
        pcRankRows,
        hdr.rowIdx,
        hdr.rightCol,
        `PC/${pt}/model`,
        context,
        false
      );

      if (brandRes.total !== modelRes.total) {
        console.warn(
          `[${LOG_PREFIX}] ${context}: PC/${pt} total marcas (${brandRes.total}) != modelos (${modelRes.total}) en Excel PZPM`
        );
      }

      const fuelRow = byFuel.find(
        (r) =>
          r.vehicle_category === 'pc' && r.fuel_type === fuelKeyMap[pt]
      );
      if (fuelRow && fuelRow.ytd_registrations !== brandRes.total) {
        console.warn(
          `[${LOG_PREFIX}] ${context}: PC/${pt} ranking YTD (${brandRes.total}) != Ogółem YTD (${fuelRow.ytd_registrations})`
        );
      }

      for (const e of brandRes.entries) {
        pcEvByBrand.push(
          PcEvBrandSchema.parse({
            year,
            month,
            powertrain: pt,
            rank: e.rank,
            brand: e.name,
            is_other: e.is_other,
            ytd_registrations: e.ytd_registrations,
            ytd_market_share: e.ytd_market_share,
            prev_year_ytd_registrations: e.prev_year_ytd_registrations,
            ytd_yoy_change_pct: e.ytd_yoy_change_pct,
          })
        );
      }

      for (const e of modelRes.entries) {
        pcEvByModel.push(
          PcEvModelSchema.parse({
            year,
            month,
            powertrain: pt,
            rank: e.rank,
            model: e.name,
            is_other: e.is_other,
            ytd_registrations: e.ytd_registrations,
            ytd_market_share: e.ytd_market_share,
            prev_year_ytd_registrations: e.prev_year_ytd_registrations,
            ytd_yoy_change_pct: e.ytd_yoy_change_pct,
          })
        );
      }
    }

    // 3. Sheet 'Dostawcze - rankingi' / 'SDostawcze - rankingi'
    const lcvRankSheet = findSheetByMatcher(
      wb,
      (k) => k.includes('dostawcze') && k.includes('rankingi'),
      'Dostawcze - rankingi',
      context
    );
    const lcvRankRows = xlsx.utils.sheet_to_json<unknown[]>(lcvRankSheet, {
      header: 1,
      defval: '',
    });

    let lcvHeader: { rowIdx: number; leftCol: number; rightCol: number } | null =
      null;
    for (let r = 0; r < lcvRankRows.length; r++) {
      const row = lcvRankRows[r] || [];
      const posCols: number[] = [];
      for (let c = 0; c < row.length; c++) {
        if (normalizeKey(row[c]) === 'pozycja') posCols.push(c);
      }
      if (posCols.length >= 2) {
        lcvHeader = { rowIdx: r, leftCol: posCols[0], rightCol: posCols[1] };
        break;
      }
    }

    if (!lcvHeader) {
      throw new Error(
        `[${LOG_PREFIX}] ${context}: no se encontró encabezado "Pozycja" en Dostawcze - rankingi`
      );
    }

    const lcvBrandRes = parseEvRankingSubtable(
      lcvRankRows,
      lcvHeader.rowIdx,
      lcvHeader.leftCol,
      'LCV/bev/brand',
      context,
      true
    );
    const lcvModelRes = parseEvRankingSubtable(
      lcvRankRows,
      lcvHeader.rowIdx,
      lcvHeader.rightCol,
      'LCV/bev/model',
      context,
      false
    );

    if (lcvBrandRes.total !== lcvModelRes.total) {
      throw new Error(
        `[${LOG_PREFIX}] ${context}: LCV/bev total marcas (${lcvBrandRes.total}) != modelos (${lcvModelRes.total})`
      );
    }

    const lcvBevByBrand = lcvBrandRes.entries.map((e) =>
      LcvBevBrandSchema.parse({
        year,
        month,
        rank: e.rank,
        brand: e.name,
        is_other: e.is_other,
        ytd_registrations: e.ytd_registrations,
        ytd_market_share: e.ytd_market_share,
        prev_year_ytd_registrations: e.prev_year_ytd_registrations,
        ytd_yoy_change_pct: e.ytd_yoy_change_pct,
      })
    );

    const lcvBevByModel = lcvModelRes.entries.map((e) =>
      LcvBevModelSchema.parse({
        year,
        month,
        rank: e.rank,
        model: e.name,
        is_other: e.is_other,
        ytd_registrations: e.ytd_registrations,
        ytd_market_share: e.ytd_market_share,
        prev_year_ytd_registrations: e.prev_year_ytd_registrations,
        ytd_yoy_change_pct: e.ytd_yoy_change_pct,
      })
    );

    return [
      { name: 'by_fuel', data: byFuel },
      { name: 'pc_ev_by_brand', data: pcEvByBrand },
      { name: 'pc_ev_by_model', data: pcEvByModel },
      { name: 'lcv_bev_by_brand', data: lcvBevByBrand },
      { name: 'lcv_bev_by_model', data: lcvBevByModel },
    ];
  }
}

export default new Extractor();
