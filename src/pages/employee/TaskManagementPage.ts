import { expect, Locator, Page } from '@playwright/test';
import { RowActionMenu } from '@components/RowActionMenu';
import { createLogger } from '@utils/logger';
import { waitForScreenService } from '@utils/os-waits';
import { BasePage } from '../BasePage';
import { readNumber } from '@config/index';
import { TaskResponsePage } from './TaskResponsePage';

const log = createLogger('Employee');

export interface EmployeeTask {
  readonly requestNumber: string;
  readonly taskType: string;
  readonly status: string;
  readonly assignee: string;
}

/** Task statuses that still need work (VERIFIED on TEST): جديد = new, قيد التنفيذ = in progress. */
export const OPEN_TASK_STATUSES = ['جديد', 'قيد التنفيذ'];

/**
 * Employee "إدارة المهام" (Task Management) — /SharedServices_TaskManagement/TaskManagement.
 *
 * VERIFIED on TEST (2026-10-26, request 76103):
 *   - reached from the side menu entry "إدارة المهام" (not visible on UAT → opened by URL);
 *   - one tab per area (الرخص, المخالفات, …), each with its own table — the Licenses tab's
 *     table is the first one, and all tables are in the DOM at once;
 *   - search: the "البحث(n)" toggle reveals a panel with placeholder "رقم الطلب" + button
 *     "البحث" (server action License_Task_List/DataActionGetData);
 *   - cells carry data-header: رقم الطلب, نوع المهمة (with a trailing space), الحالة, مسند الى, الإجراء;
 *   - row menu: إسناد إلى (assign) → dialog radios "لي" / "آخرون" + "حفظ"
 *     (ActionAssign_Self_On_Click, toast "تم إسناد المهمة بنجاح"); once assigned it offers
 *     إلغاء الإسناد; "الرد على الطلب" (respond) is a link only when assigned and opens a NEW TAB.
 */
export class TaskManagementPage extends BasePage {
  constructor(page: Page) {
    super(page, 'employee');
  }

  private get table(): Locator {
    return this.page.locator('table').first();
  }

  private get searchInput(): Locator {
    return this.page.getByPlaceholder('رقم الطلب', { exact: true }).first();
  }

  /**
   * REFACTOR (2026-12-16): the task list fell to OutSystems' error page ("_error.html", "RELOAD") — once as a
   * net::ERR_ABORTED navigation (/MiningInternal/_error.html), once AFTER the page had opened
   * (/SharedServices_TaskManagement/_error.html). So the whole load (navigation + table) is retried
   * TASK_PAGE_ATTEMPTS times (default 5) after a growing pause (15 s, 30 s…): the page's RELOAD when it shows,
   * otherwise the task-list URL again.
   */
  async open(): Promise<void> {
    if (/\/TaskManagement(\?|$)/.test(this.page.url()) && (await this.table.count()) > 0) return;
    const attempts = readNumber('TASK_PAGE_ATTEMPTS', 5);
    const reload = this.page.getByRole('button', { name: 'RELOAD' }).or(this.page.getByText('RELOAD', { exact: true })).first();
    for (let attempt = 1; ; attempt++) {
      let failure: string | undefined;
      try {
        if (!/\/TaskManagement(\?|$)/.test(this.page.url())) {
          // TEST shows "إدارة المهام" in the side menu; on UAT (2026-10-27) it is hidden inside a collapsed
          // group, so open the page by its URL when the entry is not visible.
          const menuEntry = this.page.getByText('إدارة المهام', { exact: true }).filter({ visible: true }).first();
          if (attempt === 1 && (await menuEntry.isVisible())) await menuEntry.click();
          else await this.page.goto(this.taskListUrl);
          await this.page.waitForURL(/\/TaskManagement(\?|$)|_error\.html/, { timeout: 150_000 });
        }
        await this.table.or(reload).first().waitFor({ state: 'attached', timeout: 150_000 });
        if ((await this.table.count()) > 0 && !/_error\.html/.test(this.page.url())) return;
        failure = `the app showed its error page (${this.page.url()})`;
      } catch (e) {
        failure = (e as Error).message.split('\n')[0];
      }
      if (attempt >= attempts) throw new Error(`Task list did not open after ${attempts} attempts — ${failure}`);
      const pause = 15_000 * attempt;
      console.warn(`[Employee] Task list did not open (${failure}) — retrying in ${pause / 1000}s, attempt ${attempt + 1}/${attempts}`);
      await this.page.waitForTimeout(pause);
      if (await reload.isVisible().catch(() => false)) {
        await reload.click().catch(() => undefined);
        await this.page.waitForLoadState('load').catch(() => undefined);
      } else {
        await this.page.goto(this.taskListUrl).catch(() => undefined);
      }
    }
  }

  private get taskListUrl(): string {
    return new URL('/SharedServices_TaskManagement/TaskManagement', this.page.url()).toString();
  }

  rows(requestNumber: string): Locator {
    return this.table.locator('tbody tr').filter({
      has: this.page.locator('td[data-header="رقم الطلب"]', { hasText: new RegExp(`^\\s*${requestNumber}\\s*$`) }),
    });
  }

  /** Searches the Licenses tab by exact request number and returns its tasks. */
  async search(requestNumber: string): Promise<EmployeeTask[]> {
    // Read-only, so a lost reply is retried once on a reloaded page: TEST once never answered the search for 45 s
    // (request 77930, 2026-11-23) although the same search had worked seconds before.
    for (let attempt = 1; ; attempt++) {
      try {
        await this.runSearch(requestNumber);
        break;
      } catch (error) {
        if (attempt >= 2 || !(error instanceof Error) || error.name !== 'TimeoutError') throw error;
        log.warn(`Task search for ${requestNumber} got no reply (${error.message.split('\n')[0]}) — reloading and retrying once`);
        await this.page.reload();
      }
    }
    const rows = this.rows(requestNumber);
    const tasks: EmployeeTask[] = [];
    for (let i = 0; i < (await rows.count()); i++) tasks.push(await this.read(rows.nth(i), requestNumber));
    return tasks;
  }

  private async runSearch(requestNumber: string): Promise<void> {
    await this.open();
    if (!(await this.searchInput.isVisible())) await this.page.getByText(/^البحث\(\d+\)/).first().click();
    await this.searchInput.fill(requestNumber);
    // TEST sometimes drops the search ("The connection has timed out" toast, no response; seen 2026-12-03 on 78429) — retry
    // the click here; search() additionally reloads the page and retries once when the reply never comes.
    for (let attempt = 1; ; attempt++) {
      try {
        await this.clickAndWaitForServer(this.page.getByRole('button', { name: 'البحث', exact: true }).filter({ visible: true }).first(), {
          action: 'License_Task_List/DataActionGetData',
        });
        break;
      } catch (e) {
        if (attempt >= 3 || !(e instanceof Error) || !/Timeout/i.test(e.message)) throw e;
      }
    }
  }

  private async read(row: Locator, requestNumber: string): Promise<EmployeeTask> {
    const cell = async (header: string) => (await row.locator(`td[data-header^="${header}"]`).first().innerText()).trim();
    return { requestNumber, taskType: await cell('نوع المهمة'), status: await cell('الحالة'), assignee: await cell('مسند الى') };
  }

  private row(task: EmployeeTask): Locator {
    return this.rows(task.requestNumber).filter({
      has: this.page.locator('td[data-header^="نوع المهمة"]', { hasText: task.taskType }),
    });
  }

  protected menu(task: EmployeeTask): RowActionMenu {
    return new RowActionMenu(this.row(task).first().locator('td[data-header="الإجراء"]'));
  }

  /** Assigns the task to the logged-in employee unless it is already assigned. Returns the assignee. */
  async assignToSelf(task: EmployeeTask): Promise<'assigned' | 'already assigned'> {
    const menu = this.menu(task);
    if (!(await menu.has('إسناد إلى'))) return 'already assigned';
    await menu.click('إسناد إلى');
    const dialog = this.page.getByRole('dialog').last();
    await expect(dialog).toBeVisible();
    // The row menu's balloon can stay open over the dialog and cover "لي" ("… subtree intercepts pointer events", TEST 77930,
    // 2026-11-23; UAT request 9645, 2026-11-22): move the pointer away so the hover menu closes; clickThrough() dispatches
    // the click to the label if something still covers it.
    await this.page.mouse.move(1, 1);
    await this.clickThrough(dialog.locator('label').filter({ hasText: /^\s*لي\s*$/ }).first());
    await expect(dialog.getByRole('radio', { name: 'لي' })).toBeChecked();
    const save = dialog.getByRole('button', { name: 'حفظ', exact: true });
    const saved = waitForScreenService(this.page, { action: 'ActionAssign_Self' });
    await this.clickThrough(save);
    await saved;
    await expect(this.row(task).first().locator('td[data-header="الحالة"]')).toHaveText(/قيد التنفيذ/);
    return 'assigned';
  }

  /** Clicks `target`; when something stays on top of it (a leftover menu balloon), dispatches the click to it instead. */
  private async clickThrough(target: Locator): Promise<void> {
    try {
      await target.click({ timeout: 5_000 });
    } catch (error) {
      if (!(error instanceof Error) || error.name !== 'TimeoutError') throw error;
      log.warn('Something covers the assign dialog — clicking the control directly');
      await target.dispatchEvent('click');
    }
  }

  /** "الرد على الطلب" — opens the task's response page in a new tab. */
  async openResponse(task: EmployeeTask): Promise<TaskResponsePage> {
    const popup = this.page.context().waitForEvent('page', { timeout: 150_000 });
    await this.menu(task).click('الرد على الطلب');
    const page = await popup;
    const response = new TaskResponsePage(page);
    await response.expectLoaded(task.requestNumber);
    return response;
  }
}
