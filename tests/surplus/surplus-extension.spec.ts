import { expect, test } from '@fixtures/test';
import { EnvName, getEnvName, getRequestNumber, readVar, UserKey } from '@config/index';
import { SURPLUS_EXTENSION_TYPES, SurplusExtensionType, surplusExtensionData } from '@data/surplus-extension.data';
import { ApprovalWorkflow } from '@flows/approval-workflow.flow';

/**
 * Run settings for this file.
 *
 *   env           → environment this file runs on; overrides TEST_ENV. Only AUTHORISED_ENVS may run it
 *                   (it submits a real request and pays through the TEST payment utility); 'prod' is refused.
 *   request       → '' : the applicant submits a NEW extension request, then the approvals run on it;
 *                   '<number>' : skip the wizard and continue the approvals of that request. REQUEST_NUMBER overrides it.
 *   applicant     → who owns the licence: 'investor<N>' (company) or 'individual<N>' (Nafath). APPLICANT overrides it.
 *   employee      → employee who answers the employee tasks ('employee1', …).
 *   licence       → surplus licence to extend; '' = the most recent one offered. It is used only for RUN.applicant
 *                   (another applicant gets ''). LICENCE_NUMBER overrides it per run.
 *                   A licence with several minerals has an open issue on TEST (2026-11-26) — 20260950069 has 2
 *                   (رمل, حجر جيري — issued by request 78104).
 *   extensionType → 'unused' ("تمديد لكميات أو خامات سابقة غير مستغلة", default) or 'new' ("تمديد لكميات أو خامات
 *                   جديدة"). EXTENSION_TYPE overrides it per run:  $env:EXTENSION_TYPE="new"; npm run test:surplus:extension
 * Duration, unused quantity, new minerals and the attachment: src/data/surplus-extension.data.ts.
 */
const RUN: { env: EnvName; request: string; applicant: UserKey; employee: UserKey; licence: string; extensionType: SurplusExtensionType } = {
  env: 'test',
  request: '',
  applicant: 'investor3',
  employee: 'employee1',
  licence: '20260950069',
  extensionType: 'unused',
};

/** Environments where submitting real requests is allowed. */
const AUTHORISED_ENVS: readonly EnvName[] = ['test', 'uat'];

if (RUN.env === 'prod') throw new Error('surplus-extension.spec.ts must never run on PROD.');
process.env.TEST_ENV = RUN.env;
const applicant = (readVar('APPLICANT') ?? RUN.applicant) as UserKey;
if (!/^(investor|individual)\d+$/.test(applicant)) throw new Error(`APPLICANT must be investor<N> or individual<N>, got "${applicant}".`);
test.use({ investorUser: applicant, employeeUser: RUN.employee });

const extensionType = (readVar('EXTENSION_TYPE') ?? RUN.extensionType) as SurplusExtensionType;
if (!(extensionType in SURPLUS_EXTENSION_TYPES)) {
  throw new Error(`EXTENSION_TYPE must be one of ${Object.keys(SURPLUS_EXTENSION_TYPES).join(' | ')}, got "${extensionType}".`);
}
const licenceToExtend = readVar('LICENCE_NUMBER') ?? (applicant === RUN.applicant ? RUN.licence.trim() : '');

/**
 * "تمديد رخصة فائض خام" (Surplus Mineral Ores Extension) — the applicant extends an active surplus licence:
 *
 * Applicant submits (skipped when RUN.request / REQUEST_NUMBER is set):
 *   1. "الخدمات" → search the service → "بدء الخدمة" → 4-step wizard (Surplus_Mineral_Issuance, LicenseTypeId=28)
 *   2. معلومات الرخصة: the licence (its details and national address load from it), "مدة الرخصة", "نوع التمديد" with its
 *      quantities (unused quantity per licence mineral, or new minerals), 3 attachments, declarations
 *   3. موقع الرخصة: READ-ONLY — the original location, every control disabled, no upload, no map — just Next
 *   4. المرفقات (optional) → الشروط والأحكام (all mandatory) → "إرسال" → request number; the request is not a draft
 * Then the employee approvals ↔ applicant tasks (state-driven, as in the issuance) until the request completes.
 * Seen on TEST (78107, unused, licence 20260950069, 2026-11-26 — 7.2 min):
 *   employee  نظم المعلومات الجغرافية → مراجعة نظم المعلومات الجغرافية → مراجعة الطلب و نظم المعلومات الجغرافية
 *   applicant الدفع
 *   employee  مهمة الرقابة → تقييم المتطلبات الفنية → التقييم المالي (review only) → المراجعة العامة → المراجعة الأولية →
 *             التقييم النهائي → موافقة المستوى الاول / الثاني / الثالث
 *   applicant الدفع → مكتمل
 * Paid bills are kept in .workflow-state/<request>.json and never notified twice, so a resumed run is safe.
 *
 *   npm run test:surplus:extension
 *   $env:EXTENSION_TYPE="new"; npm run test:surplus:extension      ← new minerals instead of unused quantities
 *   $env:LICENCE_NUMBER="20260950069"; npm run test:surplus:extension
 *   $env:REQUEST_NUMBER="78110"; npm run test:surplus:extension     ← continue an existing request
 */
test(`Surplus mineral ores licence extension (${extensionType}): submit and approve @e2e`, async ({ investor, employee }, testInfo) => {
  test.setTimeout(120 * 60_000);
  test.skip(!AUTHORISED_ENVS.includes(getEnvName()), `Submits a real request — authorised on ${AUTHORISED_ENVS.join(', ')} only.`);
  const data = surplusExtensionData();
  const extension = investor.surplusExtension;
  const existing = readVar('REQUEST_NUMBER') ?? RUN.request.trim();
  let requestNumber = existing ? getRequestNumber(existing) : '';
  let workflow: ApprovalWorkflow | undefined;

  try {
    if (!requestNumber) {
      await test.step(`${applicant}: الخدمات → بدء الخدمة: ${data.serviceType}`, async () => {
        await investor.requests.open();
        await investor.requests.startNewRequest(data.serviceType);
        await extension.expectNewLoaded();
        await extension.wizard.expectActive(0);
      });

      await test.step(`Step 1 — معلومات الرخصة: licence, duration, ${SURPLUS_EXTENSION_TYPES[extensionType]}`, async () => {
        const { licence, details } = await extension.chooseLicence(licenceToExtend);
        testInfo.annotations.push({ type: 'licence', description: `${licence} — ${details.join(' · ')}` });
        const quantities = await extension.fillExtension(data, extensionType);
        expect(quantities.length, 'At least one mineral quantity entered').toBeGreaterThan(0);
        testInfo.annotations.push({ type: 'extension', description: `${SURPLUS_EXTENSION_TYPES[extensionType]} · ${data.duration}` });
        expect(await extension.next()).toBe('موقع الرخصة');
        testInfo.annotations.push({ type: 'quantities', description: quantities.map((q) => `${q.mineral} · ${q.quantity} t`).join(' | ') });
      });

      await test.step('Step 2 — موقع الرخصة is read-only (from the original licence)', async () => {
        const location = await extension.expectLocationReadOnly();
        testInfo.annotations.push({ type: 'location (read-only)', description: `${location.locationType || '(type)'} · ${location.coordinates} point(s) · ${location.controls} disabled control(s)` });
        expect(await extension.next()).toBe('المرفقات');
      });

      await test.step('Step 3 — المرفقات → Step 4 — الشروط والأحكام → إرسال', async () => {
        await extension.fillAttachments(data.attachment);
        expect(await extension.next()).toBe('الشروط والأحكام');
        requestNumber = await extension.acceptTermsAndSubmit();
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

    await test.step('Employee approvals ↔ applicant tasks, until the request completes', async () => {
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
    if (workflow) await testInfo.attach('workflow-context.json', { body: JSON.stringify(workflow.context, null, 2), contentType: 'application/json' });
  }
});
