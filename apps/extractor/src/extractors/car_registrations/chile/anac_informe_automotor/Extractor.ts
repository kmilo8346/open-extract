import axios from 'axios';
import * as cheerio from 'cheerio';
import PDFParser, { Output, Page } from 'pdf2json';
import z from 'zod';
import {
  FileData,
  FileOuput,
  MonthDateId,
  MonthExtractor,
} from '../../../../lib';

const SOURCE_URL = 'https://www.anac.cl/category/estudio-de-mercado/';

const USER_AGENT =
  'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0 Safari/537.36';

const MONTH_NAMES: Record<number, string> = {
  1: 'ENERO',
  2: 'FEBRERO',
  3: 'MARZO',
  4: 'ABRIL',
  5: 'MAYO',
  6: 'JUNIO',
  7: 'JULIO',
  8: 'AGOSTO',
  9: 'SEPTIEMBRE',
  10: 'OCTUBRE',
  11: 'NOVIEMBRE',
  12: 'DICIEMBRE',
};

interface PdfToken {
  x: number;
  y: number;
  w: number;
  s: string;
}

interface PdfCell {
  x: number;
  endX: number;
  text: string;
}

interface PdfRow {
  y: number;
  cells: PdfCell[];
}

function normalizeText(value: string): string {
  return value
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toUpperCase()
    .replace(/\s+/g, ' ')
    .trim();
}

function decodeTokenText(token: { R: { T: string }[] }): string {
  const raw = decodeURIComponent(token.R.map((r) => r.T).join('')).replace(
    /\ufeff/g,
    ''
  );
  // Nitro Pro / Quartz PDFContext envuelve algunos glifos individuales (ej. " C ", " G ")
  // con espacios ASCII, mientras que los espacios reales entre palabras vienen como \u00a0.
  if (raw.includes('\u00a0')) {
    return raw.replace(/\u00a0/g, ' ');
  }
  if (raw.trim().length === 1) {
    return raw.trim();
  }
  return raw;
}

// Power BI Desktop dibuja cada visual (tarjeta de totales, columna de ranking,
// tabla de marcas) de forma secuencial en el stream del PDF. Cuando Y retrocede
// significativamente, comenzó un visual nuevo; separarlos aquí evita colisiones
// cuando la tarjeta de totales se superpone sobre las últimas filas de la tabla.
function extractVisualBlocks(page: Page): PdfToken[][] {
  const blocks: PdfToken[][] = [];
  let current: PdfToken[] = [];
  let maxY = -Infinity;

  for (const t of page.Texts) {
    const s = decodeTokenText(t);
    if (s === '') {
      continue;
    }
    if (t.y < maxY - 1.5 && current.length > 0) {
      blocks.push(current);
      current = [];
      maxY = -Infinity;
    }
    current.push({ x: t.x, y: t.y, w: (t.w || 0) / 16, s });
    if (t.y > maxY) {
      maxY = t.y;
    }
  }
  if (current.length > 0) {
    blocks.push(current);
  }
  return blocks;
}

function blockToRows(tokens: PdfToken[]): PdfRow[] {
  const sorted = [...tokens].sort((a, b) => a.y - b.y || a.x - b.x);
  const rawRows: { y: number; toks: PdfToken[] }[] = [];

  for (const t of sorted) {
    const match = rawRows.find((r) => Math.abs(r.y - t.y) <= 0.16);
    if (match) {
      match.toks.push(t);
    } else {
      rawRows.push({ y: t.y, toks: [t] });
    }
  }

  return rawRows
    .map((r) => {
      r.toks.sort((a, b) => a.x - b.x);
      const cells: PdfCell[] = [];
      for (const t of r.toks) {
        const prev = cells[cells.length - 1];
        if (prev && t.x - prev.endX < 0.7) {
          prev.text += t.s;
          prev.endX = Math.max(prev.endX, t.x + Math.max(t.w, t.s.length * 0.25));
        } else {
          if (t.s.trim() === '') {
            continue;
          }
          cells.push({
            x: t.x,
            endX: t.x + Math.max(t.w, t.s.length * 0.25),
            text: t.s,
          });
        }
      }
      return {
        y: r.y,
        cells: cells
          .map((c) => ({
            ...c,
            text: c.text.replace(/\s+/g, ' ').trim(),
          }))
          .filter((c) => c.text.length > 0),
      };
    })
    .filter((r) => r.cells.length > 0);
}

function parseInteger(value: string): number | null {
  const clean = value.replace(/\s+/g, '');
  if (!/^\d{1,3}(\.\d{3})*$|^\d{1,3}(,\d{3})*$|^\d+$/.test(clean)) {
    return null;
  }
  return parseInt(clean.replace(/[.,]/g, ''), 10);
}

function parsePercentage(value: string): number | null {
  const match = value.replace(/\s+/g, '').match(/^(\d+(?:[.,]\d+)?)%$/);
  if (!match) {
    return null;
  }
  return parseFloat(match[1].replace(',', '.'));
}

const SKIP_ROW_REGEX =
  /^(Segmentos|Marcas|N°|Nota:|Fuente:|Power BI|INFORME|VENTAS|VEHÍCULOS|VEHICULOS|TOTAL\s*MES|Total\s*LyM|Total|Livianos|descripcion|\(Parte)/i;

class Extractor extends MonthExtractor {
  constructor() {
    super({
      scope: 'chile',
      topic: 'car_registrations',
      folders: ['car_registrations', 'countries', 'chile'],
      source: 'anac_informe_automotor',
      fileext: 'pdf',
    });
  }

  async get(url: string, responseType?: 'text'): Promise<string | null>;
  async get(url: string, responseType: 'arraybuffer'): Promise<Buffer | null>;
  async get(
    url: string,
    responseType: 'text' | 'arraybuffer' = 'text'
  ): Promise<string | Buffer | null> {
    const MAX_ATTEMPTS = 5;
    for (let attempt = 1; ; attempt++) {
      try {
        const response = await axios.get(url, {
          responseType,
          timeout: 30000,
          headers: { 'User-Agent': USER_AGENT },
        });

        const contentLength = response.headers['content-length'];
        if (
          responseType === 'arraybuffer' &&
          contentLength !== undefined &&
          parseInt(contentLength, 10) !== response.data.byteLength
        ) {
          throw new Error(`Incomplete download: "${url}"`);
        }

        return response.data;
      } catch (error) {
        if (error.response?.status === 404) {
          return null;
        }
        if (attempt >= MAX_ATTEMPTS) {
          throw error;
        }
        await new Promise((resolve) => setTimeout(resolve, 2000));
      }
    }
  }

  private async findPdfUrl(year: number, month: number): Promise<string | null> {
    const monthName = MONTH_NAMES[month];
    const targetPattern = new RegExp(`\\b${monthName}\\b.*\\b${year}\\b`);
    const yearsToCheck = month === 12 ? [year, year + 1] : [year];

    for (const queryYear of yearsToCheck) {
      const html = await this.get(`${SOURCE_URL}?anno=${queryYear}`);
      if (!html) {
        continue;
      }
      const $ = cheerio.load(html);
      const articles = Array.from($('article'));

      for (const article of articles) {
        const $article = $(article);
        const pdfLink = $article
          .find('a[href]')
          .toArray()
          .map((el) => ({
            href: ($(el).attr('href') ?? '').trim(),
            text: normalizeText($(el).text()),
          }))
          .find((link) => link.href.toLowerCase().endsWith('.pdf'));

        if (!pdfLink) {
          continue;
        }

        const titleText =
          normalizeText($article.find('.titulo, h1, h2, h3').first().text()) ||
          pdfLink.text;
        if (
          !titleText.includes('MERCADO AUTOMOTOR') ||
          titleText.includes('BAJAS EMISIONES') ||
          titleText.includes('CERO Y BAJAS')
        ) {
          continue;
        }

        if (targetPattern.test(titleText)) {
          return pdfLink.href;
        }
      }
    }

    return null;
  }

  async download(dateId: MonthDateId): Promise<Buffer | null> {
    const { year, month } = dateId;
    const downloadUrl = await this.findPdfUrl(year, month);
    if (!downloadUrl) {
      return null;
    }

    const data = await this.get(downloadUrl, 'arraybuffer');
    if (!data) {
      return null;
    }

    const buffer = Buffer.from(data);
    if (buffer.subarray(0, 5).toString('ascii') !== '%PDF-') {
      throw new Error(`Invalid PDF downloaded from "${downloadUrl}"`);
    }

    return buffer;
  }

  async transform(
    dateId: MonthDateId,
    fileData: FileData
  ): Promise<FileOuput[]> {
    const { year, month } = dateId;

    const pdfJSON = await new Promise<Output>((resolve, reject) => {
      const pdfParser = new PDFParser();
      pdfParser.on('pdfParser_dataError', (errData) =>
        reject(errData.parserError)
      );
      pdfParser.on('pdfParser_dataReady', (pdfData) => resolve(pdfData));
      pdfParser.loadPDF(fileData.path);
    });

    const brandPages = pdfJSON.Pages.filter((page) => {
      const text = normalizeText(
        page.Texts.map((t) => decodeTokenText(t)).join('')
      ).replace(/\s+/g, '');
      return (
        text.includes('VENTASAPUBLICOPORMARCA') &&
        !text.includes('ACUMULADA') &&
        !text.includes('CAMIONES') &&
        !text.includes('BUSES')
      );
    });

    if (brandPages.length === 0) {
      throw new Error(
        `No monthly brand table found in ANAC PDF for ${year}-${String(
          month
        ).padStart(2, '0')}`
      );
    }

    const Schema = z
      .object({
        year: z.number().int(),
        month: z.number().int(),
        brand: z.string().trim().min(1).toUpperCase(),
        registrations: z.number().int().nonnegative(),
        market_share: z.number().nullable(),
      })
      .strict();
    type Registration = z.infer<typeof Schema>;

    const registrations: Registration[] = [];
    let printedTotal: number | null = null;

    for (const page of brandPages) {
      const blocks = extractVisualBlocks(page);

      for (const block of blocks) {
        const rows = blockToRows(block);
        if (rows.length === 0) {
          continue;
        }

        // Capturo el total impreso (TOTAL MES / Total LyM / Total) para validación
        for (const row of rows) {
          const firstText = row.cells[0]?.text ?? '';
          if (
            /^(TOTAL\s*MES|Total\s*LyM|Total)$/i.test(firstText) &&
            row.cells.length >= 5
          ) {
            for (let i = row.cells.length - 1; i >= 1; i--) {
              const val = parseInteger(row.cells[i].text);
              if (val !== null && val > 1000) {
                printedTotal = val;
                break;
              }
            }
          }
        }

        // Ubico las columnas TOTAL (Uni y Part%) dinámicamente desde el encabezado
        const headerRows = rows.slice(0, 10);
        const uniCells: PdfCell[] = [];
        const pctCells: PdfCell[] = [];
        let firstDataX = Infinity;

        for (const row of headerRows) {
          for (const cell of row.cells) {
            if (/\bUni\.?$/i.test(cell.text)) {
              uniCells.push(cell);
              if (cell.x < firstDataX) {
                firstDataX = cell.x;
              }
            }
            if (/Part\.?\s*%$|^%$/i.test(cell.text)) {
              pctCells.push(cell);
            }
            if (/^Rank$/i.test(cell.text) && cell.x < firstDataX) {
              firstDataX = cell.x;
            }
          }
        }

        if (uniCells.length < 4) {
          continue;
        }

        uniCells.sort((a, b) => a.x - b.x);
        const totalUniX = uniCells[uniCells.length - 1].x;
        pctCells.sort((a, b) => a.x - b.x);
        const totalPctX =
          pctCells.length > 0 ? pctCells[pctCells.length - 1].x : null;
        const brandMaxX = firstDataX - 0.5;

        for (const row of rows) {
          const first = row.cells[0];
          if (!first || first.x > brandMaxX) {
            continue;
          }
          if (SKIP_ROW_REGEX.test(first.text)) {
            continue;
          }

          const brand = first.text.replace(/^\d+\s*/, '').trim();
          if (!brand || /^\d+$/.test(brand)) {
            continue;
          }

          let regVal: number | null = null;
          let bestDist = Infinity;
          for (const cell of row.cells) {
            if (cell === first) {
              continue;
            }
            const val = parseInteger(cell.text);
            if (val === null) {
              continue;
            }
            const dist = Math.abs(cell.x - totalUniX);
            if (dist < 2.5 && dist < bestDist) {
              bestDist = dist;
              regVal = val;
            }
          }

          if (regVal === null) {
            continue;
          }

          let marketShare: number | null = null;
          const pctTargetX =
            totalPctX !== null && totalPctX > totalUniX
              ? totalPctX
              : totalUniX + 2;
          let bestPctDist = Infinity;
          for (const cell of row.cells) {
            if (cell.x <= totalUniX) {
              continue;
            }
            const pct = parsePercentage(cell.text);
            if (pct === null) {
              continue;
            }
            const dist = Math.abs(cell.x - pctTargetX);
            if (dist < 4 && dist < bestPctDist) {
              bestPctDist = dist;
              marketShare = pct;
            }
          }

          registrations.push(
            Schema.parse({
              year,
              month,
              brand,
              registrations: regVal,
              market_share: marketShare,
            })
          );
        }
      }
    }

    if (registrations.length === 0) {
      throw new Error(
        `No brand registrations extracted from ANAC PDF for ${year}-${String(
          month
        ).padStart(2, '0')}`
      );
    }

    // Valido contra el total impreso del informe (en 2023-06 la propia tabla de ANAC
    // suma 22.674 vs 22.676 impreso, por eso permito tolerancia mínima de 5 unidades)
    if (printedTotal !== null) {
      const sum = registrations.reduce((acc, r) => acc + r.registrations, 0);
      if (Math.abs(sum - printedTotal) > 5) {
        throw new Error(
          `ANAC ${year}-${String(month).padStart(
            2,
            '0'
          )} total mismatch: extracted sum=${sum}, printed total=${printedTotal}`
        );
      }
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
