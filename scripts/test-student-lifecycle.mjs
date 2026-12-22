import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import vm from "node:vm";

// Run the student controller with its actual event handlers, a local transport
// and a small board using the real revision, annotation and dirty-state logic.
const read = file => readFileSync("public/js/" + file, "utf8")
  .replace(/^import\s+[\s\S]*?from\s+"[^"\n]+";\r?\n/gm, "");
const controller = read("student.js");
const model = read("whiteboard.js").replace("export class Whiteboard", "class Whiteboard");
const tick = () => new Promise(resolve => setImmediate(resolve));
const task = { boardFileId: "assignment", folderPath: "tasks", title: "Exercise" };

function setup() {
  const handlers = {}, sent = [], alerts = [], timers = new Map();
  const count = {};
  const storage = new Map();
  const api = {
    enabled: true,
    async loadBoard({ fileId }) {
      return { ok: true, fileId, fileName: fileId + ".json", boardData: { name: fileId } };
    },
    async saveRealtimeBoardSnapshot({ boardData }) {
      return { snapshotPath: boardData.name + ".json" };
    },
  };
  const assignmentApi = { listPendingStudentAssignments: async () => ({ assignments: [] }) };
  const c = vm.createContext({
    beginLoading: () => () => {}, clearLoading() {},
    crypto, console, supabaseEnabled: true, boardApi: api, assignmentApi,
    window: {
      addEventListener() {}, confirm: () => true,
      sessionStorage: {
        setItem: (key, value) => storage.set(key, value),
        getItem: key => storage.get(key),
        removeItem: key => storage.delete(key),
      },
    },
    document: {
      addEventListener() {}, querySelector: () => null, querySelectorAll: () => [],
      createElement: () => ({ getContext() {} }),
      getElementById: id => ({
        studentAssignmentCount: count,
        studentCanvas: { getBoundingClientRect: () => ({ width: 900, height: 600 }) },
      })[id] || null,
    },
    setTimeout(fn, delay) { timers.set(delay, fn); return delay; },
    clearTimeout: id => timers.delete(id),
    recordDiagnostic() {}, alert: message => alerts.push(message),
    initStudentForms() {}, createThumbnailSender: () => ({ request() {} }),
    createRealtimeBridge: () => ({
      on(event, fn) { handlers[event] = fn; },
      emit(event, data) { sent.push({ event, ...data }); return true; },
    }),
  });
  const run = source => vm.runInContext(source, c);
  const board = Object.assign(run(model + "\nObject.create(Whiteboard.prototype)"), {
    changeRevision: 0, isBoardDirty: false, strokes: [], objects: [], render() {},
    exportBoardData() { return { name: this.name, strokes: this.strokes }; },
    importBoardData(data) { this.name = data.name; this.strokes = []; ++this.changeRevision; this.markSaved(); },
    applyAssetReferences(refs) { this.refs = refs; },
  });
  c.initBoardUI = () => board;
  run(controller);
  handlers["join-success"]({ classCode: "CLASS", nickname: "student" });
  return { c, run, handlers, alerts, sent, timers, api, assignmentApi, count, storage, board };
}

{
  const { c, run, handlers, api, board, sent } = setup();
  assert(!Object.keys(handlers).some(key => key.startsWith("shared-board-")));
  await c.studentLoadBoardInternal("personal", "notebook");
  c.selectFolder("other");
  c.closeBoardDialog();
  assert.equal(run("lastUsedFolderPath"), "personal");
  const saved = [];
  const upload = Promise.withResolvers();
  api.saveBoard = payload => { saved.push(payload); return upload.promise; };
  const oldSave = run("studentSaveBoardInternal(lastUsedFolderPath, currentBoardFileName, currentBoardFileId)");
  assert.equal(saved[0].folderPath, "personal");
  const track = { live: true, stop() { this.live = false; } };
  c.track = track;
  run("viewMode = 'screen'; screenStream = {getTracks: () => [track]};");
  await c.openPendingStudentAssignment(task);
  assert.equal(run("viewMode"), "whiteboard");
  assert.equal(track.live, false);
  assert(sent.some(item => item.event === "student-screen-share-stopped"));
  board._markDirty();
  upload.resolve({ ok: true, fileId: "notebook", fileName: "old", assetReferences: ["old"] });
  assert.equal(await oldSave, false);
  assert.equal(board.refs, undefined);
  assert.equal(board.isBoardDirty, true);
  api.saveBoard = async payload => { saved.push(payload); return { ok: true }; };
  assert(await run("studentSaveBoardInternal(lastUsedFolderPath, currentBoardFileName, currentBoardFileId)"));
  assert.deepEqual(saved.map(s => [s.fileId, s.folderPath, s.boardData.name]), [
    ["notebook", "personal", "notebook"], ["assignment", "tasks", "assignment"],
  ]);
}

{
  const { c, run, sent, handlers, storage, timers, board, api } = setup();
  run("currentTeacherSocketId = 'teacher'; currentMonitorRequestId = 'request';");
  const send = () => c.sendScreenUpdate("teacher", "request");
  await c.studentLoadBoardInternal("", "original");
  await send();
  handlers["teacher-board-state-ack"](sent.at(-1));
  assert.equal(run("hasSentInitialBoardData"), true);
  await c.studentLoadBoardInternal("", "another");
  await send();
  const previous = sent.at(-1);
  assert.equal(previous.boardSnapshotPath, "another.json");
  await c.openPendingStudentAssignment(task);
  handlers["teacher-board-state-ack"](previous);
  const revisionAfterSwitch = board.getRevision();
  handlers["teacher-whiteboard-action"]({
    teacherSocketId: "teacher", monitorRequestId: "request",
    action: { type: "stroke", stroke: { id: "old" }, teacherSyncToken: "stale", boardBaseline: previous.boardRevision },
  });
  assert.equal(board.getRevision(), revisionAfterSwitch);
  assert.equal(board.strokes.length, 0);
  assert.equal(sent.at(-1).event, "student-teacher-action-ack");
  assert.equal(sent.at(-1).boardRevision, null);
  assert.equal(sent.at(-1).teacherSyncToken, "stale");
  await send();
  assert.equal(sent.at(-1).boardSnapshotPath, "assignment.json");
  assert.equal(sent.at(-1).teacherSyncToken, null);
  assert(sent.at(-1).boardRevision > previous.boardRevision);
  const boardBaseline = sent.at(-1).boardRevision;
  handlers["teacher-board-state-ack"](sent.at(-1));
  await send();
  assert.equal(sent.at(-1).isSync, false);

  // An incoming teacher stroke is a real edit even without local pen input.
  const startingRevision = board.getRevision();
  const response = Promise.withResolvers();
  api.loadBoard = () => response.promise;
  const loading = c.studentLoadBoardInternal("", "old");
  handlers["teacher-whiteboard-action"]({
    teacherSocketId: "teacher", monitorRequestId: "request",
    action: { type: "stroke", stroke: { id: "ink" }, teacherSyncToken: "token", boardBaseline },
  });
  assert.equal(board.markSaved(startingRevision), false);
  assert.equal(board.isBoardDirty, true);
  assert.equal(sent.at(-1).event, "student-teacher-action-ack");
  response.resolve({ ok: true, fileId: "old", boardData: { name: "old" } });
  await loading;
  assert.equal(board.name, "assignment");
  timers.get(150)();
  const draft = JSON.parse(storage.get("classWhiteboard.studentDraft.v1:CLASS:student"));
  assert.equal(draft.boardData.strokes[0].id, "ink");
  assert.equal(draft.currentBoardFileId, "assignment");
  assert(!sent.some(item => item.event.startsWith("shared-board-")));
}

{
  const { c, assignmentApi, count, handlers } = setup();
  const pending = Promise.withResolvers();
  let changes, calls = 0;
  assignmentApi.subscribeStudentAssignments = (_, onChange) => { changes = onChange; return () => {}; };
  assignmentApi.listPendingStudentAssignments = async () => {
    calls += 1;
    if (calls === 2) return pending.promise;
    return { studentId: "student", assignments: Array(calls).fill(task) };
  };
  await c.refreshPendingStudentAssignments();
  assert.equal(count.textContent, "1");
  changes(); changes(); changes();
  assert.equal(calls, 2);
  pending.resolve({ studentId: "student", assignments: [task, task] });
  await tick();
  assert.equal(calls, 3, "notifications during a fetch trigger one follow-up");
  assert.equal(count.textContent, "3");
  handlers["realtime-reconnected"]({ classCode: "CLASS" });
  await tick();
  assert.equal(count.textContent, "4");
}
console.log("Student lifecycle passed: screen stop, file ownership, snapshot replacement, teacher drafts and assignment refresh.");
