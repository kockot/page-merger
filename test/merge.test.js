// Drives the built file in a real browser and checks the PDFs it produces.
import test, { before, after, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import { chromium } from 'playwright';
import { PDFDocument } from '@cantoo/pdf-lib';

const TOOL = new URL('../dist/page_merger.html', import.meta.url).href;
const fixture = (n) => new URL(`fixtures/${n}`, import.meta.url).pathname;
const A4 = [595, 842], A4L = [842, 595];

let browser, page, problems;
before(async () => { browser = await chromium.launch(); });
after(() => browser.close());
beforeEach(async () => {
  problems = [];
  page = await browser.newPage({ viewport: { width: 1360, height: 900 } });
  page.on('pageerror', (e) => problems.push(e.message));
  page.on('request', (r) => { if (/^(https?|wss?):/.test(r.url())) problems.push(`network request: ${r.url()}`); });
  await page.goto(TOOL);
});
afterEach(async () => { await page.close(); assert.deepEqual(problems, []); });

const idle = () => page.waitForFunction(() => !document.body.classList.contains('busy'));
async function add(...names) {
  await page.setInputFiles('#file', names.map(fixture));
  await idle();
}
const select = (name, opts) => page.locator('.row', { hasText: name }).locator('.name').click(opts);
const names = () => page.locator('.name').allTextContents();
async function merge() {
  const [d] = await Promise.all([page.waitForEvent('download'), page.click('#make')]);
  await idle();
  return PDFDocument.load(await fs.readFile(await d.path()));
}
// Page sizes as displayed, in points
const sizes = (doc) => doc.getPages().map((p) => {
  const s = [Math.round(p.getWidth()), Math.round(p.getHeight())];
  return p.getRotation().angle % 180 ? s.reverse() : s;
});
const widths = (doc) => sizes(doc).map((s) => s[0]);

test('merges every supported format, images on A4 and PDFs at their own size', async () => {
  await add('image.bmp', 'image.png', 'image.gif', 'image.webp', 'image.svg', 'cmyk.jpg', 'gray16.tif', 'multipage.tif', 'three-pages.pdf');
  assert.deepEqual(sizes(await merge()), [
    A4L, A4L, A4, A4, A4L, A4L, A4, A4L, A4, A4, [300, 400], [360, 400], [420, 400],
  ]);
});

test('gives each document its own page size', async () => {
  await add('image.png', 'image.bmp', 'three-pages.pdf');
  await select('image.png');
  await page.selectOption('#page', 'custom');
  await page.fill('#cw', '100'); await page.fill('#ch', '60');
  await select('three-pages.pdf');
  await page.selectOption('#page', 'A3');
  assert.deepEqual(sizes(await merge()), [[283, 170], A4L, [842, 1191], [842, 1191], [1191, 842]]);
});

test('scales the page with the content, plus the margin', async () => {
  await add('three-pages.pdf');
  await page.fill('#scaleN', '50'); await page.fill('#margin', '10');
  assert.deepEqual(sizes(await merge())[0], [207, 257]); // 150 × 200 pt + 2 × 28.35
});

test('reorders by dragging, by keyboard and by name', async () => {
  await add('image.png', 'image.bmp', 'image.gif');
  await page.locator('.row').nth(2).dragTo(page.locator('.row').nth(0), { targetPosition: { x: 120, y: 5 } });
  assert.deepEqual(await names(), ['image.gif', 'image.png', 'image.bmp']);
  await page.locator('.row').nth(2).focus();
  await page.keyboard.press('Alt+ArrowUp');
  assert.deepEqual(await names(), ['image.gif', 'image.bmp', 'image.png']);
  await page.click('#sort');
  assert.deepEqual(await names(), ['image.bmp', 'image.gif', 'image.png']);
});

test('keeps a click that also commits a number field', async () => {
  await add('image.png', 'image.bmp');
  await page.fill('#scaleN', '99999');
  await select('image.bmp');
  assert.equal(await page.textContent('#who'), 'image.bmp');
});

test('reverses one document or the whole PDF', async () => {
  await add('four-pages.pdf', 'three-pages.pdf');
  await select('four-pages.pdf');
  await page.check('#rev');
  assert.deepEqual(widths(await merge()), [480, 420, 360, 300, 300, 360, 420]);
  await page.uncheck('#rev');
  await page.click('#flip');
  assert.deepEqual(widths(await merge()), [420, 360, 300, 480, 420, 360, 300]);
});

test('honours photo orientation and manual rotation', async () => {
  await add('upright.jpg', 'rotated.jpg');
  assert.deepEqual(sizes(await merge()), [A4L, A4]);
  await select('upright.jpg');
  await page.click('#rotR');
  assert.deepEqual(sizes(await merge()), [A4, A4]);
});

test('asks for the password of a locked PDF', async () => {
  await add('locked.pdf');
  assert.equal(await page.isDisabled('#make'), true);
  await page.fill('.pw input', 'wrong'); await page.click('.pw button');
  await page.getByText('doesn’t open').waitFor();
  await page.fill('.pw input', 'sec'); await page.click('.pw button');
  await page.waitForFunction(() => !document.querySelector('.pw'));
  assert.equal((await merge()).getPageCount(), 3);
});

test('reports unreadable files and undoes a removal', async () => {
  await add('image.png', 'broken.pdf');
  assert.match(await page.textContent('#notice'), /broken\.pdf: the PDF is damaged/);
  await page.click('#clear');
  assert.deepEqual(await names(), []);
  await page.getByRole('button', { name: 'Undo' }).click();
  assert.deepEqual(await names(), ['image.png']);
});
