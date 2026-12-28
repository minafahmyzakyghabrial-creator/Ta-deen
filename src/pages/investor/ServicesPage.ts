import { expect, Locator, Page } from '@playwright/test';
import { BasePage } from '../BasePage';

/**
 * Investor "الخدمات" (Services) catalogue — /MiningPortal/Services. New requests start here, from the
 * "بدء الخدمة" (start service) button on the service's card (replaces Requests → "طلب جديد").
 *
 * VERIFIED on REFACTOR (2026-12-28):
 *   - a cookie banner (.cookie-consent-banner) covers the bottom of the page and intercepts clicks — it is CLOSED
 *     with its X (a.esnad-close), never accepted;
 *   - a "الشروط والأحكام" dialog (.terms-and-condition-popup) may open first: two checkboxes + "قبول";
 *   - tabs "جميع الخدمات" / "المفضلة", search box "ابحث باسم الخدمة" + "بحث" → "إجمالي العناصر: N";
 *   - a card = favourite star link · service name ("إصدار رخصة فائض خام") · category ("رخصة فائض خامات") ·
 *     <button> "بدء الخدمة";
 *   - the catalogue is EMPTY ("لا توجد نتائج لعرضها") for a user without the services permission (investor1).
 */
export class ServicesPage extends BasePage {
  constructor(page: Page) {
    super(page, 'investor');
  }

  get searchInput(): Locator {
    return this.page.getByPlaceholder('ابحث باسم الخدمة').filter({ visible: true });
  }

  get searchButton(): Locator {
    return this.page.getByRole('button', { name: 'بحث', exact: true }).filter({ visible: true });
  }

  get emptyState(): Locator {
    return this.page.getByText('لا توجد نتائج لعرضها').filter({ visible: true });
  }

  /** The card that names the service and holds a "بدء الخدمة" button. */
  card(serviceName: string): Locator {
    return this.page
      .locator('div')
      .filter({ has: this.page.getByText(serviceName, { exact: true }) })
      .filter({ has: this.startButtonsIn(this.page) })
      .last();
  }

  /** Matched by text: the button's label sits in a nested element and the role+name query did not find it (2026-12-28). */
  private startButtonsIn(scope: Page | Locator): Locator {
    return scope.locator('button, a').filter({ hasText: 'بدء الخدمة' });
  }

  async open(): Promise<void> {
    await this.page.goto(new URL('/MiningPortal/Services', this.page.url()).toString());
    await expect(this.page.getByRole('heading', { name: 'الخدمات' }).or(this.searchInput).first()).toBeVisible({ timeout: 60_000 });
    await this.closeCookieBanner();
    await this.acceptTermsIfShown();
  }

  /** Closes (never accepts) the cookie banner if it is shown. */
  async closeCookieBanner(): Promise<void> {
    const banner = this.page.locator('.cookie-consent-banner');
    const close = banner.locator('a:has(.esnad-close)');
    if (!(await close.waitFor({ state: 'visible', timeout: 10_000 }).then(() => true, () => false))) return;
    await close.click();
    await expect(banner).toBeHidden({ timeout: 10_000 });
  }

  /** The platform's "الشروط والأحكام" dialog: tick both declarations and "قبول". */
  async acceptTermsIfShown(): Promise<void> {
    const terms = this.page.getByRole('dialog').filter({ hasText: 'الشروط والأحكام' });
    if (!(await terms.waitFor({ state: 'visible', timeout: 10_000 }).then(() => true, () => false))) return;
    for (const box of await terms.getByRole('checkbox').all()) await box.check();
    await terms.getByRole('button', { name: 'قبول', exact: true }).click();
    await expect(terms).toBeHidden({ timeout: 30_000 });
  }

  /** Services → search the service → its card's "بدء الخدمة" → the service's new-request screen. */
  async startService(serviceName: string): Promise<void> {
    await this.open();
    await this.searchInput.fill(serviceName);
    await this.searchButton.click();
    const card = this.card(serviceName);
    const found = await card.waitFor({ state: 'visible', timeout: 60_000 }).then(() => true, () => false);
    if (!found) {
      const detail = (await this.emptyState.count())
        ? 'The catalogue is empty — does this user have the permission to see services?'
        : `Page text: ${(await this.page.locator('main, body').first().innerText()).replace(/\s+/g, ' ').slice(0, 1500)}`;
      throw new Error(`Service "${serviceName}" has no card with "بدء الخدمة" on the Services page. ${detail}`);
    }
    const servicesUrl = this.page.url();
    await this.startButtonsIn(card).first().click();
    await this.page.waitForURL((url) => url.toString() !== servicesUrl, { timeout: 120_000 });
  }
}
