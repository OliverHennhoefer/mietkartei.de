// Run against the local preview from .github/HOMEPAGE.md using the app's Playwright.
import { createRequire } from 'node:module';
import { after, test } from 'node:test';

const require = createRequire(new URL('../app/package.json', import.meta.url));
const { chromium, expect } = require('@playwright/test');
const browser = await chromium.launch({ executablePath: process.env.PLAYWRIGHT_CHROMIUM_PATH });
after(() => browser.close());

async function preview(t, options, path = '/') {
  const page = await browser.newPage(options);
  t.after(() => page.close());
  await page.goto(`http://127.0.0.1:${process.env.HOMEPAGE_PORT || 8002}${path}`);
  await page.evaluate(() => document.fonts.ready);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  return page;
}

for (const path of ['/', '/ratgeber/co2-kosten-aufteilen/']) {
  test(`the header on ${path} fits at 320 CSS pixels`, async (t) => {
    const page = await preview(t, { viewport: { width: 320, height: 764 } }, path);
    const header = page.getByRole('banner');
    await expect(header.locator('.brand img')).toBeVisible();
    await page.locator('.skip-link').focus();
    for (const name of ['mietkartei — Startseite', 'Anmelden', 'mietkartei auf GitHub']) {
      const link = header.getByRole('link', { name });
      await expect(link).toBeInViewport({ ratio: 1 });
      await page.keyboard.press('Tab');
      await expect(link).toBeFocused();
    }
  });
}

async function taskPreview(t, options) {
  const page = await preview(t, options);
  const features = page.locator('.features');
  await expect(features.getByRole('img')).toHaveCount(4);
  return { page, features };
}

for (const reducedMotion of ['no-preference', 'reduce']) {
  test(`keyboard navigation through yearly tasks with motion set to ${reducedMotion}`, async (t) => {
    const { page, features } = await taskPreview(t, { reducedMotion, viewport: { width: 1440, height: 490 } });
    const group = features.getByRole('group', { name: 'Zu einer Aufgabe springen' });
    const current = group.locator('[aria-current="step"]');
    await features.getByRole('link', { name: 'Mehr zur Nebenkostenabrechnung' }).focus();
    await expect(current).toHaveText('01 Abrechnung');
    for (const name of ['01 Abrechnung', '02 Bank', '03 Mietkonto', '04 Rendite']) {
      await page.keyboard.press('Tab');
      const button = group.getByRole('button', { name });
      await expect(button).toBeFocused();
      await expect(button).toBeInViewport({ ratio: 1 });
    }

    await page.keyboard.press('Enter');
    const heading = features.getByRole('heading', { name: 'Wissen, was am Ende übrig bleibt.' });
    await expect(heading).toBeFocused();
    await expect(heading).toBeInViewport({ ratio: 1 });
    await expect(current).toHaveText('04 Rendite');

    // Scrolling changes the current step without moving keyboard focus.
    await features.getByRole('article').nth(1).evaluate((step) => step.scrollIntoView({ block: 'center' }));
    await expect(current).toHaveText('02 Bank');
    await expect(heading).toBeFocused();

    await group.getByRole('button', { name: '01 Abrechnung' }).press('Space');
    await expect(features.getByRole('heading', { name: /Nebenkostenabrechnung/ })).toBeFocused();
    await page.keyboard.press('Tab');
    await expect(features.getByRole('link', { name: 'Mehr zur Nebenkostenabrechnung' })).toBeFocused();
  });
}

for (const [mode, options] of [
  ['on mobile', { viewport: { width: 390, height: 844 } }],
  ['without JavaScript', { javaScriptEnabled: false }]
]) {
  test(`yearly tasks ${mode} show inline screenshots and skip the buttons`, async (t) => {
    const { page, features } = await taskPreview(t, options);
    await expect(features.getByRole('button')).toHaveCount(0);
    await expect(features.locator('.features-stage')).toBeHidden();
    for (const image of await features.getByRole('img').all()) {
      expect((await image.boundingBox()).width).toBeGreaterThan(100);
    }
    await features.getByRole('link', { name: 'Mehr zur Nebenkostenabrechnung' }).focus();
    await page.keyboard.press('Tab');
    await expect(page.locator('.areas-more a')).toBeFocused();
  });
}
