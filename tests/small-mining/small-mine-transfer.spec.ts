import fs from 'fs';
import path from 'path';
import { Page } from '@playwright/test';
import { expect, test } from '@fixtures/test';
import { UserKey } from '@config/index';
import { ApprovalWorkflow, UnsupportedTaskError } from '@flows/approval-workflow.flow';
import { InvestorPortal } from '@pages/investor/InvestorPortal';
import { Bill, PaymentPage } from '@pages/investor/PaymentPage';
import { ToDoListPage } from '@pages/investor/ToDoListPage';
import { PaymentNotificationPage } from '@pages/test-utils/PaymentNotificationPage';
import { createLogger } from '@utils/logger';
import { trackServerActivity } from '@utils/os-waits';

/**
 * "تحويل رخصة منجم صغير" (small mine licence transfer) — transferor submits, pays, transferee + employee tasks → "مكتمل".
 *
 *   Transferor: Requests → طلب جديد → "تحويل رخصة منجم صغير" → /MiningLicense/TransferMiningRequestDetail?LicenseTypeId=17
 *     1 اختر الرخصة   licence (Virtual-Select whose dropbox never shows on TEST → setValue) + eligibility "مؤهل"
 *     2 تفاصيل التحويل transferee CR / unified number (company name auto-fills), declaration, reason → saves the draft
 *     3 الدفعة        "القبول" (non-refundable fee) → التالي → bill "رسوم إرسال النقل" 10000 → payment utility
 *   Then: transferee (To-Do) and employee tasks until the request is "مكتمل".
 *
 * RUN.request continues an existing request (draft or submitted); state in .workflow-state/msm-transfer-<licence>.json.
 *   npx playwright test tests/small-mining/small-mine-transfer.spec.ts
 */
const RUN: { licence: string; transfereeCR: string; reason: string; transferor: UserKey; transferee: UserKey; employee: UserKey; request: string } = {
  licence: '20260610086',
  transfereeCR: '1010250838',
  reason: 'بيع الترخيص',
  transferor: 'investor2',
  transferee: 'investor3',
  employee: 'employee1',
  request: '78478', // draft saved by the probe on 2026-12-03
};

process.env.TEST_ENV = 'test';
test.use({ investorUser: RUN.transferor, employeeUser: RUN.employee });

const log = createLogger('MsmTransfer');
const DUMPS = 'test-results-probe/msm-transfer-e2e';
const stateFile = path.resolve('.workflow-state', `msm-transfer-${RUN.licence}.json`);
interface State { requestNumber: string; bill?: Bill; transfereeTasks: { task: string; decision: string; at: string }[] }
const state: State = fs.existsSync(stateFile)
  ? JSON.parse(fs.readFileSync(stateFile, 'utf8'))
  : { requestNumber: RUN.request, transfereeTasks: [] };
const save = () => {
  fs.mkdirSync(path.dirname(stateFile), { recursive: true });
  fs.writeFileSync(stateFile, JSON.stringify(state, null, 2));
};

async function dump(page: Page, name: string): Promise<void> {
  fs.mkdirSync(DUMPS, { recursive: true });
  fs.writeFileSync(`${DUMPS}/${name}.txt`, await page.locator('body').innerText().catch(() => ''));
  fs.writeFileSync(`${DUMPS}/${name}.html`, await page.content().catch(() => ''));
  await page.screenshot({ path: `${DUMPS}/${name}.png`, fullPage: true }).catch(() => undefined);
  const fields = await page.locator('input:not([type=hidden]), select, textarea, button').evaluateAll((els) =>
    els.filter((e) => e.getClientRects().length > 0).map((e) => {
      const i = e as HTMLInputElement;
      return `${e.tagName}|${i.type ?? ''}|${e.id}|${(i.labels?.[0]?.textContent ?? '').trim()}|${(e.textContent ?? '').trim().slice(0, 50)}|${i.disabled ? 'disabled' : ''}`;
    }),
  );
  fs.writeFileSync(`${DUMPS}/${name}.fields.txt`, fields.join('\n'));
  log.info(`Dumped ${name} (${page.url()})`);
}

const home = (investor: InvestorPortal) => investor.page.goto(new URL('Redirect', investor.requests.urls.appBaseUrl).toString());

// ------------------------------------------------------------------ transferor wizard

async function waitForWizard(page: Page): Promise<void> {
  await page.waitForURL(/TransferMiningRequestDetail/, { timeout: 120_000 });
  const content = page.locator('[data-block="Navigation.WizardItem"]').first();
  for (let attempt = 1; attempt <= 2; attempt++) {
    if (await content.waitFor({ state: 'attached', timeout: 180_000 }).then(() => true, () => false)) break;
    if (attempt === 1) await page.reload();
  }
  await trackServerActivity(page).idle(2_000, 120_000);
}

const nextButton = (page: Page) => page.locator('button[id$="submitbtn2"]').filter({ visible: true }).first();

async function clickNext(page: Page): Promise<void> {
  await expect(nextButton(page)).toBeEnabled({ timeout: 60_000 });
  const act = trackServerActivity(page);
  await nextButton(page).click();
  await act.idle(2_000, 120_000);
  await page.waitForTimeout(2_000);
}

async function step1(page: Page): Promise<void> {
  const block = page.locator('[data-block="DropdownFilters.Licenses_DD_Mining_License_Transferer"]');
  const wrapper = block.locator('.vscomp-ele-wrapper').first();
  await expect(wrapper).toBeVisible({ timeout: 180_000 });
  const step = page.locator('[data-block="Transfer_MiningLicense.Transfer_Step_1"]');
  if (!(await step.innerText()).includes(RUN.licence)) {
    const options = page.locator(`[id="${await wrapper.getAttribute('aria-controls')}"] .vscomp-option`);
    await expect.poll(() => options.count(), { timeout: 120_000, message: 'Licence options never loaded' }).toBeGreaterThan(0);
    const option = options.filter({ hasText: RUN.licence }).first();
    if (!(await option.count())) throw new Error(`Licence ${RUN.licence} is not offered. Offered: ${(await options.allTextContents()).map((t) => t.trim()).join(', ')}`);
    const value = await option.getAttribute('data-value');
    const act = trackServerActivity(page);
    // The dropbox never becomes visible on TEST: set the value through the Virtual-Select API (fires the same change).
    await block.locator('.vscomp-ele').first().evaluate((el, v) => (el as unknown as { setValue: (x: string) => void }).setValue(v as string), value);
    await act.idle(2_000, 120_000);
  }
  await expect.poll(async () => (await step.innerText()).replace(/\s+/g, ' '), { timeout: 60_000, message: 'Eligibility "مؤهل"' }).toMatch(/الأهلية مؤهل/);
  log.info(`Step 1: licence ${RUN.licence} selected — eligibility "مؤهل"`);
  await clickNext(page);
}

async function step2(page: Page): Promise<void> {
  const cr = page.locator('input[id$="Input_TextVar"]');
  await expect(cr).toBeVisible({ timeout: 120_000 });
  if ((await cr.inputValue()).trim() !== RUN.transfereeCR) {
    const act = trackServerActivity(page);
    await cr.fill(RUN.transfereeCR);
    await cr.press('Tab');
    await act.idle(2_000, 120_000);
  }
  const company = page.locator('input[id$="Input_Transferee_CompanyName"]');
  await expect.poll(() => company.inputValue(), { timeout: 60_000, message: 'Transferee company name auto-filled' }).not.toBe('');
  log.info(`Step 2: transferee ${await company.inputValue()}`);
  await page.locator('input[id$="Step2_Approve_Trans_Process"]').check();
  await page.locator('select[id$="Dropdown2"]').selectOption({ label: RUN.reason });
  await trackServerActivity(page).idle(1_500, 60_000);
  const saved = page.waitForResponse((r) => /ActionSubmit_Mining_License_Transfer/.test(r.url()), { timeout: 120_000 }).catch(() => undefined);
  await clickNext(page);
  const id = await saved.then(async (r) => (r ? ((await r.json()).data?.License_Request_Id as string | undefined) : undefined)).catch(() => undefined);
  if (id && id !== '0') {
    if (state.requestNumber && state.requestNumber !== id) log.warn(`Saved as request ${id} (state had ${state.requestNumber})`);
    state.requestNumber = id;
    save();
  }
  log.info(`Step 2 saved — request ${state.requestNumber}`);
}

async function step3(page: Page): Promise<void> {
  const accept = page.locator('input[id$="RadioButton1-input"]');
  await expect(accept).toBeVisible({ timeout: 120_000 });
  await accept.check({ force: true });
  const calls: string[] = [];
  page.on('response', async (r) => {
    if (!r.url().includes('/screenservices/') || r.request().method() !== 'POST') return;
    calls.push(`${r.url().split('/screenservices/')[1]} ${(await r.text().catch(() => '')).slice(0, 600)}`);
  });
  await clickNext(page);
  // The submission answers with a dialog (request number + SADAD bill) — or a message; collect what shows.
  const dialog = page.getByRole('dialog').filter({ hasText: /سداد|رقم الطلب|بنجاح/ }).first();
  await dialog.waitFor({ timeout: 300_000 }).catch(() => undefined);
  const text = ((await dialog.innerText().catch(() => '')) || (await page.locator('body').innerText())).replace(/\s+/g, ' ');
  fs.mkdirSync(DUMPS, { recursive: true });
  fs.writeFileSync(`${DUMPS}/submit-calls.txt`, calls.join('\n'));
  await dump(page, 'transferor-after-submit');
  log.info(`Submit answer: ${text.slice(0, 400)}`);
  const billId = text.match(/سداد\s*#?\s*(\d{6,})/)?.[1];
  const rn = text.match(/رقم الطلب\s*#?\s*(\d+)/)?.[1];
  if (rn && rn !== state.requestNumber) {
    log.info(`Request number in the dialog: ${rn}`);
    state.requestNumber = rn;
  }
  if (billId) state.bill = { billId, amount: 10_000, description: 'رسوم إرسال النقل' };
  save();
  const back = dialog.getByText('العودة إلى الصفحة الرئيسية');
  if (await back.isVisible().catch(() => false)) await back.click();
}

async function submitTransferor(transferor: InvestorPortal): Promise<void> {
  const page = transferor.page;
  await home(transferor);
  if (state.requestNumber) {
    await page.goto(new URL(`/MiningLicense/TransferMiningRequestDetail?LicenseRequest_Id=${state.requestNumber}&Is_View=false&LicenseTypeId=17`, page.url()).toString());
  } else {
    await transferor.requests.open();
    await transferor.requests.startNewRequest('تحويل رخصة منجم صغير');
  }
  await waitForWizard(page);
  await dump(page, 'transferor-opened');
  // The draft may reopen on any step: handle whichever is shown, in order.
  if (await page.locator('[data-block="DropdownFilters.Licenses_DD_Mining_License_Transferer"]').isVisible()) await step1(page);
  if (await page.locator('input[id$="Input_TextVar"]').isVisible()) await step2(page);
  await step3(page);
}

// ------------------------------------------------------------------ transferee To-Do

async function transfereeTasks(transferee: InvestorPortal): Promise<{ todo: ToDoListPage; tasks: string[] }> {
  await home(transferee);
  const todo = new ToDoListPage(transferee.page);
  await todo.open();
  let tasks = await todo.search(state.requestNumber);
  if (!tasks.length) {
    await transferee.page.waitForTimeout(2_000);
    tasks = await todo.search(state.requestNumber);
  }
  return { todo, tasks: tasks.map((t) => t.taskType) };
}

async function payTransfereeTask(transferee: InvestorPortal, todo: ToDoListPage, task: string): Promise<string> {
  const page = transferee.page;
  await todo.openTask({ requestNumber: state.requestNumber, taskType: task });
  const payment = new PaymentPage(page);
  await payment.expectLoaded();
  const bill = await payment.bill();
  if (state.transfereeTasks.some((t) => t.decision.includes(bill.billId))) throw new Error(`Bill ${bill.billId} was already notified — not notifying twice.`);
  await payment.acknowledge();
  const utilityPage = await page.context().newPage();
  try {
    const utility = new PaymentNotificationPage(utilityPage);
    await utility.open();
    const result = await utility.notify(bill.billId, bill.amount, { setAmount: true });
    log.info(`Transferee bill ${bill.billId} (${bill.amount}) notified — ${result.response}`);
  } finally {
    await utilityPage.close();
  }
  await expect
    .poll(async () => (await transfereeTasks(transferee)).tasks.includes(task), { timeout: 20 * 60_000, intervals: [20_000], message: `"${task}" still listed after paying ${bill.billId}` })
    .toBe(false);
  return `paid ${bill.billId} (${bill.amount})`;
}

async function handleTransfereeTask(transferee: InvestorPortal, todo: ToDoListPage, task: string): Promise<void> {
  log.info(`Transferee To-Do: "${task}"`);
  let decision: string;
  if (/دفع|رسوم/.test(task)) decision = await payTransfereeTask(transferee, todo, task);
  else {
    await todo.openTask({ requestNumber: state.requestNumber, taskType: task });
    await transferee.page.waitForLoadState('domcontentloaded');
    await trackServerActivity(transferee.page).idle(2_000, 120_000).catch(() => undefined);
    await transferee.page.waitForTimeout(3_000);
    await dump(transferee.page, `transferee-${state.transfereeTasks.length + 1}`);
    throw new UnsupportedTaskError('transferee', task, `not automated yet — page dumped to ${DUMPS}`);
  }
  state.transfereeTasks.push({ task, decision, at: new Date().toISOString() });
  save();
}

// ------------------------------------------------------------------ test

test('Small mine licence transfer: submit, pay and complete @e2e', async ({ investor, employee, sessions }) => {
  test.setTimeout(4 * 60 * 60_000);
  const transferee = new InvestorPortal((await sessions.as(RUN.transferee)).page);
  log.info(`Licence ${RUN.licence}: ${RUN.transferor} → ${RUN.transferee} (CR ${RUN.transfereeCR}); request ${state.requestNumber || 'new'}`);

  let workflow = state.requestNumber ? new ApprovalWorkflow(investor, employee, state.requestNumber) : undefined;
  let status = workflow ? await workflow.requestStatus() : '';
  log.info(`Request ${state.requestNumber || '—'} status: "${status || 'none'}"`);
  if (!workflow || /مسودة/.test(status)) {
    await submitTransferor(investor);
    workflow = new ApprovalWorkflow(investor, employee, state.requestNumber);
    status = await workflow.requestStatus();
    log.info(`Request ${state.requestNumber} submitted — "${status}"`);
  }
  expect(status, 'Request left the draft').not.toMatch(/مسودة/);

  if (/بإنتظار الدفع|بانتظار الدفع/.test(status)) {
    if (!state.bill) throw new Error(`Request ${state.requestNumber} awaits payment but no bill was captured — see ${DUMPS}/transferor-after-submit.*`);
    await workflow.paySubmissionBill(state.bill, 'رسوم إرسال النقل');
  }

  // Employee + transferor tasks run through ApprovalWorkflow (short idle), transferee tasks in between.
  process.env.WORKFLOW_IDLE_MS = '90000';
  for (let round = 1; round <= 40; round++) {
    const { todo, tasks } = await transfereeTasks(transferee);
    if (tasks.length) {
      await handleTransfereeTask(transferee, todo, tasks[0]);
      continue;
    }
    const ctx = await workflow.run();
    log.info(`Round ${round}: status "${ctx.finalStatus}" — handled ${ctx.handledTasks.length} task(s) so far`);
    if (/مكتمل/.test(ctx.finalStatus ?? '')) break;
  }
  status = await workflow.requestStatus();
  log.info(`Final status of ${state.requestNumber}: "${status}"`);
  expect(status).toContain('مكتمل');
});
