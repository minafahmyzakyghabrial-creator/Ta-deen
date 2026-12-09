import { defaultSmallMiningLicenseData, SmallMiningLicenseData } from './small-mining-license.data';
import { deepMerge, loadOptionalTestData } from './test-data';

/**
 * Test data for "إصدار رخصة محجر مواد بناء" (BMQ — building materials quarry licence,
 * /Licenses_BMQ/New_BMQ_Request?In_LicenseType=12). Its own 8-step wizard, built like the small mine one, so it starts
 * from the small mine defaults and adds what BMQ needs.
 * Override any key in  test-data/common/bmq-license.json  or  test-data/<env>/bmq-license.json
 */
export interface BmqLicenseData extends SmallMiningLicenseData {
  /** "تاريخ تأسيس المنشأة" (step 3, calendar), yyyy-mm-dd. */
  readonly establishmentDate: string;
  /** Field label (without "*") → value, set after the generic filler on every step where the label is shown. */
  readonly labelValues: Readonly<Record<string, string>>;
  /** Table column header (without "*") → value for every input in that column (after the generic filler). */
  readonly columnValues: Readonly<Record<string, string>>;
}

export function defaultBmqLicenseData(): BmqLicenseData {
  const small = defaultSmallMiningLicenseData();
  return {
    ...small,
    serviceType: 'إصدار رخصة محجر مواد بناء',
    licenceInformation: { ...small.licenceInformation, durationYears: '5', miningComplex: 'خارج المجمعات التعدينية' },
    // Step 2: the map loads with the exploration licence corners (20260311535: 0.9 km², map max 1 km²) and "تأكيد"
    // accepted them as they are (TEST 2026-12-07).
    location: { ...small.location },
    establishmentDate: '2020-01-01',
    labelValues: {
      // "خطة الاستغلال للسنة الأولى": the yearly total ("إجمالي الطاقة السنوية المستهدفة") must be >= 10000 t.
      'الربع الأول': '3000',
      'الربع الثاني': '3000',
      'الربع الثالث': '3000',
      'الربع الرابع': '3000',
      // "حجم المحجر": 0 is refused; 10 000 m² is well inside the 0.9 km² location.
      'منطقة الحفر (م2)': '10000',
      'متوسط عمق المحجر المتوقع (م)': '10',
      'أقصى عمق متوقع للمحجر (م)': '20',
      // "خطة الأثر الاجتماعي" › "بيانات الموظف": "يجب أن يكون 10 خانات ويبدأ ب 1" / "… ويبدأ ب 05" (dummy test values).
      'رقم الهوية': '1000000001',
      'رقم الجوال': '0500000001',
      'البريد الإلكتروني': 'test@example.com',
    },
    columnValues: {
      // "إثبات القدرة المالية": the balances must add up to at least the capital costs of step 3 (180 060 with one
      // 180 000 equipment line) — "يرجى التأكد من أن مجموع الأرصدة في الإثباتات الإضافية يساوي أو يتجاوز مجموع النفقات الرأسمالية".
      'الرصيد المتاح': '200000',
    },
  };
}

export function bmqLicenseData(): BmqLicenseData {
  return deepMerge(defaultBmqLicenseData(), loadOptionalTestData<BmqLicenseData>('bmq-license'));
}
