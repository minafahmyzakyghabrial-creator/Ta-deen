import { expect, Locator, Page } from '@playwright/test';
import { trackServerActivity } from '@utils/os-waits';
import { BasePage } from '../BasePage';

/** Service titles carry stray spaces (" إصدار رخصة محجر مواد بناء", "تجديد رخصة الكشف "): compare them normalised. */
const norm = (s: string) => s.replace(/\s+/g, ' ').trim();

/**
 * Side menu "الخدمات" → /MiningPortal/Services (REFACTOR 2026-12-27). It replaces the Requests "طلب جديد" dialog:
 * the Requests screen no longer has that button.
 *
 *   - tabs "جميع الخدمات" / "المفضلة"; search box "ابحث باسم الخدمة" (type=search) + button "بحث";
 *   - a paged grid (26 services, 9 per page) of cards — data-block "Services.Service_item": title (…-TitleWrapper),
 *     category (…-DescriptionWrapper) and the button "بدء الخدمة" (…-StartButton), which opens the service's wizard.
 *
 * Flow given by the user: open the tab, search for the service, press "بدء الخدمة" on its card.
 */
export class ServicesPage extends BasePage {
  constructor(page: Page) {
    super(page, 'investor');
  }

  /**
   * The side menu entry — present on every investor screen of an environment that has the services catalogue.
   * The menu anchors (a.side-menu-links) have no link role, and the markup holds three "الخدمات" spans of which two are
   * hidden (0×0 — collapsed / mobile copies): take the visible one (REFACTOR 2026-12-27).
   */
  get menuItem(): Locator {
    return this.page
      .locator('a.side-menu-links span')
      .filter({ hasText: /^\s*الخدمات\s*$/ })
      .filter({ visible: true })
      .first();
  }

  get searchInput(): Locator {
    return this.page.getByPlaceholder('ابحث باسم الخدمة').filter({ visible: true });
  }

  get cards(): Locator {
    return this.page.locator('[data-block="Services.Service_item"]').filter({ visible: true });
  }

  /** Whether this environment shows the "الخدمات" side menu entry (checked without waiting long). */
  async isAvailable(timeout = 15_000): Promise<boolean> {
    return this.menuItem.waitFor({ state: 'visible', timeout }).then(() => true, () => false);
  }

  /** Opens the services screen from the side menu. */
  async open(): Promise<void> {
    await expect(this.menuItem).toBeVisible({ timeout: 60_000 });
    await this.menuItem.click();
    await this.page.waitForURL(/\/MiningPortal\/Services/i, { timeout: 150_000 });
    await expect(this.searchInput).toHaveCount(1, { timeout: 150_000 });
    await expect(this.cards.first()).toBeVisible({ timeout: 150_000 });
    await trackServerActivity(this.page).idle(1_000, 60_000).catch(() => undefined);
  }

  /** Card titles currently shown (normalised). */
  async titles(): Promise<string[]> {
    return (await this.cards.locator('[id$="-TitleWrapper"]').allInnerTexts()).map(norm);
  }

  /** Searches for `service` and presses "بدء الخدمة" on the card with exactly that title. */
  async startService(service: string): Promise<void> {
    const wanted = norm(service);
    const activity = trackServerActivity(this.page);
    await this.searchInput.fill(wanted);
    await this.page.getByRole('button', { name: 'بحث', exact: true }).filter({ visible: true }).first().click();
    await activity.idle(1_000, 60_000).catch(() => undefined);
    const card = this.cards.filter({ has: this.page.locator('[id$="-TitleWrapper"]', { hasText: wanted }) });
    let exact: Locator | undefined;
    await expect
      .poll(
        async () => {
          for (const c of await card.all()) {
            if (norm(await c.locator('[id$="-TitleWrapper"]').innerText()) === wanted) return !!(exact = c);
          }
          return false;
        },
        { timeout: 60_000, intervals: [1_000] },
      )
      .toBe(true)
      .catch(async () => {
        throw new Error(`Services: no card titled "${wanted}" after searching for it. Shown: ${(await this.titles()).join(' | ') || 'none'}.`);
      });
    // The click can land while the searched list re-renders: the wizard then opens, yet Playwright keeps retrying the
    // detached button until its timeout ("تجديد رخصة الكشف", REFACTOR 2026-12-27). Leaving the services screen is the
    // proof; the button is pressed once more only when the screen is still shown.
    const left = (u: URL) => !/\/MiningPortal\/Services/i.test(u.pathname);
    for (let attempt = 1; ; attempt++) {
      await exact!.locator('[id$="-StartButton"]').click({ timeout: 15_000 }).catch(() => undefined);
      const opened = await this.page.waitForURL(left, { timeout: 60_000, waitUntil: 'commit' }).then(() => true, () => false);
      if (opened) return;
      if (attempt >= 2) throw new Error(`Services: "بدء الخدمة" on "${wanted}" did not open the service (still on ${this.page.url()}).`);
    }
  }
}
