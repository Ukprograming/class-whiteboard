import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import vm from "node:vm";

// Exercise the real teacher handlers with controllable network completions.
const source = readFileSync("public/js/teacher.js", "utf8").replace(/\r\n/g, "\n");
const { createMonitorReceiver } = await import("data:text/javascript;base64," +
  Buffer.from(readFileSync("public/js/monitor-sync.js")).toString("base64"));
function section(start, end) {
  const a = source.indexOf(start), b = source.indexOf(end, a + start.length);
  assert(a >= 0 && b > a, start);
  return source.slice(a, b);
}
const runtime = [
  section("function beginTeacherBoardLifecycleChange(", "function scheduleTeacherDraftSave("),
  section("function closeBoardDialog(", "async function reloadStudentListForBoardScope("),
  section("function selectFolder(", "async function onClickSaveConfirm("),
  section("async function loadAssignmentStudentAt(", "teacherAssignmentCheckBtn?.addEventListener("),
  section("async function sendAnnotatedImageToStudentFromModal(", "if (modalShareToStudentBtn) {"),
  section("function resetTeacherClassView(", "async function activateTeacherClass("),
].join("\n");

function deferred() {
  let resolve;
  const promise = new Promise(done => { resolve = done; });
  return { resolve, promise };
}
function makeTeacher() {
  const saved = [], cleared = [], alerts = [];
  const board = {
    revision: 0, text: "lesson", isBoardDirty: false,
    getRevision() { return this.revision; },
    exportBoardData() { return { text: this.text }; },
    importBoardData(data) { this.text = data.text; this.revision++; },
    markSaved() { this.isBoardDirty = false; return true; },
    edit() { this.text = "new writing"; this.isBoardDirty = true; this.revision++; },
  };
  const c = vm.createContext({
    beginLoading: () => () => {}, clearLoading() {},
    teacherBoard: board, boardFileSaveInFlight: false, teacherBoardLifecycleRevision: 0,
    teacherDraftSaveTimerId: null, currentClassCode: "TEST", currentBoardOwnerKind: "teacher",
    currentBoardOwnerStudentId: "", currentBoardFileName: "lesson", currentBoardFileId: "original",
    lastUsedFolderPath: "Math", boardDialogMode: "load", boardDialogRevision: 0, boardStudentListRevision: 0,
    boardDialogOverlay: null, boardScopeMode: "teacher", boardScopeStudentNickname: "",
    boardDialogSelectedFolder: "", document: { getElementById: () => null }, reloadFileList() {},
    window: { confirm: () => true }, alert: msg => alerts.push(msg), BOARD_API_BASE: "/mock",
    getCurrentTeacherDraftIdentity: () => c.currentBoardFileId, clearTeacherDraft: id => cleared.push(id),
    boardApi: {
      enabled: true,
      loadBoard: async ({ fileId }) => ({ ok: true, fileId, boardData: { text: fileId } }),
      saveBoard: async payload => { saved.push(payload); return { ok: true }; },
    },
    assignmentRequestRevision: 0, assignmentReviewState: null, statusLabel: null,
    assignmentStudentRosterWrap: null, assignmentReviewSwitcher: null, teacherDefaultModeSwitcher: null,
    confirmTeacherBoardChange: async () => true, updateAssignmentReviewControls() {},
    sentFeedbackByStudent: new Map(), pendingFeedbackByStudent: new Map(),
    currentModalMonitorRequestId: "request-A", currentMonitoringStudentSocketId: "A",
    modalCurrentStudentMode: "notebook", modalShowingSavedFeedback: false,
    mergeStudentModalCanvases: () => "image-A", socket: {},
    updateModalBoardInteractionLock() {}, updateModalRestoreFeedbackButton() {},
    latestStudentBoardRevisionByStudent: new Map(), latestTeacherSyncTokenByStudent: new Map(),
    pendingTeacherSyncTokenByStudent: new Map(), latestModeByStudent: {}, latestViewportByStudent: {},
    latestBoardDataByStudent: {}, connectedStudentSocketIds: new Set(["A"]),
    studentTileRegistry: { setScope() {} }, clearModalImageViewport() {},
    activeChatTargetSocketId: "", appendChatMessageToHistory(id, message) { c.chatHistories[id].push(message); }, chatHistories: { A: ["old message"] }, studentNameMap: { A: "Alice" },
    unreadStudentIds: new Set(["A"]), unreadTemplateKindsByStudentId: new Map([["A", "question"]]),
    chatInput: { value: "draft" }, modalChatInput: { value: "modal draft" }, chatTargetSelect: null,
    studentsInfo: null, renderNotebookTiles() {}, updateNotebookInfo() {},
    renderChatMessagesForTarget() {}, renderModalChatMessagesForTarget() {}, updateChatBadge() {},
    console: { log() {}, warn() {}, error: console.error },
  });
  vm.runInContext(runtime, c);
  return { c, board, saved, cleared, alerts };
}

{
  const { c } = makeTeacher();
  const sending = deferred();
  c.socket.emit = (_, payload) => {
    assert.equal(payload.studentSocketId, "A");
    return sending.promise;
  };
  const first = c.sendAnnotatedImageToStudentFromModal();
  c.currentMonitoringStudentSocketId = "B";
  c.currentModalMonitorRequestId = "request-B";
  c.modalCurrentStudentMode = "screen";
  c.modalShowingSavedFeedback = true;
  sending.resolve(true);
  await first;
  assert.equal(c.sentFeedbackByStudent.get("A").imageData, "image-A");
  assert.equal(c.sentFeedbackByStudent.get("A").mode, "notebook");
  assert.equal(c.sentFeedbackByStudent.has("B"), false);
  assert.equal(c.chatHistories.A.at(-1).imageData, "image-A");
  assert.equal(c.modalShowingSavedFeedback, true, "preserve the new student's display");

  const late = deferred();
  c.socket.emit = () => late.promise;
  const next = c.sendAnnotatedImageToStudentFromModal();
  c.currentMonitoringStudentSocketId = null;
  c.resetTeacherClassView();
  late.resolve(true);
  await next;
  assert.equal(c.sentFeedbackByStudent.size, 0);
  assert.equal(c.unreadStudentIds.size, 0);
  assert.deepEqual(c.chatHistories, {});
  assert.equal(c.chatInput.value + c.modalChatInput.value, "");
}
for (const cancel of [true, false]) {
  const { c, board, cleared, alerts } = makeTeacher();
  const pending = deferred();
  c.boardApi.loadBoard = () => pending.promise;
  const load = c.teacherLoadBoardInternal("Science", "other");
  if (cancel) c.closeBoardDialog();
  else board.edit();
  pending.resolve({ ok: true, fileId: "other", boardData: { text: "stale" } });
  await load;
  assert.equal(board.text, cancel ? "lesson" : "new writing");
  assert.equal(c.currentBoardFileId, "original");
  assert.deepEqual(cleared, []);
  assert.deepEqual(alerts, []);
}
{
  const { c, saved } = makeTeacher();
  c.selectFolder("Science");
  c.boardScopeMode = "student";
  c.boardScopeStudentNickname = "b";
  c.closeBoardDialog();
  await c.teacherSaveBoardInternal(c.lastUsedFolderPath, c.currentBoardFileName, c.currentBoardFileId);
  assert.equal(saved[0].folderPath, "Math");
  assert.equal(saved[0].role, "teacher");
  assert.equal(saved[0].fileId, "original");
}
for (const finish of ["exit", "student-C", "edit"]) {
  const { c, board, saved, alerts } = makeTeacher();
  c.assignmentReviewState = {
    currentIndex: -1, assignment: { title: "assignment" },
    students: ["A", "B", "C"].map(id => ({ board_file_id: id, student_login_id: id, name: id })),
    returnBoard: { ownerKind: "teacher", fileId: "original", fileName: "lesson", folderPath: "Math" },
  };
  assert.equal(await c.loadAssignmentStudentAt(0), true);
  const started = deferred(), late = deferred();
  const originalLoad = c.boardApi.loadBoard;
  c.boardApi.loadBoard = payload => {
    if (payload.fileId !== "B") return originalLoad(payload);
    started.resolve();
    return late.promise;
  };
  const pending = c.loadAssignmentStudentAt(1);
  await started.promise;
  if (finish === "exit") await c.exitAssignmentReview();
  if (finish === "student-C") await c.loadAssignmentStudentAt(2);
  if (finish === "edit") board.edit();
  late.resolve({ ok: true, fileId: "B", boardData: { text: "B" } });
  assert.equal(await pending, false);
  assert.deepEqual(alerts, []);
  await c.teacherSaveBoardInternal(c.lastUsedFolderPath, c.currentBoardFileName, c.currentBoardFileId);
  const expectedId = { exit: "original", "student-C": "C", edit: "A" }[finish];
  assert.equal(saved[0].fileId, expectedId);
  assert.equal(saved[0].role, finish === "exit" ? "teacher" : "student");
  assert.equal(saved[0].boardData.text, finish === "edit" ? "new writing" : expectedId);
}
{
  // A rejected edit on the old file must not acknowledge it as an applied revision.
  const { c } = makeTeacher();
  const sent = [], requests = [], handlers = {};
  Object.assign(c, {
    modalReceiver: createMonitorReceiver({apply() {}}),
    teacherSyncAckTimerByStudent: new Map(),
    setTimeout: () => 1, clearTimeout() {}, acknowledgeModalSnapshot() {},
    isCurrentMonitorResponse: (id, request) => id === "A" && c.currentModalMonitorRequestId === request,
    requestStudentModalBoardState(id) {
      requests.push(id);
      c.currentModalMonitorRequestId = "request-new";
      c.modalReceiver.reset();
      c.latestTeacherSyncTokenByStudent.delete(id);
    },
    socket: {
      emit: async (event, payload) => { sent.push({ event, ...payload }); return true; },
      on: (event, fn) => { handlers[event] = fn; },
    },
  });
  vm.runInContext(section("function clearPendingTeacherSync(", "function importStudentBoardDataIntoModal("), c);
  const send = token => c.sendTeacherWhiteboardAction("A", { type: "stroke" }, token, c.currentModalMonitorRequestId);
  const ack = (token, revision, request = c.currentModalMonitorRequestId) =>
    handlers["student-teacher-action-ack"]({
      studentSocketId: "A", teacherSyncToken: token, boardRevision: revision, monitorRequestId: request,
    });
  c.modalReceiver.accept(0, () => true);
  await send("first");
  assert.equal(sent.at(-1).action.boardBaseline, 0);
  ack("first", 1);
  assert.equal(c.modalReceiver.revision, 1);
  await send("interrupted");
  await send("last");
  ack("interrupted", null);
  assert.equal(requests.length, 0, "ignore a superseded negative acknowledgement");
  ack("last", null);
  assert.deepEqual(requests, ["A"]);
  assert.equal(c.pendingTeacherSyncTokenByStudent.size, 0);
  assert.equal(c.teacherSyncAckTimerByStudent.size, 0);
  c.modalReceiver.accept(12, () => true);
  await send("new");
  assert.equal(sent.at(-1).action.boardBaseline, 12);
  ack("last", null, "request-A");
  ack("new", 13);
  assert.equal(c.modalReceiver.revision, 13, "editing resumes on the replacement board");
  assert.equal(requests.length, 1);
}
console.log("Teacher context passed: delayed feedback, class reset, canceled loads, save destinations, late assignment responses and editing after a file switch.");
