import { deepMerge, loadOptionalTestData } from './test-data';
import { SurplusMineral } from './surplus-license.data';

/**
 * Test data for "تمديد رخصة فائض خام" (Surplus Mineral Ores Extension, investor wizard
 * /Surplus_Mineral_Issuance/SurplusMineralIssuance?…&LicenseTypeId=28). Probed on TEST 2026-11-26 (licence
 * 20260950069 — 2 minerals). Override any key in
 *   test-data/common/surplus-extension.json  or  test-data/<env>/surplus-extension.json
 */

/**
 * Step 1 "نوع التمديد":
 *   'unused' → "تمديد لكميات أو خامات سابقة غير مستغلة": the licence's own minerals, each with its licensed quantity
 *              (locked) and a "الكمية الغير مستغلة" to enter;
 *   'new'    → "تمديد لكميات أو خامات جديدة": choose minerals (multi-select) and a quantity for each.
 */
export type SurplusExtensionType = 'unused' | 'new';
export const SURPLUS_EXTENSION_TYPES: Readonly<Record<SurplusExtensionType, string>> = {
  unused: 'تمديد لكميات أو خامات سابقة غير مستغلة',
  new: 'تمديد لكميات أو خامات جديدة',
};

export interface SurplusExtensionData {
  readonly serviceType: string;
  /** Uploaded into every attachment slot of step 1 (تقرير عمليات الموقع, إقرار التعدين, التصريح البيئي التشغيلي). */
  readonly attachment: string;
  /** "مدة الرخصة" — exact option label (شهر, شهرين, 3 أشهر … 12 شهراً). */
  readonly duration: string;
  /** 'unused': the "الكمية الغير مستغلة" entered for every mineral of the licence (at most its licensed quantity). */
  readonly unusedQuantity: string;
  /** 'new': minerals and quantities (exact label or a unique part of it; raised to a mineral's minimum when asked). */
  readonly newMinerals: readonly SurplusMineral[];
}

export function defaultSurplusExtensionData(): SurplusExtensionData {
  return {
    serviceType: 'تمديد رخصة فائض خام',
    attachment: 'test-data/attachments/sample.pdf',
    duration: 'شهر',
    unusedQuantity: '1000',
    newMinerals: [{ name: 'رمل', quantity: '20000' }],
  };
}

export function surplusExtensionData(): SurplusExtensionData {
  return deepMerge(defaultSurplusExtensionData(), loadOptionalTestData<SurplusExtensionData>('surplus-extension'));
}
