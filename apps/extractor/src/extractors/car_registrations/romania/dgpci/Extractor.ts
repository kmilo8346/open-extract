import AdmZip from 'adm-zip';
import axios, { AxiosError } from 'axios';
import { createExtractorFromData } from 'node-unrar-js';
import z from 'zod';
import {
  FileData,
  FileOuput,
  MonthDateId,
  MonthExtractor,
} from '../../../../lib';

const EXTRACTOR_TAG = 'romania/dgpci';
const NEWS_API_URL = 'https://dgpci.mai.gov.ro/drpciv-api/readNewsMedia';
const FILES_BASE_URL =
  'https://dgpci.mai.gov.ro/assets/uploads/stiri-comunicate/';
const USER_AGENT =
  'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';

const FIRST_AVAILABLE_YM = 202007;
const MAX_RETRIES = 4;
const RETRY_BASE_DELAY_MS = 1500;

const ROMANIAN_MONTHS: Record<number, string> = {
  1: 'IANUARIE',
  2: 'FEBRUARIE',
  3: 'MARTIE',
  4: 'APRILIE',
  5: 'MAI',
  6: 'IUNIE',
  7: 'IULIE',
  8: 'AUGUST',
  9: 'SEPTEMBRIE',
  10: 'OCTOMBRIE',
  11: 'NOIEMBRIE',
  12: 'DECEMBRIE',
};

type VehicleClass =
  | 'passenger_car'
  | 'goods_vehicle'
  | 'bus_minibus'
  | 'tractor_unit'
  | 'motorcycle'
  | 'moped'
  | 'special_vehicle'
  | 'tractor'
  | 'trailer'
  | 'semitrailer';

type FuelGroup =
  | 'bev'
  | 'hybrid_petrol'
  | 'hybrid_diesel'
  | 'hybrid_other'
  | 'petrol'
  | 'diesel'
  | 'lpg'
  | 'cng'
  | 'other'
  | 'none';

type OwnerType = 'private' | 'company' | 'diplomatic' | 'other' | 'unknown';

type AceaCategoryCode =
  | 'moped'
  | 'motorcycle'
  | 'passenger_car'
  | 'lcv'
  | 'mcv'
  | 'hcv'
  | 'bus'
  | 'special_vehicle'
  | 'semitrailer'
  | 'trailer'
  | 'tractor';

const EXPECTED_ACEA_CODES: readonly AceaCategoryCode[] = [
  'moped',
  'motorcycle',
  'passenger_car',
  'lcv',
  'mcv',
  'hcv',
  'bus',
  'special_vehicle',
  'semitrailer',
  'trailer',
  'tractor',
];

const VEHICLE_FILE_CLASS_MAP: Array<{
  pattern: RegExp;
  vehicleClass: VehicleClass;
}> = [
  { pattern: /autoturisme\.xlsx$/i, vehicleClass: 'passenger_car' },
  { pattern: /autovehicule_marfuri\.xlsx$/i, vehicleClass: 'goods_vehicle' },
  { pattern: /autobuze_microbuze\.xlsx$/i, vehicleClass: 'bus_minibus' },
  { pattern: /autotractoare\.xlsx$/i, vehicleClass: 'tractor_unit' },
  { pattern: /motociclete\.xlsx$/i, vehicleClass: 'motorcycle' },
  { pattern: /mopede\.xlsx$/i, vehicleClass: 'moped' },
  { pattern: /vehicule_speciale\.xlsx$/i, vehicleClass: 'special_vehicle' },
  { pattern: /tractoare\.xlsx$/i, vehicleClass: 'tractor' },
  { pattern: /semiremorci\.xlsx$/i, vehicleClass: 'semitrailer' },
  { pattern: /remorci\.xlsx$/i, vehicleClass: 'trailer' },
];

interface DgpciFileItem {
  urlFileName?: string;
  name?: string;
  size?: number;
}

interface DgpciI18nItem {
  language?: string;
  titleDescription?: string;
  files?: DgpciFileItem[];
}

interface DgpciNewsItem {
  i18n?: DgpciI18nItem[];
  ins_ts?: string;
}

interface DgpciNewsResponse {
  data?: {
    count?: number;
    news?: DgpciNewsItem[];
  };
  callStatus?: number;
  errorMessage?: string;
}

interface RegistrationAccumulator {
  vehicle_class: VehicleClass;
  registration_type: string;
  eu_category: string | null;
  brand: string;
  brand_raw: string;
  model: string | null;
  subcategory: string | null;
  fuel_group: FuelGroup;
  fuel_raw: string | null;
  traction_type: string | null;
  owner_type: OwnerType;
  county: string;
  manufacture_year: number | null;
  registrations: number;
  powerSum: number;
  powerCount: number;
  ccSum: number;
  ccCount: number;
  weightSum: number;
  weightCount: number;
  maxWeightSum: number;
  maxWeightCount: number;
}

interface DeregistrationAccumulator {
  national_category: string | null;
  eu_category: string | null;
  brand: string;
  brand_raw: string;
  model: string | null;
  fuel_group: FuelGroup;
  fuel_raw: string | null;
  reason: string;
  county: string;
  manufacture_year: number | null;
  deregistrations: number;
}

const RegistrationSchema = z
  .object({
    year: z.number().int(),
    month: z.number().int().min(1).max(12),
    vehicle_class: z.enum([
      'passenger_car',
      'goods_vehicle',
      'bus_minibus',
      'tractor_unit',
      'motorcycle',
      'moped',
      'special_vehicle',
      'tractor',
      'trailer',
      'semitrailer',
    ]),
    registration_type: z.string().trim().min(1),
    eu_category: z.string().trim().min(1).nullable(),
    brand: z.string().trim().min(1),
    brand_raw: z.string().trim().min(1),
    model: z.string().trim().min(1).nullable(),
    subcategory: z.string().trim().min(1).nullable(),
    fuel_group: z.enum([
      'bev',
      'hybrid_petrol',
      'hybrid_diesel',
      'hybrid_other',
      'petrol',
      'diesel',
      'lpg',
      'cng',
      'other',
      'none',
    ]),
    fuel_raw: z.string().trim().min(1).nullable(),
    traction_type: z.string().trim().min(1).nullable(),
    owner_type: z.enum(['private', 'company', 'diplomatic', 'other', 'unknown']),
    county: z.string().trim().min(1),
    manufacture_year: z.number().int().nullable(),
    registrations: z.number().int().positive(),
    avg_power_kw: z.number().nonnegative().nullable(),
    avg_engine_cc: z.number().nonnegative().nullable(),
    avg_weight_kg: z.number().nonnegative().nullable(),
    avg_max_weight_kg: z.number().nonnegative().nullable(),
  })
  .strict();

const DeregistrationSchema = z
  .object({
    year: z.number().int(),
    month: z.number().int().min(1).max(12),
    national_category: z.string().trim().min(1).nullable(),
    eu_category: z.string().trim().min(1).nullable(),
    brand: z.string().trim().min(1),
    brand_raw: z.string().trim().min(1),
    model: z.string().trim().min(1).nullable(),
    fuel_group: z.enum([
      'bev',
      'hybrid_petrol',
      'hybrid_diesel',
      'hybrid_other',
      'petrol',
      'diesel',
      'lpg',
      'cng',
      'other',
      'none',
    ]),
    fuel_raw: z.string().trim().min(1).nullable(),
    reason: z.string().trim().min(1),
    county: z.string().trim().min(1),
    manufacture_year: z.number().int().nullable(),
    deregistrations: z.number().int().positive(),
  })
  .strict();

const AceaSummarySchema = z
  .object({
    year: z.number().int(),
    month: z.number().int().min(1).max(12),
    category_code: z.enum([
      'moped',
      'motorcycle',
      'passenger_car',
      'lcv',
      'mcv',
      'hcv',
      'bus',
      'special_vehicle',
      'semitrailer',
      'trailer',
      'tractor',
    ]),
    category_label: z.string().trim().min(1),
    new_registrations: z.number().int().nonnegative(),
    prev_year_registrations: z.number().int().nonnegative().nullable(),
  })
  .strict();

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function normalizeAsciiUpper(value: string): string {
  return value
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/\s+/g, ' ')
    .trim()
    .toUpperCase();
}

function decodeXmlEntities(str: string): string {
  if (!str.includes('&')) {
    return str;
  }
  return str.replace(
    /&(#x[0-9a-fA-F]+|#[0-9]+|amp|lt|gt|quot|apos);/g,
    (_, entity: string) => {
      if (entity === 'amp') return '&';
      if (entity === 'lt') return '<';
      if (entity === 'gt') return '>';
      if (entity === 'quot') return '"';
      if (entity === 'apos') return "'";
      if (entity.startsWith('#x')) {
        return String.fromCodePoint(parseInt(entity.slice(2), 16));
      }
      if (entity.startsWith('#')) {
        return String.fromCodePoint(parseInt(entity.slice(1), 10));
      }
      return `&${entity};`;
    }
  );
}

function extractXmlText(fragment: string): string {
  let out = '';
  const re = /<t(?:\s[^>]*)?>([\s\S]*?)<\/t>/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(fragment)) !== null) {
    out += decodeXmlEntities(m[1]);
  }
  return out;
}

function parseSharedStrings(xml: string): string[] {
  const strings: string[] = [];
  const re = /<si(?:\s[^>]*)?>([\s\S]*?)<\/si>/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(xml)) !== null) {
    strings.push(extractXmlText(m[1]));
  }
  return strings;
}

function parseWorkbookSheets(xml: string): Array<{ name: string; index: number }> {
  const sheets: Array<{ name: string; index: number }> = [];
  const re = /<sheet\b([^>]*)\/>/g;
  let m: RegExpExecArray | null;
  let idx = 0;
  while ((m = re.exec(xml)) !== null) {
    idx += 1;
    const attrs = m[1];
    const nameMatch = /\bname="([^"]+)"/.exec(attrs);
    if (nameMatch) {
      sheets.push({ name: decodeXmlEntities(nameMatch[1]), index: idx });
    }
  }
  return sheets;
}

function colIndexToLetters(idx: number): string {
  let n = idx;
  let out = '';
  while (n > 0) {
    const rem = (n - 1) % 26;
    out = String.fromCharCode(65 + rem) + out;
    n = Math.floor((n - 1) / 26);
  }
  return out;
}

function iterateWorksheetRows(
  xml: string,
  sharedStrings: string[],
  onRow: (rowIndex: number, cells: Record<string, string>) => void
): void {
  const rowRe = /<row\b([^>]*?)(?:\/>|>([\s\S]*?)<\/row>)/g;
  const cellRe = /<c\b([^>]*?)(?:\/>|>([\s\S]*?)<\/c>)/g;
  let rowMatch: RegExpExecArray | null;
  let fallbackRowIdx = 0;

  while ((rowMatch = rowRe.exec(xml)) !== null) {
    fallbackRowIdx += 1;
    const rAttr = /\br="(\d+)"/.exec(rowMatch[1]);
    const rowIdx = rAttr ? parseInt(rAttr[1], 10) : fallbackRowIdx;
    const rowBody = rowMatch[2];
    if (!rowBody) continue;
    const cells: Record<string, string> = {};

    cellRe.lastIndex = 0;
    let cellMatch: RegExpExecArray | null;
    let seqColIdx = 0;
    while ((cellMatch = cellRe.exec(rowBody)) !== null) {
      seqColIdx += 1;
      const attrs = cellMatch[1];
      const body = cellMatch[2];
      if (!body) continue;

      const refMatch = /\br="([A-Z]+)\d+"/.exec(attrs);
      const col = refMatch ? refMatch[1] : colIndexToLetters(seqColIdx);
      const typeMatch = /\bt="([^"]+)"/.exec(attrs);
      const cellType = typeMatch ? typeMatch[1] : '';

      if (cellType === 'inlineStr') {
        cells[col] = extractXmlText(body);
      } else {
        const vMatch = /<v(?:\s[^>]*)?>([\s\S]*?)<\/v>/.exec(body);
        if (!vMatch) continue;
        const rawVal = vMatch[1];
        if (cellType === 's') {
          const sIdx = parseInt(rawVal, 10);
          cells[col] =
            sIdx >= 0 && sIdx < sharedStrings.length ? sharedStrings[sIdx] : '';
        } else {
          cells[col] = decodeXmlEntities(rawVal);
        }
      }
    }

    onRow(rowIdx, cells);
  }
}

function readXlsxSheetXml(
  xlsxBuffer: Buffer,
  preferredSheetNames: string[],
  contextLabel: string
): { sharedStrings: string[]; sheetXml: string; sheetName: string } {
  const zip = new AdmZip(xlsxBuffer);
  const workbookEntry = zip.getEntry('xl/workbook.xml');
  if (!workbookEntry) {
    throw new Error(`[${EXTRACTOR_TAG}] ${contextLabel}: xl/workbook.xml missing`);
  }
  const sheets = parseWorkbookSheets(workbookEntry.getData().toString('utf8'));
  if (sheets.length === 0) {
    throw new Error(`[${EXTRACTOR_TAG}] ${contextLabel}: workbook has no sheets`);
  }

  let target = sheets.find((s) =>
    preferredSheetNames.some((p) => p.toLowerCase() === s.name.toLowerCase())
  );
  if (!target) {
    target = sheets[sheets.length - 1];
  }

  const sheetEntry = zip.getEntry(`xl/worksheets/sheet${target.index}.xml`);
  if (!sheetEntry) {
    throw new Error(
      `[${EXTRACTOR_TAG}] ${contextLabel}: sheet ${target.name} (sheet${target.index}.xml) missing`
    );
  }

  const ssEntry = zip.getEntry('xl/sharedStrings.xml');
  const sharedStrings = ssEntry
    ? parseSharedStrings(ssEntry.getData().toString('utf8'))
    : [];

  return {
    sharedStrings,
    sheetXml: sheetEntry.getData().toString('utf8'),
    sheetName: target.name,
  };
}

function normalizeBrand(raw: string): string {
  const collapsed = raw.replace(/\s+/g, ' ').trim().toUpperCase();
  if (!collapsed) return 'UNKNOWN';
  if (collapsed === 'VOLKSWAGEN, VW' || collapsed === 'VW') return 'VOLKSWAGEN';
  if (
    collapsed === 'MERCEDES - BENZ' ||
    collapsed === 'MERCEDES BENZ' ||
    collapsed === 'DAIMLERCHRYSLER'
  ) {
    return collapsed === 'DAIMLERCHRYSLER' ? 'MERCEDES-BENZ' : 'MERCEDES-BENZ';
  }
  if (collapsed === 'MERCEDES-AMG' || collapsed === 'MERCEDES - AMG') {
    return 'MERCEDES-AMG';
  }
  return collapsed.replace(/\s*-\s*/g, '-');
}

function classifyFuel(raw: string | null): FuelGroup {
  if (!raw) return 'none';
  const u = normalizeAsciiUpper(raw);
  if (!u || u === '-' || u === 'FARA' || u === 'FARA MOTOR') return 'none';
  if (
    u === 'ELECTRIC' ||
    u === 'ELECTRICA' ||
    (u.includes('ELECTRIC') &&
      !u.includes('HIBRID') &&
      !u.includes('BENZIN') &&
      !u.includes('MOTORIN') &&
      !u.includes('GPL') &&
      !u.includes('GNC'))
  ) {
    return 'bev';
  }
  if (u.includes('HIBRID')) {
    if (u === 'HIBRID 01' || u.includes('BENZIN')) return 'hybrid_petrol';
    if (u === 'HIBRID 02' || u.includes('MOTORIN')) return 'hybrid_diesel';
    return 'hybrid_other';
  }
  if (u.includes('GPL')) return 'lpg';
  if (u.includes('GNC') || u.includes('CNG') || u.includes('GNL')) return 'cng';
  if (u.includes('BENZIN')) return 'petrol';
  if (u.includes('MOTORIN') || u.includes('DIESEL')) return 'diesel';
  return 'other';
}

function classifyRegistrationType(raw: string): string {
  const u = normalizeAsciiUpper(raw);
  if (u.includes('VEHICUL NOU') || u === 'NOU') return 'new';
  if (u.includes('VEHICUL UZAT') || u.includes('UZAT')) return 'used_import';
  if (!u) return 'unknown';
  return u.toLowerCase().replace(/\s+/g, '_');
}

function classifyOwnerType(raw: string): OwnerType {
  const u = normalizeAsciiUpper(raw);
  if (!u) return 'unknown';
  if (u.includes('FIZICA')) return 'private';
  if (u.includes('COMPANIE') || u.includes('JURIDICA')) return 'company';
  if (u.includes('DIPLOMAT')) return 'diplomatic';
  return 'other';
}

function classifyAceaCategory(label: string): AceaCategoryCode | null {
  const u = normalizeAsciiUpper(label);
  if (u.startsWith('MOPEDE')) return 'moped';
  if (u.startsWith('MOTOCICLETE')) return 'motorcycle';
  if (u.startsWith('VEHICULE DE PASAGERI')) return 'passenger_car';
  if (u.startsWith('LCV')) return 'lcv';
  if (u.startsWith('MCV')) return 'mcv';
  if (u.startsWith('HCV')) return 'hcv';
  if (u.startsWith('AUTOBUZE')) return 'bus';
  if (u.startsWith('AUTOVEHICULE CU DESTINATIE SPECIALA'))
    return 'special_vehicle';
  if (u.startsWith('SEMIREMORCI')) return 'semitrailer';
  if (u.startsWith('REMORCI')) return 'trailer';
  if (u.startsWith('TRACTOARE')) return 'tractor';
  return null;
}

function parseOptionalPositiveNum(val: string | undefined): number | null {
  if (!val) return null;
  const trimmed = val.trim();
  if (!trimmed) return null;
  const n = Number(trimmed.replace(',', '.'));
  if (!Number.isFinite(n) || n <= 0) return null;
  return n;
}

function parseOptionalYear(val: string | undefined): number | null {
  if (!val) return null;
  const trimmed = val.trim();
  if (!trimmed) return null;
  const n = Math.trunc(Number(trimmed));
  if (!Number.isFinite(n) || n < 1900 || n > 2100) return null;
  return n;
}

function round2(sum: number, count: number): number | null {
  if (count <= 0) return null;
  return Math.round((sum / count) * 100) / 100;
}

function cleanNullableText(val: string | undefined): string | null {
  if (!val) return null;
  const cleaned = val.replace(/\s+/g, ' ').trim();
  return cleaned.length > 0 ? cleaned : null;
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

function isRarBuffer(buf: Buffer): boolean {
  return (
    buf.length >= 7 &&
    buf[0] === 0x52 &&
    buf[1] === 0x61 &&
    buf[2] === 0x72 &&
    buf[3] === 0x21 &&
    buf[4] === 0x1a &&
    buf[5] === 0x07
  );
}

async function extractArchiveXlsxFiles(
  archiveBuffer: Buffer,
  period: string
): Promise<Map<string, Buffer>> {
  const files = new Map<string, Buffer>();

  if (isZipBuffer(archiveBuffer)) {
    const zip = new AdmZip(archiveBuffer);
    for (const entry of zip.getEntries()) {
      if (entry.isDirectory) continue;
      const baseName = entry.entryName.split('/').pop() || entry.entryName;
      if (baseName.toLowerCase().endsWith('.xlsx')) {
        files.set(baseName, entry.getData());
      }
    }
    return files;
  }

  if (isRarBuffer(archiveBuffer)) {
    const arrayBuffer = archiveBuffer.buffer.slice(
      archiveBuffer.byteOffset,
      archiveBuffer.byteOffset + archiveBuffer.byteLength
    );
    const extractor = await createExtractorFromData({ data: arrayBuffer });
    const extracted = extractor.extract();
    for (const item of extracted.files) {
      if (item.fileHeader.flags.directory || !item.extraction) continue;
      const baseName =
        item.fileHeader.name.split(/[\\/]/).pop() || item.fileHeader.name;
      if (baseName.toLowerCase().endsWith('.xlsx')) {
        files.set(baseName, Buffer.from(item.extraction));
      }
    }
    return files;
  }

  throw new Error(
    `[${EXTRACTOR_TAG}] ${period}: archive is neither ZIP nor RAR (first bytes: ${archiveBuffer
      .subarray(0, 8)
      .toString('hex')})`
  );
}

class Extractor extends MonthExtractor {
  private readonly newsCache = new Map<number, DgpciNewsItem[]>();

  constructor() {
    super({
      scope: 'romania',
      topic: 'car_registrations',
      folders: ['car_registrations', 'countries', 'romania'],
      source: 'dgpci',
      fileext: 'archive',
      published_day: 2,
    });
  }

  private async requestWithRetry<T>(
    fn: () => Promise<T>,
    label: string
  ): Promise<T> {
    let lastError: unknown;
    for (let attempt = 1; attempt <= MAX_RETRIES; attempt++) {
      try {
        return await fn();
      } catch (err) {
        lastError = err;
        const status = (err as AxiosError)?.response?.status;
        if (status && status >= 400 && status < 500 && status !== 429) {
          throw err;
        }
        if (attempt < MAX_RETRIES) {
          const delay = RETRY_BASE_DELAY_MS * attempt;
          console.warn(
            `[${EXTRACTOR_TAG}] ${label} failed (attempt ${attempt}/${MAX_RETRIES}): ${
              err instanceof Error ? err.message : String(err)
            }; retrying in ${delay}ms`
          );
          await sleep(delay);
        }
      }
    }
    throw lastError;
  }

  private async fetchYearNews(queryYear: number): Promise<DgpciNewsItem[]> {
    const cached = this.newsCache.get(queryYear);
    if (cached) return cached;

    const response = await this.requestWithRetry(
      () =>
        axios.post<DgpciNewsResponse>(
          NEWS_API_URL,
          {
            language: 'RO',
            page: 1,
            maxrows: 50,
            category: 'statistica',
            year: queryYear,
          },
          {
            headers: {
              'Content-Type': 'application/json',
              'User-Agent': USER_AGENT,
            },
            timeout: 30000,
          }
        ),
      `readNewsMedia(year=${queryYear})`
    );

    if (response.data?.callStatus !== 1 || !Array.isArray(response.data?.data?.news)) {
      throw new Error(
        `[${EXTRACTOR_TAG}] Unexpected readNewsMedia response for year=${queryYear}: ${JSON.stringify(
          response.data
        ).slice(0, 300)}`
      );
    }

    const items = response.data.data.news;
    this.newsCache.set(queryYear, items);
    return items;
  }

  async download(dateId: MonthDateId): Promise<Buffer | null> {
    const { year, month } = dateId;
    const period = dateId.toString();
    const ym = year * 100 + month;

    if (ym < FIRST_AVAILABLE_YM) {
      throw new Error(
        `[${EXTRACTOR_TAG}] ${period}: single-archive monthly format starts at 2020-07`
      );
    }

    const monthRo = ROMANIAN_MONTHS[month];
    if (!monthRo) {
      throw new Error(`[${EXTRACTOR_TAG}] ${period}: invalid month ${month}`);
    }

    // December YYYY is published in January YYYY+1
    const yearsToSearch = month === 12 ? [year + 1, year] : [year, year + 1];
    const titleRegex = new RegExp(
      `INMATRICULARI\\s+(?:VEHICULE\\s+NOI\\s+)?${monthRo}\\s+${year}\\b`
    );

    let matchedFile: DgpciFileItem | null = null;
    let matchedTitle = '';

    for (const qYear of yearsToSearch) {
      const items = await this.fetchYearNews(qYear);
      for (const item of items) {
        const ro = (item.i18n || []).find((x) => x.language === 'RO');
        if (!ro || !ro.titleDescription) continue;

        const normTitle = normalizeAsciiUpper(ro.titleDescription);
        if (normTitle.includes('JUMATATE') || normTitle.includes('PARC AUTO')) {
          continue;
        }
        if (!titleRegex.test(normTitle)) {
          continue;
        }

        const archiveFiles = (ro.files || []).filter((f) =>
          /\.(zip|rar)$/i.test(f.urlFileName || f.name || '')
        );
        if (archiveFiles.length === 0) {
          throw new Error(
            `[${EXTRACTOR_TAG}] ${period}: matched post "${ro.titleDescription}" has no .zip/.rar attachment`
          );
        }
        if (archiveFiles.length > 1) {
          throw new Error(
            `[${EXTRACTOR_TAG}] ${period}: matched post "${ro.titleDescription}" has ${archiveFiles.length} archive attachments (expected 1)`
          );
        }

        matchedFile = archiveFiles[0];
        matchedTitle = ro.titleDescription;
        break;
      }
      if (matchedFile) break;
    }

    if (!matchedFile) {
      return null;
    }
    if (!matchedFile.urlFileName) {
      throw new Error(
        `[${EXTRACTOR_TAG}] ${period}: matched archive attachment "${
          matchedFile.name ?? '(unnamed)'
        }" in post "${matchedTitle}" has no urlFileName`
      );
    }

    const downloadUrl = `${FILES_BASE_URL}${matchedFile.urlFileName}`;
    const fileResp = await this.requestWithRetry(
      () =>
        axios.get<ArrayBuffer>(downloadUrl, {
          responseType: 'arraybuffer',
          headers: { 'User-Agent': USER_AGENT },
          timeout: 120000,
        }),
      `download(${period} ${downloadUrl})`
    );

    const buf = Buffer.from(fileResp.data);
    if (buf.length < 1024) {
      throw new Error(
        `[${EXTRACTOR_TAG}] ${period}: downloaded archive too small (${buf.length} bytes) from ${downloadUrl}`
      );
    }
    if (matchedFile.size && buf.length !== matchedFile.size) {
      throw new Error(
        `[${EXTRACTOR_TAG}] ${period}: incomplete download (${buf.length} vs expected ${matchedFile.size} bytes) from ${downloadUrl} ("${matchedTitle}")`
      );
    }
    if (!isZipBuffer(buf) && !isRarBuffer(buf)) {
      throw new Error(
        `[${EXTRACTOR_TAG}] ${period}: downloaded file from ${downloadUrl} is neither ZIP nor RAR`
      );
    }

    return buf;
  }

  private parseAceaSummary(
    xlsxBuffer: Buffer,
    year: number,
    month: number,
    fileName: string
  ): z.infer<typeof AceaSummarySchema>[] {
    const period = `${year}-${String(month).padStart(2, '0')}`;
    const { sharedStrings, sheetXml } = readXlsxSheetXml(
      xlsxBuffer,
      ['ACEA'],
      `${period}/${fileName}`
    );

    const results: z.infer<typeof AceaSummarySchema>[] = [];
    const seenCodes = new Set<AceaCategoryCode>();
    let sawTotalRow = false;
    let totalRowVal: number | null = null;

    iterateWorksheetRows(sheetXml, sharedStrings, (_rowIdx, cells) => {
      const label = cleanNullableText(cells['B']);
      if (!label) return;

      const normLabel = normalizeAsciiUpper(label);
      if (normLabel === 'TOTAL') {
        if (sawTotalRow) {
          throw new Error(
            `[${EXTRACTOR_TAG}] ${period}/${fileName}: duplicate Total row in Acea.xlsx`
          );
        }
        sawTotalRow = true;
        // DGPCI OpenTBS exports write <f>SUM(C8:C18)</f> without a cached <v>;
        // only cross-check when a cached value is present, and reject invalid/zero mismatches.
        if (cells['C'] !== undefined) {
          const rawTotal = cells['C'].trim();
          const val = Number(rawTotal);
          if (!rawTotal || !Number.isInteger(val) || val < 0) {
            throw new Error(
              `[${EXTRACTOR_TAG}] ${period}/${fileName}: invalid Total row value "${cells['C']}" in Acea.xlsx`
            );
          }
          totalRowVal = val;
        }
        return;
      }

      const code = classifyAceaCategory(label);
      if (!code) return;

      const rawCurrent = cells['C'];
      if (rawCurrent === undefined || rawCurrent.trim() === '') {
        throw new Error(
          `[${EXTRACTOR_TAG}] ${period}/${fileName}: missing current month value for "${label}"`
        );
      }
      const currentVal = Math.trunc(Number(rawCurrent));
      if (!Number.isFinite(currentVal) || currentVal < 0) {
        throw new Error(
          `[${EXTRACTOR_TAG}] ${period}/${fileName}: invalid current month value "${rawCurrent}" for "${label}"`
        );
      }

      let prevVal: number | null = null;
      const rawPrev = cells['D'];
      if (rawPrev !== undefined && rawPrev.trim() !== '') {
        const parsedPrev = Math.trunc(Number(rawPrev));
        if (Number.isFinite(parsedPrev) && parsedPrev >= 0) {
          prevVal = parsedPrev;
        }
      }

      if (seenCodes.has(code)) {
        throw new Error(
          `[${EXTRACTOR_TAG}] ${period}/${fileName}: duplicate ACEA category "${code}" (label "${label}")`
        );
      }
      seenCodes.add(code);
      results.push(
        AceaSummarySchema.parse({
          year,
          month,
          category_code: code,
          category_label: label,
          new_registrations: currentVal,
          prev_year_registrations: prevVal,
        })
      );
    });

    const missingAceaCodes = EXPECTED_ACEA_CODES.filter(
      (code) => !seenCodes.has(code)
    );
    if (missingAceaCodes.length > 0) {
      throw new Error(
        `[${EXTRACTOR_TAG}] ${period}/${fileName}: missing expected ACEA categories (${missingAceaCodes.join(
          ', '
        )}); got ${seenCodes.size}/${EXPECTED_ACEA_CODES.length}`
      );
    }

    if (!sawTotalRow) {
      throw new Error(
        `[${EXTRACTOR_TAG}] ${period}/${fileName}: missing official Total row in Acea.xlsx`
      );
    }

    if (totalRowVal !== null) {
      const sum = results.reduce((acc, r) => acc + r.new_registrations, 0);
      if (sum !== totalRowVal) {
        throw new Error(
          `[${EXTRACTOR_TAG}] ${period}/${fileName}: ACEA category sum (${sum}) != Total row (${totalRowVal})`
        );
      }
    }

    return results;
  }

  private parseDetailedRegistrations(
    xlsxBuffer: Buffer,
    vehicleClass: VehicleClass,
    year: number,
    month: number,
    fileName: string,
    groups: Map<string, RegistrationAccumulator>
  ): {
    newUnits: number;
    usedUnits: number;
    matchedDateUnits: number;
    mismatchedDateUnits: number;
  } {
    const period = `${year}-${String(month).padStart(2, '0')}`;
    const expectedMmYyyy = `${String(month).padStart(2, '0')}${year}`;
    const { sharedStrings, sheetXml } = readXlsxSheetXml(
      xlsxBuffer,
      ['Lista_Detaliata'],
      `${period}/${fileName}`
    );

    let headerRowIdx = -1;
    let colCounty = 'A';
    let colBrand = 'B';
    let colModel = 'F';
    let colSubcat = 'G';
    let colCc = 'J';
    let colPower = 'K';
    let colFuel = 'L';
    let colTraction = 'M';
    let colWeight = 'O';
    let colMaxWeight = 'Q';
    let colMfgYear = 'T';
    let colOwner = 'U';
    let colRegType = 'Z';
    let colDateRo = 'AB';
    let colEuCat = 'AC';
    let colTotal = 'AD';

    let newUnits = 0;
    let usedUnits = 0;
    let matchedDateUnits = 0;
    let mismatchedDateUnits = 0;

    iterateWorksheetRows(sheetXml, sharedStrings, (rowIdx, cells) => {
      if (headerRowIdx === -1) {
        // Row 6 has Romanian headers ("Judet", "Marca", ..., "Total")
        const normA = normalizeAsciiUpper(cells['A'] || '');
        const normB = normalizeAsciiUpper(cells['B'] || '');
        if (normA === 'JUDET' && normB === 'MARCA') {
          headerRowIdx = rowIdx;
          for (const [col, val] of Object.entries(cells)) {
            const h = normalizeAsciiUpper(val);
            if (h === 'JUDET') colCounty = col;
            else if (h === 'MARCA') colBrand = col;
            else if (h === 'DENUMIRE COMERCIALA') colModel = col;
            else if (h === 'SUBCATEGORIE') colSubcat = col;
            else if (h === 'CAPACITATE CILINDRICA') colCc = col;
            else if (h.startsWith('PUTERE')) colPower = col;
            else if (h === 'COMBUSTIBIL') colFuel = col;
            else if (h === 'TIP TRACTIUNE') colTraction = col;
            else if (h === 'MASA PROPRIE') colWeight = col;
            else if (h === 'MASA MAXIMA AUTORIZATA') colMaxWeight = col;
            else if (h === 'AN FABRICATIE') colMfgYear = col;
            else if (h === 'DETINATOR') colOwner = col;
            else if (h === 'MOTIV DE INMATRICULARE') colRegType = col;
            else if (h.startsWith('DATA INMATRICULARII IN ROMANIA'))
              colDateRo = col;
            else if (h === 'CATEGORIE COMUNITARA') colEuCat = col;
            else if (h === 'TOTAL') colTotal = col;
          }
        }
        return;
      }

      // Skip English subtitle row right after Romanian header
      if (rowIdx === headerRowIdx + 1) {
        const normA = normalizeAsciiUpper(cells[colCounty] || '');
        if (normA === 'COUNTY') return;
      }

      const rawCount = (cells[colTotal] ?? '').trim();
      if (!rawCount) {
        if (
          cleanNullableText(cells[colCounty]) ||
          cleanNullableText(cells[colBrand])
        ) {
          throw new Error(
            `[${EXTRACTOR_TAG}] ${period}/${fileName}: missing TOTAL count at row ${rowIdx}`
          );
        }
        return;
      }
      const count = Number(rawCount);
      if (!Number.isInteger(count) || count <= 0) {
        throw new Error(
          `[${EXTRACTOR_TAG}] ${period}/${fileName}: invalid TOTAL count "${rawCount}" at row ${rowIdx}`
        );
      }

      const regType = classifyRegistrationType(cells[colRegType] || '');
      if (regType === 'new') {
        newUnits += count;
        const dateRo = (cells[colDateRo] || '').replace(/[^0-9]/g, '');
        if (dateRo === expectedMmYyyy) {
          matchedDateUnits += count;
        } else if (dateRo.length > 0) {
          mismatchedDateUnits += count;
        }
      } else {
        usedUnits += count;
      }

      const brandRaw = cleanNullableText(cells[colBrand]) || 'UNKNOWN';
      const brand = normalizeBrand(brandRaw);
      const model = cleanNullableText(cells[colModel]);
      const subcategory = cleanNullableText(cells[colSubcat]);
      const fuelRaw = cleanNullableText(cells[colFuel]);
      const fuelGroup = classifyFuel(fuelRaw);
      const tractionType = cleanNullableText(cells[colTraction]);
      const ownerType = classifyOwnerType(cells[colOwner] || '');
      const county = cleanNullableText(cells[colCounty]) || 'UNKNOWN';
      const euCategory = cleanNullableText(cells[colEuCat]);
      const mfgYear = parseOptionalYear(cells[colMfgYear]);

      const key = [
        vehicleClass,
        regType,
        euCategory ?? '',
        brand,
        brandRaw,
        model ?? '',
        subcategory ?? '',
        fuelGroup,
        fuelRaw ?? '',
        tractionType ?? '',
        ownerType,
        county,
        mfgYear ?? '',
      ].join('\x1f');

      let acc = groups.get(key);
      if (!acc) {
        acc = {
          vehicle_class: vehicleClass,
          registration_type: regType,
          eu_category: euCategory,
          brand,
          brand_raw: brandRaw,
          model,
          subcategory,
          fuel_group: fuelGroup,
          fuel_raw: fuelRaw,
          traction_type: tractionType,
          owner_type: ownerType,
          county,
          manufacture_year: mfgYear,
          registrations: 0,
          powerSum: 0,
          powerCount: 0,
          ccSum: 0,
          ccCount: 0,
          weightSum: 0,
          weightCount: 0,
          maxWeightSum: 0,
          maxWeightCount: 0,
        };
        groups.set(key, acc);
      }

      acc.registrations += count;
      const power = parseOptionalPositiveNum(cells[colPower]);
      if (power !== null) {
        acc.powerSum += power * count;
        acc.powerCount += count;
      }
      const cc = parseOptionalPositiveNum(cells[colCc]);
      if (cc !== null) {
        acc.ccSum += cc * count;
        acc.ccCount += count;
      }
      const weight = parseOptionalPositiveNum(cells[colWeight]);
      if (weight !== null) {
        acc.weightSum += weight * count;
        acc.weightCount += count;
      }
      const maxWeight = parseOptionalPositiveNum(cells[colMaxWeight]);
      if (maxWeight !== null) {
        acc.maxWeightSum += maxWeight * count;
        acc.maxWeightCount += count;
      }
    });

    if (headerRowIdx === -1) {
      throw new Error(
        `[${EXTRACTOR_TAG}] ${period}/${fileName}: header row (Judet/Marca) not found in Lista_Detaliata`
      );
    }

    return { newUnits, usedUnits, matchedDateUnits, mismatchedDateUnits };
  }

  private parseDeregistrations(
    xlsxBuffer: Buffer,
    year: number,
    month: number,
    fileName: string
  ): z.infer<typeof DeregistrationSchema>[] {
    const period = `${year}-${String(month).padStart(2, '0')}`;
    const { sharedStrings, sheetXml } = readXlsxSheetXml(
      xlsxBuffer,
      ['Radieri'],
      `${period}/${fileName}`
    );

    let headerRowIdx = -1;
    let colCounty = 'A';
    let colBrand = 'B';
    let colModel = 'F';
    let colNatCat = 'G';
    let colFuel = 'M';
    let colMfgYear = 'U';
    let colEuCat = 'X';
    let colReason = 'Y';
    let colTotal = 'Z';

    const groups = new Map<string, DeregistrationAccumulator>();

    iterateWorksheetRows(sheetXml, sharedStrings, (rowIdx, cells) => {
      if (headerRowIdx === -1) {
        const normA = normalizeAsciiUpper(cells['A'] || '');
        const normB = normalizeAsciiUpper(cells['B'] || '');
        if (normA === 'JUDET' && normB === 'MARCA') {
          headerRowIdx = rowIdx;
          for (const [col, val] of Object.entries(cells)) {
            const h = normalizeAsciiUpper(val);
            if (h === 'JUDET') colCounty = col;
            else if (h === 'MARCA') colBrand = col;
            else if (h === 'DENUMIRE COMERCIALA') colModel = col;
            else if (h === 'CATEGORIE NATIONALA') colNatCat = col;
            else if (h === 'COMBUSTIBIL') colFuel = col;
            else if (h === 'AN FABRICATIE') colMfgYear = col;
            else if (h === 'CATEGORIE COMUNITARA') colEuCat = col;
            else if (h === 'MOTIV RADIERE') colReason = col;
            else if (h === 'TOTAL') colTotal = col;
          }
        }
        return;
      }

      if (rowIdx === headerRowIdx + 1) {
        const normA = normalizeAsciiUpper(cells[colCounty] || '');
        if (normA === 'COUNTY') return;
      }

      const rawCount = (cells[colTotal] ?? '').trim();
      if (!rawCount) {
        if (
          cleanNullableText(cells[colCounty]) ||
          cleanNullableText(cells[colBrand])
        ) {
          throw new Error(
            `[${EXTRACTOR_TAG}] ${period}/${fileName}: missing TOTAL count at row ${rowIdx}`
          );
        }
        return;
      }
      const count = Number(rawCount);
      if (!Number.isInteger(count) || count <= 0) {
        throw new Error(
          `[${EXTRACTOR_TAG}] ${period}/${fileName}: invalid TOTAL count "${rawCount}" at row ${rowIdx}`
        );
      }

      const brandRaw = cleanNullableText(cells[colBrand]) || 'UNKNOWN';
      const brand = normalizeBrand(brandRaw);
      const model = cleanNullableText(cells[colModel]);
      const nationalCategory = cleanNullableText(cells[colNatCat]);
      const euCategory = cleanNullableText(cells[colEuCat]);
      const fuelRaw = cleanNullableText(cells[colFuel]);
      const fuelGroup = classifyFuel(fuelRaw);
      const reason = cleanNullableText(cells[colReason]) || 'UNKNOWN';
      const county = cleanNullableText(cells[colCounty]) || 'UNKNOWN';
      const mfgYear = parseOptionalYear(cells[colMfgYear]);

      const key = [
        nationalCategory ?? '',
        euCategory ?? '',
        brand,
        brandRaw,
        model ?? '',
        fuelGroup,
        fuelRaw ?? '',
        reason,
        county,
        mfgYear ?? '',
      ].join('\x1f');

      let acc = groups.get(key);
      if (!acc) {
        acc = {
          national_category: nationalCategory,
          eu_category: euCategory,
          brand,
          brand_raw: brandRaw,
          model,
          fuel_group: fuelGroup,
          fuel_raw: fuelRaw,
          reason,
          county,
          manufacture_year: mfgYear,
          deregistrations: 0,
        };
        groups.set(key, acc);
      }
      acc.deregistrations += count;
    });

    if (headerRowIdx === -1) {
      throw new Error(
        `[${EXTRACTOR_TAG}] ${period}/${fileName}: header row (Judet/Marca) not found in Radieri`
      );
    }

    const rows: z.infer<typeof DeregistrationSchema>[] = [];
    for (const acc of groups.values()) {
      rows.push(
        DeregistrationSchema.parse({
          year,
          month,
          national_category: acc.national_category,
          eu_category: acc.eu_category,
          brand: acc.brand,
          brand_raw: acc.brand_raw,
          model: acc.model,
          fuel_group: acc.fuel_group,
          fuel_raw: acc.fuel_raw,
          reason: acc.reason,
          county: acc.county,
          manufacture_year: acc.manufacture_year,
          deregistrations: acc.deregistrations,
        })
      );
    }

    return rows;
  }

  async transform(
    dateId: MonthDateId,
    fileData: FileData
  ): Promise<FileOuput[]> {
    const { year, month } = dateId;
    const period = dateId.toString();

    const xlsxFiles = await extractArchiveXlsxFiles(fileData.data, period);
    if (xlsxFiles.size === 0) {
      throw new Error(
        `[${EXTRACTOR_TAG}] ${period}: archive contains no .xlsx files`
      );
    }

    let aceaFile: [string, Buffer] | null = null;
    let radieriFile: [string, Buffer] | null = null;
    const vehicleFiles: Array<{
      fileName: string;
      buffer: Buffer;
      vehicleClass: VehicleClass;
    }> = [];

    for (const [fileName, buffer] of xlsxFiles.entries()) {
      if (/acea\.xlsx$/i.test(fileName)) {
        aceaFile = [fileName, buffer];
        continue;
      }
      if (/radieri_lunare\.xlsx$/i.test(fileName)) {
        radieriFile = [fileName, buffer];
        continue;
      }
      const matched = VEHICLE_FILE_CLASS_MAP.find((entry) =>
        entry.pattern.test(fileName)
      );
      if (matched) {
        vehicleFiles.push({
          fileName,
          buffer,
          vehicleClass: matched.vehicleClass,
        });
      } else {
        console.warn(
          `[${EXTRACTOR_TAG}] ${period}: ignoring unrecognized xlsx file "${fileName}"`
        );
      }
    }

    if (!aceaFile) {
      throw new Error(
        `[${EXTRACTOR_TAG}] ${period}: Acea.xlsx missing from archive (found: ${Array.from(
          xlsxFiles.keys()
        ).join(', ')})`
      );
    }
    const foundVehicleClasses = new Set(vehicleFiles.map((f) => f.vehicleClass));
    const missingVehicleClasses = VEHICLE_FILE_CLASS_MAP.map(
      (m) => m.vehicleClass
    ).filter((vc) => !foundVehicleClasses.has(vc));
    if (missingVehicleClasses.length > 0) {
      throw new Error(
        `[${EXTRACTOR_TAG}] ${period}: missing vehicle workbooks (${missingVehicleClasses.join(
          ', '
        )}) in archive (found: ${Array.from(xlsxFiles.keys()).join(', ')})`
      );
    }
    if (!radieriFile) {
      throw new Error(
        `[${EXTRACTOR_TAG}] ${period}: Radieri_Lunare.xlsx missing from archive`
      );
    }

    const aceaRows = this.parseAceaSummary(
      aceaFile[1],
      year,
      month,
      aceaFile[0]
    );

    const regGroups = new Map<string, RegistrationAccumulator>();
    let passengerNewUnits = 0;
    let passengerMatchedDate = 0;
    let passengerMismatchedDate = 0;

    for (const vf of vehicleFiles) {
      const stats = this.parseDetailedRegistrations(
        vf.buffer,
        vf.vehicleClass,
        year,
        month,
        vf.fileName,
        regGroups
      );
      if (vf.vehicleClass === 'passenger_car') {
        passengerNewUnits = stats.newUnits;
        passengerMatchedDate = stats.matchedDateUnits;
        passengerMismatchedDate = stats.mismatchedDateUnits;
      }
    }

    // Period validation against Romania first-registration date in Autoturisme.xlsx
    const totalDateChecked = passengerMatchedDate + passengerMismatchedDate;
    if (totalDateChecked === 0 || passengerMatchedDate / totalDateChecked < 0.9) {
      throw new Error(
        `[${EXTRACTOR_TAG}] ${period}: Autoturisme.xlsx period mismatch (matched=${passengerMatchedDate}, mismatched=${passengerMismatchedDate})`
      );
    }

    // Cross-validate passenger cars new registrations against official Acea.xlsx
    const aceaPassenger = aceaRows.find(
      (r) => r.category_code === 'passenger_car'
    );
    if (aceaPassenger) {
      const diff = passengerNewUnits - aceaPassenger.new_registrations;
      if (diff !== 0) {
        const pct =
          aceaPassenger.new_registrations > 0
            ? (Math.abs(diff) / aceaPassenger.new_registrations) * 100
            : 100;
        const msg = `[${EXTRACTOR_TAG}] ${period}: passenger_car new registrations in Lista_Detaliata (${passengerNewUnits}) vs Acea.xlsx (${aceaPassenger.new_registrations}), diff=${diff} (${pct.toFixed(
          3
        )}%)`;
        if (pct > 2) {
          throw new Error(msg);
        }
        console.warn(msg);
      }
    }

    const registrationRows: z.infer<typeof RegistrationSchema>[] = [];
    for (const acc of regGroups.values()) {
      registrationRows.push(
        RegistrationSchema.parse({
          year,
          month,
          vehicle_class: acc.vehicle_class,
          registration_type: acc.registration_type,
          eu_category: acc.eu_category,
          brand: acc.brand,
          brand_raw: acc.brand_raw,
          model: acc.model,
          subcategory: acc.subcategory,
          fuel_group: acc.fuel_group,
          fuel_raw: acc.fuel_raw,
          traction_type: acc.traction_type,
          owner_type: acc.owner_type,
          county: acc.county,
          manufacture_year: acc.manufacture_year,
          registrations: acc.registrations,
          avg_power_kw: round2(acc.powerSum, acc.powerCount),
          avg_engine_cc: round2(acc.ccSum, acc.ccCount),
          avg_weight_kg: round2(acc.weightSum, acc.weightCount),
          avg_max_weight_kg: round2(acc.maxWeightSum, acc.maxWeightCount),
        })
      );
    }

    if (registrationRows.length === 0) {
      throw new Error(
        `[${EXTRACTOR_TAG}] ${period}: transform produced 0 registration rows`
      );
    }

    const deregistrationRows = this.parseDeregistrations(
      radieriFile[1],
      year,
      month,
      radieriFile[0]
    );
    if (deregistrationRows.length === 0) {
      throw new Error(
        `[${EXTRACTOR_TAG}] ${period}: transform produced 0 deregistration rows`
      );
    }

    return [
      {
        name: 'registrations',
        data: registrationRows,
      },
      {
        name: 'deregistrations',
        data: deregistrationRows,
      },
      {
        name: 'acea_summary',
        data: aceaRows,
      },
    ];
  }
}

export default new Extractor();
