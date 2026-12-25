// The hidden quick-add window can open first, so pick the main window by its address.
module.exports = async function mainWindow(app) {
  await app.firstWindow();
  const isMain = (w) => w.url() === 'notelah://app/' || w.url().startsWith('notelah://app/#');
  return app.windows().find(isMain) ?? app.waitForEvent('window', { predicate: isMain });
};
