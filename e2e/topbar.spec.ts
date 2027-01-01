import { expect, test } from '@playwright/test';

// The top bar's links and the small controls' feedback (ADR 39, 60).

test("Questions goes to the page's own questions without loading it again", async ({ page }) => {
  await page.goto('/?utm_source=polychat');
  await page.evaluate(() => document.body.setAttribute('data-kept', ''));
  await page.getByRole('link', { name: 'Questions' }).click();
  await expect(page.locator('#faq-title')).toBeInViewport();
  await expect(page.locator('body')).toHaveAttribute('data-kept', '');
});

test('Questions is not offered on a phone or where there are none', async ({ page }) => {
  const link = page.locator('.to-questions');
  await page.goto('/404.html');
  await expect(link).toBeHidden();
  await page.goto('/make-scanned-pdf-searchable/');
  await expect(link).toBeVisible();
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto('/');
  await expect(link).toBeHidden();
});

for (const reducedMotion of ['no-preference', 'reduce'] as const) {
  test(`a checkbox shows its check only when it is on, reduced motion: ${reducedMotion}`, async ({
    page,
  }) => {
    await page.emulateMedia({ reducedMotion });
    await page.goto('/');
    const box = page.locator('#force-ocr');
    const check = () =>
      box.evaluate((el) => {
        const { opacity, clipPath } = getComputedStyle(el, '::before');
        return `${opacity} ${/100%/.test(clipPath) ? 'covered' : 'open'}`;
      });
    const off = reducedMotion === 'reduce' ? '0 open' : '0 covered';
    await expect.poll(check).toBe(off);
    await box.check();
    await expect.poll(check).toBe('1 open');
    await box.uncheck();
    await expect.poll(check).toBe(off);
  });
}
