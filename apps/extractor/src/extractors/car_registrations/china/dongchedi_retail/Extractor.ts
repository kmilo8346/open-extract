import { MonthDateId, MonthExtractor } from '../../../../lib';
import {
  downloadDongchediMonth,
  transformDongchediMonth,
} from '../dongchedi/client';

const SOURCE = 'dongchedi_retail';
const RANK_DATA_TYPE_RETAIL = 11;

class Extractor extends MonthExtractor {
  constructor() {
    super({
      scope: 'china',
      topic: 'car_registrations',
      folders: ['car_registrations', 'countries', 'china'],
      source: SOURCE,
      fileext: 'json',
    });
  }

  async download(dateId: MonthDateId): Promise<Buffer | null> {
    return downloadDongchediMonth(dateId, RANK_DATA_TYPE_RETAIL, SOURCE);
  }

  async transform(dateId: MonthDateId, rawFile: { data: Buffer }) {
    const rows = transformDongchediMonth(
      dateId,
      rawFile.data,
      RANK_DATA_TYPE_RETAIL,
      SOURCE
    );

    return [
      {
        name: 'model_sales',
        data: rows,
      },
    ];
  }
}

export default new Extractor();
