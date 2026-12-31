// What the comparison's tests share: what a wide screen keeps in a menu, and a phone in a sheet or behind a button.

import { expect, type Locator } from '@playwright/test';

/** Switch what shows over the pages, from the menu it is in (ADR 72), and put the menu away again. */
export async function setOverlay(
  compare: Locator,
  name: 'Show text' | 'Text boxes' | 'Doubtful words',
  on = true,
): Promise<void> {
  const menu = compare.locator('.compare-more');
  await compare.locator('.compare-more-open').click();
  await expect(menu).toBeVisible();
  await menu.getByRole('checkbox', { name }).setChecked(on);
  await menu.press('Escape');
  await expect(menu).toBeHidden();
}

/** Type the file's own page number over the one shown. */
export async function goToPage(compare: Locator, page: number): Promise<void> {
  const box = compare.getByRole('textbox', { name: /^Go to page/ });
  await box.fill(String(page));
  await box.press('Enter');
}

/**
 * One finger over `on`, through these heights, `gap` ms apart. Plain events with their touches set: desktop
 * browsers don't all have, or let a page make, real ones.
 */
export const dragDown = (on: Locator, heights: number[], gap: number): Promise<void> =>
  on.evaluate(
    async (el, { heights, gap }) => {
      const send = (type: string, touches: { clientX: number; clientY: number }[]) =>
        el.dispatchEvent(Object.assign(new Event(type, { cancelable: true, bubbles: true }), { touches }));
      for (const [i, clientY] of heights.entries()) {
        if (i) await new Promise((resolve) => setTimeout(resolve, gap));
        send(i ? 'touchmove' : 'touchstart', [{ clientX: 180, clientY }]);
      }
      send('touchend', []);
    },
    { heights, gap },
  );
