import PDFParser, { Output, Text } from 'pdf2json';
import z from 'zod';
import {
  FileData,
  FileOuput,
  MonthDateId,
  MonthExtractor,
} from '../../../../lib';
import { downloadUnraePdf } from '../unraeClient';

class Extractor extends MonthExtractor {
  constructor() {
    super({
      scope: 'italy',
      topic: 'car_registrations',
      folders: ['car_registrations', 'countries', 'italy'],
      source: 'unrae',
      fileext: 'pdf',
    });
  }

  async download(dateId: MonthDateId): Promise<Buffer | null> {
    return downloadUnraePdf({
      year: dateId.year,
      month: dateId.month,
      matchTitle: (title, monthName, year) =>
        title === `IMMATRICOLAZIONI BEV PER MODELLO - ${monthName} ${year}`,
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

    // Elimino los row que el primer texto no es un número
    // ya que los rows que necesito empiezan un indice
    rows = rows.filter((row) => {
      return !isNaN(parseInt(decodeURIComponent(row[0].R[0].T)));
    });

    // Valido los YTD Registrations con zod
    const YTDRegistrationsSchema = z.object({
      year: z.number().int().min(1900).max(2100),
      month: z.number().int().min(1).max(12),
      brand: z.preprocess((value: string) => {
        // Decodifica, limpia y convierte a mayúsculas
        return decodeURIComponent(value).trim().toUpperCase();
      }, z.string()),

      model: z.preprocess((value: string) => {
        // Decodifica, limpia y convierte a mayúsculas
        return decodeURIComponent(value).trim().toUpperCase();
      }, z.string()),

      ytd_registrations: z.preprocess((value: string) => {
        // Decodifica, limpia, elimina puntos y convierte a número entero
        return parseInt(
          decodeURIComponent(value).trim().replace(/\./g, ''),
          10
        );
      }, z.number()),

      ytd_market_share: z.preprocess((value: string) => {
        // Decodifica y convierte a número flotante
        return parseFloat(decodeURIComponent(value).trim().replace(',', '.'));
      }, z.number()),
    });

    const registrations = [];
    for (const row of rows) {
      const lastPosition = row.length - 1;

      // El parse de Zod realiza la transformación y validación
      const parsed = YTDRegistrationsSchema.parse({
        year: dateId.year,
        month: dateId.month,
        brand: row[1].R[0].T,
        model: row[2].R[0].T,
        ytd_registrations: row[lastPosition - 1].R[0].T,
        ytd_market_share: row[lastPosition].R[0].T,
      });

      registrations.push(parsed);
    }

    // Ordeno los tmp registrations por ytd_registrations
    registrations.sort((a, b) => b.ytd_registrations - a.ytd_registrations);

    return [
      {
        name: 'ytd_registrations_by_model',
        data: registrations,
      },
    ];
  }

}

export default new Extractor();
