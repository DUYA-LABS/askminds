// End-to-end journey against a running AskMinds loaded with the demo (npm run demo) after its run finished.
// Usage: BASE_URL=http://localhost:3000 AM_PASSWORD=... node test/e2e/journey.mjs   (SHOTS_DIR=... saves screenshots)
import { chromium } from 'playwright-core';
import { existsSync } from 'node:fs';

const BASE = process.env.BASE_URL ?? 'http://localhost:3000';
const PASSWORD = process.env.AM_PASSWORD;
if (!PASSWORD) throw new Error('Set AM_PASSWORD');
const CHROME = process.env.CHROME_PATH ?? ['C:/Program Files/Google/Chrome/Application/chrome.exe', '/usr/bin/google-chrome', '/usr/bin/chromium', '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'].find(existsSync);

const results = [];
const check = (name, ok, detail = '') => {
  results.push({ name, ok });
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? `  (${detail})` : ''}`);
};

const browser = await chromium.launch({ executablePath: CHROME, headless: true, args: ['--lang=en-US'] });
const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, deviceScaleFactor: process.env.SHOTS_DIR ? 2 : 1, locale: 'en-US' });
const page = await context.newPage();
const consoleErrors = [];
page.on('console', (m) => m.type() === 'error' && !/status of 401/.test(m.text()) && consoleErrors.push(m.text()));
page.on('pageerror', (e) => consoleErrors.push(e.message));
const shot = async (name) => process.env.SHOTS_DIR && page.screenshot({ path: `${process.env.SHOTS_DIR}/${name}.png` });
const overflow = async (label) => {
  const over = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
  check(`no sideways scrolling: ${label}`, over <= 1, `${over}px`);
};

try {
  await page.goto(BASE);
  await page.getByLabel('Email').fill('demo@example.com');
  await page.getByLabel('Password').fill(PASSWORD);
  await page.getByRole('button', { name: 'Sign in' }).click();
  await page.getByRole('heading', { name: 'Brands' }).waitFor();
  const card = page.locator('.brand-card').first();
  await card.waitFor();
  check('brands list shows the demo brand with a visibility figure', /ERPNext/.test(await card.innerText()) && /%/.test(await card.innerText()));
  await shot('brands');

  await card.click();
  await page.getByRole('heading', { name: 'ERPNext' }).waitFor();
  await page.locator('.stat').first().waitFor();
  check('overview shows visibility, position, answers and calls', (await page.locator('.stat').count()) === 4);
  check('model-knowledge results are labelled as such', await page.getByText(/learned in training/).isVisible());
  check('share of voice lists the competitors', /Odoo/.test(await page.locator('section', { hasText: 'Who gets named' }).innerText()));
  check('recommendations are shown', (await page.locator('.rec').count()) > 0);
  await shot('overview');

  await page.getByRole('tab', { name: 'Answers' }).click();
  await page.locator('table.matrix').waitFor();
  check('answers grid has every question', (await page.locator('table.matrix tbody tr').count()) === 6);
  await shot('answers');
  await page.locator('button.cell-yes').first().click();
  await page.getByRole('dialog', { name: 'Answer' }).waitFor();
  await page.locator('.answer').waitFor();
  check('answer viewer highlights tracked names', (await page.locator('.answer mark').count()) > 0);
  check('answer viewer labels the answer type', await page.getByText(/Model knowledge \(no live search\)|Live web search/).first().isVisible());
  await shot('answer');
  await page.keyboard.press('Escape');

  await page.getByRole('tab', { name: 'Setup' }).click();
  await page.getByLabel('Add questions (one per line)').fill('Is ERPNext good for retail shops?');
  await page.getByRole('button', { name: 'Add', exact: true }).click();
  await page.getByText('Is ERPNext good for retail shops?').waitFor();
  check('a question can be added', true);
  await page.locator('.questions li', { hasText: 'retail shops' }).getByRole('button', { name: 'Remove' }).click();
  await page.waitForFunction(() => !document.body.innerText.includes('Is ERPNext good for retail shops?'));
  check('a question can be removed', true);

  await page.getByRole('tab', { name: 'Website check' }).click();
  await page.getByRole('button', { name: /Check the website|Check again/ }).click();
  await page.locator('.checklist li').first().waitFor({ timeout: 60000 }).catch(() => {});
  const items = await page.locator('.checklist li').count();
  check('website check runs against the real site', items >= 6, `${items} checks`);
  await shot('website');

  const csv = await page.evaluate(async () => {
    const runs = await (await fetch('/api/brands/1/runs')).json();
    const id = runs.runs.find((r) => r.status !== 'running').id;
    return (await fetch(`/api/runs/${id}/export.csv`)).text();
  });
  check('CSV export has a row per answer', csv.trim().split('\n').length >= 7 && csv.includes('model knowledge'));

  await page.getByRole('link', { name: 'Settings' }).click();
  await page.getByRole('heading', { name: 'AI assistants' }).waitFor();
  const text = await page.locator('main').innerText();
  check('settings list the assistants', /model knowledge/.test(text));
  check('settings never show an API key', !/nvapi-|sk-[A-Za-z0-9]{8}/.test(text));

  await page.setViewportSize({ width: 360, height: 780 });
  await page.goto(`${BASE}/brands/1`);
  await page.locator('.stat').first().waitFor();
  await overflow('overview at 360px');
  if (process.env.SHOTS_DIR) await page.screenshot({ path: `${process.env.SHOTS_DIR}/phone.png`, fullPage: false });
  await page.goto(`${BASE}/brands/1?tab=setup`);
  await page.locator('.questions').first().waitFor();
  await overflow('setup at 360px');
  await page.goto(`${BASE}/`);
  await page.locator('.brand-card').first().waitFor();
  await overflow('brands at 360px');
  check('no errors in the browser console', consoleErrors.length === 0, consoleErrors.slice(0, 3).join(' | '));
} catch (e) {
  check('journey finished', false, e.message.split('\n')[0]);
  await page.screenshot({ path: 'journey-failure.png', fullPage: true }).catch(() => {});
} finally {
  await browser.close();
}
const failed = results.filter((r) => !r.ok);
console.log(`\n${results.length - failed.length}/${results.length} checks passed`);
process.exit(failed.length ? 1 : 0);
