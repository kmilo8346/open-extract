import axios from 'axios';
import * as cheerio from 'cheerio';
import z from 'zod';
import {
  FileData,
  FileOuput,
  MonthDateId,
  MonthExtractor,
} from '../../../../lib';
import { translateManufacturer, translateModel } from './translations';

const BASE_URL = 'https://www.cpcaauto.com/';
const SEARCH_URL = 'https://www.cpcaauto.com/search.php';

const HTTP_HEADERS = {
  'User-Agent':
    'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
  Accept:
    'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
  'Accept-Language': 'zh-CN,zh;q=0.9,en;q=0.8',
  Referer: BASE_URL,
};

async function fetchWithRetry<T>(fn: () => Promise<T>, retries = 3): Promise<T> {
  let lastErr: unknown;
  for (let attempt = 1; attempt <= retries; attempt++) {
    try {
      return await fn();
    } catch (err) {
      lastErr = err;
      if (attempt < retries) {
        await new Promise((r) => setTimeout(r, attempt * 1000));
      }
    }
  }
  throw lastErr;
}

function normalizeArticleText(html: string): string {
  const $ = cheerio.load(html);
  const textEl = $('.read_content .text');
  if (textEl.length === 0) {
    throw new Error('Article body (.read_content .text) not found in CPCA HTML');
  }
  textEl.find('script, style').remove();
  // Preserve block boundaries as newlines before extracting text
  textEl.find('p, div, section, br, li, tr, h1, h2, h3, h4').each((_, el) => {
    $(el).append('\n');
  });
  const raw = textEl
    .text()
    .replace(/[\u00a0\u3000\u2002\u2003]/g, ' ')
    .replace(/\r/g, '');
  return raw
    .split('\n')
    .map((line) => line.replace(/[ \t]+/g, ' ').trim())
    .filter((line) => line.length > 0)
    .join('\n');
}

function extractNameUnitPairs(text: string): Array<{ name: string; units: number }> {
  const pairs: Array<{ name: string; units: number }> = [];
  const regex =
    /([A-Za-z0-9\u4e00-\u9fa5](?:[A-Za-z0-9\u4e00-\u9fa5 \-.+]|[（(][\u4e00-\u9fa5]+[）)])*?)\s*(?:销量|达到|为)?\s*[（(:：]?\s*(\d+(?:\s*,\s*\d+)*)\s*[辆台][）)]?/g;

  let match: RegExpExecArray | null;
  while ((match = regex.exec(text)) !== null) {
    let name = match[1].trim();
    name = name.replace(/^.*?[：:，,。；;、]\s*/, '');
    name = name.replace(
      /^(?:其中|包括|以及|和|与|及|还有|分别是|企业是|品牌是|的是|厂商是|优秀的企业是|有\d+个)[：:，,、\s]*/,
      ''
    );
    name = name
      .replace(/([\u4e00-\u9fa5])\s+([\u4e00-\u9fa5（(])/g, '$1$2')
      .replace(/\s+/g, ' ')
      .trim();
    let numStr = match[2].replace(/\s+/g, '');
    // Handle CPCA typos where a model's trailing digits are glued to a comma-formatted count
    // (e.g. "长安CS7524,356辆" -> name="长安CS75", units=24356).
    const commaIdx = numStr.indexOf(',');
    if (commaIdx > 3) {
      const prevUnits = pairs.length > 0 ? pairs[pairs.length - 1].units : null;
      while (numStr.indexOf(',') > 3) {
        name += numStr[0];
        numStr = numStr.slice(1);
      }
      if (prevUnits !== null) {
        while (
          numStr.indexOf(',') > 1 &&
          parseInt(numStr.replace(/,/g, ''), 10) > prevUnits
        ) {
          name += numStr[0];
          numStr = numStr.slice(1);
        }
      }
    }
    const units = parseInt(numStr.replace(/,/g, ''), 10);
    if (name && !/^\d+$/.test(name) && Number.isFinite(units)) {
      pairs.push({ name, units });
    }
  }
  return pairs;
}

function parseWanUnits(value: string): number {
  return Math.round(parseFloat(value.replace(/[,\s]/g, '')) * 10000);
}

function findFirstWan(text: string, patterns: RegExp[]): number | null {
  for (const pattern of patterns) {
    const match = text.match(pattern);
    if (match?.[1]) {
      const val = parseWanUnits(match[1]);
      if (Number.isFinite(val)) {
        return val;
      }
    }
  }
  return null;
}

function findFirstPct(text: string, patterns: RegExp[]): number | null {
  for (const pattern of patterns) {
    const match = text.match(pattern);
    if (match?.[1]) {
      const val = parseFloat(match[1]);
      if (Number.isFinite(val)) {
        return val;
      }
    }
  }
  return null;
}

function getSubsection(
  text: string,
  startPattern: RegExp,
  endPattern?: RegExp
): string {
  const startMatch = text.match(startPattern);
  if (!startMatch || startMatch.index === undefined) {
    return '';
  }
  const sub = text.slice(startMatch.index + startMatch[0].length);
  if (!endPattern) {
    return sub;
  }
  const endMatch = sub.match(endPattern);
  return endMatch && endMatch.index !== undefined
    ? sub.slice(0, endMatch.index)
    : sub;
}

/**
 * Extractor para el informe mensual oficial de CPCA (乘联分会):
 * 【月度分析】YYYY年M月份全国乘用车市场分析
 */
class Extractor extends MonthExtractor {
  constructor() {
    super({
      scope: 'china',
      topic: 'car_registrations',
      folders: ['car_registrations', 'countries', 'china'],
      source: 'cpca_monthly_analysis',
      fileext: 'html',
    });
  }

  async download(dateId: MonthDateId): Promise<Buffer | null> {
    const { year, month } = dateId;
    const keywords = `【月度分析】${year}年`;

    const searchHtml = await fetchWithRetry(async () => {
      const params = new URLSearchParams({ keywords });
      const res = await axios.post<string>(SEARCH_URL, params.toString(), {
        headers: {
          ...HTTP_HEADERS,
          'Content-Type': 'application/x-www-form-urlencoded',
        },
        timeout: 25000,
        responseType: 'text',
      });
      return res.data;
    });

    const $ = cheerio.load(searchHtml);
    const targetPattern = new RegExp(
      `【月度分析】\\s*${year}年${month}月份全国乘用车市场分析\\s*$`
    );

    let articleHref: string | null = null;
    $('a[href*="newslist"]').each((_, el) => {
      const title = $(el)
        .text()
        .replace(/[\u00a0\s]+/g, ' ')
        .trim();
      if (targetPattern.test(title)) {
        articleHref = $(el).attr('href') || null;
        return false;
      }
      return undefined;
    });

    if (!articleHref) {
      return null;
    }

    const articleUrl = new URL(articleHref, BASE_URL).toString();
    const articleHtml = await fetchWithRetry(async () => {
      const res = await axios.get<string>(articleUrl, {
        headers: HTTP_HEADERS,
        timeout: 25000,
        responseType: 'text',
      });
      return res.data;
    });

    const $article = cheerio.load(articleHtml);
    const pageTitle = $article('.read_content .tit').text().trim();
    const bodyText = $article('.read_content .text').text().trim();

    if (!pageTitle.includes(`${year}年${month}月份`) || bodyText.length < 500) {
      throw new Error(
        `Unexpected CPCA article content for ${year}-${month} at ${articleUrl} (title="${pageTitle}", len=${bodyText.length})`
      );
    }

    return Buffer.from(articleHtml, 'utf-8');
  }

  async transform(
    dateId: MonthDateId,
    fileData: FileData
  ): Promise<FileOuput[]> {
    const { year, month } = dateId;
    const period = `${year}-${String(month).padStart(2, '0')}`;
    const html = fileData.data.toString('utf-8');
    const fullText = normalizeArticleText(html);

    // Restrict to section 1 (Market Review) before section 2 (Outlook)
    const outlookMatch = fullText.match(/\n2[.、]\s*202\d年/);
    const reviewText =
      outlookMatch && outlookMatch.index !== undefined
        ? fullText.slice(0, outlookMatch.index)
        : fullText;

    const nevStartMatch = reviewText.match(
      /(?:^|\n)(?:新能源\s*(?:[：:]|\n)|\d{1,2}月新能源乘用车(?:生产|批发))/
    );
    if (!nevStartMatch || nevStartMatch.index === undefined) {
      throw new Error(`Missing 新能源 section in CPCA report for ${period}`);
    }

    const preNevText = reviewText.slice(0, nevStartMatch.index);
    const nevText = reviewText.slice(nevStartMatch.index);

    const wholesaleSec = getSubsection(
      nevText,
      /1[)）]\s*批发\s*[：:]?/,
      /2[)）]\s*零售/
    );
    const exportSec = getSubsection(
      nevText,
      /3[)）]\s*出口\s*[：:]?/,
      /4[)）]\s*车企/
    );
    const manufacturerSec = getSubsection(
      nevText,
      /4[)）]\s*车企\s*[：:]?/,
      /5[)）]\s*新势力/
    );
    const hevSec = getSubsection(nevText, /6[)）]\s*普混\s*[：:]?/);

    // 1. NEV sales by manufacturer (wholesale, export, retail)
    const exportSent = exportSec
      .split(/[。\n]/)
      .find((s) => (s.match(/[辆台]/g) || []).length >= 3);
    const exportPairs = exportSent ? extractNameUnitPairs(exportSent) : [];

    const mfrSents = manufacturerSec
      .split(/[。\n]/)
      .filter((s) => (s.match(/[辆台]/g) || []).length >= 3);
    let wholesalePairs: Array<{ name: string; units: number }> = [];
    let retailPairs: Array<{ name: string; units: number }> = [];
    for (const sent of mfrSents) {
      if (sent.includes('零售') && retailPairs.length === 0) {
        retailPairs = extractNameUnitPairs(sent);
      } else if (wholesalePairs.length === 0) {
        wholesalePairs = extractNameUnitPairs(sent);
      }
    }

    const mfrMap = new Map<
      string,
      {
        manufacturer: string;
        manufacturer_en: string | null;
        wholesale: number | null;
        export: number | null;
        retail: number | null;
      }
    >();
    const ensureMfr = (name: string) => {
      const en = translateManufacturer(name, period);
      const key = en ?? name;
      const existing = mfrMap.get(key);
      if (existing) {
        // Prefer the fuller Chinese name when both short and full forms appear (e.g. 特斯拉中国 over 特斯拉)
        if (name.length > existing.manufacturer.length) {
          existing.manufacturer = name;
        }
        return existing;
      }
      const entry = {
        manufacturer: name,
        manufacturer_en: en,
        wholesale: null,
        export: null,
        retail: null,
      };
      mfrMap.set(key, entry);
      return entry;
    };
    for (const { name, units } of wholesalePairs) {
      ensureMfr(name).wholesale = units;
    }
    for (const { name, units } of exportPairs) {
      ensureMfr(name).export = units;
    }
    for (const { name, units } of retailPairs) {
      ensureMfr(name).retail = units;
    }

    const NevMfrSchema = z
      .object({
        year: z.number().int(),
        month: z.number().int(),
        manufacturer: z.string().min(1),
        manufacturer_en: z.string().nullable(),
        wholesale: z.number().int().nullable(),
        export: z.number().int().nullable(),
        retail: z.number().int().nullable(),
      })
      .strict();

    const nevManufacturers = Array.from(mfrMap.values()).map((entry) =>
      NevMfrSchema.parse({
        year,
        month,
        manufacturer: entry.manufacturer,
        manufacturer_en: entry.manufacturer_en,
        wholesale: entry.wholesale,
        export: entry.export,
        retail: entry.retail,
      })
    );

    if (nevManufacturers.length === 0) {
      throw new Error(`No NEV manufacturers extracted for ${period}`);
    }

    // 2. Top models wholesale (>20k or top-N in early 2023)
    const modelListMatch = wholesaleSec.match(
      /(?:批发销量超[两2]万辆的车型|乘用车批发前[一二三四五六七八九十\d]+名)[^。]*/
    );
    const modelPairs = modelListMatch
      ? extractNameUnitPairs(modelListMatch[0])
      : [];

    const TopModelSchema = z
      .object({
        year: z.number().int(),
        month: z.number().int(),
        model: z.string().min(1),
        model_en: z.string().nullable(),
        wholesale: z.number().int(),
      })
      .strict();

    const topModels = modelPairs.map(({ name, units }) =>
      TopModelSchema.parse({
        year,
        month,
        model: name,
        model_en: translateModel(name, period),
        wholesale: units,
      })
    );

    // 3. HEV wholesale by manufacturer
    const hevSent = hevSec
      .split(/[。\n]/)
      .find((s) => (s.match(/[辆台]/g) || []).length >= 3);
    const hevPairs = hevSent ? extractNameUnitPairs(hevSent) : [];

    const HevMfrSchema = z
      .object({
        year: z.number().int(),
        month: z.number().int(),
        manufacturer: z.string().min(1),
        manufacturer_en: z.string().nullable(),
        wholesale: z.number().int(),
      })
      .strict();

    const hevManufacturers = hevPairs.map(({ name, units }) =>
      HevMfrSchema.parse({
        year,
        month,
        manufacturer: name,
        manufacturer_en: translateManufacturer(name, period),
        wholesale: units,
      })
    );

    // 4. Market summary (1 row per month)
    const SummarySchema = z
      .object({
        year: z.number().int(),
        month: z.number().int(),
        total_retail: z.number().int().nullable(),
        total_wholesale: z.number().int().nullable(),
        total_production: z.number().int().nullable(),
        total_export: z.number().int().nullable(),
        nev_retail: z.number().int().nullable(),
        nev_wholesale: z.number().int().nullable(),
        nev_production: z.number().int().nullable(),
        nev_export: z.number().int().nullable(),
        nev_retail_penetration_pct: z.number().nullable(),
        nev_wholesale_penetration_pct: z.number().nullable(),
      })
      .strict();

    const retailBlock = getSubsection(
      preNevText,
      /(?:^|\n)零售\s*[：:]/,
      /(?:^|\n)(?:出口|生产|批发)\s*[：:]/
    );
    const exportBlock = getSubsection(
      preNevText,
      /(?:^|\n)出口\s*[：:]/,
      /(?:^|\n)(?:生产|批发|库存)\s*[：:]/
    );
    const prodBlock = getSubsection(
      preNevText,
      /(?:^|\n)生产\s*[：:]/,
      /(?:^|\n)(?:批发|库存)\s*[：:]/
    );
    const whoBlock = getSubsection(
      preNevText,
      /(?:^|\n)批发\s*[：:]/,
      /(?:^|\n)库存\s*[：:]/
    );
    const nevHeaderBlock = nevText.slice(
      0,
      nevText.search(/1[)）]\s*批发/) !== -1
        ? nevText.search(/1[)）]\s*批发/)
        : 1000
    );

    const summary = SummarySchema.parse({
      year,
      month,
      total_retail: findFirstWan(retailBlock, [
        /乘用车(?:市场)?零售(?:销量)?(?:达到?|为)?\s*([\d,.]+)\s*万辆/,
      ]),
      total_wholesale: findFirstWan(whoBlock, [
        /(?:乘用车)?(?:厂商)?批发(?:销量)?(?:达到?|为)?\s*([\d,.]+)\s*万辆/,
      ]),
      total_production: findFirstWan(prodBlock, [
        /乘用车生产(?:达到?|为)?\s*([\d,.]+)\s*万辆/,
      ]),
      total_export: findFirstWan(exportBlock, [
        /乘用车出口[（(][^）)]*[）)]\s*(?:达到?|为)?\s*([\d,.]+)\s*万辆/,
        /乘用车出口(?:销量)?(?:达到?|为)?\s*([\d,.]+)\s*万辆/,
      ]),
      nev_retail: findFirstWan(nevHeaderBlock, [
        /新能源乘用车(?:市场)?零售(?:销量)?(?:达到?|为)?\s*([\d,.]+)\s*万辆/,
        /新能源(?:车)?(?:市场)?零售(?:销量)?(?:达到?|为)?\s*([\d,.]+)\s*万辆/,
        /(?:市场)?零售(?:销量)?(?:达到?|为)?\s*([\d,.]+)\s*万辆/,
      ]),
      nev_wholesale: findFirstWan(nevHeaderBlock, [
        /新能源乘用车(?:厂商)?批发(?:销量)?(?:达到?|为)?\s*([\d,.]+)\s*万辆/,
        /新能源(?:车)?(?:厂商)?批发(?:销量)?(?:达到?|为)?\s*([\d,.]+)\s*万辆/,
      ]),
      nev_production: findFirstWan(nevHeaderBlock, [
        /新能源乘用车生产(?:达到?|为)?\s*([\d,.]+)\s*万辆/,
        /新能源(?:车)?生产(?:达到?|为)?\s*([\d,.]+)\s*万辆/,
      ]),
      nev_export: findFirstWan(nevHeaderBlock + '\n' + exportSec, [
        /新能源乘用车(?:厂商)?出口(?:销量)?(?:达到?|为)?\s*([\d,.]+)\s*万辆/,
        /新能源车(?:厂商)?出口(?:销量)?(?:达到?|为)?\s*([\d,.]+)\s*万辆/,
      ]),
      nev_retail_penetration_pct: findFirstPct(nevText, [
        /新能源车(?:在国内总体乘用车(?:市场)?的|国内)?零售渗透率(?:达到?|为)?\s*([\d.]+)%/,
      ]),
      nev_wholesale_penetration_pct: findFirstPct(nevText, [
        /新能源车厂商批发渗透率(?:达到?|为)?\s*([\d.]+)%/,
        /厂商批发渗透率(?:达到?|为)?\s*([\d.]+)%/,
      ]),
    });

    return [
      {
        name: 'nev_sales_by_manufacturer',
        data: nevManufacturers,
      },
      {
        name: 'top_models_wholesale',
        data: topModels,
      },
      {
        name: 'hev_wholesale_by_manufacturer',
        data: hevManufacturers,
      },
      {
        name: 'market_summary',
        data: [summary],
      },
    ];
  }
}

export default new Extractor();
