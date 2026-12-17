import { deepMerge, loadOptionalTestData } from './test-data';

/**
 * Test data for "إصدار رخصة فائض خام" (New Surplus Mineral Ores License, investor wizard
 * /Surplus_Mineral_Issuance/SurplusMineralIssuance?…&LicenseTypeId=11). Defaults probed on TEST 2026-11-26
 * (drafts 78097–78099). Override any key in
 *   test-data/common/surplus-license.json  or  test-data/<env>/surplus-license.json
 */

/** One mineral of the licence and its quantity in tonnes. */
export interface SurplusMineral {
  readonly name: string;
  readonly quantity: string;
}

/**
 * Step 2 "معلومات الموقع" — the land the surplus comes from:
 *   'project' → "مشروع"       : project name, owning entity, overview + "عقد المشروع";
 *   'private' → "ملكية خاصة"  : owner, deed number / date / type + "صك الملكية", "كروكي الموقع", "التصاريح …".
 */
export type SurplusLocationType = 'project' | 'private';
export const SURPLUS_LOCATION_TYPES: Readonly<Record<SurplusLocationType, string>> = { project: 'مشروع', private: 'ملكية خاصة' };

export interface SurplusLicenseData {
  readonly serviceType: string;
  readonly attachment: string;
  readonly step1: {
    /** "العنوان الوطني" — filled only where the screen left a field empty. Field id suffix → value. */
    readonly nationalAddress: Record<string, string>;
    /** "مدة الرخصة" — exact option label (شهر, شهرين, 3 أشهر … 12 شهراً). */
    readonly duration: string;
    /**
     * Minerals — multi-select, one quantity row per mineral ("كمية <mineral>"). Exact label or a unique part of it.
     * Each mineral has a minimum quantity (رمل: 13 000 t on TEST). The mineral must have a mineral code, or the
     * location map refuses the request ("Error parsing the values of Mineral Codes" — رخام on TEST 2026-11-26).
     */
    readonly minerals: readonly SurplusMineral[];
  };
  readonly location: {
    readonly project: { readonly name: string; readonly owner: string; readonly overview: string };
    readonly private: { readonly ownerName: string; readonly deedNumber: string; readonly deedDate: string; readonly deedType: string };
    /** Licence area: square of this side (km), random point anywhere in Saudi Arabia. */
    readonly licenceSideKm: number;
    /** New random locations tried when the map reports an overlap ("تقاطع المواقع") or another error. */
    readonly maxAttempts: number;
    readonly mapTimeoutMs: number;
    /** Times to go back to "موقع الرخصة" with a new location when "إرسال" refuses the accepted one. */
    readonly submitRetries: number;
  };
}

export function defaultSurplusLicenseData(): SurplusLicenseData {
  return {
    serviceType: 'إصدار رخصة فائض خام',
    attachment: 'test-data/attachments/sample.pdf',
    step1: {
      nationalAddress: {
        InputShortAddress: 'RRRD2929',
        InputBuildingNumber: '2929',
        InputStreet: 'شارع الاختبار',
        InputNeighborhoodName: 'حي الاختبار',
        InputCityName: 'الرياض',
        InputPostalCode: '12345',
        InputAdditionalNumber: '1234',
        InputUnitNumber: '1',
      },
      duration: 'شهر',
      minerals: [
        { name: 'رمل', quantity: '20000' },
        { name: 'حجر جيري', quantity: '20000' },
      ],
    },
    location: {
      project: { name: 'مشروع اختبار آلي', owner: 'جهة اختبار آلي', overview: 'نبذة عن مشروع اختبار آلي' },
      private: { ownerName: 'مالك اختبار آلي', deedNumber: '1234567890', deedDate: '2020-01-01', deedType: 'صك تجاري' },
      licenceSideKm: 0.4,
      maxAttempts: 10,
      mapTimeoutMs: 180_000,
      submitRetries: 3,
    },
  };
}

export function surplusLicenseData(): SurplusLicenseData {
  return deepMerge(defaultSurplusLicenseData(), loadOptionalTestData<SurplusLicenseData>('surplus-license'));
}
