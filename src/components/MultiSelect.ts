import { expect, Locator } from '@playwright/test';
import { escapeRegExp } from '@utils/field-helper';
import { BaseComponent } from './BaseComponent';

/**
 * OutSystems UI "Dropdown Tags" (Virtual-Select) multi-select.
 *
 * VERIFIED on TEST (2026-10-26): root is `[role=combobox][aria-haspopup=listbox]` (.vscomp-ele-wrapper);
 * its options live in the element referenced by `aria-controls` (rendered elsewhere in the DOM);
 * Escape does NOT close it — clicking `.vscomp-toggle-button` again does.
 *
 * Construct it with the combobox element itself.
 */
export class MultiSelect extends BaseComponent {
  private async dropbox(): Promise<Locator> {
    const id = await this.root.getAttribute('aria-controls');
    if (!id) throw new Error('Multi-select has no aria-controls attribute.');
    return this.page.locator(`#${id}`);
  }

  private async setOpen(open: boolean): Promise<void> {
    // In fast/headless runs a toggle click can land while the list re-renders after a search and be
    // ignored: retry it, and when closing fall back to a click on an empty page corner (outside click).
    for (let attempt = 1; attempt <= 3; attempt++) {
      if ((await this.root.getAttribute('aria-expanded')) === String(open)) return;
      if (attempt === 3 && !open) await this.page.mouse.click(1, 1);
      else await this.root.locator('.vscomp-toggle-button').click();
      const done = await expect(this.root)
        .toHaveAttribute('aria-expanded', String(open), { timeout: 3_000 })
        .then(() => true, () => false);
      if (done) return;
    }
    await expect(this.root).toHaveAttribute('aria-expanded', String(open));
  }

  /** Values currently selected (empty when the placeholder is shown). */
  async selected(): Promise<string[]> {
    return this.root.evaluate((el) => {
      // The hidden input carries the selected value(s); empty means only the placeholder is shown.
      if (!el.querySelector<HTMLInputElement>('input.vscomp-hidden-input')?.value) return [];
      const shown = el.querySelector('.vscomp-value')?.textContent ?? '';
      return shown.split(',').map((t) => t.trim()).filter(Boolean);
    });
  }

  async options(): Promise<string[]> {
    await this.setOpen(true);
    const box = await this.dropbox();
    await box.locator('.vscomp-option').first().waitFor();
    const texts = (await box.locator('.vscomp-option').allInnerTexts()).map((t) => t.trim());
    await this.setOpen(false);
    return texts;
  }

  /**
   * EVERY option label, including those the virtualized list has not rendered: read from the Virtual-Select
   * instance on the element when it exposes one, otherwise by scrolling the open list to the end.
   */
  async allOptions(): Promise<string[]> {
    await this.setOpen(true);
    const box = await this.dropbox();
    await box.locator('.vscomp-option').first().waitFor({ timeout: 20_000 });
    const fromInstance = await this.root.evaluate((el) => {
      const vs = (el as unknown as { virtualSelect?: { options?: { label?: unknown }[] } }).virtualSelect;
      return (vs?.options ?? []).map((o) => String(o.label ?? '').trim()).filter(Boolean);
    });
    let labels = fromInstance;
    if (!labels.length) {
      const seen = new Set<string>();
      const scroller = box.locator('.vscomp-options-container').first();
      for (let i = 0; i < 200; i++) {
        const before = seen.size;
        for (const t of await box.locator('.vscomp-option').allInnerTexts()) if (t.trim()) seen.add(t.trim());
        const atEnd = await scroller.evaluate((s) => {
          s.scrollTop += s.clientHeight;
          return s.scrollTop + s.clientHeight >= s.scrollHeight - 1;
        });
        await this.page.waitForTimeout(150);
        if (atEnd && seen.size === before) break;
      }
      labels = [...seen];
    }
    await this.setOpen(false);
    return labels;
  }

  /**
   * Options whose text CONTAINS `text`, found through the search box (the list is virtualized, so options
   * outside the ~10 rendered ones are only reachable by search). The list is closed again afterwards.
   */
  async find(text: string): Promise<string[]> {
    await this.setOpen(true);
    const box = await this.dropbox();
    await box.locator('.vscomp-option').first().waitFor({ timeout: 20_000 });
    const search = box.locator('input.vscomp-search-input');
    if (await search.isVisible()) {
      await search.fill(text);
      await this.page.waitForTimeout(500);
    }
    const texts = (await box.locator('.vscomp-option').allInnerTexts()).map((t) => t.trim()).filter((t) => t.includes(text));
    if (await search.isVisible()) await search.fill('', { timeout: 2_000 }).catch(() => undefined);
    await this.setOpen(false);
    return texts;
  }

  /**
   * Tries the options in order (up to `max`) until one stays selected. For a list whose first option does not stick
   * (BMQ impacts popup › "المياه والمياه الجوفية" › "إجراءات التخفيف من الآثار", TEST 2026-12-08). Returns the kept one.
   */
  async selectAnyThatSticks(max = 6): Promise<string[]> {
    for (let i = 0; i < max; i++) {
      await this.setOpen(true);
      const box = await this.dropbox();
      if (!(await box.locator('.vscomp-option').first().waitFor({ timeout: 10_000 }).then(() => true, () => false))) break;
      const options = box.locator('.vscomp-option');
      if (i >= (await options.count())) break;
      const option = options.nth(i);
      const label = (await option.innerText()).trim();
      await option.scrollIntoViewIfNeeded().catch(() => undefined);
      await option.click();
      await this.setOpen(false);
      if ((await this.selected()).length) return [label];
    }
    await this.setOpen(false).catch(() => undefined);
    return [];
  }

  /** Selects the given options; with no labels, selects the first available option. */
  async select(labels: readonly string[] = []): Promise<string[]> {
    await this.setOpen(true);
    const box = await this.dropbox();
    // Options can arrive after the list opens (e.g. minerals load per category): reopen once if empty.
    const hasOptions = await box.locator('.vscomp-option').first().waitFor({ timeout: 10_000 }).then(() => true, () => false);
    if (!hasOptions) {
      await this.setOpen(false);
      await this.setOpen(true);
      await box.locator('.vscomp-option').first().waitFor({ timeout: 20_000 });
    }
    const picked: string[] = [];
    if (labels.length === 0) {
      const first = box.locator('.vscomp-option').first();
      picked.push((await first.innerText()).trim());
      await first.click();
    }
    const search = box.locator('input.vscomp-search-input');
    for (const label of labels) {
      // Whitespace-tolerant exact match (labels such as "أحجار الزينة: شيست و فيلايت" can carry doubled spaces).
      const pattern = label.trim().split(/\s+/).map(escapeRegExp).join('\\s+');
      const option = box.locator('.vscomp-option').filter({ hasText: new RegExp(`^\\s*${pattern}\\s*$`) });
      // The list is virtualized (~10 options rendered at a time): filter by search when not rendered — the whole
      // label first, then its part after ":" (the search does not always match a "group: name" label as a whole).
      const terms = [label.trim(), label.split(':').pop()!.trim()].filter((t, i, all) => t && all.indexOf(t) === i);
      for (const term of terms) {
        if ((await option.count()) > 0 || !(await search.isVisible())) break;
        await search.fill(term);
        await option.first().waitFor({ timeout: 5_000 }).catch(() => undefined);
      }
      if ((await option.count()) === 0) {
        const available = (await box.locator('.vscomp-option').allInnerTexts()).map((t) => t.trim());
        await this.setOpen(false);
        throw new Error(`Option "${label}" not found. Available: ${available.join(' | ')}`);
      }
      if (!((await option.first().getAttribute('class')) ?? '').includes('selected')) await option.first().click();
      picked.push(label);
      // A single-select closes itself on click, so the search box can vanish between the check and the fill.
      if (await search.isVisible()) await search.fill('', { timeout: 2_000 }).catch(() => undefined);
    }
    await this.setOpen(false);
    return picked;
  }
}
