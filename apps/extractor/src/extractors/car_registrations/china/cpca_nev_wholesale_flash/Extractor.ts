import axios from 'axios';
import * as cheerio from 'cheerio';
import { execFileSync } from 'child_process';
import fs from 'fs';
import path from 'path';
import z from 'zod';
import {
  FileData,
  FileOuput,
  MonthDateId,
  MonthExtractor,
} from '../../../../lib';
import {
  MANUFACTURER_TRANSLATIONS,
  translateManufacturer,
} from '../cpca_monthly_analysis/translations';

const SOURCE = 'cpca_nev_wholesale_flash';
const BASE_URL = 'https://www.cpcaauto.com/';
const CATEGORY_URL =
  'https://www.cpcaauto.com/news.php?types=csjd&anid=129&nid=37';

const HTTP_HEADERS = {
  'User-Agent':
    'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
  Accept:
    'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
  'Accept-Language': 'zh-CN,zh;q=0.9,en;q=0.8',
  Referer: BASE_URL,
};

// CPCA's CDN returns 404 for the 2025-05 chart image (20250608143732057001.png).
// Verified identical chart from CPCA's official WeChat post (mp.weixin.qq.com/s/k5e0vJ0z-Pouvh46AiYhXg).
const FALLBACK_IMAGE_URLS: Record<string, string> = {
  '2025-05':
    'https://mmbiz.qpic.cn/mmbiz_png/sFK73qibibWFUicep6xmjkyFsYqwD2459K5IERRdicFjiaFSm3UoohNtk167JvU6g0n28uTXbIgg3GBjDCxkFS1ucsg/640?wx_fmt=png&from=appmsg',
};

// In 2025-09, CPCA's original PNG overlaps "(预估)" directly on top of the last digit of 91,419
// for 上汽通用五菱. Visual verification confirms 91,419 (estimate).
const HISTORICAL_CELL_OVERRIDES: Record<
  string,
  Record<string, { wholesale_est: number; is_estimate: boolean; reason: string }>
> = {
  '2025-09': {
    上汽通用五菱: {
      wholesale_est: 91419,
      is_estimate: true,
      reason: 'source PNG overlaps "(预估)" over last digit of 91,419',
    },
  },
};

const RawPayloadSchema = z.object({
  articleUrl: z.string().url(),
  imageUrl: z.string().url(),
  html: z.string().min(100),
  imageBase64: z.string().min(100),
});

const OcrRowSchema = z.object({
  manufacturer: z.string(),
  rawManufacturer: z.string(),
  wholesaleEst: z.number().int().nullable(),
  isEstimate: z.boolean(),
  rawValue: z.string(),
  normalizedDistance: z.number().int(),
});

const OcrOutputSchema = z.object({
  rows: z.array(OcrRowSchema),
  warnings: z.array(z.string()),
});

const SummarySchema = z
  .object({
    year: z.number().int(),
    month: z.number().int().min(1).max(12),
    nev_wholesale_est: z.number().int().positive(),
    yoy_pct: z.number().nullable(),
    mom_pct: z.number().nullable(),
    top_manufacturers_wholesale_est: z.number().int().positive().nullable(),
    prior_month_top_share_pct: z.number().nullable(),
  })
  .strict();

const ManufacturerRowSchema = z
  .object({
    year: z.number().int(),
    month: z.number().int().min(1).max(12),
    manufacturer: z.string().min(1),
    manufacturer_en: z.string().nullable(),
    wholesale_est: z.number().int().nonnegative(),
    is_estimate: z.boolean(),
  })
  .strict();

async function fetchWithRetry<T>(
  label: string,
  fn: () => Promise<T>,
  retries = 3
): Promise<T> {
  let lastErr: unknown;
  for (let attempt = 1; attempt <= retries; attempt++) {
    try {
      return await fn();
    } catch (err) {
      lastErr = err;
      if (attempt < retries) {
        console.warn(
          `[${SOURCE}] Retry ${attempt}/${retries - 1} for ${label}: ${
            err instanceof Error ? err.message : String(err)
          }`
        );
        await new Promise((r) => setTimeout(r, attempt * 1000));
      }
    }
  }
  throw lastErr;
}

function resolveOcrScriptPath(): string {
  const candidates = [
    path.resolve(__dirname, '../../../../assets/cpca_flash_ocr.py'),
    path.resolve(process.cwd(), 'apps/extractor/src/assets/cpca_flash_ocr.py'),
    path.resolve(process.cwd(), 'assets/cpca_flash_ocr.py'),
  ];
  for (const p of candidates) {
    if (fs.existsSync(p)) {
      return p;
    }
  }
  throw new Error(
    `[${SOURCE}] OCR helper script cpca_flash_ocr.py not found in: ${candidates.join(', ')}`
  );
}

function normalizeArticleText(html: string, period: string, articleUrl: string): string {
  const $ = cheerio.load(html);
  const textEl = $('.read_content .text');
  if (textEl.length === 0) {
    throw new Error(
      `[${SOURCE}] ${period} (${articleUrl}): Article body (.read_content .text) not found in CPCA HTML`
    );
  }
  textEl.find('script, style').remove();
  textEl.find('p, div, section, br, li, tr, h1, h2, h3, h4').each((_, el) => {
    $(el).append('\n');
  });
  return textEl
    .text()
    .replace(/[\u00a0\u3000\u2002\u2003]/g, ' ')
    .replace(/\r/g, '')
    .split('\n')
    .map((line) => line.replace(/[ \t]+/g, ' ').trim())
    .filter((line) => line.length > 0)
    .join('\n');
}

function parseWanUnits(value: string): number {
  return Math.round(parseFloat(value.replace(/,/g, '')) * 10000);
}

function parseSignedPct(direction: string, value: string): number {
  const num = parseFloat(value);
  return direction.includes('降') ||
    direction.includes('跌') ||
    direction.includes('减') ||
    direction.includes('负')
    ? -num
    : num;
}

function parseSummary(
  text: string,
  year: number,
  month: number,
  period: string,
  articleUrl: string
) {
  const summaryRegex =
    /(?:全国|乘联会|\d{1,2}月)(?:新能源乘用车(?:厂商)?批发(?:销量)?|乘用车厂商新能源批发(?:销量)?)(?:预计|预估|约)?(?:达到?|为)?\s*([\d,.]+)\s*万辆(?:[，,、]\s*同比(?:去年|\d{4}年\d{1,2}月)?(负增长|增长|微增|下降|微降|减少|持平|增|降)\s*([\d.]+)?%?)?(?:[，,、]\s*环比(?:\d{1,2}月)?(负增长|增长|微增|下降|微降|减少|持平|增|降)\s*([\d.]+)?%?)?/g;

  const matches = Array.from(text.matchAll(summaryRegex));
  if (matches.length === 0) {
    throw new Error(
      `[${SOURCE}] ${period} (${articleUrl}): Could not parse nev_wholesale_est from HTML summary text`
    );
  }

  // Prefer the conclusion match (the last match that carries YoY/MoM, or the last match overall)
  const withGrowth = matches.filter((m) => Boolean(m[2] || m[4]));
  const summaryMatch =
    withGrowth.length > 0
      ? withGrowth[withGrowth.length - 1]
      : matches[matches.length - 1];

  const nevWholesaleEst = parseWanUnits(summaryMatch[1]);
  const yoyPct =
    summaryMatch[2] === '持平'
      ? 0
      : summaryMatch[2] && summaryMatch[3]
        ? parseSignedPct(summaryMatch[2], summaryMatch[3])
        : null;
  const momPct =
    summaryMatch[4] === '持平'
      ? 0
      : summaryMatch[4] && summaryMatch[5]
        ? parseSignedPct(summaryMatch[4], summaryMatch[5])
        : null;

  const shareMatch = text.match(
    /占(?:\d{1,2}月)?总体新能源乘用车(?:当月|全月|\d{1,2}月全月)?(?:批发)?销量的\s*([\d.]+)%/
  );
  const topMfrMatch = text.match(
    /(?:(?:这些企业(?:的)?|万辆以上厂商(?:企业)?的)\s*\d{1,2}月(?:预估|预计)?销量(?:预计|预估)?(?:达到?|为)|万辆以上的乘用车车企[，,]\s*\d{1,2}月新能源销量合计达)\s*([\d,.]+)\s*万辆/
  );

  const priorMonthTopSharePct = shareMatch ? parseFloat(shareMatch[1]) : null;
  const topManufacturersWholesaleEst = topMfrMatch
    ? parseWanUnits(topMfrMatch[1])
    : null;

  if (yoyPct === null) {
    console.warn(
      `[${SOURCE}] ${period} (${articleUrl}): Optional field yoy_pct not found in summary text`
    );
  }
  if (momPct === null) {
    console.warn(
      `[${SOURCE}] ${period} (${articleUrl}): Optional field mom_pct not found in summary text`
    );
  }
  if (topManufacturersWholesaleEst === null) {
    console.warn(
      `[${SOURCE}] ${period} (${articleUrl}): Optional field top_manufacturers_wholesale_est not found in summary text`
    );
  }
  if (priorMonthTopSharePct === null) {
    console.warn(
      `[${SOURCE}] ${period} (${articleUrl}): Optional field prior_month_top_share_pct not found in summary text`
    );
  }

  return SummarySchema.parse({
    year,
    month,
    nev_wholesale_est: nevWholesaleEst,
    yoy_pct: yoyPct,
    mom_pct: momPct,
    top_manufacturers_wholesale_est: topManufacturersWholesaleEst,
    prior_month_top_share_pct: priorMonthTopSharePct,
  });
}

function isValidImageBuffer(buf: Buffer): boolean {
  if (buf.length < 1024) return false;
  // PNG signature
  if (
    buf[0] === 0x89 &&
    buf[1] === 0x50 &&
    buf[2] === 0x4e &&
    buf[3] === 0x47
  ) {
    return true;
  }
  // JPEG signature
  if (buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) {
    return true;
  }
  // WebP signature (RIFF....WEBP)
  if (
    buf.subarray(0, 4).toString('ascii') === 'RIFF' &&
    buf.subarray(8, 12).toString('ascii') === 'WEBP'
  ) {
    return true;
  }
  return false;
}

/**
 * Extractor para el comunicado previo mensual de CPCA (乘联分会):
 * 【新能源】YYYY年M月新能源乘用车厂商批发销量快讯
 * Publicado alrededor de los días 2–3 de cada mes (HTML resumen + gráfico PNG procesado con RapidOCR local).
 */
class Extractor extends MonthExtractor {
  private catalogCache: Map<string, string> | null = null;

  constructor() {
    super({
      scope: 'china',
      topic: 'car_registrations',
      folders: ['car_registrations', 'countries', 'china'],
      source: SOURCE,
      fileext: 'json',
    });
  }

  private async getCatalog(): Promise<Map<string, string>> {
    if (this.catalogCache) {
      return this.catalogCache;
    }

    const catalog = new Map<string, string>();
    const maxPages = 10;

    for (let page = 1; page <= maxPages; page++) {
      const pageUrl = `${CATEGORY_URL}&page=${page}`;
      const html = await fetchWithRetry(`catalog page ${page} (${pageUrl})`, async () => {
        const res = await axios.get<string>(pageUrl, {
          headers: HTTP_HEADERS,
          timeout: 25000,
          responseType: 'text',
        });
        return res.data;
      });

      const $ = cheerio.load(html);
      let foundOnPage = 0;

      $('a[href*="newslist"]').each((_, el) => {
        const title = $(el)
          .text()
          .replace(/[\u00a0\s]+/g, ' ')
          .trim();
        const match = title.match(
          /(202\d)年0?(\d{1,2})月新能源乘用车厂商批发销量快讯/
        );
        if (match) {
          const href = $(el).attr('href');
          if (href) {
            const key = `${match[1]}-${match[2].padStart(2, '0')}`;
            if (!catalog.has(key)) {
              catalog.set(key, new URL(href, BASE_URL).toString());
              foundOnPage++;
            }
          }
        }
      });

      if (foundOnPage === 0) {
        break;
      }
    }

    if (catalog.size === 0) {
      throw new Error(
        `[${SOURCE}] Empty article catalog from ${CATEGORY_URL} — CPCA page structure may have changed`
      );
    }

    this.catalogCache = catalog;
    return catalog;
  }

  async download(dateId: MonthDateId): Promise<Buffer | null> {
    const { year, month } = dateId;
    const period = `${year}-${String(month).padStart(2, '0')}`;
    const catalog = await this.getCatalog();
    const articleUrl = catalog.get(period);

    if (!articleUrl) {
      // Period has not been published by CPCA (e.g. 2026-02 or future months)
      return null;
    }

    const articleHtml = await fetchWithRetry(
      `${period} article (${articleUrl})`,
      async () => {
        const res = await axios.get<string>(articleUrl, {
          headers: HTTP_HEADERS,
          timeout: 25000,
          responseType: 'text',
        });
        return res.data;
      }
    );

    const $ = cheerio.load(articleHtml);
    const bodyEl = $('.read_content .text');
    if (bodyEl.length === 0) {
      throw new Error(
        `[${SOURCE}] ${period} (${articleUrl}): Missing .read_content .text in article HTML`
      );
    }

    const imgCandidates: string[] = [];
    bodyEl.find('img').each((_, el) => {
      const src = $(el).attr('src');
      if (src && src.includes('uploadfile')) {
        imgCandidates.push(new URL(src, BASE_URL).toString());
      }
    });

    if (imgCandidates.length === 0) {
      throw new Error(
        `[${SOURCE}] ${period} (${articleUrl}): Published flash article has no chart image (uploadfile)`
      );
    }

    let selectedImageUrl = imgCandidates[0];
    let imageBuffer: Buffer | null = null;

    // If multiple uploadfile images exist, pick the largest valid image (the manufacturer bar chart)
    let bestSize = -1;
    const downloadErrors: string[] = [];

    for (const candidateUrl of imgCandidates) {
      try {
        const buf = await fetchWithRetry(
          `${period} image (${candidateUrl})`,
          async () => {
            const res = await axios.get<ArrayBuffer>(candidateUrl, {
              headers: HTTP_HEADERS,
              timeout: 45000,
              responseType: 'arraybuffer',
            });
            return Buffer.from(res.data);
          }
        );
        if (!isValidImageBuffer(buf)) {
          downloadErrors.push(`${candidateUrl} (invalid image header, ${buf.length}B)`);
          continue;
        }
        if (buf.length > bestSize) {
          bestSize = buf.length;
          selectedImageUrl = candidateUrl;
          imageBuffer = buf;
        }
      } catch (err) {
        downloadErrors.push(
          `${candidateUrl} (${err instanceof Error ? err.message : String(err)})`
        );
      }
    }

    if (!imageBuffer && FALLBACK_IMAGE_URLS[period]) {
      const fallbackUrl = FALLBACK_IMAGE_URLS[period];
      console.warn(
        `[${SOURCE}] ${period} (${articleUrl}): Primary CPCA image failed (${downloadErrors.join('; ')}); using official CPCA WeChat fallback (${fallbackUrl})`
      );
      const buf = await fetchWithRetry(
        `${period} fallback image (${fallbackUrl})`,
        async () => {
          const res = await axios.get<ArrayBuffer>(fallbackUrl, {
            headers: {
              'User-Agent': HTTP_HEADERS['User-Agent'],
            },
            timeout: 25000,
            responseType: 'arraybuffer',
          });
          return Buffer.from(res.data);
        }
      );
      if (!isValidImageBuffer(buf)) {
        throw new Error(
          `[${SOURCE}] ${period} (${fallbackUrl}): Fallback image is not a valid PNG/JPEG (${buf.length}B)`
        );
      }
      selectedImageUrl = fallbackUrl;
      imageBuffer = buf;
    }

    if (!imageBuffer) {
      throw new Error(
        `[${SOURCE}] ${period} (${articleUrl}): Failed to download valid chart image: ${downloadErrors.join('; ')}`
      );
    }

    const payload = {
      articleUrl,
      imageUrl: selectedImageUrl,
      html: articleHtml,
      imageBase64: imageBuffer.toString('base64'),
    };

    return Buffer.from(JSON.stringify(payload), 'utf-8');
  }

  async transform(
    dateId: MonthDateId,
    fileData: FileData
  ): Promise<FileOuput[]> {
    const { year, month } = dateId;
    const period = `${year}-${String(month).padStart(2, '0')}`;

    const payload = RawPayloadSchema.parse(
      JSON.parse(fileData.data.toString('utf-8'))
    );

    const text = normalizeArticleText(payload.html, period, payload.articleUrl);
    const summary = parseSummary(text, year, month, period, payload.articleUrl);

    const pythonBin = process.env.OCR_PYTHON_PATH || 'python3';
    const scriptPath = resolveOcrScriptPath();

    let rawStdout: string;
    try {
      rawStdout = execFileSync(pythonBin, [scriptPath], {
        input: JSON.stringify({
          imageBase64: payload.imageBase64,
          knownManufacturers: Object.keys(MANUFACTURER_TRANSLATIONS),
        }),
        encoding: 'utf-8',
        maxBuffer: 20 * 1024 * 1024,
        timeout: 120000,
      });
    } catch (err) {
      throw new Error(
        `[${SOURCE}] ${period} (${payload.imageUrl}): Local OCR process failed: ${
          err instanceof Error ? err.message : String(err)
        }`
      );
    }

    const ocrResult = OcrOutputSchema.parse(JSON.parse(rawStdout));

    for (const w of ocrResult.warnings) {
      console.warn(`[${SOURCE}] ${period} (${payload.imageUrl}): ${w}`);
    }

    if (ocrResult.rows.length < 5) {
      throw new Error(
        `[${SOURCE}] ${period} (${payload.imageUrl}): OCR returned too few manufacturer rows (${ocrResult.rows.length})`
      );
    }

    const overrides = HISTORICAL_CELL_OVERRIDES[period] ?? {};
    const rows: Array<z.infer<typeof ManufacturerRowSchema>> = [];

    for (let idx = 0; idx < ocrResult.rows.length; idx++) {
      const r = ocrResult.rows[idx];
      let wholesaleEst = r.wholesaleEst;
      let isEstimate = r.isEstimate;

      if (!r.manufacturer) {
        throw new Error(
          `[${SOURCE}] ${period} (${payload.imageUrl}): Row ${idx} has empty manufacturer (rawManufacturer="${r.rawManufacturer}", rawValue="${r.rawValue}")`
        );
      }

      if (wholesaleEst === null) {
        const override = overrides[r.manufacturer];
        if (override) {
          console.warn(
            `[${SOURCE}] ${period} (${payload.imageUrl}): Applying historical override for "${r.manufacturer}" = ${override.wholesale_est} (is_estimate=${override.is_estimate}, rawValue="${r.rawValue}", reason: ${override.reason})`
          );
          wholesaleEst = override.wholesale_est;
          isEstimate = override.is_estimate;
        } else {
          throw new Error(
            `[${SOURCE}] ${period} (${payload.imageUrl}): Row ${idx} ("${r.manufacturer}") has unparsed/malformed wholesale value "${r.rawValue}"`
          );
        }
      }

      const manufacturerEn = translateManufacturer(
        r.manufacturer,
        period,
        SOURCE
      );

      rows.push(
        ManufacturerRowSchema.parse({
          year,
          month,
          manufacturer: r.manufacturer,
          manufacturer_en: manufacturerEn,
          wholesale_est: wholesaleEst,
          is_estimate: isEstimate,
        })
      );
    }

    // Validate strict descending order for non-"其他厂商" rows
    const rankedRows = rows.filter((r) => !r.manufacturer.includes('其他'));
    for (let i = 0; i < rankedRows.length - 1; i++) {
      if (rankedRows[i].wholesale_est < rankedRows[i + 1].wholesale_est) {
        throw new Error(
          `[${SOURCE}] ${period} (${payload.imageUrl}): Descending order violation at row ${i}: "${rankedRows[i].manufacturer}" (${rankedRows[i].wholesale_est}) < "${rankedRows[i + 1].manufacturer}" (${rankedRows[i + 1].wholesale_est})`
        );
      }
    }

    // Cross-check sum of chart rows against HTML summary estimate
    const chartSum = rows.reduce((acc, r) => acc + r.wholesale_est, 0);
    const ratio = chartSum / summary.nev_wholesale_est;
    if (ratio < 0.7 || ratio > 1.15) {
      throw new Error(
        `[${SOURCE}] ${period} (${payload.imageUrl}): Chart sum (${chartSum}) is out of expected range vs HTML nev_wholesale_est (${summary.nev_wholesale_est}, ratio=${ratio.toFixed(3)})`
      );
    }
    if (ratio < 0.9 || ratio > 1.05) {
      console.warn(
        `[${SOURCE}] ${period} (${payload.imageUrl}): Chart sum (${chartSum}) differs from HTML nev_wholesale_est (${summary.nev_wholesale_est}, ratio=${ratio.toFixed(3)})`
      );
    }

    return [
      {
        name: 'summary',
        data: [summary],
      },
      {
        name: 'by_manufacturer',
        data: rows,
      },
    ];
  }
}

export default new Extractor();
