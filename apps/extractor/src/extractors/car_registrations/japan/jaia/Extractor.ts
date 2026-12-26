import axios, { AxiosRequestConfig } from 'axios';
import z from 'zod';
import {
  FileData,
  FileOuput,
  MonthDateId,
  MonthExtractor,
} from '../../../../lib';
import { readFile, writeFile } from 'fs/promises';
import path from 'path';
import * as cheerio from 'cheerio';
import xlsx, { CellObject } from 'xlsx';
import os from 'os';
import { execSync } from 'child_process';

const SOURCE_URL = `https://jaia-jp.org/ja/stats/stats-new-car-ja/?post_year={YEAR}`;

class Extractor extends MonthExtractor {
  constructor() {
    super({
      scope: 'japan',
      topic: 'car_registrations',
      folders: ['car_registrations', 'countries', 'japan'],
      source: 'jaia',
      fileext: 'xls',
    });
  }

  private async fetchUrl(url: string, config?: AxiosRequestConfig) {
    const proxyUrl = process.env['PROXY_URL'];
    if (!proxyUrl) {
      return axios.get(url, config);
    }

    const proxyToken = process.env['PROXY_TOKEN'];
    try {
      return await axios.get(proxyUrl, {
        ...config,
        params: { ...config?.params, url },
        headers: {
          ...config?.headers,
          ...(proxyToken ? { 'X-Proxy-Token': proxyToken } : {}),
        },
      });
    } catch (error) {
      const status = axios.isAxiosError(error)
        ? error.response?.status
        : undefined;
      const reason = status
        ? `HTTP ${status}`
        : error instanceof Error
        ? error.message
        : String(error);
      throw new Error(`Proxy request failed for ${url}: ${reason}`);
    }
  }

  async download(dateId: MonthDateId): Promise<Buffer | null> {
    const { year, month } = dateId;

    // Obtengo el html de la página que contiene los documentos
    const response = await this.fetchUrl(
      SOURCE_URL.replace('{YEAR}', year.toString())
    );
    const $ = cheerio.load(response.data);

    // En la página hay dos tablas, me quedon la segunda
    const tables = Array.from($('.lst_stats3'));
    if (tables.length !== 2) {
      throw new Error('Unexpected number of tables');
    }

    // Encuentro el link a descargar
    let downloadLink: string = null;
    const table = tables[1];
    const rows = Array.from($(table).find('tr'));
    for (const row of rows) {
      const rowHeader = $(row).find('th').text().trim();
      if (rowHeader === `${year}年${month}月`) {
        const tds = Array.from($(row).find('td'));
        downloadLink = $(tds[0]).find('a').attr('href');
        break;
      }
    }

    // Informo que los datos aún no están publicados
    if (downloadLink === null) {
      return null;
    }

    // Descargo el archivo
    const fileContent = await this.fetchUrl(downloadLink, {
      responseType: 'arraybuffer',
    });

    return fileContent.data;
  }

  async transform(
    dateId: MonthDateId,
    fileData: FileData
  ): Promise<FileOuput[]> {
    const { year, month } = dateId;
    const workbook = xlsx.read(fileData.data, { type: 'buffer' });

    // Me quedo con la tercera hoja
    const sheet = workbook.Sheets[workbook.SheetNames[2]];
    const cells: { key: string; data: CellObject }[] = Object.keys(sheet).map(
      (key) => ({ key, data: sheet[key] })
    );

    // Me quedo con las celdas de la tabla
    const startPos = cells.findIndex((cell) => cell.data.v === 'c/d%');
    const endPos = cells.findIndex((cell) => cell.data.w === '小　計');
    const tableCells = cells.slice(startPos + 1, endPos);

    // Validos los datos con zod
    const Schema = z
      .object({
        year: z.number(),
        month: z.number(),
        brand: z.preprocess(
          (val: string) => val.trim().toUpperCase().replace(/\s+/g, '_'),
          z.string()
        ),
        registrations: z.number().int(),
      })
      .strict();

    type Registrations = z.infer<typeof Schema>;

    const registrations: Registrations[] = [];
    for (const cell of tableCells) {
      if (cell.key.startsWith('A')) {
        const brand = cell.data.v;

        const rowIndex = cell.key.substring(1);
        const regsCell = tableCells.find((cell) => cell.key === `B${rowIndex}`);
        let regs = 0;
        if (regsCell) {
          regs = regsCell.data.v as number;
        }

        const parsed = Schema.parse({
          year,
          month,
          brand,
          registrations: regs,
        });
        registrations.push(parsed);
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
