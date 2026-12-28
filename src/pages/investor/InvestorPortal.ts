import { Page } from '@playwright/test';
import { InvestorHomePage } from './InvestorHomePage';
import { InvestorLoginPage } from './InvestorLoginPage';
import { RequestsPage } from './RequestsPage';
import { ServicesPage } from './ServicesPage';
import { ExplorationLicensePage } from './exploration-license/ExplorationLicensePage';
import { ExplorationRenewalPage } from './exploration-renewal/ExplorationRenewalPage';
import { PublicProjectLicensePage } from './public-projects/PublicProjectLicensePage';
import { PublicProjectExtensionPage } from './public-projects/PublicProjectExtensionPage';
import { SmallMiningLicensePage } from './small-mining/SmallMiningLicensePage';
import { BmqLicensePage } from './bmq/BmqLicensePage';
import { SurplusLicensePage } from './surplus/SurplusLicensePage';
import { SurplusExtensionPage } from './surplus/SurplusExtensionPage';

/**
 * Entry point to every Investor page object for ONE user session.
 * Tests use `investor.home`, `investor.requests`, ... instead of `new XPage(page)`.
 *
 * Add new investor screens as getters here (e.g. `get newLicenseApplication()`).
 */
export class InvestorPortal {
  constructor(readonly page: Page) {}

  get login() {
    return new InvestorLoginPage(this.page);
  }
  get home() {
    return new InvestorHomePage(this.page);
  }
  get requests() {
    return new RequestsPage(this.page);
  }
  /** Side menu "الخدمات" — the services catalogue where new requests start (search → "بدء الخدمة"). */
  get services() {
    return new ServicesPage(this.page);
  }
  get explorationLicense() {
    return new ExplorationLicensePage(this.page);
  }
  /** "تجديد رخصة الكشف" — the exploration wizard opened with LicenseTypeId=3. */
  get explorationRenewal() {
    return new ExplorationRenewalPage(this.page);
  }
  get publicProjectLicense() {
    return new PublicProjectLicensePage(this.page);
  }
  get smallMiningLicense() {
    return new SmallMiningLicensePage(this.page);
  }
  /** "إصدار رخصة تعدين" — the same Licenses_MSM wizard as the small mine licence (In_LicenseType=8 instead of 13). */
  get miningLicense() {
    return new SmallMiningLicensePage(this.page);
  }
  /** "إصدار رخصة محجر مواد بناء" — Licenses_BMQ wizard (In_LicenseType=12), built on the small mine page object. */
  get bmqLicense() {
    return new BmqLicensePage(this.page);
  }
  get publicProjectExtension() {
    return new PublicProjectExtensionPage(this.page);
  }
  /** "إصدار رخصة فائض خام" — New Surplus Mineral Ores License. */
  get surplusLicense() {
    return new SurplusLicensePage(this.page);
  }
  /** "تمديد رخصة فائض خام" — Surplus Mineral Ores Extension. */
  get surplusExtension() {
    return new SurplusExtensionPage(this.page);
  }
}
