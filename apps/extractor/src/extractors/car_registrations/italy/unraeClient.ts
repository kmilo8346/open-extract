import axios, { AxiosRequestConfig } from 'axios';
import * as cheerio from 'cheerio';

export const ITALIAN_MONTHS = [
  'GENNAIO',
  'FEBBRAIO',
  'MARZO',
  'APRILE',
  'MAGGIO',
  'GIUGNO',
  'LUGLIO',
  'AGOSTO',
  'SETTEMBRE',
  'OTTOBRE',
  'NOVEMBRE',
  'DICEMBRE',
] as const;

const USER_AGENT =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';

const MAX_RETRIES = 3;
const RETRY_DELAY_MS = 1000;

export function normalizeUnraeTitle(text: string): string {
  return text
    .replace(/[\u2010-\u2015\u2212]/g, '-')
    .replace(/\s+/g, ' ')
    .trim()
    .toUpperCase();
}

async function fetchWithRetry<T>(
  url: string,
  config: AxiosRequestConfig = {}
): Promise<T> {
  let lastError: unknown;
  for (let attempt = 1; attempt <= MAX_RETRIES; attempt++) {
    try {
      const response = await axios.get<T>(url, {
        timeout: 30000,
        ...config,
        headers: {
          'User-Agent': USER_AGENT,
          ...config.headers,
        },
      });
      return response.data;
    } catch (error) {
      lastError = error;
      if (attempt < MAX_RETRIES) {
        await new Promise((resolve) =>
          setTimeout(resolve, RETRY_DELAY_MS * attempt)
        );
      }
    }
  }
  throw lastError;
}

function extractYearMonth(title: string): { year: number; month: number } | null {
  const regex = new RegExp(
    `\\b(${ITALIAN_MONTHS.join('|')})\\s+(20\\d{2})\\b`
  );
  const match = title.match(regex);
  if (!match) {
    return null;
  }
  return {
    month:
      ITALIAN_MONTHS.indexOf(match[1] as (typeof ITALIAN_MONTHS)[number]) + 1,
    year: parseInt(match[2], 10),
  };
}

async function searchListing(params: {
  baseUrl: string;
  year: number;
  month: number;
  monthName: string;
  allowEmptyFirstPage?: boolean;
  matchTitle: (
    normalizedTitle: string,
    monthName: string,
    year: number
  ) => boolean;
}): Promise<string | null> {
  const {
    baseUrl,
    year,
    month,
    monthName,
    allowEmptyFirstPage = false,
    matchTitle,
  } = params;
  const targetYm = year * 12 + month;
  let lastPage = 1;

  for (let page = 1; page <= lastPage; page++) {
    const html = await fetchWithRetry<string>(`${baseUrl}?page=${page}`);
    const $ = cheerio.load(html);

    if (page === 1) {
      const pageNums = $('.pagination a')
        .map((_, el) => parseInt($(el).text().trim(), 10))
        .get()
        .filter((n) => !isNaN(n));
      if (pageNums.length > 0) {
        lastPage = Math.max(...pageNums);
      }
    }

    const articles: { title: string; href: string }[] = [];
    $('.cat_art_container a').each((_, element) => {
      const href = $(element).attr('href') || '';
      if (!/\/dati-statistici\/immatricolazioni\/\d+\//.test(href)) {
        return;
      }
      const title = normalizeUnraeTitle($(element).text());
      if (title) {
        articles.push({ title, href });
      }
    });

    if (articles.length === 0) {
      if (allowEmptyFirstPage && page === 1) {
        return null;
      }
      // Una página del listado sin artículos indica un cambio de estructura
      // del HTML o una respuesta inesperada, no "mes sin publicar".
      throw new Error(
        `UNRAE listing without articles (possible HTML change): ${baseUrl}?page=${page}`
      );
    }

    let maxYmOnPage: number | null = null;
    for (const article of articles) {
      if (matchTitle(article.title, monthName, year)) {
        return article.href;
      }
      const ym = extractYearMonth(article.title);
      if (ym !== null) {
        const val = ym.year * 12 + ym.month;
        if (maxYmOnPage === null || val > maxYmOnPage) {
          maxYmOnPage = val;
        }
      }
    }

    if (page >= 2 && maxYmOnPage !== null && maxYmOnPage < targetYm) {
      break;
    }
  }

  return null;
}

export async function downloadUnraePdf(params: {
  year: number;
  month: number;
  matchTitle: (
    normalizedTitle: string,
    monthName: string,
    year: number
  ) => boolean;
}): Promise<Buffer | null> {
  const { year, month, matchTitle } = params;
  const monthName = ITALIAN_MONTHS[month - 1];
  if (!monthName) {
    return null;
  }

  // First try the year-scoped tag listing (fast); fall back to the main listing
  // because UNRAE's tag index occasionally omits an article (e.g. BEV Luglio 2025)
  // and returns an empty first page for years without publications yet.
  let articleUrl = await searchListing({
    baseUrl: `https://unrae.it/dati-statistici/immatricolazioni/tag/${year}`,
    year,
    month,
    monthName,
    allowEmptyFirstPage: true,
    matchTitle,
  });

  if (!articleUrl) {
    articleUrl = await searchListing({
      baseUrl: 'https://unrae.it/dati-statistici/immatricolazioni',
      year,
      month,
      monthName,
      matchTitle,
    });
  }

  if (!articleUrl) {
    return null;
  }

  const articleHtml = await fetchWithRetry<string>(articleUrl);
  const $article = cheerio.load(articleHtml);
  const pdfHref = $article('.unrae_art_box a')
    .map((_, element) => $article(element).attr('href') || '')
    .get()
    .find((href) => /\.pdf(?:\?|$)/i.test(href));

  if (!pdfHref) {
    throw new Error(`No PDF link found on UNRAE article: ${articleUrl}`);
  }

  const pdfUrl = new URL(encodeURI(pdfHref), articleUrl).toString();
  const fileContent = await fetchWithRetry<ArrayBuffer>(pdfUrl, {
    responseType: 'arraybuffer',
  });
  const buffer = Buffer.from(fileContent);

  if (buffer.subarray(0, 5).toString('ascii') !== '%PDF-') {
    throw new Error(
      `Invalid PDF downloaded from ${pdfUrl} (${buffer.length} bytes)`
    );
  }

  return buffer;
}
