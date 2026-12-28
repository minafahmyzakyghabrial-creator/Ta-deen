import { ConfigError, getEnvName, readVar, UserKey } from '@config/index';
import { RenewalWorkPlanTexts } from '@pages/investor/exploration-renewal/RenewalWorkPlanStep';
import { ExplorationLicenseData, explorationLicenseData } from './exploration-license.data';
import { deepMerge, loadOptionalTestData } from './test-data';

/**
 * Test data for the Exploration License RENEWAL service ("تجديد رخصة الكشف" / Renew Exploration License).
 *
 * The licence to renew is NEVER defaulted in code. It comes from
 *   test-data/common/exploration-renewal.json   (all environments)
 *   test-data/<env>/exploration-renewal.json    (one environment, merged on top)
 * and can be overridden per run (highest priority): RENEWAL_LICENSE_NUMBER, RENEWAL_DURATION_YEARS.
 * Steps 3–8 (work plan … terms) reuse the issuance data (src/data/exploration-license.data.ts); override any of it
 * under "wizard" in the JSON file.
 */
export interface ExplorationRenewalData {
  /** Exact licence number chosen in "رخص الكشف السارية" (active, owned by `investor`). */
  readonly licenseNumber: string;
  /** "مدة تجديد الرخصة (سنوياً)": '1' … '5'. */
  readonly durationYears: string;
  /** Investor who owns the licence (credentials <ENV>_<USER>_USERNAME / _PASSWORD). */
  readonly investor: UserKey;
  /** Employee who completes the Task Management tasks and approvals. */
  readonly employee: UserKey;
  /** Service card name on the Services page (formerly the "طلب جديد" dialog option, VERIFIED on REFACTOR 2026-12-16). */
  readonly serviceType: string;
  /** Renewal-only popups of step 3 ("المبررات الفنية" and "وصف خطة العمل"). */
  readonly workPlan: RenewalWorkPlanTexts;
  /** Data of wizard steps 3–8, shared with the issuance wizard. */
  readonly wizard: ExplorationLicenseData;
}

export function explorationRenewalData(): ExplorationRenewalData {
  const defaults: Omit<ExplorationRenewalData, 'licenseNumber'> & { licenseNumber: string } = {
    licenseNumber: '',
    durationYears: '1',
    investor: 'investor2',
    employee: 'employee1',
    serviceType: 'تجديد رخصة الكشف',
    workPlan: {
      generalInformation: 'تجديد رخصة الكشف لاستكمال أعمال الاستكشاف في موقع الرخصة - اختبار آلي',
      explorationActivities: 'تم تنفيذ الدراسات المكتبية والمسح الجيوكيميائي وأخذ العينات خلال فترة الرخصة - اختبار آلي',
      otherJustifications: '',
      explorationObjectives: 'تحديد امتداد التمعدن وتقدير الموارد المعدنية في موقع الرخصة - اختبار آلي',
      meansOfAchieving: 'تنفيذ أعمال الحفر والمسح الجيوفيزيائي والتحاليل المخبرية - اختبار آلي',
    },
    wizard: explorationLicenseData(),
  };
  const merged = deepMerge(defaults, loadOptionalTestData<ExplorationRenewalData>('exploration-renewal'));
  const data: ExplorationRenewalData = {
    ...merged,
    licenseNumber: String(readVar('RENEWAL_LICENSE_NUMBER') ?? merged.licenseNumber ?? '').trim(),
    durationYears: String(readVar('RENEWAL_DURATION_YEARS') ?? merged.durationYears).trim(),
  };

  const where = `test-data/${getEnvName()}/exploration-renewal.json`;
  const problems: string[] = [];
  if (!data.licenseNumber) problems.push(`licenseNumber is not set (${where} → licenseNumber, or RENEWAL_LICENSE_NUMBER)`);
  else if (!/^\d{6,}$/.test(data.licenseNumber)) problems.push(`licenseNumber "${data.licenseNumber}" must contain digits only`);
  if (!/^[1-5]$/.test(data.durationYears)) problems.push(`durationYears "${data.durationYears}" must be a whole number from 1 to 5`);
  if (!data.workPlan.generalInformation.trim()) problems.push('workPlan.generalInformation is required ("معلومات عامة حول تجديد رخصة الكشف")');
  if (!data.workPlan.explorationActivities.trim()) problems.push('workPlan.explorationActivities is required ("وصف أنشطة الكشف")');
  if (!data.workPlan.explorationObjectives.trim()) problems.push('workPlan.explorationObjectives is required ("اهداف الكشف")');
  if (!data.workPlan.meansOfAchieving.trim()) problems.push('workPlan.meansOfAchieving is required ("وسائل تحقيق أهداف الاستكشاف")');
  if (problems.length) {
    throw new ConfigError(`Exploration License Renewal (${getEnvName().toUpperCase()}):\n${problems.map((p) => `   - ${p}`).join('\n')}`);
  }
  return data;
}
