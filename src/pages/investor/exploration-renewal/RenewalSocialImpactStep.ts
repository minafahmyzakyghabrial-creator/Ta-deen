import { SocialImpactStep } from '../exploration-license/SocialImpactStep';

/**
 * Step 5 "دراسة الأثر الاجتماعي" of the RENEWAL wizard — the issuance's "خطة الأثر الاجتماعي" blocks under a new
 * name (VERIFIED on REFACTOR, 2026-12-16, draft 78758: filled and saved with the issuance data).
 */
export class RenewalSocialImpactStep extends SocialImpactStep {
  override readonly name = 'دراسة الأثر الاجتماعي';
}
