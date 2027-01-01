import { expect, test } from '@playwright/test';

// The top bar's theme button (ADR 56, 58).

const theme = () => document.documentElement.dataset.theme ?? 'auto';
const stored = () => localStorage.getItem('ui-theme');

test('the theme button switches, is remembered, and switches back to following the system', async ({
  page,
}) => {
  await page.emulateMedia({ colorScheme: 'light' });
  await page.goto('/');
  const body = page.locator('body');
  await expect(body).toHaveCSS('background-color', 'rgb(243, 244, 248)');

  await page.getByRole('button', { name: 'Switch to dark theme' }).click();
  await expect(body).toHaveCSS('background-color', 'rgb(11, 12, 16)');
  await expect(page.getByRole('button', { name: 'Switch to light theme' })).toBeVisible();
  expect(await page.evaluate(stored)).toBe('dark');

  await page.reload();
  await expect(body).toHaveCSS('background-color', 'rgb(11, 12, 16)');

  // Light is what the system asks for: nothing is stored, and the page follows the system again.
  await page.getByRole('button', { name: 'Switch to light theme' }).click();
  await expect(body).toHaveCSS('background-color', 'rgb(243, 244, 248)');
  expect(await page.evaluate(stored)).toBeNull();
  await page.emulateMedia({ colorScheme: 'dark' });
  await expect(body).toHaveCSS('background-color', 'rgb(11, 12, 16)');
  await expect(page.getByRole('button', { name: 'Switch to light theme' })).toBeVisible();
});

test('pressing the theme button again during the fade is not lost', async ({ page }) => {
  await page.emulateMedia({ colorScheme: 'light' });
  await page.goto('/');
  const box = await page.locator('#theme-toggle').boundingBox();
  if (!box) throw new Error('no theme button');
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  for (let i = 0; i < 3; i++) {
    await page.mouse.down();
    await page.mouse.up();
    await page.waitForTimeout(60);
  }
  await expect.poll(() => page.evaluate(theme)).toBe('dark');
  await expect(page.locator('html')).not.toHaveClass(/theme-(fading|switching)/); // cleared up after itself
  await page.mouse.move(box.x - 200, box.y + 200);
  await expect(page.locator('html')).not.toHaveClass(/theme-hovered/);
});

test('holding Enter on the theme button switches once, instead of flashing the page', async ({ page }) => {
  await page.emulateMedia({ colorScheme: 'light' });
  await page.goto('/');
  await page.locator('#theme-toggle').focus();
  // Down again without coming up is a repeat, as from a held key. An even number of presses, so
  // counting each would end on the theme it began with.
  for (let i = 0; i < 6; i++) await page.keyboard.down('Enter');
  await page.keyboard.up('Enter');
  await expect.poll(() => page.evaluate(theme)).toBe('dark');
  await expect(page.locator('html')).not.toHaveClass(/theme-/);
  expect(await page.evaluate(theme)).toBe('dark');
  await page.keyboard.press('Enter'); // a new press still works
  await expect.poll(() => page.evaluate(theme)).toBe('auto');
});

test('a theme picked on the home page holds on a guide, from before it is drawn, and can be changed there', async ({
  page,
}) => {
  await page.emulateMedia({ colorScheme: 'light' });
  await page.goto('/');
  await page.getByRole('button', { name: 'Switch to dark theme' }).click();
  // What the page has when its body starts: the boot script has run, the button's code has not.
  await page.addInitScript(() => {
    new MutationObserver((_, observer) => {
      if (!document.body) return;
      observer.disconnect();
      document.documentElement.dataset.first = document.documentElement.dataset.theme ?? 'none';
    }).observe(document, { childList: true, subtree: true });
  });
  await page.goto('/ocr-hindi-pdf/');
  await expect(page.locator('html')).toHaveAttribute('data-first', 'dark');
  await expect(page.locator('body')).toHaveCSS('background-color', 'rgb(11, 12, 16)');

  await page.getByRole('button', { name: 'Switch to light theme' }).click();
  await expect(page.locator('body')).toHaveCSS('background-color', 'rgb(243, 244, 248)');
  await page.goto('/');
  await expect(page.locator('body')).toHaveCSS('background-color', 'rgb(243, 244, 248)');
});
