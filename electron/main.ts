import { app, BrowserWindow, dialog, globalShortcut, ipcMain, Menu, net, Notification, protocol, safeStorage, shell, Tray } from "electron";
import { z } from "zod";
import { mkdirSync, promises as fs } from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { randomUUID } from "node:crypto";
import { DatabaseStore, atomicWrite, type Cipher } from "./database";
import { MAX_BACKUP_BYTES, tasksCSV, type RestorePreview, type StorageInfo } from "../src/lib/model";
import type { FileContents } from "./library";
import { localDate } from "../src/lib/dates";
import { RagService, ragRequestSchema } from "./rag";
import { PdfViewer } from "./pdf-viewer";
import { AgentService, agentRequestSchema, routeRequestSchema } from "./agent";
import { dueReminders } from "./reminders";

protocol.registerSchemesAsPrivileged([{ scheme: "notelah", privileges: { standard: true, secure: true, supportFetchAPI: true, corsEnabled: true } }]);
app.setName("NoteLah");
const appId = "local.notelah.desktop";
if (process.platform === "win32") app.setAppUserModelId(appId);
const testDirectory = !app.isPackaged && process.env.NOTELAH_TEST_DATA_DIR ? path.resolve(process.env.NOTELAH_TEST_DATA_DIR) : null;
if (testDirectory) {
  if (!testDirectory.startsWith(path.resolve(app.getAppPath(), "work") + path.sep)) throw new Error("Test data must stay inside the project's work folder.");
  mkdirSync(testDirectory, { recursive: true });
  app.setPath("userData", testDirectory);
}
let window: BrowserWindow | null = null;
let store: DatabaseStore;
let rag: RagService;
let agent: AgentService;
const pdfViewer = new PdfViewer();
let dirty = false;
let closingDialog = false;
let quitting = false;
let tray: Tray | null = null;
let captureWindow: BrowserWindow | null = null;
const captureShortcut = "CommandOrControl+Shift+Space";
let trayHintShown = false;
const notified = new Set<string>();
let queue: Promise<unknown> = Promise.resolve();
let preview: RestorePreview | null = null;
let previewFiles: FileContents = new Map();

function serial<T>(operation: () => Promise<T>): Promise<T> {
  const result = queue.then(operation);
  queue = result.catch(() => undefined);
  return result;
}

function showWindow() { if (window?.isMinimized()) window.restore(); window?.show(); window?.focus(); }

function toggleCapture() {
  if (!captureWindow) return;
  if (captureWindow.isVisible()) { captureWindow.hide(); return; }
  captureWindow.center(); captureWindow.show(); captureWindow.focus();
}

function notify(title: string, body: string) {
  if (!Notification.isSupported()) return;
  const notification = new Notification({ title, body, icon: path.join(app.getAppPath(), "assets/icon.png") });
  notification.on("click", showWindow); notification.show();
}

function info(): StorageInfo {
  return { mode: "desktop", location: store.databasePath, backupFolder: store.backupFolder, lastBackup: store.lastBackup, backupError: store.backupError, filesLocation: store.library.directory, filesBytes: store.filesBytes, encryptionAvailable: store.encryptionAvailable };
}

if (!app.requestSingleInstanceLock()) app.quit();
else {
  app.on("second-instance", showWindow);
  app.whenReady().then(async () => {
    try {
      // shortcut: base64 because safeStorage takes strings; switch to a buffer API if Electron adds one.
      const cipher: Cipher | undefined = safeStorage.isEncryptionAvailable() ? { encrypt: (bytes) => safeStorage.encryptString(bytes.toString("base64")), decrypt: (bytes) => Buffer.from(safeStorage.decryptString(bytes), "base64") } : undefined;
      store = new DatabaseStore(testDirectory ?? path.join(app.getPath("appData"), "NoteLah"), cipher);
      const wasm = app.isPackaged ? path.join(process.resourcesPath, "sql-wasm.wasm") : path.join(app.getAppPath(), "node_modules/sql.js/dist/sql-wasm.wasm");
      await store.initialize(wasm);
      rag = new RagService(store);
      await rag.initialize(wasm);
      agent = new AgentService(store, rag);
      const output = path.join(app.getAppPath(), "out");
      protocol.handle("notelah", async (request) => {
        const url = new URL(request.url);
        if (url.hostname !== "app") return new Response("Not found", { status: 404 });
        let file = path.resolve(output, `.${decodeURIComponent(url.pathname)}`);
        if (url.pathname.endsWith("/")) file = path.join(file, "index.html");
        const relative = path.relative(output, file);
        if (relative.startsWith("..") || path.isAbsolute(relative)) return new Response("Not found", { status: 404 });
        const response = await net.fetch(pathToFileURL(file).toString());
        const headers = new Headers(response.headers);
        headers.set("Content-Security-Policy", "default-src 'self'; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; font-src 'self'; connect-src 'self'; object-src 'none'; base-uri 'self'; frame-src 'none'");
        return new Response(response.body, { status: response.status, statusText: response.statusText, headers });
      });
      window = new BrowserWindow({ width: 1240, height: 850, minWidth: 850, minHeight: 620, title: "NoteLah", icon: path.join(app.getAppPath(), "assets/icon.png"), backgroundColor: "#fefefd", autoHideMenuBar: true, show: false, webPreferences: { preload: path.join(__dirname, "preload.js"), contextIsolation: true, nodeIntegration: false, sandbox: true } });
      if (process.platform === "win32" && app.isPackaged) {
        // Portable builds run from a temporary folder that is removed on exit.
        const launcher = process.env.PORTABLE_EXECUTABLE_FILE || process.execPath;
        window.setAppDetails({ appId, appIconPath: launcher, appIconIndex: 0, relaunchCommand: `"${launcher}"`, relaunchDisplayName: "NoteLah" });
      }
      window.webContents.setWindowOpenHandler(() => ({ action: "deny" }));
      window.webContents.on("will-navigate", (event, url) => { if (!url.startsWith("notelah://app/")) event.preventDefault(); });
      const trusted = (event: Electron.IpcMainInvokeEvent | Electron.IpcMainEvent) => {
        if (event.sender !== window?.webContents || !event.senderFrame?.url.startsWith("notelah://app/")) throw new Error("Untrusted request");
      };
      function handle(channel: string, operation: (argument: unknown) => Promise<unknown>) {
        ipcMain.handle(channel, (event, argument) => { trusted(event); return serial(() => operation(argument)); });
      }
      // Long inference jobs must not block workspace saves or cancellation.
      ipcMain.handle("chat:models", (event) => { trusted(event); return rag.models(); });
      ipcMain.handle("chat:route", (event, argument) => { trusted(event); if (rag.status.busy) throw new Error("Stop the current search first."); return agent.route(routeRequestSchema.parse(argument)); });
      ipcMain.handle("chat:ask", async (event, argument) => { trusted(event); const request = ragRequestSchema.parse(argument); await queue; if (agent.status.busy) throw new Error("Stop the planner first."); return rag.ask(request); });
      ipcMain.handle("chat:status", (event) => { trusted(event); return agent.status.busy ? agent.status : rag.status; });
      ipcMain.handle("chat:cancel", (event) => { trusted(event); agent.cancel(); rag.cancel(); });
      ipcMain.handle("chat:reset-index", (event) => { trusted(event); if (agent.status.busy) throw new Error("Stop the planner first."); return rag.rebuild(); });
      ipcMain.handle("agent:plan", async (event, argument) => { trusted(event); const request = agentRequestSchema.parse(argument); await queue; if (rag.status.busy) throw new Error("Stop the current search first."); return agent.plan(request); });
      handle("agent:apply", async argument => { if (dirty) throw new Error("Wait for your changes to save first."); const result = await agent.apply(z.string().uuid().parse(argument)); return { ...result, info: info() }; });
      handle("agent:undo", async argument => { if (dirty) throw new Error("Wait for your changes to save first."); const state = await agent.undo(z.string().uuid().parse(argument)); return { state, info: info() }; });
      handle("chat:source", async (argument) => {
        const note = store.load().notes.find((note) => note.id === z.string().uuid().parse(argument));
        if (!note) throw new Error("This source was deleted. Ask again to search your current notes.");
        return note;
      });
      handle("workspace:load", async () => ({ state: store.load(), info: info() }));
      handle("workspace:save", async (state) => {
        const encrypted = store.load().settings.encryptAtRest;
        await store.save(state as Parameters<typeof store.save>[0]);
        if (store.load().settings.encryptAtRest !== encrypted) await rag.reseal();
        return info();
      });
      handle("notes:import", async (argument) => {
        const folderId = z.string().uuid().nullable().parse(argument);
        const result = await dialog.showOpenDialog(window!, { title: "Import into Notes", properties: ["openFile", "multiSelections"], filters: [{ name: "Notes and documents", extensions: ["txt", "md", "pdf"] }] });
        if (result.canceled || !result.filePaths.length) return null;
        const state = await store.importFiles(result.filePaths, folderId);
        return { state, info: info() };
      });
      handle("notes:import-dropped", async (argument) => {
        const { folderId, paths } = z.object({ folderId: z.string().uuid().nullable(), paths: z.array(z.string().refine((file) => path.isAbsolute(file))).min(1).max(10) }).parse(argument);
        const state = await store.importFiles(paths, folderId);
        return { state, info: info() };
      });
      handle("notes:open-file", async (argument) => {
        const id = z.string().uuid().parse(argument);
        const note = store.load().notes.find((note) => note.id === id);
        if (!note?.file) throw new Error("Choose an imported file.");
        await store.library.read(note.file);
        if (note.file.extension === "pdf") {
          await pdfViewer.open(store.library.location(note.file), note.file.name, window!);
          return;
        }
        const error = await shell.openPath(store.library.location(note.file));
        if (error) throw new Error(error);
      });
      handle("notes:open-folder", async () => {
        await fs.mkdir(store.library.directory, { recursive: true });
        const error = await shell.openPath(store.library.directory);
        if (error) throw new Error(error);
      });
      ipcMain.on("workspace:dirty", (event, value) => { trusted(event); dirty = value === true; });
      handle("workspace:backup", async () => {
        const result = await dialog.showSaveDialog(window!, { title: "Back up NoteLah", defaultPath: path.join(store.backupFolder, `NoteLah-${localDate()}.sqlite`), filters: [{ name: "NoteLah SQLite backup", extensions: ["sqlite"] }] });
        if (result.canceled || !result.filePath) return { canceled: true };
        await store.backup(result.filePath);
        return { canceled: false, path: result.filePath };
      });
      handle("workspace:backup-folder", async () => {
        const result = await dialog.showOpenDialog(window!, { title: "Choose your automatic backup folder", defaultPath: store.backupFolder, properties: ["openDirectory", "createDirectory"] });
        if (result.canceled || !result.filePaths[0]) return null;
        await store.chooseFolder(result.filePaths[0]); return info();
      });
      handle("workspace:export", async (format) => {
        if (format !== "json" && format !== "csv") throw new Error("Unsupported export format");
        const result = await dialog.showSaveDialog(window!, { title: "Export NoteLah", defaultPath: `NoteLah-${localDate()}.${format}`, filters: [{ name: format === "json" ? "NoteLah JSON export" : "Spreadsheet CSV", extensions: [format] }] });
        if (result.canceled || !result.filePath) return { canceled: true };
        if (path.resolve(result.filePath).toLowerCase() === path.resolve(store.databasePath).toLowerCase()) throw new Error("Choose a different file from your active database.");
        if (path.resolve(result.filePath).toLowerCase().startsWith(path.resolve(store.library.directory).toLowerCase() + path.sep)) throw new Error("Choose an export location outside the imported files folder.");
        await atomicWrite(result.filePath, format === "json" ? await store.exportJSON() : tasksCSV(store.load()));
        return { canceled: false, path: result.filePath };
      });
      handle("workspace:restore-preview", async () => {
        const result = await dialog.showOpenDialog(window!, { title: "Choose a NoteLah backup", properties: ["openFile"], filters: [{ name: "NoteLah backups", extensions: ["sqlite", "json"] }] });
        if (result.canceled || !result.filePaths[0]) return null;
        const file = result.filePaths[0];
        if ((await fs.stat(file)).size > MAX_BACKUP_BYTES) throw new Error("Choose a backup smaller than 100 MB.");
        const bytes = await fs.readFile(file);
        const decoded = path.extname(file).toLowerCase() === ".json" ? store.decodeJSON(bytes.toString("utf8")) : await store.decodeBackup(bytes);
        const state = decoded.state;
        let date: string | null = null;
        if (path.extname(file).toLowerCase() === ".json") date = JSON.parse(bytes.toString("utf8")).exportedAt ?? null;
        else date = (await fs.stat(file)).mtime.toISOString();
        preview = { token: randomUUID(), state, date, fileName: path.basename(file) };
        previewFiles = decoded.files;
        return preview;
      });
      handle("workspace:restore", async (token) => {
        if (!preview || preview.token !== token) throw new Error("Choose your backup again.");
        await store.backupBeforeRestore();
        await store.restore(preview.state, previewFiles); agent.clear(); preview = null; previewFiles = new Map();
        return { state: store.load(), info: info() };
      });
      tray = new Tray(path.join(app.getAppPath(), "assets/icon.png"));
      tray.setToolTip("NoteLah");
      tray.setContextMenu(Menu.buildFromTemplate([{ label: "Open NoteLah", click: showWindow }, { label: "Quick add (Ctrl+Shift+Space)", click: toggleCapture }, { type: "separator" }, { label: "Quit NoteLah", click: () => app.quit() }]));
      tray.on("click", showWindow);
      captureWindow = new BrowserWindow({ width: 560, height: 64, frame: false, resizable: false, alwaysOnTop: true, skipTaskbar: true, show: false, backgroundColor: "#fefefd", webPreferences: { preload: path.join(__dirname, "preload.js"), contextIsolation: true, nodeIntegration: false, sandbox: true } });
      captureWindow.webContents.setWindowOpenHandler(() => ({ action: "deny" }));
      captureWindow.webContents.on("will-navigate", (event) => event.preventDefault());
      captureWindow.on("blur", () => captureWindow?.hide());
      captureWindow.on("close", (event) => { if (!quitting) { event.preventDefault(); captureWindow?.hide(); } });
      void captureWindow.loadURL("notelah://app/capture/");
      ipcMain.handle("capture:add", (event, argument) => {
        if (event.sender !== captureWindow?.webContents) throw new Error("Untrusted request");
        const title = z.string().trim().min(1).max(500).parse(argument);
        // The main window owns saving, so the task goes through its normal save path.
        window!.webContents.send("capture:task", title);
        captureWindow.hide();
      });
      ipcMain.on("capture:hide", (event) => { if (event.sender === captureWindow?.webContents) captureWindow.hide(); });
      if (!globalShortcut.register(captureShortcut, toggleCapture)) notify("Quick add shortcut unavailable", "Another app is using Ctrl+Shift+Space. Use Quick add from the tray icon instead.");
      // Reminders read saved tasks only; the renderer stays the single writer.
      setInterval(() => { for (const task of dueReminders(store.load().tasks, Date.now(), notified)) notify("NoteLah reminder", task.title); }, 30_000);
      window.on("close", (event) => {
        if (!quitting) {
          // Closing keeps NoteLah in the tray so reminders and quick capture still work.
          event.preventDefault(); window?.hide();
          if (!trayHintShown) { trayHintShown = true; notify("NoteLah is still running", "Reminders stay on. Right-click the tray icon and choose Quit to close it."); }
          return;
        }
        if (!dirty) return;
        event.preventDefault();
        if (closingDialog) return;
        closingDialog = true;
        dialog.showMessageBox(window!, { type: "warning", title: "Changes aren't saved yet", message: "Keep NoteLah open until your changes are saved.", buttons: ["Keep open", "Close without saving"], defaultId: 0, cancelId: 0 }).then(({ response }) => { closingDialog = false; if (response === 1) { dirty = false; window?.close(); } else quitting = false; });
      });
      window.once("ready-to-show", () => window?.show());
      await window.loadURL("notelah://app/");
    } catch (error) {
      dialog.showErrorBox("NoteLah couldn't open", `${(error as Error).message}\n\nYour existing data has not been deleted.`); app.quit();
    }
  });
}
app.on("window-all-closed", () => app.quit());
app.on("will-quit", () => globalShortcut.unregisterAll());
app.on("before-quit", () => { quitting = true; if (!dirty) { agent?.clear(); rag?.cancel(); store?.close(); } });
