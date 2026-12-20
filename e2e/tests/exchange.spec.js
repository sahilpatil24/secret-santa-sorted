import { test, expect } from '@playwright/test';

const NAMES = ['Asha', 'Ravi', 'Mira', 'Kabir'];

async function signIn(browser, name) {
  const page = await (await browser.newContext()).newPage();
  await page.goto('/');
  await page.getByLabel('Your name').fill(name);
  await page.getByRole('button', { name: 'Continue' }).click();
  await expect(page.getByRole('heading', { name: 'Your exchanges' })).toBeVisible();
  return page;
}

test('four friends run an exchange; each opens only their own gift and nobody draws a forbidden pair', async ({ browser }) => {
  const pages = {};
  for (const n of NAMES) pages[n] = await signIn(browser, n);

  // Asha starts the exchange.
  const asha = pages.Asha;
  await asha.getByRole('link', { name: 'Start an exchange' }).click();
  await asha.getByLabel('Name of the exchange').fill('Winter 2026');
  await asha.getByRole('button', { name: 'Create exchange' }).click();
  await expect(asha.getByRole('heading', { name: 'Winter 2026' })).toBeVisible();
  const code = (await asha.locator('.joincode').textContent()).trim();
  expect(code).toMatch(/^[A-Z2-9]{6}$/);

  // Friends join with the invite link.
  for (const n of NAMES.slice(1)) {
    await pages[n].goto(`/#/join/${code}`);
    await pages[n].getByRole('button', { name: 'Join' }).click();
    await expect(pages[n].getByRole('heading', { name: 'Winter 2026' })).toBeVisible();
  }
  await expect(asha.getByText('People (4)')).toBeVisible();

  // A rule, then the draw.
  await asha.locator('#a').selectOption({ label: 'Asha' });
  await asha.locator('#b').selectOption({ label: 'Ravi' });
  await asha.getByRole('button', { name: 'Add rule' }).click();
  await expect(asha.getByText('Asha and Ravi cannot draw each other')).toBeVisible();
  await asha.getByRole('button', { name: 'Run the draw' }).click();
  await asha.getByRole('button', { name: 'Confirm: draw now' }).click();
  await expect(asha.getByText('The draw is done')).toBeVisible();

  // Everyone opens their own gift. The name is hidden until they open it.
  const drawn = {};
  for (const n of NAMES) {
    const p = pages[n];
    await p.reload();
    await p.getByRole('link', { name: 'Open my gift' }).click();
    await expect(p.locator('.revealed')).toBeHidden();
    await p.getByRole('button', { name: 'Open your gift' }).click();
    const line = await p.locator('.recipient').textContent();
    drawn[n] = line.replace('You are buying for ', '').trim();
  }
  expect(new Set(Object.values(drawn)).size).toBe(4);
  for (const n of NAMES) expect(drawn[n]).not.toBe(n);
  expect(drawn.Asha).not.toBe('Ravi');
  expect(drawn.Ravi).not.toBe('Asha');

  // The match survives a reload.
  await pages.Mira.reload();
  await pages.Mira.getByRole('button', { name: 'Open your gift' }).click();
  await expect(pages.Mira.locator('.recipient')).toContainText(drawn.Mira);
});

test('the organizer can delete the exchange and it disappears for everyone', async ({ browser }) => {
  const asha = await signIn(browser, 'Asha');
  await asha.getByRole('link', { name: 'Start an exchange' }).click();
  await asha.getByLabel('Name of the exchange').fill('Temporary');
  await asha.getByRole('button', { name: 'Create exchange' }).click();
  await expect(asha.getByRole('heading', { name: 'Temporary' })).toBeVisible();
  await asha.getByRole('button', { name: 'Delete this exchange' }).click();
  await asha.getByRole('button', { name: 'Yes, delete it for everyone' }).click();
  await expect(asha.getByRole('heading', { name: 'Your exchanges' })).toBeVisible();
  await expect(asha.getByText('Temporary')).toHaveCount(0);
});

test('page layout does not overflow horizontally', async ({ browser }) => {
  const p = await signIn(browser, 'Asha');
  const overflow = await p.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
  expect(overflow).toBeLessThanOrEqual(1);
});
