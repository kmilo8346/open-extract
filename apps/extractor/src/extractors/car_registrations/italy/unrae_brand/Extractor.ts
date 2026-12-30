import PDFParser, { Output, Text } from 'pdf2json';
import z from 'zod';
import {
  FileData,
  FileOuput,
  MonthDateId,
  MonthExtractor,
} from '../../../../lib';
import { downloadUnraePdf } from '../unraeClient';

const ITALIAN_INT_REGEX = /^\d+(?:\.\d{3})*$/;
const ITALIAN_FLOAT_REGEX = /^\d+(?:,\d+)?$/;

class Extractor extends MonthExtractor {
  constructor() {
    super({
      scope: 'italy',
      topic: 'car_registrations',
      folders: ['car_registrations', 'countries', 'italy'],
      source: 'unrae_brand',
      fileext: 'pdf',
    });
  }

  async download(dateId: MonthDateId): Promise<Buffer | null> {
    return downloadUnraePdf({
      year: dateId.year,
      month: dateId.month,
      matchTitle: (title, monthName, year) =>
        title ===
        `IMMATRICOLAZIONI DI AUTOVETTURE PER MARCA - ${monthName} ${year}`,
    });
  }

  async transform(
    dateId: MonthDateId,
    fileData: FileData
  ): Promise<FileOuput[]> {
    const pdfJSON = await new Promise<Output>((resolve, reject) => {
      const pdfParser = new PDFParser();

      pdfParser.on('pdfParser_dataError', (errData) =>
        reject(errData.parserError)
      );

      pdfParser.on('pdfParser_dataReady', async (pdfData) => {
        resolve(pdfData);
      });

      pdfParser.loadPDF(fileData.path);
    });

    // Me quedo con los textos de la primera página
    const texts = pdfJSON.Pages[0].Texts;

    // Armo la tabla usando las coordenadas
    // Para crear un row necesito dejar en un arreglo
    // los que tenga la y igual o muy cercana
    const TOLERANCE = 0.036;
    let rows: Text[][] = [];
    for (let i = 0; i < texts.length; i++) {
      const text = texts[i];

      // Busco a que row pertenece
      // Si no hay ninguno, se crea un nuevo row
      const match = rows.find((row) => {
        return Math.abs(row[0].y - text.y) < TOLERANCE;
      });
      if (match) {
        match.push(text);
      } else {
        rows.push([text]);
      }
    }

    // Ordenos los rows por x
    rows = rows.map((row) => {
      return row.sort((a, b) => a.x - b.x);
    });

    // Acepta tablas de 11 columnas (mes + YTD) y de 6 columnas (solo mes, desde enero 2026)
    rows = rows.filter((row) => {
      if (row.length !== 11 && row.length !== 6) {
        return false;
      }
      const regText = decodeURIComponent(row[1].R[0].T).trim();
      const shareText = decodeURIComponent(row[4].R[0].T).trim();
      return (
        ITALIAN_INT_REGEX.test(regText) && ITALIAN_FLOAT_REGEX.test(shareText)
      );
    });

    // Valido datos con zod
    const Schema = z
      .object({
        year: z.number().int(),
        month: z.number().int(),
        brand: z.preprocess((value: string) => {
          return decodeURIComponent(value).trim().toUpperCase();
        }, z.string()),
        registrations: z.preprocess((value: string) => {
          return parseInt(
            decodeURIComponent(value).trim().replace(/\./g, ''),
            10
          );
        }, z.number()),
        market_share: z.preprocess((value: string) => {
          return parseFloat(decodeURIComponent(value).trim().replace(',', '.'));
        }, z.number()),
      })
      .strict();

    const registrations = [];
    for (const row of rows) {
      const parsed = Schema.parse({
        year: dateId.year,
        month: dateId.month,
        brand: row[0].R[0].T,
        registrations: row[1].R[0].T,
        market_share: row[4].R[0].T,
      });

      registrations.push(parsed);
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
