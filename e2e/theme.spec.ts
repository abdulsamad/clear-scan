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
  await expect(page.locator('html')).not.toHaveClass(/theme-/); // the fade cleared up after itself
});
