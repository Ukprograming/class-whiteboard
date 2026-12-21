// Local SDK substitute. Exercise the actual join, channel, send and receive code
// without authenticating a user or connecting to a Supabase project.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import vm from "node:vm";

const read = file => readFileSync("public/" + file, "utf8");
const api = read("js/supabase-api.js");
const localModule = name => read("js/" + name + ".js").replace(/^export /gm, "");
const source = [
  localModule("realtime-join-coordinator"),
  localModule("realtime-send-queue"),
  api.slice(api.indexOf("const config = window.")).replace(/^export /gm, ""),
  "globalThis.bridge = createRealtimeBridge(); globalThis.api = { boardApi, assignmentApi };"
].join("\n");

const roster = ["a", "b"].map(id => ({ id: "record-" + id, student_login_id: id }));
const channels = new Set();
const sent = [];
function client(userId) {
  const role = userId === "teacher" ? "teacher" : "student";
  const topics = [];
  const sdk = {
    auth: { getSession: async () => ({ data: { session: { user: { id: userId, app_metadata: { role } } } } }) },
    from(table) {
      assert(["classes", "students"].includes(table), "no shared board table reads on join");
      return {
        data: roster,
        select() { return this; }, eq() { return this; },
        async maybeSingle() {
          return { data: table === "classes" ? { id: "id", teacher_id: "teacher" }
            : roster.find(row => row.student_login_id === userId) };
        },
      };
    },
    channel(topic, options) {
      if (topic.startsWith("class:")) assert.equal(options.config.private, true);
      topics.push(topic);
      const ch = {
        topic,
        on(type, filter, fn) { this[type] = fn; return this; },
        subscribe(fn) { channels.add(this); this.status = fn; fn("SUBSCRIBED"); return this; },
        track(data) { this.presenceData = data; },
        presenceState() {
          return Object.fromEntries([...channels].filter(c => c.topic === topic && c.presenceData)
            .map(c => [c.presenceData.socketId, [c.presenceData]]));
        },
        async send(message) {
          sent.push({ topic, event: message.payload.eventName });
          for (const peer of channels) {
            if (peer !== this && peer.topic === topic) peer.broadcast?.(structuredClone(message));
          }
          return "ok";
        },
      };
      return ch;
    },
    removeChannel(channel) { channels.delete(channel); },
  };
  const runtime = vm.createContext({
    window: { location: { pathname: role + ".html" },
      CLASS_WHITEBOARD_CONFIG: { supabaseUrl: "https://test.invalid", supabaseAnonKey: "test" } },
    crypto, setTimeout, clearTimeout, TextEncoder, console: { ...console, warn() {} },
    createClient: () => sdk, deterministicSpreadDelay: () => 0,
    waitForRealtimeSpread: async () => {}, recordDiagnostic() {},
  });
  vm.runInContext(source, runtime);
  const { bridge, api } = runtime;
  const received = [];
  for (const event of ["shared-board-action", "shared-board-snapshot", "teacher-whiteboard-action",
    "student-whiteboard-action", "student-board-state", "teacherSharedImage", "teacher-form-opened"]) {
    bridge.on(event, () => received.push(event));
  }
  return { topics, received, bridge, ...api };
}

const teacher = client("teacher"), a = client("a"), b = client("b");
const classCode = "TEST";
for (const [page, nickname] of [[a, "a"], [b, "b"], [teacher, "teacher"]]) {
  assert.equal(await page.bridge.emit(page === teacher ? "join-teacher" : "join-class", { classCode, nickname }), true);
  assert.deepEqual(page.topics, ["class:TEST:presence", "class:TEST:announcements",
    page === teacher ? "class:TEST:teacher-inbox" : "class:TEST:student:record-" + nickname]);
  for (const method of ["saveSharedBoardSnapshot", "stopSharedBoard", "getActiveSharedBoard"]) {
    assert.equal(page.boardApi[method], undefined);
  }
  for (const event of ["shared-board-action", "shared-board-snapshot"]) {
    assert.equal(await page.bridge.emit(event, { classCode }), false);
    for (const ch of channels) ch.broadcast?.({ payload: { senderSocketId: "legacy", eventName: event, payload: { classCode } } });
  }
}
assert.equal(sent.length, 0);

const action = { type: "stroke", stroke: { id: 1 } };
assert(await teacher.bridge.emit("teacher-whiteboard-action", { targetStudentSocketId: a.bridge.id, action }));
assert(await a.bridge.emit("student-whiteboard-action", { targetTeacherSocketId: teacher.bridge.id, action }));
assert(await a.bridge.emit("student-board-state", { targetTeacherSocketId: teacher.bridge.id, boardData: {} }));
assert(await teacher.bridge.emit("teacherShareToStudent", { studentSocketId: a.bridge.id, imageData: "sample" }));
assert(sent.every(item => item.topic === "class:TEST:student:record-a"));
assert.deepEqual(teacher.received, ["student-whiteboard-action", "student-board-state"]);
assert.deepEqual(a.received, ["teacher-whiteboard-action", "teacherSharedImage"]);
assert.deepEqual(b.received, []);
assert(await teacher.bridge.emit("teacher-form-opened", { classCode, runId: "quiz" }));
assert.deepEqual(b.received, ["teacher-form-opened"]);
assert.equal(a.received.at(-1), "teacher-form-opened");

let refreshes = 0;
const unsubscribe = a.assignmentApi.subscribeStudentAssignments("record-a", () => refreshes++);
const assignment = [...channels].find(c => c.topic === "student-assignment-files:record-a");
assert.equal(refreshes, 1);
assignment.postgres_changes();
assignment.status("CHANNEL_ERROR");
assignment.status("SUBSCRIBED");
assert.equal(refreshes, 3);
unsubscribe();
for (const page of [teacher, a, b]) await page.bridge.emit("leave-class");
assert.equal(channels.size, 0);
for (const file of ["teacher.html", "student.html", "js/app-config.js", "js/teacher.js", "js/student.js"]) {
  assert.doesNotMatch(read(file), /shared-board-(action|snapshot)|sharedBoard/i, file);
}
console.log("Classroom routing passed: individual feedback, monitoring, class notices and assignment reconnect, no peer editing.");
