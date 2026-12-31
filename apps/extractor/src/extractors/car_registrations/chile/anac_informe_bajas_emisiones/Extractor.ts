import axios from 'axios';
import * as cheerio from 'cheerio';
import pdf, { Options } from 'pdf-parse';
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

const MONTH_NAMES = [
  'ENERO',
  'FEBRERO',
  'MARZO',
  'ABRIL',
  'MAYO',
  'JUNIO',
  'JULIO',
  'AGOSTO',
  'SEPTIEMBRE',
  'OCTUBRE',
  'NOVIEMBRE',
  'DICIEMBRE',
];

const TECHNOLOGIES = [
  'Eléctrico',
  'Híbrido enchufable',
  'Híbrido',
  'Microhíbrido',
] as const;

type Technology = (typeof TECHNOLOGIES)[number];

/**
 * Meses sin informe propio, que se leen desde otro informe:
 * - previous_year: columna del año anterior en el informe del mismo mes
 * - ytd_minus_month: informe conjunto enero-febrero, acumulado menos febrero
 */
const BORROWED_PERIODS: Record<
  string,
  { year: number; month: number; mode: 'previous_year' | 'ytd_minus_month' }
> = {
  '2023-01': { year: 2024, month: 1, mode: 'previous_year' },
  '2025-01': { year: 2025, month: 2, mode: 'ytd_minus_month' },
};

/**
 * Marcas que ANAC contó en el total del mes, pero omitió en la tabla. Valores
 * obtenidos restando los acumulados de los informes vecinos; con ellos la suma
 * coincide con el total impreso.
 */
const OMITTED_BRANDS: Record<
  string,
  Partial<Record<Technology, Record<string, number>>>
> = {
  '2026-01': {
    Eléctrico: { DFM: 8, JAC: 7 },
    'Híbrido enchufable': { 'LYNK & CO': 8 },
  },
  '2026-04': {
    Eléctrico: { NETA: 16, MINI: 14, TOYOTA: 14, PEUGEOT: 13, CUPRA: 2 },
    'Híbrido enchufable': {
      SOUEAST: 17,
      MITSUBISHI: 16,
      JETOUR: 13,
      CUPRA: 10,
    },
  },
};

interface PdfCell {
  x: number;
  endX: number;
  y: number;
  text: string;
}

interface BrandTable {
  technology: Technology;
  brands: Map<string, number>;
  total: number;
}

const BrandSchema = z
  .object({
    year: z.number().int(),
    month: z.number().int(),
    brand: z.string().trim().min(1).toUpperCase(),
    technology: z.enum(TECHNOLOGIES),
    // Puede ser negativo: ANAC descuenta ventas que cambió de categoría
    registrations: z.number().int(),
  })
  .strict();

const ModelSchema = z
  .object({
    year: z.number().int(),
    month: z.number().int(),
    technology: z.enum(TECHNOLOGIES),
    rank: z.number().int().positive(),
    brand: z.string().trim().min(1).toUpperCase(),
    model: z.string().trim().min(1).toUpperCase(),
    registrations_ytd: z.number().int().positive(),
  })
  .strict();

function normalizeText(value: string): string {
  return value
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toUpperCase()
    .replace(/\s+/g, ' ')
    .trim();
}

function parseInteger(value: string): number | null {
  const clean = value.replace(/\s+/g, '').replace(/\*$/, '');
  if (!/^-?(\d+|\d{1,3}([.,]\d{3})+)$/.test(clean)) {
    return null;
  }
  return parseInt(clean.replace(/[.,]/g, ''), 10);
}

function center(cell: PdfCell): number {
  return (cell.x + cell.endX) / 2;
}

function nearestIndex(cell: PdfCell, columns: PdfCell[]): number {
  const distances = columns.map((c) => Math.abs(center(c) - center(cell)));
  return distances.indexOf(Math.min(...distances));
}

function matchTechnology(text: string): Technology | null {
  const clean = normalizeText(text);
  if (/MICROHIBRIDO|MILD HYBRID|\bMHEV\b/.test(clean)) {
    return 'Microhíbrido';
  }
  if (/HIBRIDOS? ENCHUFABLE|\bPHEV\b/.test(clean)) {
    return 'Híbrido enchufable';
  }
  // Desde agosto de 2025 ANAC suma el rango extendido no enchufable (EREV)
  // al híbrido convencional, por lo que antes se suma igual
  if (/HIBRIDO|\bHEV\b|\bEREV\b/.test(clean)) {
    return 'Híbrido';
  }
  if (/\bELECTRICOS?\b|\bB?EV\b/.test(clean)) {
    return 'Eléctrico';
  }
  return null;
}

/**
 * Une los glifos en celdas respetando el orden del PDF: Power BI superpone la
 * tabla de totales sobre las últimas marcas, y ordenar por posición las mezcla.
 */
async function readPages(data: Buffer): Promise<PdfCell[][]> {
  const pages: PdfCell[][] = [];

  const options: Options = {
    // Los tipos declaran string, pero la librería espera la promesa
    pagerender: (async (page) => {
      const content = await page.getTextContent({
        normalizeWhitespace: true,
        disableCombineTextItems: true,
      });
      const cells: PdfCell[] = [];
      let current: PdfCell | null = null;

      for (const item of content.items) {
        const [, , , scaleY, x, y] = item.transform;
        const height = Math.abs(scaleY) || 8;
        const gap = current ? x - current.endX : Infinity;

        if (
          current &&
          Math.abs(current.y - y) < 1.5 &&
          gap < Math.max(4, height * 0.45) &&
          gap > -Math.max(2, height * 0.3)
        ) {
          current.text += (gap > height * 0.12 ? ' ' : '') + item.str;
          current.endX = Math.max(current.endX, x + item.width);
        } else {
          current = { x, endX: x + item.width, y, text: item.str };
          cells.push(current);
        }
      }

      pages.push(
        cells
          .map((c) => ({ ...c, text: c.text.replace(/\s+/g, ' ').trim() }))
          .filter((c) => c.text !== '')
          .flatMap(splitCell)
      );
      return '';
    }) as unknown as Options['pagerender'],
  };
  await pdf(data, options);

  return pages;
}

/** Filas en el orden del PDF: celdas consecutivas a la misma altura */
function streamRows(cells: PdfCell[], tolerance = 1.5): PdfCell[][] {
  const rows: PdfCell[][] = [];
  for (const cell of cells) {
    const row = rows[rows.length - 1];
    if (row && Math.abs(row[0].y - cell.y) < tolerance) {
      row.push(cell);
    } else {
      rows.push([cell]);
    }
  }
  return rows;
}

/** Filas por posición, de arriba hacia abajo */
function visualRows(cells: PdfCell[]): PdfCell[][] {
  const rows: PdfCell[][] = [];
  for (const cell of [...cells].sort((a, b) => b.y - a.y)) {
    const row = rows[rows.length - 1];
    if (row && Math.abs(row[0].y - cell.y) < 3) {
      row.push(cell);
    } else {
      rows.push([cell]);
    }
  }
  return rows.map((row) => row.sort((a, b) => a.x - b.x));
}

function rowText(row: PdfCell[]): string {
  return normalizeText(row.map((c) => c.text).join(' '));
}

/** Separa los valores contiguos que el PDF trae en una sola celda */
function splitCell(cell: PdfCell): PdfCell[] {
  const pattern =
    /^(\w{3}-\d{2} \w{3}-\d{2}|-?[\d.,]+( ?%)?( -?[\d.,]+( ?%)?)+)$/;
  if (!pattern.test(cell.text)) {
    return [cell];
  }
  const scale = (cell.endX - cell.x) / cell.text.length;
  return Array.from(
    cell.text.matchAll(/\w{3}-\d{2}|-?[\d.,]+( ?%)?/g),
    (match) => ({
      ...cell,
      x: cell.x + match.index * scale,
      endX: cell.x + (match.index + match[0].length) * scale,
      text: match[0],
    })
  );
}

const isComparisonHeader = (row: PdfCell[]): boolean =>
  /VAR% ?MES/.test(rowText(row));

const isTechnologyTitle = (row: PdfCell[]): boolean =>
  /(^|- ?)VEHICULOS /.test(rowText(row));

/** En 2023 una tabla puede continuar en la página siguiente: se unen ambas */
function joinSplitTables(pages: PdfCell[][]): PdfCell[][] {
  const joined: PdfCell[][] = [];
  for (let i = 0; i < pages.length; i++) {
    const rows = visualRows(pages[i]);
    const titles = rows.some(isComparisonHeader)
      ? rows.filter(isTechnologyTitle).length
      : 0;
    const totals = pages[i].filter((c) => c.text === 'Total').length;
    if (titles > totals && pages[i + 1]) {
      joined.push([
        ...pages[i],
        ...pages[i + 1].map((c) => ({ ...c, y: c.y - 2000 })),
      ]);
      i++;
    } else {
      joined.push(pages[i]);
    }
  }
  return joined;
}

class Extractor extends MonthExtractor {
  constructor() {
    super({
      scope: 'chile',
      topic: 'car_registrations',
      folders: ['car_registrations', 'countries', 'chile'],
      source: 'anac_informe_bajas_emisiones',
      fileext: 'pdf',
    });
  }

  private label(dateId: MonthDateId): string {
    return `${this.config.scope}/${this.config.source} ${dateId.toString()}`;
  }

  private async get(url: string, responseType: 'text'): Promise<string>;
  private async get(url: string, responseType: 'arraybuffer'): Promise<Buffer>;
  private async get(
    url: string,
    responseType: 'text' | 'arraybuffer'
  ): Promise<string | Buffer> {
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
        if (error.response?.status === 404 || attempt >= MAX_ATTEMPTS) {
          throw error;
        }
        await new Promise((resolve) => setTimeout(resolve, 2000));
      }
    }
  }

  private async findPdfUrl(
    dateId: MonthDateId,
    year: number,
    month: number
  ): Promise<string | null> {
    const targetPattern = new RegExp(
      `\\b${MONTH_NAMES[month - 1]}\\b.*\\b${year}\\b`
    );
    // El listado filtra por año de publicación en algunos informes
    const yearsToCheck = [year, year + 1].filter(
      (y) => y <= new Date().getFullYear()
    );

    for (const queryYear of yearsToCheck) {
      const url = `${SOURCE_URL}?anno=${queryYear}`;
      const $ = cheerio.load(await this.get(url, 'text'));
      const articles = $('article').toArray();
      if (articles.length === 0) {
        throw new Error(`[${this.label(dateId)}] No articles found at ${url}`);
      }

      for (const article of articles) {
        const $article = $(article);
        const title = normalizeText(
          $article.find('.titulo, h1, h2, h3').first().text() || $article.text()
        );
        if (
          !/CERO Y BAJAS EMISIONES/.test(title) ||
          !targetPattern.test(title)
        ) {
          continue;
        }

        const href = $article
          .find('a[href]')
          .toArray()
          .map((el) => ($(el).attr('href') ?? '').trim())
          .find((link) => /\.pdf$/i.test(link));
        if (!href) {
          throw new Error(
            `[${this.label(
              dateId
            )}] Report "${title}" has no PDF link at ${url}`
          );
        }
        return href;
      }
    }

    return null;
  }

  async download(dateId: MonthDateId): Promise<Buffer | null> {
    const source = BORROWED_PERIODS[dateId.toString()] ?? dateId;
    const url = await this.findPdfUrl(dateId, source.year, source.month);
    if (!url) {
      return null;
    }

    const buffer = Buffer.from(await this.get(url, 'arraybuffer'));
    if (buffer.subarray(0, 5).toString('ascii') !== '%PDF-') {
      throw new Error(`[${this.label(dateId)}] Invalid PDF at "${url}"`);
    }
    return buffer;
  }

  /** Formato 2023-02..2024-11: mes y acumulado, comparados con el año anterior */
  private parseComparisonTables(
    cells: PdfCell[],
    monthColumn: 'current' | 'previous',
    label: string
  ): BrandTable[] {
    const rows = visualRows(cells);
    const titles = rows.filter(isTechnologyTitle);

    // En 2024-11 las marcas ocupan dos tablas, lado a lado, más un resumen
    const headers = rows.filter(isComparisonHeader).flatMap((row) => {
      const groups: PdfCell[][] = [[]];
      for (const cell of row) {
        if (/^(Marca|Modelo|Tipo Energía)$/.test(cell.text)) {
          groups.push([]);
        }
        groups[groups.length - 1].push(cell);
      }
      return groups
        .filter((g) => g[0]?.text !== 'Tipo Energía' && isComparisonHeader(g))
        .map((group) => {
          const variation = group.findIndex((c) => /Var% ?Mes/i.test(c.text));
          const columns = [
            ...group.slice(Math.max(0, variation - 2), variation),
            ...group.slice(variation + 1, variation + 3),
          ];
          if (![2, 4].includes(columns.length)) {
            throw new Error(
              `[${label}] Unexpected brand table header "${rowText(group)}"`
            );
          }
          return {
            y: group[0].y,
            columns,
            endX: (group[variation + 3] ?? group[group.length - 1]).endX,
          };
        });
    });

    // En 2023 algunos valores están hasta 4 puntos más abajo que su marca
    const isPowerBi = cells.some((c) => c.text === 'Power BI Desktop');
    const dataRows = streamRows(cells, isPowerBi ? 1.5 : 5);
    const target = monthColumn === 'current' ? 1 : 0;

    return titles.map((title, index) => {
      const technology = matchTechnology(rowText(title));
      const top = title[0].y;
      const bottom = titles[index + 1]?.[0].y ?? -Infinity;
      const tableHeaders = headers.filter((h) => h.y < top && h.y > bottom);
      if (!technology || tableHeaders.length === 0) {
        throw new Error(
          `[${label}] Table "${rowText(title)}" without technology or header`
        );
      }

      const tableRows = dataRows.flatMap((row) => {
        const [brand] = row;
        const header = tableHeaders
          .filter(
            (h) =>
              h.y > brand.y &&
              brand.endX < h.columns[0].endX &&
              brand.x > h.columns[0].x - 150
          )
          .sort((a, b) => a.y - b.y)[0];
        const isTechnologySummary = /^(ELECTRICOS|HIBRIDOS|MILD)/.test(
          rowText([brand])
        );
        if (!header || brand.y < bottom || isTechnologySummary) {
          return [];
        }
        const values = row
          .slice(1)
          .filter((c) => parseInteger(c.text) !== null && c.x < header.endX);
        // El total va en negrita, corrido respecto de sus columnas
        const value =
          brand.text === 'Total' && values.length === header.columns.length
            ? values[target]
            : values.find((c) => nearestIndex(c, header.columns) === target);
        return [
          {
            brand: brand.text,
            value: value ? parseInteger(value.text) : null,
          },
        ];
      });
      return this.buildBrandTable(technology, tableRows, label);
    });
  }

  /** Formato desde 2024-12: columnas de unidades por tecnología o segmento */
  private parseUnitsTables(cells: PdfCell[], label: string): BrandTable[] {
    const title = rowText(
      visualRows(cells).find((row) => /RANKING/.test(rowText(row))) ?? []
    );
    // Sin tecnología única en el título, cada columna es una tecnología
    const pageTechnology = /ELECTRIFICADOS/.test(title)
      ? null
      : matchTechnology(title);

    const entries = new Map<
      Technology,
      { brand: string; value: number | null }[]
    >();
    let columns: PdfCell[] = [];
    let groups: PdfCell[] = [];
    let hasRows = false;
    const rowsWithoutTotal: string[] = [];
    let columnTechnologies: (Technology | null)[] = [];

    for (const row of streamRows(cells)) {
      const brandIndex = row.findIndex((c) => /[A-Z]/i.test(c.text));
      const values = row
        .slice(brandIndex + 1)
        .filter((c) => parseInteger(c.text) !== null);

      if (brandIndex === -1 || values.length === 0) {
        for (const cell of row) {
          if (cell.text === 'Uni') {
            columns = hasRows ? [cell] : [...columns, cell];
            hasRows = false;
          } else if (
            /^Total/.test(cell.text) ||
            (!/RANKING|INFORME|^Tipo|^El[eé]c[^ ]* (No )?Enchuf/i.test(
              cell.text
            ) &&
              matchTechnology(cell.text))
          ) {
            groups.push(cell);
          }
        }
        continue;
      }

      if (groups.length > 0) {
        columnTechnologies = groups
          .sort((a, b) => a.x - b.x)
          .map((c) => (/^Total/.test(c.text) ? null : matchTechnology(c.text)));
        groups = [];
      }
      if (columns.length === 0) {
        throw new Error(`[${label}] Row "${rowText(row)}" has no header`);
      }
      hasRows = true;

      const byColumn = columns.map(() => 0);
      for (const value of values) {
        byColumn[nearestIndex(value, columns)] += parseInteger(value.text);
      }
      const brand = row[brandIndex].text;
      const rowTotal = byColumn[byColumn.length - 1];
      const parts = byColumn.slice(0, -1).reduce((acc, v) => acc + v, 0);
      // En 2026-02 ANAC reemplazó el total de cada marca por su participación
      const hasRowTotal = values.some(
        (v) => nearestIndex(v, columns) === columns.length - 1
      );
      if (!hasRowTotal && !pageTechnology) {
        rowsWithoutTotal.push(brand);
      } else if (parts !== rowTotal) {
        throw new Error(
          `[${label}] Brand "${brand}" columns sum ${parts}, printed total ${rowTotal}`
        );
      }

      const byTechnology = new Map<Technology, number>();
      if (pageTechnology) {
        byTechnology.set(pageTechnology, rowTotal);
      } else {
        if (
          columnTechnologies.length !== columns.length ||
          columnTechnologies.slice(0, -1).includes(null)
        ) {
          throw new Error(
            `[${label}] Unexpected technology columns in "${title}": ${columnTechnologies}`
          );
        }
        columnTechnologies.slice(0, -1).forEach((technology, i) => {
          byTechnology.set(
            technology,
            (byTechnology.get(technology) ?? 0) + byColumn[i]
          );
        });
      }
      for (const [technology, value] of byTechnology) {
        const list = entries.get(technology) ?? [];
        list.push({ brand, value: value === 0 ? null : value });
        entries.set(technology, list);
      }
    }

    if (rowsWithoutTotal.length > 0) {
      console.warn(
        `[${label}] "${title}": ${rowsWithoutTotal.length} brands without printed total`
      );
    }

    return [...entries].map(([technology, rows]) =>
      this.buildBrandTable(technology, rows, label)
    );
  }

  private buildBrandTable(
    technology: Technology,
    rows: { brand: string; value: number | null }[],
    label: string
  ): BrandTable {
    const omitted = Object.entries(
      OMITTED_BRANDS[label.split(' ').pop()]?.[technology] ?? {}
    );
    const brands = new Map<string, number>();
    let total: number | null = null;

    for (const { brand: rawBrand, value } of rows) {
      if (value === null) {
        continue;
      }
      const brand = rawBrand.toUpperCase();
      if (brand === 'TOTAL') {
        total = value;
        continue;
      }
      // La tabla en dos columnas repite filas ocultas de la primera en la segunda
      if (brands.has(brand) && brands.get(brand) !== value) {
        throw new Error(
          `[${label}] ${technology}: brand "${brand}" has two values: ${brands.get(
            brand
          )} and ${value}`
        );
      }
      brands.set(brand, value);
    }

    if (total === null || brands.size === 0) {
      throw new Error(
        `[${label}] ${technology}: ${brands.size} brands and printed total ${total}`
      );
    }
    for (const [brand, value] of omitted) {
      if (brands.has(brand)) {
        throw new Error(
          `[${label}] ${technology}: brand "${brand}" was expected to be omitted`
        );
      }
      brands.set(brand, value);
    }
    if (omitted.length > 0) {
      console.warn(
        `[${label}] ${technology}: added brands omitted by ANAC: ${omitted
          .map((o) => o.join(' '))
          .join(', ')}`
      );
    }
    const sum = [...brands.values()].reduce((acc, v) => acc + v, 0);
    if (sum !== total) {
      const message = `[${label}] ${technology}: brands sum ${sum}, printed total ${total}`;
      // En 2026-04 la propia tabla de ANAC suma una unidad más que su total
      if (Math.abs(sum - total) > 1) {
        throw new Error(message);
      }
      console.warn(message);
    }
    return { technology, brands, total };
  }

  private parseModels(cells: PdfCell[], label: string) {
    const rows = visualRows(cells);
    const pageTitle = rowText(
      rows.find((row) => /RANKING/.test(rowText(row))) ?? []
    );
    const headers = cells.filter((c) => c.text === 'Modelo');

    return headers.map((header) => {
      const sameLine = (c: PdfCell) => Math.abs(c.y - header.y) < 3;
      const next = headers
        .filter((h) => sameLine(h) && h.x > header.x)
        .sort((a, b) => a.x - b.x)[0];
      const previous = headers
        .filter((h) => sameLine(h) && h.x < header.x)
        .sort((a, b) => b.x - a.x)[0];
      // El encabezado "Acum." marca el borde derecho de cada tabla
      const rightEdge = (from: PdfCell, to: PdfCell) =>
        Math.max(
          ...cells
            .filter((c) => Math.abs(c.y - from.y) < 12)
            .filter((c) => c.x > from.x && c.x < to.x)
            .map((c) => c.endX)
        ) + 2;
      const left = previous ? rightEdge(previous, header) : header.x - 50;
      const right = next ? rightEdge(header, next) : Infinity;
      const inTable = (c: PdfCell) => c.x > left && c.x < right;
      const bottom = Math.max(
        ...headers.filter((h) => h.y < header.y - 3).map((h) => h.y),
        -Infinity
      );

      const title = cells
        .filter((c) => c.y > header.y && center(c) > left && center(c) < right)
        .filter((c) =>
          /^(EV|PHEV|HEV|MHEV)$|^MODELOS (100%|H[IÍ]BRIDO|MICRO)/i.test(c.text)
        )
        .sort((a, b) => a.y - b.y)[0];
      const technology = matchTechnology(title?.text ?? pageTitle);
      if (!technology) {
        throw new Error(
          `[${label}] Model table without technology in "${pageTitle}"`
        );
      }

      const models: { model: string; brand: string; value: number }[] = [];
      for (const row of visualRows(
        cells.filter((c) => c.y < header.y - 3 && c.y > bottom && inTable(c))
      )) {
        const value = parseInteger(row[row.length - 1].text);
        if (row.length < 3 || value === null) {
          continue;
        }
        if (row.length > 4) {
          throw new Error(
            `[${label}] ${technology}: unexpected model row "${rowText(row)}"`
          );
        }
        models.push({ model: row[0].text, brand: row[1].text, value });
      }

      // El "TOP N" del título no es fiable: 2023-02 dice 5 y 2026-10 dice 10,
      // pero publican 10 y 20. Solo hay más filas si empatan el último puesto
      const top = models.length >= 20 ? 20 : 10;
      const last = models[top - 1]?.value;
      if (
        models.length === 0 ||
        models.slice(top).some((m) => m.value !== last)
      ) {
        throw new Error(
          `[${label}] ${technology}: ${models.length} models in a top ${top}`
        );
      }
      if (models.length < top) {
        console.warn(
          `[${label}] ${technology}: only ${models.length} models in a top ${top}`
        );
      }
      if (models.some((m, i) => i > 0 && m.value > models[i - 1].value)) {
        throw new Error(
          `[${label}] ${technology}: model ranking is not in descending order`
        );
      }
      return { technology, models };
    });
  }

  private assertTechnologies(
    found: Technology[],
    what: string,
    label: string
  ): void {
    if (
      found.length !== TECHNOLOGIES.length ||
      TECHNOLOGIES.some((t) => !found.includes(t))
    ) {
      throw new Error(
        `[${label}] Expected one ${what} table per technology, found: ${
          found.join(', ') || 'none'
        }`
      );
    }
  }

  async transform(
    dateId: MonthDateId,
    fileData: FileData
  ): Promise<FileOuput[]> {
    const { year, month } = dateId;
    const label = this.label(dateId);
    const borrowed = BORROWED_PERIODS[dateId.toString()];
    const report = borrowed ?? dateId;
    const reportDate = `${MONTH_NAMES[report.month - 1]}${report.year}`;

    const monthTables: BrandTable[] = [];
    const ytdTables: BrandTable[] = [];
    const modelTables: ReturnType<Extractor['parseModels']> = [];

    for (const cells of joinSplitTables(await readPages(fileData.data))) {
      const text = visualRows(cells).map(rowText);
      const title = text.find((t) => /^(RANKING|TOP \d+)/.test(t)) ?? '';
      if (!title || /BUSES|CAMIONES/.test(title)) {
        continue;
      }

      const hasModels = cells.some((c) => c.text === 'Modelo');
      const isComparison = text.some((t) => /VAR% ?MES/.test(t));
      const isUnits = cells.some((c) => c.text === 'Uni');
      if (!hasModels && !isComparison && !isUnits) {
        console.warn(
          `[${label}] Ignored ranking page without table: "${title}"`
        );
        continue;
      }

      if (!text.some((t) => t.replace(/\s/g, '').includes(reportDate))) {
        throw new Error(
          `[${label}] Page "${title}" does not belong to ${reportDate}`
        );
      }

      if (hasModels && !borrowed) {
        modelTables.push(...this.parseModels(cells, label));
      }
      if (isComparison) {
        monthTables.push(
          ...this.parseComparisonTables(
            cells,
            borrowed?.mode === 'previous_year' ? 'previous' : 'current',
            label
          )
        );
      } else if (isUnits) {
        const isYtd = /ACUMULADO/.test(title);
        if (!isYtd || borrowed?.mode === 'ytd_minus_month') {
          (isYtd ? ytdTables : monthTables).push(
            ...this.parseUnitsTables(cells, label)
          );
        }
      }
    }

    this.assertTechnologies(
      monthTables.map((t) => t.technology),
      'brand',
      label
    );

    if (borrowed?.mode === 'ytd_minus_month') {
      this.assertTechnologies(
        ytdTables.map((t) => t.technology),
        'year-to-date brand',
        label
      );
      for (const table of monthTables) {
        const ytd = ytdTables.find((t) => t.technology === table.technology);
        for (const brand of table.brands.keys()) {
          if (!ytd.brands.has(brand)) {
            throw new Error(
              `[${label}] ${table.technology}: brand "${brand}" missing in year-to-date table`
            );
          }
        }
        table.brands = new Map(
          [...ytd.brands]
            .map(([brand, value]): [string, number] => [
              brand,
              value - (table.brands.get(brand) ?? 0),
            ])
            .filter(([, value]) => value !== 0)
        );
      }
    }

    const outputs: FileOuput[] = [
      {
        name: 'registrations_by_brand',
        data: monthTables.flatMap(({ technology, brands }) =>
          [...brands].map(([brand, registrations]) =>
            BrandSchema.parse({ year, month, brand, technology, registrations })
          )
        ),
      },
    ];

    if (borrowed) {
      console.warn(
        `[${label}] No own report: brands taken from ${reportDate} (${borrowed.mode}), no model ranking available`
      );
      return outputs;
    }

    this.assertTechnologies(
      modelTables.map((t) => t.technology),
      'model',
      label
    );
    outputs.push({
      name: 'top_models',
      data: modelTables.flatMap(({ technology, models }) =>
        models.map(({ model, brand, value }) =>
          ModelSchema.parse({
            year,
            month,
            technology,
            rank: models.findIndex((m) => m.value === value) + 1,
            brand,
            model,
            registrations_ytd: value,
          })
        )
      ),
    });
    return outputs;
  }
}

export default new Extractor();
