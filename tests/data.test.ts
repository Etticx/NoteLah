import { test } from "node:test";
import assert from "node:assert/strict";
import { promises as fs } from "node:fs";
import path from "node:path";
import { DatabaseStore } from "../electron/database";
import { createTask, emptyWorkspace, exportBundle, parseImport, tasksCSV, workspaceSchema } from "../src/lib/model";
import { localDate, shiftDay, completionDay, minutesIn, movesTo, planDayIn, relativeDay } from "../src/lib/dates";

const wasm = path.resolve("node_modules/sql.js/dist/sql-wasm.wasm");
async function temporaryStore() {
  const directory = path.resolve("work", `test-data-${crypto.randomUUID()}`);
  const store = new DatabaseStore(directory);
  await store.initialize(wasm);
  return { store, directory };
}
async function cleanup(directory: string) {
  const root = path.resolve("work") + path.sep;
  assert.ok(directory.startsWith(root));
  await fs.rm(directory, { recursive: true, force: true });
}

test("SQLite survives reopening and produces a valid complete backup", async () => {
  const { store, directory } = await temporaryStore();
  try {
    const state = emptyWorkspace();
    state.tasks.push(createTask("Write a proposal", "2026-10-12", "Some notes, with a comma."));
    state.tasks[0].completedAt = "2026-10-13T09:00:00+08:00";
    state.profile.name = "A person";
    await store.save(state);
    const backup = path.join(directory, "manual.sqlite");
    await store.backup(backup);
    assert.deepEqual(await store.readBackup(await fs.readFile(backup)), state);
    store.close();
    const reopened = new DatabaseStore(directory);
    await reopened.initialize(wasm);
    assert.deepEqual(reopened.load(), state);
    reopened.close();
  } finally { store.close(); await cleanup(directory); }
});

test("invalid imports and duplicate IDs are rejected without touching saved data", async () => {
  const { store, directory } = await temporaryStore();
  try {
    const state = emptyWorkspace(); state.tasks.push(createTask("Keep this task", null));
    await store.save(state);
    assert.throws(() => parseImport('{"version":1,"tasks":[]}'));
    const duplicate = { ...state, tasks: [state.tasks[0], state.tasks[0]] };
    await assert.rejects(() => store.save(duplicate));
    assert.deepEqual(store.load(), state);
    await assert.rejects(() => store.readBackup(new Uint8Array([1, 2, 3])));
    assert.deepEqual(store.load(), state);
    assert.equal(workspaceSchema.safeParse({ ...state, tasks: [{ ...state.tasks[0], plannedDate: "2026-02-30" }] }).success, false);
  } finally { store.close(); await cleanup(directory); }
});

test("a copy of current data exists before a restore replaces the workspace", async () => {
  const { store, directory } = await temporaryStore();
  try {
    const before = emptyWorkspace(); before.tasks.push(createTask("Keep a recovery copy", null));
    await store.save(before); await store.backupBeforeRestore(); await store.save(emptyWorkspace());
    const backups = (await fs.readdir(store.backupFolder)).filter((file) => file.startsWith("NoteLah-before-restore-"));
    assert.equal(backups.length, 1);
    assert.deepEqual(await store.readBackup(await fs.readFile(path.join(store.backupFolder, backups[0]))), before);
    assert.equal(store.load().tasks.length, 0);
  } finally { store.close(); await cleanup(directory); }
});

test("JSON round-trips and CSV safely quotes task text and neutralizes formulas", () => {
  const state = emptyWorkspace();
  state.tasks.push(createTask('=HYPERLINK("example")', null, 'Line one\n"Quoted", comma'));
  assert.deepEqual(parseImport(JSON.stringify(exportBundle(state))), state);
  const csv = tasksCSV(state);
  assert.ok(csv.includes('"\'=HYPERLINK(""example"")"'));
  assert.ok(csv.includes('"Line one\n""Quoted"", comma"'));
});

test("planner days remain correct across month, year, and leap-day boundaries", () => {
  assert.equal(shiftDay("2026-12-31", 1), "2027-01-01");
  assert.equal(shiftDay("2024-02-28", 1), "2024-02-29");
  assert.equal(shiftDay("2026-03-01", -1), "2026-02-28");
  const timestamp = "2026-10-12T23:30:00Z";
  assert.equal(completionDay(timestamp), localDate(new Date(timestamp)));
});

test("an unavailable backup folder does not prevent saving or opening the main database", async () => {
  const { store, directory } = await temporaryStore();
  try {
    const blocker = path.join(directory, "not-a-folder");
    await fs.writeFile(blocker, "A file cannot be used as a backup directory.");
    await fs.writeFile(path.join(directory, "backup-preferences.json"), JSON.stringify({ folder: blocker }));
    store.close();
    const reopened = new DatabaseStore(directory);
    await reopened.initialize(wasm);
    const state = reopened.load(); state.tasks.push(createTask("Save even when backup isn't available", null));
    await reopened.save(state);
    assert.equal(reopened.load().tasks.length, 1);
    assert.ok(reopened.backupError);
    await reopened.chooseFolder(path.join(directory, "available-backups"));
    assert.equal(reopened.backupError, null);
    reopened.close();
    const again = new DatabaseStore(directory);
    await again.initialize(wasm);
    assert.equal(again.load().tasks.length, 1);
    again.close();
  } finally { store.close(); await cleanup(directory); }
});

test("daily backup retention keeps seven snapshots and preserves recovery copies", async () => {
  const { store, directory } = await temporaryStore();
  try {
    const bytes = await fs.readFile(store.databasePath);
    const folder = store.backupFolder;
    const current = path.join(folder, `NoteLah-auto-${localDate()}.sqlite`);
    await fs.rename(current, path.join(folder, "NoteLah-auto-1999-12-31.sqlite"));
    for (let index = 1; index <= 10; index++) await fs.writeFile(path.join(folder, `NoteLah-auto-2000-01-${String(index).padStart(2, "0")}.sqlite`), bytes);
    await fs.writeFile(path.join(folder, "NoteLah-before-restore-preserved.sqlite"), bytes);
    store.close();
    const reopened = new DatabaseStore(directory);
    await reopened.initialize(wasm);
    const files = await fs.readdir(folder);
    assert.equal(files.filter((file) => file.startsWith("NoteLah-auto-")).length, 7);
    assert.ok(files.includes(`NoteLah-auto-${localDate()}.sqlite`));
    assert.ok(files.includes("NoteLah-before-restore-preserved.sqlite"));
    reopened.close();
  } finally { store.close(); await cleanup(directory); }
});

test("a version-two database upgrades to version three and keeps reminders and repeats", async () => {
  const { store, directory } = await temporaryStore();
  try {
    const task = createTask("Weekly review", "2026-10-12");
    await store.save({ ...emptyWorkspace(), tasks: [task] });
    store.close();
    const initSqlJs = (await import("sql.js")).default;
    const SQL = await initSqlJs({ locateFile: () => wasm });
    // Rebuild the file as a version-two database without the new columns.
    const legacy = new SQL.Database(await fs.readFile(path.join(directory, "notelah.sqlite")));
    legacy.run("CREATE TABLE old AS SELECT id, title, note, planned_date, completed_at, created_at, updated_at FROM tasks; DROP TABLE tasks; ALTER TABLE old RENAME TO tasks; PRAGMA user_version = 2;");
    await fs.writeFile(path.join(directory, "notelah.sqlite"), legacy.export()); legacy.close();
    const reopened = new DatabaseStore(directory);
    await reopened.initialize(wasm);
    assert.deepEqual(reopened.load().tasks, [task]);
    assert.ok((await fs.readdir(reopened.backupFolder)).some((name) => name.startsWith("NoteLah-before-upgrade-")));
    const repeating = { ...task, remindAt: "2026-10-12T09:00:00.000Z", repeat: "weekly" as const };
    await reopened.save({ ...reopened.load(), tasks: [repeating] });
    reopened.close();
    const again = new DatabaseStore(directory);
    await again.initialize(wasm);
    assert.deepEqual(again.load().tasks, [repeating]);
    again.close();
  } finally { store.close(); await cleanup(directory); }
});

test("completing a repeating task schedules the next copy once, with its reminder moved too", async () => {
  const { nextOccurrence, toggleTask } = await import("../src/lib/model");
  const { shiftMonth } = await import("../src/lib/dates");
  assert.equal(shiftMonth("2026-01-31", 1), "2026-02-28");
  assert.equal(shiftMonth("2024-01-31", 1), "2024-02-29");
  assert.equal(shiftMonth("2026-12-15", 1), "2027-01-15");
  const weekly = { ...createTask("Gym", "2026-10-12"), repeat: "weekly" as const, remindAt: "2026-10-12T01:00:00.000Z" };
  assert.equal(nextOccurrence(weekly)?.plannedDate, "2026-10-19");
  assert.equal(nextOccurrence(weekly)?.remindAt, "2026-10-19T01:00:00.000Z");
  assert.equal(nextOccurrence({ ...weekly, plannedDate: null }), null);
  assert.equal(nextOccurrence({ ...weekly, repeat: null }), null);
  const done = toggleTask([weekly], weekly.id, "2026-10-12T02:00:00.000Z");
  assert.equal(done.length, 2); assert.equal(done[1].completedAt, null); assert.equal(done[1].repeat, "weekly");
  const reopened = toggleTask(done, weekly.id);
  assert.equal(reopened.length, 2); assert.equal(reopened[0].completedAt, null);
  assert.equal(toggleTask(reopened, weekly.id).length, 2, "Re-completing must not add a duplicate");
  assert.equal(toggleTask([createTask("Once", "2026-10-12")], "missing").length, 1);
});

test("reminders fire once when due, skip finished or long-missed tasks, and fire again after rescheduling", async () => {
  const { dueReminders } = await import("../electron/reminders");
  const now = Date.parse("2026-10-12T09:00:00.000Z"), shown = new Set<string>();
  const due = { ...createTask("Call the clinic", "2026-10-12"), remindAt: "2026-10-12T08:59:00.000Z" };
  const later = { ...createTask("Later", "2026-10-12"), remindAt: "2026-10-12T10:00:00.000Z" };
  const finished = { ...due, id: crypto.randomUUID(), completedAt: "2026-10-12T08:00:00.000Z" };
  const stale = { ...due, id: crypto.randomUUID(), remindAt: "2026-10-10T08:00:00.000Z" };
  assert.deepEqual(dueReminders([due, later, finished, stale], now, shown).map((task) => task.id), [due.id]);
  assert.deepEqual(dueReminders([due], now + 30000, shown), [], "Each reminder is shown once");
  const moved = { ...due, remindAt: "2026-10-12T09:30:00.000Z" };
  assert.deepEqual(dueReminders([moved], Date.parse("2026-10-12T09:30:00.000Z"), shown).map((task) => task.id), [due.id]);
});

test("encryption at rest seals the database and automatic backups, keeps manual backups portable, and can be turned off", async () => {
  const { isSealed } = await import("../electron/database");
  // A stand-in for the Windows-account cipher: reversible, and hides the plain text.
  const cipher = { encrypt: (bytes: Buffer) => Buffer.from(bytes.map((byte) => byte ^ 0x5a)), decrypt: (bytes: Buffer) => Buffer.from(bytes.map((byte) => byte ^ 0x5a)) };
  const directory = path.resolve("work", `test-data-${crypto.randomUUID()}`);
  const store = new DatabaseStore(directory, cipher);
  try {
    await store.initialize(wasm);
    const plainAuto = (await fs.readdir(store.backupFolder)).find((name) => name.startsWith("NoteLah-auto-"))!;
    assert.ok(!isSealed(await fs.readFile(path.join(store.backupFolder, plainAuto))));
    const state = { ...emptyWorkspace(), tasks: [createTask("Secret dentist appointment", "2026-10-12")] };
    state.settings.encryptAtRest = true;
    await store.save(state);
    const disk = await fs.readFile(store.databasePath);
    assert.ok(isSealed(disk)); assert.ok(!disk.toString("latin1").includes("Secret dentist"));
    assert.ok(isSealed(await fs.readFile(path.join(store.backupFolder, plainAuto))), "Older automatic backups are encrypted when the setting is turned on");
    assert.deepEqual(await store.readBackup(await fs.readFile(path.join(store.backupFolder, plainAuto))), emptyWorkspace());
    await store.backup(path.join(directory, "manual.sqlite"));
    assert.ok(!isSealed(await fs.readFile(path.join(directory, "manual.sqlite"))), "Manual backups stay portable");
    store.close();
    const reopened = new DatabaseStore(directory, cipher);
    await reopened.initialize(wasm);
    assert.deepEqual(reopened.load(), state);
    await reopened.save({ ...state, settings: { ...state.settings, encryptAtRest: false } });
    assert.ok(!isSealed(await fs.readFile(reopened.databasePath)));
    await reopened.save(state);
    reopened.close();
    await assert.rejects(() => new DatabaseStore(directory).initialize(wasm), /encrypted/);
    const withoutCipher = new DatabaseStore(path.resolve("work", `test-data-${crypto.randomUUID()}`));
    await withoutCipher.initialize(wasm);
    await assert.rejects(() => withoutCipher.save(state), /isn't available/);
    assert.ok(!isSealed(await fs.readFile(withoutCipher.databasePath)), "A failed encrypted save leaves the old file");
    withoutCipher.close(); await cleanup(withoutCipher.directory);
  } finally { store.close(); await cleanup(directory); }
});

test("chat reads the time and day the user mentions", () => {
  assert.equal(minutesIn("i have 1.5 hours"), 90); assert.equal(minutesIn("a 60-minute plan"), 60); assert.equal(minutesIn("ada 2 jam"), 120);
  assert.equal(minutesIn("plan my day"), 240); assert.equal(minutesIn("20 hours"), 480); assert.equal(minutesIn("read 5 marketing papers"), 240);
  for (const [text, minutes] of [["i have half an hour", 30], ["two hours", 120], ["1h30m", 90], ["setengah jam je", 30], ["ada sejam", 60], ["one and a half hours", 90], ["an hour", 60], ["I have ten minutes", 10], ["forty-five minutes", 45], ["dua puluh minit", 20]] as const) assert.equal(minutesIn(text), minutes, text);
  const today = "2026-12-31";
  assert.equal(planDayIn("plan tomorrow", today), "2027-01-01"); assert.equal(planDayIn("Plan my day for tomorrow", today), "2027-01-01");
  for (const text of ["what should i do tomorrow", "rancang esok", "esok nak buat apa", "plan tmr", "Plan a 30-minute study session tomorrow"]) assert.equal(planDayIn(text, today), "2027-01-01", text);
  for (const text of ["finish my lesson plan by tomorrow", "plan my essay due tomorrow", "study for the exam tomorrow", "plan my slides for the group meeting tomorrow", "Plan my day, slides are due tomorrow", "plan for tomorrow's exam", "finish the report"]) assert.equal(planDayIn(text, today), today);
  assert.equal(relativeDay(today, today), "today"); assert.equal(relativeDay("2027-01-01", today), "tomorrow"); assert.match(relativeDay("2027-01-04", today), /4 January/);
});

test("a list moves to another day only when the message says so", () => {
  const today = "2026-12-31";
  for (const [text, day, only] of [["move this plan to tomorrow", "2027-01-01", true], ["add it to tomorrow", "2027-01-01", true], ["ok add it to today", today, true], ["move it to tomorrow and make it shorter", "2027-01-01", false]] as const) assert.deepEqual(movesTo(text, today), { day, only }, text);
  for (const text of ["add it", "remove the second", "add one for tomorrow", "add it to tomorrow's class", "what should i do tomorrow"]) assert.equal(movesTo(text, today), null, text);
});
