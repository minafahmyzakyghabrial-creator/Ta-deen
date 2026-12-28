import { expect, test } from '@fixtures/test';
import { EnvName, getCredentials, getEnvName, getRequestNumber, readVar, UserKey } from '@config/index';
import { SURPLUS_LOCATION_TYPES, SurplusLocationType, SurplusMineral, surplusLicenseData } from '@data/surplus-license.data';
import { ApprovalWorkflow } from '@flows/approval-workflow.flow';

/**
 * Run settings for this file.
 *
 *   env          → environment this file runs on; overrides TEST_ENV. Only AUTHORISED_ENVS may run it
 *                  (it submits a real request and pays through the TEST payment utility); 'prod' is refused.
 *   request      → '' : the investor submits a NEW request, then the approvals run on it;
 *                  '<number>' : skip the investor wizard and continue the approvals of that submitted request.
 *                  REQUEST_NUMBER overrides it per run.
 *   applicant    → who submits the request — this service accepts two user types:
 *                    'investor<N>'   a company investor (email + password login) → step 1 shows "معلومات الشركة";
 *                    'individual<N>' an individual (Nafath login, national ID in .env) → step 1 shows the person's info.
 *                  APPLICANT overrides it per run:  $env:APPLICANT="individual1"; npm run test:surplus
 *   employee     → employee who answers the employee tasks ('employee1', …).
 *   locationType → step 2 "معلومات الموقع": 'project' ("مشروع", default) or 'private' ("ملكية خاصة").
 *                  LOCATION_TYPE overrides it per run:  $env:LOCATION_TYPE="private"; npm run test:surplus
 *   minerals     → one or more (multi-select): exact label or a unique part of it + tonnes. A quantity under the
 *                  mineral's minimum (رمل ≥ 13 000 t on TEST) is raised to the minimum the screen asks for.
 *                  'all' → every mineral the list offers, each with ALL_MINERALS_QUANTITY t.
 *                  MINERALS=all overrides it per run:  $env:MINERALS="all"; npm run test:surplus
 *                  The mineral needs a mineral code — رخام has none on TEST and the map refuses it
 *                  ("Error parsing the values of Mineral Codes").
 */
const RUN: { env: EnvName; request: string; applicant: UserKey; employee: UserKey; locationType: SurplusLocationType; minerals: SurplusMineral[] | 'all' } = {
  env: 'refactor',
  request: '',
  applicant: 'investor2',
  employee: 'employee1',
  locationType: 'project',
  minerals: [
    { name: 'رمل', quantity: '20000' },
    { name: 'حجر جيري', quantity: '20000' },
    { name: 'أحجار الزينة: رخام', quantity: '920000' },
    { name: 'كتل الحجر الجيري', quantity: '920000' },
    { name: 'جابرو', quantity: '920000' }
  ],
};

/** Quantity (t) entered for each mineral when minerals is 'all' — raised to a mineral's minimum where it asks for more. */
const ALL_MINERALS_QUANTITY = '20000';

/** Environments where submitting real requests is allowed. */
const AUTHORISED_ENVS: readonly EnvName[] = ['test', 'refactor', 'uat'];

if (RUN.env === 'prod') throw new Error('surplus-license.spec.ts must never run on PROD.');
process.env.TEST_ENV = RUN.env;
const applicant = (readVar('APPLICANT') ?? RUN.applicant) as UserKey;
if (!/^(investor|individual)\d+$/.test(applicant)) throw new Error(`APPLICANT must be investor<N> or individual<N>, got "${applicant}".`);
const isIndividual = applicant.startsWith('individual');
// The `investor` fixture logs in whichever applicant it is given — an individual through Nafath. After login both
// see the same portal (Requests, To-Do list, payments), so the same page objects serve both.
test.use({ investorUser: applicant, employeeUser: RUN.employee });

const locationType = (readVar('LOCATION_TYPE') ?? RUN.locationType) as SurplusLocationType;
if (!(locationType in SURPLUS_LOCATION_TYPES)) {
  throw new Error(`LOCATION_TYPE must be one of ${Object.keys(SURPLUS_LOCATION_TYPES).join(' | ')}, got "${locationType}".`);
}
const mineralsRun = readVar('MINERALS')?.trim().toLowerCase() === 'all' ? 'all' : RUN.minerals;

/**
 * "إصدار رخصة فائض خام" (New Surplus Mineral Ores License) — from a new request until the request completes.
 *
 * Investor submits (skipped when RUN.request / REQUEST_NUMBER is set):
 *   1. "الخدمات" → search the service → "بدء الخدمة" → 4-step wizard (Surplus_Mineral_Issuance, LicenseTypeId=11)
 *   2. معلومات الرخصة: national address + its attachment, licence duration, minerals + quantities, declarations
 *   3. موقع الرخصة: "مشروع" (project details + contract) or "ملكية خاصة" (deed details + 3 attachments), then the
 *      licence KML → map "تأكيد" (new random location while the map reports an overlap)
 *   4. المرفقات → الشروط والأحكام → "إرسال" → request number from the success dialog
 *   5. The request is listed and no longer a draft
 * Then the employee approvals ↔ investor tasks (state-driven, as in the public-projects issuance) until it completes.
 * Seen on TEST (78100, 2026-11-26):
 *   employee  نظم المعلومات الجغرافية (أرض متاحة) → مراجعة نظم المعلومات الجغرافية
 *   investor  رسوم الطلب (10 000)
 *   employee  تقييم القدرة المالية (review only) → تقييم المتطلبات الفنية → المراجعة العامة → المراجعة المبدئية →
 *             التقييم النهائي → موافقة المستوى الاول / الثاني / الثالث
 *   investor  فاتورة المقابل المالي → رسوم إصدار الرخصة (20 000) → مكتمل (a few minutes after the last payment)
 * Paid bills are kept in .workflow-state/<request>.json and never notified twice, so a resumed run is safe.
 *
 *   npm run test:surplus
 *   $env:LOCATION_TYPE="private"; npm run test:surplus     ← "ملكية خاصة" instead of "مشروع"
 *   $env:APPLICANT="individual1"; npm run test:surplus     ← submitted by an individual (Nafath) instead of a company
 *   $env:MINERALS="all"; npm run test:surplus              ← every mineral the list offers
 *   $env:REQUEST_NUMBER="78100"; npm run test:surplus      ← continue an existing request
 *
 * Other values: src/data/surplus-license.data.ts.
 */
test(`Surplus mineral ores licence (${isIndividual ? 'individual' : 'company'} applicant): submit and approve @e2e`, async ({ investor, employee }, testInfo) => {
  test.setTimeout(120 * 60_000);
  test.skip(!AUTHORISED_ENVS.includes(getEnvName()), `Submits a real request — authorised on ${AUTHORISED_ENVS.join(', ')} only.`);
  const data = surplusLicenseData();
  const licence = investor.surplusLicense;
  const existing = readVar('REQUEST_NUMBER') ?? RUN.request.trim();
  let requestNumber = existing ? getRequestNumber(existing) : '';
  let workflow: ApprovalWorkflow | undefined;

  try {
    if (!requestNumber) {
      await test.step(`Investor: الخدمات → بدء الخدمة: ${data.serviceType}`, async () => {
        await investor.requests.open();
        await investor.requests.startNewRequest(data.serviceType);
        await licence.expectNewLoaded();
        await licence.wizard.expectActive(0);
      });

      await test.step(`Step 1 — معلومات الرخصة (${isIndividual ? 'individual' : 'company'} applicant: ${applicant})`, async () => {
        const info = await licence.applicantInfo();
        testInfo.annotations.push({ type: 'applicant info', description: `${applicant} → "${info.title}": ${info.lines.join(' · ')}` });
        if (isIndividual) {
          // The logged-in individual's personal details — with the national ID they logged in with.
          expect(info.title, 'An individual sees "بيانات الفرد", not company info').toBe('بيانات الفرد');
          expect(info.lines, 'Personal details').toEqual(expect.arrayContaining(['رقم الهوية الوطنية / الإقامة', 'الاسم الأول', 'اسم العائلة', 'الجنسية']));
          expect(info.lines, 'The national ID shown is the one used to log in').toContain(getCredentials(applicant).username);
        } else {
          expect(info.title, 'A company investor sees "معلومات الشركة"').toBe('معلومات الشركة');
        }
        const minerals = mineralsRun === 'all' ? (await licence.availableMinerals()).map((name) => ({ name, quantity: ALL_MINERALS_QUANTITY })) : mineralsRun;
        if (mineralsRun === 'all') {
          expect(minerals.length, 'The minerals list offers at least one mineral').toBeGreaterThan(0);
          testInfo.annotations.push({ type: 'all minerals', description: `${minerals.length}: ${minerals.map((m) => m.name).join(' | ')}` });
        }
        await licence.fillLicenceInformation({ ...data.step1, minerals }, data.attachment);
        expect(await licence.next()).toBe('موقع الرخصة');
        testInfo.annotations.push({ type: 'minerals', description: licence.quantities.map((m) => `${m.mineral} · ${m.quantity} t`).join(' | ') });
      });

      await test.step(`Step 2 — موقع الرخصة: ${SURPLUS_LOCATION_TYPES[locationType]} + licence location`, async () => {
        testInfo.annotations.push({ type: 'location type', description: `${locationType} (${SURPLUS_LOCATION_TYPES[locationType]})` });
        await licence.fillLocation(locationType, data.location, data.attachment);
        expect(await licence.next()).toBe('المرفقات');
      });

      await test.step('Step 3 — المرفقات → Step 4 — الشروط والأحكام → إرسال', async () => {
        await licence.fillAttachments(data.attachment);
        expect(await licence.next()).toBe('الشروط والأحكام');
        requestNumber = await licence.submitRetryingLocation(data.location);
        expect(requestNumber, 'Request number in the success dialog').toMatch(/^\d+$/);
      });
    }
    testInfo.annotations.push({ type: 'request', description: `${requestNumber}${existing ? ' (resumed)' : ' (new)'}` });
    workflow = new ApprovalWorkflow(investor, employee, requestNumber);

    await test.step(`Request ${requestNumber} is listed and submitted (not a draft)`, async () => {
      const status = await workflow!.requestStatus();
      testInfo.annotations.push({ type: 'status', description: status });
      expect(status, `Status of request ${requestNumber}`).not.toMatch(/مسودة/);
    });

    await test.step('Employee approvals ↔ investor tasks, until the request completes', async () => {
      const { handledTasks, finalStatus } = await workflow!.run();
      testInfo.annotations.push({ type: 'tasks handled', description: handledTasks.map((t) => `${t.side}: ${t.task} (${t.decision})`).join(' → ') || '(none)' });
      testInfo.annotations.push({ type: 'final status', description: finalStatus ?? '(none)' });
    });

    await test.step('Every payment verified, each with its own bill', async () => {
      const { bills } = workflow!.context;
      testInfo.annotations.push({ type: 'bills', description: bills.map((b) => `${b.task}: ${b.billId}`).join(' · ') || '(none)' });
      expect(new Set(bills.map((b) => b.billId)).size, 'Every payment used a different bill').toBe(bills.length);
      for (const bill of bills) expect(bill.verified, `Payment of bill ${bill.billId} was verified`).toBe(true);
    });
  } finally {
    if (licence.attempts.length) await testInfo.attach('location-attempts.json', { body: JSON.stringify(licence.attempts, null, 2), contentType: 'application/json' });
    if (workflow) await testInfo.attach('workflow-context.json', { body: JSON.stringify(workflow.context, null, 2), contentType: 'application/json' });
  }
});
