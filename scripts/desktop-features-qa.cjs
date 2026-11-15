// Desktop features QA in an isolated workspace: quick capture, hide to tray, repeat on completion, encryption at rest.
// Run after `npm run build`: node scripts/desktop-features-qa.cjs
const { _electron } = require('playwright-core');
const fs = require('node:fs/promises'), path = require('node:path'), assert = require('node:assert/strict');
(async () => {
  const root = path.resolve('work', 'desktop-features-qa-' + crypto.randomUUID());
  await fs.mkdir(root, { recursive: true }); await fs.mkdir('work/screenshots', { recursive: true });
  const env = { ...process.env, NOTELAH_TEST_DATA_DIR: path.join(root, 'data') }; delete env.ELECTRON_RUN_AS_NODE;
  const app = await _electron.launch({ args: ['.'], env });
  try {
    await app.firstWindow();
    const isMain = (w) => w.url() === 'notelah://app/' || w.url().startsWith('notelah://app/#');
    const page = app.windows().find(isMain) ?? await app.waitForEvent('window', isMain);
    await page.getByText('All changes saved', { exact: true }).waitFor();
    const { info } = await page.evaluate(() => window.notelah.load());
    assert.equal(path.resolve(info.location), path.join(root, 'data', 'notelah.sqlite'), 'Refuse non-isolated data');

    // Quick capture: the capture window hands the task to the main window, which saves it.
    let capture = app.windows().find((w) => w.url().endsWith('/capture/'));
    if (!capture) capture = await app.waitForEvent('window', (w) => w.url().endsWith('/capture/'));
    await capture.getByLabel('Add a task to Today').waitFor();
    await capture.evaluate(() => window.notelah.capture('Buy milk from quick add'));
    await page.locator('.task-title', { hasText: 'Buy milk from quick add' }).waitFor();
    await page.getByText('All changes saved', { exact: true }).waitFor();
    assert.ok((await page.evaluate(() => window.notelah.load())).state.tasks.some((t) => t.title === 'Buy milk from quick add'));
    await assert.rejects(() => page.evaluate(() => window.notelah.capture('from the wrong window')), /Untrusted/);

    // Repeat: completing a weekly task adds next week's copy.
    await page.locator('.task-copy', { hasText: 'Buy milk from quick add' }).click();
    await page.getByLabel('Repeat', { exact: true }).selectOption('weekly');
    await page.getByRole('button', { name: 'Save task', exact: true }).click();
    await page.getByRole('checkbox', { name: 'Complete Buy milk from quick add' }).click();
    await page.getByText('All changes saved', { exact: true }).waitFor();
    const tasks = (await page.evaluate(() => window.notelah.load())).state.tasks.filter((t) => t.title === 'Buy milk from quick add');
    assert.equal(tasks.length, 2); assert.equal(tasks[1].repeat, 'weekly'); assert.equal(tasks[1].completedAt, null);

    // Encryption: the switch seals the database on disk.
    await page.evaluate(() => { window.location.hash = 'settings'; });
    const toggle = page.getByRole('switch', { name: 'Encrypt data on this laptop' });
    await toggle.waitFor(); assert.equal(await toggle.isDisabled(), false, 'safeStorage should be available on Windows');
    await page.screenshot({ path: 'work/screenshots/desktop-settings-encryption.png', fullPage: true });
    await toggle.click(); await page.getByText('All changes saved', { exact: true }).waitFor();
    const disk = await fs.readFile(info.location);
    assert.equal(disk.subarray(0, 17).toString(), 'NOTELAH-SEALED-1:'); assert.ok(!disk.toString('latin1').includes('Buy milk'));

    // Closing the window hides it to the tray instead of quitting.
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().find((w) => !w.webContents.getURL().endsWith('/capture/')).close());
    await page.waitForTimeout(500);
    assert.equal(await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().some((w) => !w.webContents.getURL().endsWith('/capture/') && w.isVisible())), false);
    console.log('Desktop features QA passed: capture, sender check, repeat, encryption, hide to tray.');
  } finally { await app.close(); assert.ok(root.startsWith(path.resolve('work') + path.sep)); await fs.rm(root, { recursive: true, force: true }); }
})().catch((error) => { console.error(error); process.exit(1); });
