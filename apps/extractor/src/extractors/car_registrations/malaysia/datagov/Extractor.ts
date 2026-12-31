import axios, { AxiosError } from 'axios';
import Papa from 'papaparse';
import z from 'zod';
import {
  FileData,
  FileOuput,
  MonthDateId,
  MonthExtractor,
} from '../../../../lib';

const EXTRACTOR_TAG = 'malaysia/datagov';
const STORAGE_BASE_URL = 'https://storage.data.gov.my/transportation';
const SUMMARY_URL = `${STORAGE_BASE_URL}/registrations_type_fuel.csv`;

const TRANSACTIONS_HEADER = 'date_reg,type,maker,model,colour,fuel,state';
const SUMMARY_HEADER = 'date,type,fuel,registrations';

const MALAYSIA_UTC_OFFSET_HOURS = 8;

const USER_AGENT =
  'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';

const MAX_RETRIES = 5;
const RETRY_BASE_DELAY_MS = 1500;
const REQUEST_TIMEOUT_MS = 180_000;

const KNOWN_VEHICLE_TYPES = new Set([
  'motokar',
  'motokar_pelbagai_utiliti',
  'jip',
  'pick_up',
  'window_van',
]);

const SUMMARY_FUELS = [
  'petrol',
  'diesel',
  'greendiesel',
  'electric',
  'hybrid',
  'other',
] as const;
type SummaryFuel = (typeof SUMMARY_FUELS)[number];

// The official summary table groups fuels; everything not listed separately is "other".
const FUEL_TO_SUMMARY: Record<string, SummaryFuel> = {
  petrol: 'petrol',
  diesel: 'diesel',
  greendiesel: 'greendiesel',
  electric: 'electric',
  hybrid_petrol: 'hybrid',
  hybrid_diesel: 'hybrid',
  petrol_ng: 'other',
  petrol_lng: 'other',
  diesel_ng: 'other',
  greendiesel_ng: 'other',
  ng: 'other',
  lng: 'other',
  hydrogen: 'other',
  other: 'other',
  unknown: 'other',
};

const SummaryRowSchema = z
  .object({
    date: z.string().regex(/^\d{4}-\d{2}-01$/),
    type: z.string().trim().min(1),
    fuel: z.string().trim().min(1),
    registrations: z.string().regex(/^\d+$/).transform(Number),
  })
  .strict();

const TransactionRowSchema = z
  .object({
    date_reg: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
    type: z.string().trim().min(1),
    maker: z.string().trim().min(1),
    model: z.string().trim().min(1),
    colour: z.string(),
    fuel: z.string().trim().min(1),
    state: z.string().trim().min(1),
  })
  .strict();

const RawPayloadSchema = z
  .object({
    period: z.string().regex(/^\d{4}-\d{2}$/),
    source_url: z.string().url(),
    source_last_modified: z.string().datetime(),
    summary_url: z.string().url(),
    official_total: z.number().int().positive(),
    official_by_fuel: z.record(z.string(), z.number().int().nonnegative()),
    transactions_csv: z.string().min(1),
  })
  .strict();

type RawPayload = z.infer<typeof RawPayloadSchema>;

const RegistrationOutputSchema = z
  .object({
    year: z.number().int(),
    month: z.number().int().min(1).max(12),
    brand: z.string().min(1),
    model: z.string().min(1),
    vehicle_type: z.string().min(1),
    fuel: z.string().min(1),
    state: z.string().min(1),
    registrations: z.number().int().positive(),
  })
  .strict();

type RegistrationOutput = z.infer<typeof RegistrationOutputSchema>;

const MonthlyTotalsOutputSchema = z
  .object({
    year: z.number().int(),
    month: z.number().int().min(1).max(12),
    total_registrations: z.number().int().positive(),
    electric_registrations: z.number().int().nonnegative(),
    hybrid_registrations: z.number().int().nonnegative(),
    petrol_registrations: z.number().int().nonnegative(),
    diesel_registrations: z.number().int().nonnegative(),
    greendiesel_registrations: z.number().int().nonnegative(),
    other_registrations: z.number().int().nonnegative(),
    electric_share_pct: z.number().min(0).max(100),
    source_last_modified: z.string().datetime(),
  })
  .strict();

interface SourceFile {
  text: string;
  lastModified: Date;
}

function formatPeriod(year: number, month: number): string {
  return `${year}-${String(month).padStart(2, '0')}`;
}

function monthEndInMalaysia(year: number, month: number): Date {
  return new Date(Date.UTC(year, month, 1, -MALAYSIA_UTC_OFFSET_HOURS));
}

async function fetchSourceFile(
  url: string,
  period: string
): Promise<SourceFile> {
  for (let attempt = 1; ; attempt++) {
    try {
      const response = await axios.get<ArrayBuffer>(url, {
        responseType: 'arraybuffer',
        timeout: REQUEST_TIMEOUT_MS,
        headers: {
          'User-Agent': USER_AGENT,
          'Accept-Encoding': 'identity',
        },
      });

      const body = Buffer.from(response.data);
      const contentLength = Number(response.headers['content-length']);
      if (contentLength && contentLength !== body.length) {
        throw new Error(
          `incomplete file (${body.length}/${contentLength} bytes)`
        );
      }

      const lastModified = new Date(String(response.headers['last-modified']));
      if (Number.isNaN(lastModified.getTime())) {
        throw new Error(
          `invalid Last-Modified header "${response.headers['last-modified']}"`
        );
      }

      return { text: body.toString('utf-8'), lastModified };
    } catch (error) {
      const status = (error as AxiosError).response?.status;
      const message = error instanceof Error ? error.message : String(error);
      const retryable = !status || status === 429 || status >= 500;
      if (!retryable || attempt >= MAX_RETRIES) {
        throw new Error(
          `[${EXTRACTOR_TAG}] ${period} ${url}: failed after ${attempt} attempt(s): ${message}`
        );
      }
      const delayMs = RETRY_BASE_DELAY_MS * attempt;
      console.warn(
        `[${EXTRACTOR_TAG}] ${period} ${url}: attempt ${attempt}/${MAX_RETRIES} failed (${message}), retrying in ${delayMs}ms`
      );
      await new Promise((resolve) => setTimeout(resolve, delayMs));
    }
  }
}

function parseCsv<T extends z.ZodTypeAny>(
  text: string,
  expectedHeader: string,
  schema: T,
  period: string,
  context: string
): z.output<T>[] {
  const { data, errors, meta } = Papa.parse<Record<string, string>>(text, {
    header: true,
    skipEmptyLines: true,
  });
  const header = (meta.fields ?? []).join(',');
  if (header !== expectedHeader) {
    throw new Error(
      `[${EXTRACTOR_TAG}] ${period} (${context}): unexpected CSV header "${header}", expected "${expectedHeader}"`
    );
  }
  if (errors.length > 0) {
    throw new Error(
      `[${EXTRACTOR_TAG}] ${period} (${context}): ${
        errors.length
      } CSV error(s), first: ${JSON.stringify(errors[0])}`
    );
  }
  return data.map((row, index) => {
    const parsed = schema.safeParse(row);
    if (!parsed.success) {
      throw new Error(
        `[${EXTRACTOR_TAG}] ${period} (${context}): invalid row ${
          index + 1
        } ${JSON.stringify(row)}: ${parsed.error.message}`
      );
    }
    return parsed.data;
  });
}

function extractMonthLines(text: string, period: string, url: string): string {
  const lines = text.split(/\r?\n/);
  const header = lines[0];
  if (header !== TRANSACTIONS_HEADER) {
    throw new Error(
      `[${EXTRACTOR_TAG}] ${period} ${url}: unexpected CSV header "${header.slice(
        0,
        200
      )}", expected "${TRANSACTIONS_HEADER}"`
    );
  }

  const year = period.slice(0, 4);
  const monthLines: string[] = [];
  for (let i = 1; i < lines.length; i++) {
    const line = lines[i];
    if (line === '') {
      continue;
    }
    if (!line.startsWith(`${year}-`)) {
      throw new Error(
        `[${EXTRACTOR_TAG}] ${period} ${url}: unexpected line ${
          i + 1
        } "${line.slice(0, 200)}"`
      );
    }
    if (line.startsWith(`${period}-`)) {
      monthLines.push(line);
    }
  }

  if (monthLines.length === 0) {
    throw new Error(
      `[${EXTRACTOR_TAG}] ${period} ${url}: no transactions found although the official summary includes this month`
    );
  }
  return `${[header, ...monthLines].join('\n')}\n`;
}

function parseRawPayload(fileData: FileData, period: string): RawPayload {
  try {
    return RawPayloadSchema.parse(JSON.parse(fileData.data.toString('utf-8')));
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    throw new Error(
      `[${EXTRACTOR_TAG}] ${period} (${fileData.path}): invalid raw file: ${message}`
    );
  }
}

// Data: JPJ (Road Transport Department) registration transactions published by data.gov.my.
class Extractor extends MonthExtractor {
  constructor() {
    super({
      scope: 'malaysia',
      topic: 'car_registrations',
      folders: ['car_registrations', 'countries', 'malaysia'],
      source: 'datagov',
      fileext: 'json',
    });
  }

  async download(dateId: MonthDateId): Promise<Buffer | null> {
    const { year, month } = dateId;
    const period = formatPeriod(year, month);

    const summary = await fetchSourceFile(SUMMARY_URL, period);
    const carRows = parseCsv(
      summary.text,
      SUMMARY_HEADER,
      SummaryRowSchema,
      period,
      SUMMARY_URL
    ).filter((row) => row.type === 'car');

    if (carRows.length === 0) {
      throw new Error(
        `[${EXTRACTOR_TAG}] ${period} ${SUMMARY_URL}: no rows with type "car"`
      );
    }

    const monthRows = carRows.filter((row) => row.date === `${period}-01`);
    if (monthRows.length === 0) {
      const latest = carRows.reduce(
        (max, row) => (row.date > max ? row.date : max),
        ''
      );
      if (`${period}-01` > latest) {
        return null;
      }
      throw new Error(
        `[${EXTRACTOR_TAG}] ${period} ${SUMMARY_URL}: month missing from the summary (latest published: ${latest})`
      );
    }

    const monthEnd = monthEndInMalaysia(year, month);
    if (summary.lastModified < monthEnd) {
      console.warn(
        `[${EXTRACTOR_TAG}] ${period} ${SUMMARY_URL}: month still in progress (Last-Modified ${summary.lastModified.toISOString()})`
      );
      return null;
    }

    const totalRows = monthRows.filter((row) => row.fuel === 'all_fuels');
    if (totalRows.length !== 1) {
      throw new Error(
        `[${EXTRACTOR_TAG}] ${period} ${SUMMARY_URL}: expected 1 "all_fuels" row, got ${totalRows.length}`
      );
    }

    const officialByFuel: Record<string, number> = {};
    for (const row of monthRows) {
      if (row.fuel === 'all_fuels') {
        continue;
      }
      if (row.fuel in officialByFuel) {
        throw new Error(
          `[${EXTRACTOR_TAG}] ${period} ${SUMMARY_URL}: duplicated fuel "${row.fuel}"`
        );
      }
      officialByFuel[row.fuel] = row.registrations;
    }

    const sourceUrl = `${STORAGE_BASE_URL}/cars_${year}.csv`;
    const transactions = await fetchSourceFile(sourceUrl, period);
    if (transactions.lastModified < monthEnd) {
      throw new Error(
        `[${EXTRACTOR_TAG}] ${period} ${sourceUrl}: file is older than the summary and does not cover the full month (Last-Modified ${transactions.lastModified.toISOString()})`
      );
    }

    const payload: RawPayload = {
      period,
      source_url: sourceUrl,
      source_last_modified: transactions.lastModified.toISOString(),
      summary_url: SUMMARY_URL,
      official_total: totalRows[0].registrations,
      official_by_fuel: officialByFuel,
      transactions_csv: extractMonthLines(transactions.text, period, sourceUrl),
    };

    return Buffer.from(`${JSON.stringify(payload, null, 2)}\n`, 'utf-8');
  }

  async transform(
    dateId: MonthDateId,
    fileData: FileData
  ): Promise<FileOuput[]> {
    const { year, month } = dateId;
    const period = formatPeriod(year, month);
    const context = fileData.path;

    const payload = parseRawPayload(fileData, period);
    if (payload.period !== period) {
      throw new Error(
        `[${EXTRACTOR_TAG}] ${period} (${context}): period mismatch in raw file (${payload.period})`
      );
    }

    const transactions = parseCsv(
      payload.transactions_csv,
      TRANSACTIONS_HEADER,
      TransactionRowSchema,
      period,
      context
    );

    const byFuel: Record<SummaryFuel, number> = {
      petrol: 0,
      diesel: 0,
      greendiesel: 0,
      electric: 0,
      hybrid: 0,
      other: 0,
    };
    const groups = new Map<string, RegistrationOutput>();
    const unknownTypes = new Set<string>();
    let lastDate = '';

    for (const row of transactions) {
      if (!row.date_reg.startsWith(`${period}-`)) {
        throw new Error(
          `[${EXTRACTOR_TAG}] ${period} (${context}): transaction outside the month (${row.date_reg})`
        );
      }
      if (row.date_reg > lastDate) {
        lastDate = row.date_reg;
      }

      const summaryFuel = FUEL_TO_SUMMARY[row.fuel];
      if (!summaryFuel) {
        throw new Error(
          `[${EXTRACTOR_TAG}] ${period} (${context}): unknown fuel "${row.fuel}"`
        );
      }
      byFuel[summaryFuel]++;

      if (!KNOWN_VEHICLE_TYPES.has(row.type)) {
        unknownTypes.add(row.type);
      }

      const key = JSON.stringify([
        row.maker,
        row.model,
        row.type,
        row.fuel,
        row.state,
      ]);
      const group = groups.get(key);
      if (group) {
        group.registrations++;
      } else {
        groups.set(key, {
          year,
          month,
          brand: row.maker,
          model: row.model,
          vehicle_type: row.type,
          fuel: row.fuel,
          state: row.state,
          registrations: 1,
        });
      }
    }

    if (transactions.length !== payload.official_total) {
      throw new Error(
        `[${EXTRACTOR_TAG}] ${period} (${payload.source_url}): ${transactions.length} transactions do not match the official total ${payload.official_total} (${payload.summary_url})`
      );
    }
    const fuels = new Set<string>([
      ...SUMMARY_FUELS,
      ...Object.keys(payload.official_by_fuel),
    ]);
    for (const fuel of fuels) {
      const actual = byFuel[fuel as SummaryFuel] ?? 0;
      const official = payload.official_by_fuel[fuel] ?? 0;
      if (actual !== official) {
        throw new Error(
          `[${EXTRACTOR_TAG}] ${period} (${payload.source_url}): fuel "${fuel}" has ${actual} transactions, official summary says ${official} (${payload.summary_url})`
        );
      }
    }

    if (unknownTypes.size > 0) {
      console.warn(
        `[${EXTRACTOR_TAG}] ${period} (${
          payload.source_url
        }): new vehicle type(s) ${[...unknownTypes].join(', ')}`
      );
    }
    const lastDay = new Date(Date.UTC(year, month, 0))
      .toISOString()
      .slice(0, 10);
    if (lastDate !== lastDay) {
      console.warn(
        `[${EXTRACTOR_TAG}] ${period} (${payload.source_url}): last transaction is ${lastDate}, expected ${lastDay}; the month may be incomplete`
      );
    }

    const registrations = [...groups.values()].map((row) =>
      RegistrationOutputSchema.parse(row)
    );

    const monthlyTotals = MonthlyTotalsOutputSchema.parse({
      year,
      month,
      total_registrations: transactions.length,
      electric_registrations: byFuel.electric,
      hybrid_registrations: byFuel.hybrid,
      petrol_registrations: byFuel.petrol,
      diesel_registrations: byFuel.diesel,
      greendiesel_registrations: byFuel.greendiesel,
      other_registrations: byFuel.other,
      electric_share_pct:
        Math.round((byFuel.electric / transactions.length) * 10_000) / 100,
      source_last_modified: payload.source_last_modified,
    });

    return [
      { name: 'registrations', data: registrations },
      { name: 'monthly_totals', data: [monthlyTotals] },
    ];
  }
}

export default new Extractor();
