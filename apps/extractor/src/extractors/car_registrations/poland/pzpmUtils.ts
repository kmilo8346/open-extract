import axios, { AxiosError } from 'axios';

export const PZPM_BASE_URL = 'https://www1.pzpm.org.pl';
export const USER_AGENT =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';
const MAX_RETRIES = 3;

export const MONTH_SLUGS_PL: Record<number, string[]> = {
  1: ['styczen', 'january'],
  2: ['luty', 'february'],
  3: ['marzec', 'march'],
  4: ['kwiecien', 'april'],
  5: ['maj', 'may'],
  6: ['czerwiec', 'june'],
  7: ['lipiec', 'july'],
  8: ['sierpien', 'august'],
  9: ['wrzesien', 'september'],
  10: ['pazdziernik', 'october'],
  11: ['listopad', 'november'],
  12: ['grudzien', 'december'],
};

export function stripDiacritics(input: string): string {
  return input
    .replace(/ł/g, 'l')
    .replace(/Ł/g, 'L')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '');
}

export function normalizeText(value: unknown): string {
  return String(value ?? '')
    .replace(/\s+/g, ' ')
    .trim();
}

export function normalizeKey(value: unknown): string {
  return stripDiacritics(normalizeText(value)).toLowerCase();
}

export function toAbsolutePzpmUrl(href: string): string {
  if (href.startsWith('http://') || href.startsWith('https://')) {
    return encodeURI(href);
  }
  const normalized = href.startsWith('/') ? href : `/${href}`;
  return encodeURI(`${PZPM_BASE_URL}${normalized}`);
}

export function isExcelBuffer(buf: Buffer): boolean {
  if (buf.length < 4) return false;
  const isXlsx =
    buf[0] === 0x50 && buf[1] === 0x4b && buf[2] === 0x03 && buf[3] === 0x04;
  const isXls =
    buf[0] === 0xd0 && buf[1] === 0xcf && buf[2] === 0x11 && buf[3] === 0xe0;
  return isXlsx || isXls;
}

export function isPdfBuffer(buf: Buffer): boolean {
  return (
    buf.length >= 4 &&
    buf[0] === 0x25 &&
    buf[1] === 0x50 &&
    buf[2] === 0x44 &&
    buf[3] === 0x46
  );
}

export async function fetchPzpm<T>(
  url: string,
  responseType: 'text' | 'arraybuffer',
  logPrefix: string,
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
      const axiosErr = error as AxiosError;
      if (
        axiosErr.response?.status === 401 ||
        axiosErr.response?.status === 404
      ) {
        throw error;
      }
      lastError = error;
      if (attempt < MAX_RETRIES) {
        const delayMs = attempt * 1500;
        console.warn(
          `[${logPrefix}] ${context}: intento ${attempt}/${MAX_RETRIES} falló para ${url} (${
            error instanceof Error ? error.message : String(error)
          }); reintentando en ${delayMs}ms`
        );
        await new Promise((resolve) => setTimeout(resolve, delayMs));
      }
    }
  }
  throw new Error(
    `[${logPrefix}] ${context}: falló descarga tras ${MAX_RETRIES} intentos (${url}): ${
      lastError instanceof Error ? lastError.message : String(lastError)
    }`
  );
}

export function parseNullableNumber(value: unknown): number | null {
  if (value === null || value === undefined) return null;
  if (typeof value === 'number') {
    return Number.isFinite(value) ? value : null;
  }
  const text = normalizeText(value);
  if (
    !text ||
    text === '-' ||
    text === '–' ||
    text === '—' ||
    text === 'x' ||
    text === 'X' ||
    text === 'b.d.' ||
    text === 'n/a' ||
    text === '#DIV/0!' ||
    text === '#VALUE!' ||
    text === '#REF!' ||
    text === '#N/A'
  ) {
    return null;
  }
  const cleaned = text
    .replace(/\u00a0/g, '')
    .replace(/\s+/g, '')
    .replace(/%/g, '')
    .replace(/,/g, '.');
  const parsed = Number(cleaned);
  return Number.isFinite(parsed) ? parsed : null;
}

export function parseRequiredInt(
  value: unknown,
  label: string,
  logPrefix: string,
  context: string
): number {
  const num = parseNullableNumber(value);
  if (num === null) {
    throw new Error(
      `[${logPrefix}] ${context}: valor entero inválido para ${label}: ${JSON.stringify(
        value
      )}`
    );
  }
  return Math.round(num);
}

export function parseNullableInt(value: unknown): number | null {
  const num = parseNullableNumber(value);
  return num === null ? null : Math.round(num);
}

export function parsePctFromRatio(value: unknown): number | null {
  const num = parseNullableNumber(value);
  if (num === null) return null;
  return Number((num * 100).toFixed(4));
}

export function matchesMonthAndYear(
  textOrSlug: string,
  year: number,
  month: number
): boolean {
  const norm = normalizeKey(textOrSlug);
  const yearStr = String(year);
  if (!norm.includes(yearStr)) return false;
  const candidates = MONTH_SLUGS_PL[month];
  return candidates.some((m) => {
    const re = new RegExp(`(^|[^a-z])${m}([^a-z]|$)`, 'i');
    return re.test(norm);
  });
}
