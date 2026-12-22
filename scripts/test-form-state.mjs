import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import vm from "node:vm";
import { randomUUID } from "node:crypto";

const turn = () => new Promise(resolve => setImmediate(resolve));
function deferred() {
  let resolve;
  const promise = new Promise(done => { resolve = done; });
  return { promise, resolve };
}

// Run both controllers with the actual event handlers, but no network or DOM dependency.
class Element {
  constructor(tag) {
    this.tag = tag;
    this.children = [];
    this.dataset = {};
    this.value = "";
    this.textContent = "";
    this.style = {};
    this.listeners = {};
    const classes = new Set();
    this.classList = {
      add: name => classes.add(name),
      remove: name => classes.delete(name),
      toggle: (name, on) => on ? classes.add(name) : classes.delete(name),
      contains: name => classes.has(name),
    };
  }
  set innerHTML(value) { this.children = []; }
  append(...children) { this.children.push(...children); }
  appendChild(child) { this.children.push(child); return child; }
  addEventListener(event, callback) { this.listeners[event] = callback; }
  click() { if (!this.disabled) this.listeners.click?.({ target: this }); }
  setAttribute() {}
  removeAttribute() {}
  querySelector() { return null; }
  find(tag) {
    return this.tag === tag ? this : this.children.map(child => child.find?.(tag)).find(Boolean);
  }
}

function fixture(role) {
  const elements = new Map();
  const get = id => {
    if (!elements.has(id)) elements.set(id, new Element(id));
    return elements.get(id);
  };
  const document = {
    getElementById: get, createElement: tag => new Element(tag),
    createDocumentFragment: () => new Element("fragment"),
    createTextNode: value => ({ textContent: value }),
    querySelectorAll: () => [], addEventListener() {},
  };
  const events = {};
  const downloads = [];
  const timers = new Set();
  const run = {
    id: "run-1", status: "open", title: "Test",
    questions: [
      { id: "text", prompt: "Explain", question_type: "text", required: true },
      { id: "choice", prompt: "Choose", question_type: "multiple_choice", required: true,
        options: [{ id: "a", label: "A" }, { id: "b", label: "B" }] },
    ],
  };
  const api = {
    enabled: true, getActiveRun: async () => run, getMyResponses: async () => [],
    listMyRunHistory: async () => [run], listTemplates: async () => [],
  };
  const ctx = vm.createContext({
    formApi: api, document, window: {}, crypto: { randomUUID },
    replaceMaterialIcons() {}, requestAnimationFrame() {},
    exportFormResponsesXlsx: data => downloads.push(data),
    URL: { createObjectURL: () => "blob:test", revokeObjectURL() {} },
    Image: class {
      constructor() { this.naturalWidth = 100; this.naturalHeight = 150; }
      set src(url) { this.onload(); }
    },
    setTimeout(fn) { timers.add(fn); return fn; },
    clearTimeout(fn) { timers.delete(fn); },
  });
  const source = readFileSync(new URL(`../public/js/${role}-forms.js`, import.meta.url), "utf8");
  vm.runInContext(source.slice(source.indexOf("const QUESTION_LABELS")).replace("export function", "function"), ctx);
  const start = () => (role === "teacher" ? ctx.initTeacherForms : ctx.initStudentForms)({
    socket: { on: (event, callback) => { events[event] = callback; } }, getClassCode: () => "TEST",
  });
  const flush = async () => {
    for (const fn of [...timers]) { timers.delete(fn); fn(); }
    await turn();
  };
  return { get, api, events, run, downloads, start, flush };
}

{
  const { get, api, start } = fixture("teacher");
  const upload = deferred(), commit = deferred();
  const saved = [], removed = [];
  Object.assign(api, {
    listTemplates: async () => ["A", "B"].map(id => ({
      id, title: "Form " + id, questions: [{ prompt: id, question_type: "text" }],
    })),
    uploadQuestionImage: () => upload.promise,
    removeQuestionImages: async paths => removed.push(...paths),
    saveTemplate: data => { saved.push(data); return commit.promise; },
  });
  start();
  await turn();
  const edit = index => get("formTemplateList").children[index].children[2].children[1].click();
  edit(0);
  const list = get("formQuestionEditorList");
  list.listeners.change({ target: {
    closest: () => list.children[0], dataset: { questionField: "image" },
    files: [{ type: "image/jpeg", size: 200 }],
  } });
  await turn();
  const save = get("formEditorSaveBtn");
  save.click();
  assert.equal(save.disabled, true);
  get("formEditorCancelBtn").click();
  edit(1);
  assert.equal(save.disabled, false);
  upload.resolve({ imagePath: "test.jpg", imageMimeType: "image/jpeg", imageWidth: 100, imageHeight: 150 });
  await turn();
  assert.deepEqual(removed, ["test.jpg"]);
  assert.equal(saved.length, 0, "cancelled uploads must not write the next editor's form");
  assert.equal(get("formEditorTitle").value, "Form B");
  save.click();
  assert.equal(saved[0].id, "B");
  assert.equal(saved[0].title, "Form B");
  assert.equal(saved[0].questions[0].prompt, "B");
  get("formEditorCloseBtn").click();
  edit(0);
  commit.resolve();
  await turn();
  assert.equal(get("formEditorBackdrop").classList.contains("hidden"), false, "late commit must not close A");
  assert.equal(get("formEditorTitle").value, "Form A");
}

{
  const { get, api, start } = fixture("student");
  const first = deferred(), next = deferred();
  api.listMyRunHistory = () => first.promise;
  const forms = start();
  await forms.refreshActiveRun();
  get("studentFormHistoryTab").click();
  const status = () => get("studentFormHistoryList").children[0];
  assert(status().classList.contains("loading-inline"));
  api.listMyRunHistory = () => next.promise;
  await forms.refreshActiveRun();
  first.resolve([]);
  await turn();
  assert.match(status().textContent, /読み込んでいます/);
  next.resolve([]);
  await turn();
  assert.match(status().textContent, /ありません/);
  assert(!status().classList.contains("loading-inline"));
}

{
  const { get, api, events, run, start } = fixture("student");
  const forms = start();
  await forms.refreshActiveRun();
  const cards = () => get("studentFormQuestions").children;
  const [q1, q2] = cards();
  const text = q1.find("textarea");
  const option = q2.find("input");
  const edit = value => { text.value = value; q1.listeners.input(); };
  edit("draft");
  option.checked = true;
  q2.listeners.input();
  events["realtime-reconnected"]();
  await turn();
  assert.equal(cards()[0].find("textarea"), text);
  assert.equal(text.value, "draft");
  assert.equal(cards()[1].find("input").checked, true);
  api.submitResponse = async () => { throw new Error("temporary failure"); };
  q1.find("button").click();
  await turn();
  assert.equal(cards()[0].find("textarea").value, "draft");
  assert.equal(cards()[1].find("input").checked, true);
  assert.equal(get("studentFormStatus").textContent, "temporary failure");
  const pending = deferred();
  api.submitResponse = () => pending.promise;
  q1.find("button").click();
  edit("newer draft");
  pending.resolve({ run_question_id: "text", answer_text: "draft" });
  await turn();
  assert.equal(q1.find("span").textContent, "変更は未送信");
  edit("draft");
  assert.equal(q1.find("span").textContent, "送信済み");
  edit("revised");
  assert.equal(q1.find("span").textContent, "変更は未送信");
  api.getMyResponses = async () => [
    { run_question_id: "text", answer_text: "draft" },
    { run_question_id: "choice", selected_option_ids: ["a"] },
  ];
  await forms.refreshActiveRun();
  assert.equal(text.value, "revised");
  assert.match(get("studentFormProgress").textContent, /^1 \/ 2/);
  assert.equal(get("studentFormDoneBtn").textContent, "あとで続ける");
  edit("draft");
  assert.equal(get("studentFormDoneBtn").textContent, "回答完了");
  api.getActiveRun = async () => ({ ...run, id: "run-2" });
  api.getMyResponses = async () => [];
  await forms.refreshActiveRun();
  assert.equal(cards()[0].find("textarea").value, "", "another run starts clean");
  assert.ok(!cards()[1].find("input").checked);
}

{
  const { get, api, start, flush, events, downloads } = fixture("teacher");
  const rows = [1, 2, 3, 4].map(student_id => ({ student_id, run_question_id: "text", answer_text: "answer" }));
  let changed, status;
  Object.assign(api, {
    getResponses: async () => [], getRoster: async () => rows.map(({ student_id }) => ({ id: student_id })),
    subscribeToResponses(id, change, notify) { changed = change; status = notify; return () => {}; },
  });
  await start().refreshForClass();
  const count = () => get("formResponseCount").textContent;
  const older = deferred();
  api.getResponses = () => older.promise;
  changed();
  await flush();
  api.getResponses = async () => rows.slice(0, 2);
  changed();
  await flush();
  assert.equal(count(), "2");
  older.resolve(rows.slice(0, 1));
  await turn();
  assert.equal(count(), "2", "late queries cannot regress the live count");
  api.getResponses = async () => rows.slice(0, 3);
  status("TIMED_OUT");
  status("SUBSCRIBED");
  await flush();
  assert.equal(count(), "3", "refresh missed responses after subscription recovery");
  api.getResponses = async () => rows;
  get("formLiveExportBtn").click();
  await turn();
  assert.equal(downloads[0].responses.length, 4);
  assert.equal(count(), "4");
  api.getResponses = async () => { throw new Error("offline"); };
  get("formPresentedExportBtn").click();
  await turn();
  assert.equal(downloads.length, 1, "never export stale results on read failure");
  api.getResponses = async () => rows.slice(0, 2);
  events["realtime-reconnected"]();
  await turn();
  assert.equal(count(), "2");
}
console.log("Form editor isolation, history loading, unsent student answers, response ordering and Excel refresh passed.");
