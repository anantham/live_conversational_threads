// Test intent (../../../tests/intent/viewer-exploration.md, "The Graph and Discussion menu's rows"): what a reader
// sees in "More options". jsdom has no layout, so only a browser can check it: every row's icon and label start on
// the same two lines at the same size, and an arrow points right while its row is closed and down while it is open.
// A synthetic map, opened as a file; siteApi.js fails any request the Site does not make itself.
import { test, expect } from '@playwright/test';
import { fileURLToPath } from 'node:url';
import { mockSiteApi } from './siteApi.js';

const MAP = fileURLToPath(new URL('../e2e/fixtures/macro-overview.threads', import.meta.url));
const VIEWS = ['Graph', 'Discussion'];
const SIZES = [['desktop', 1280, 800], ['phone', 375, 812]];
const menu = page => page.locator('details:has(> summary[aria-label="More options"])');
const row = (page, name) => menu(page).locator('summary').filter({ hasText: name });

/** Open the map and one view's menu. */
async function openMenu(page, view) {
  const site = await mockSiteApi(page);
  await page.goto('/view');
  await page.locator('input[type="file"]').first().setInputFiles(MAP);
  const current = page.getByRole('button', { name: /^Current view:/ });
  const more = page.locator('summary[aria-label="More options"]');
  await expect(more).toBeVisible({ timeout: 15000 });
  if (!(await current.count())) { // Landscape has another menu; its first item leaves for Graph
    await more.click();
    await page.getByRole('button', { name: 'Current view: Landscape. Switch to Graph view.' }).click();
  }
  for (let press = 0; press < 4 && !(await current.getAttribute('aria-label')).startsWith(`Current view: ${view}.`); press += 1) await current.click();
  await expect(current).toHaveAttribute('aria-label', new RegExp(`^Current view: ${view}\\.`));
  await more.click();
  await expect(row(page, 'Card details')).toBeVisible();
  return site;
}

/** Until no arrow is still turning: one half turned is neither right nor down, and its box is wider than the icon. */
const settle = page => menu(page).evaluate(async node => {
  for (let frame = 0; frame < 2; frame += 1) await new Promise(requestAnimationFrame);
  await Promise.all(node.getAnimations({ subtree: true }).map(animation => animation.finished.catch(() => {})));
});

/** Where each row's icon and label start, in px from the menu's own left edge, and the label's size. */
async function rows(page) {
  await settle(page);
  return menu(page).evaluate(node => {
    const panel = node.querySelector(':scope > div'), left = panel.getBoundingClientRect().left;
    const at = item => Math.round((item.getBoundingClientRect().left - left) * 10) / 10;
    return [...panel.querySelectorAll('button, summary')].filter(item => item.querySelector('svg')).map(item => {
      const label = item.querySelector('span');
      return { row: label.textContent, icon: at(item.querySelector('svg')), label: at(label), size: getComputedStyle(label).fontSize };
    });
  });
}

/** Which way each row's arrow points: the drawn chevron is taller than wide when it points right, wider when down. */
async function arrows(page) {
  await settle(page);
  const points = name => row(page, name).locator('svg path').first().evaluate(path => {
    const { width, height } = path.getBoundingClientRect();
    return width < height ? 'right' : 'down';
  });
  return [await points('Card details'), await points('Artifact details')];
}

for (const view of VIEWS) for (const [name, width, height] of SIZES) {
  test(`${view} menu at ${name} width: every row lines up`, async ({ page }) => {
    await page.setViewportSize({ width, height });
    const site = await openMenu(page, view);
    const seen = await rows(page);
    expect(seen.map(item => item.row)).toEqual(['Download transcript', 'Focus graph', 'Library', 'Open another file', 'Card details', 'Artifact details']);
    const [first] = seen;
    expect(seen).toEqual(seen.map(item => ({ row: item.row, icon: first.icon, label: first.label, size: first.size })));
    await row(page, 'Artifact details').click(); // what it opens starts under its label
    const text = await menu(page).getByText('Saved on this device').boundingBox();
    expect(text.x).toBeCloseTo((await row(page, 'Artifact details').locator('span').boundingBox()).x, 1);
    await site.expectClean();
  });

  test(`${view} menu at ${name} width: an arrow follows its own row`, async ({ page }) => {
    await page.setViewportSize({ width, height });
    const site = await openMenu(page, view);
    expect(await arrows(page)).toEqual(['right', 'right']);
    await row(page, 'Card details').click();
    await expect(menu(page).getByRole('checkbox', { name: 'duration' })).toBeVisible();
    expect(await arrows(page)).toEqual(['down', 'right']);
    await row(page, 'Artifact details').click();
    await expect(menu(page).getByText('Saved on this device')).toBeVisible();
    expect(await arrows(page)).toEqual(['down', 'down']);
    await row(page, 'Card details').click();
    expect(await arrows(page)).toEqual(['right', 'down']);
    await site.expectClean();
  });
}
