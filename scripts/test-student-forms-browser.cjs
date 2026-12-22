// Exercise the real student module against local classroom fixtures.
const { chromium } = require(process.env.PLAYWRIGHT_MODULE || "playwright");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const server = require("./preview-clear-blue.cjs");

function fixture() {
  const questions = [
    { id: "q1", required: true, question_type: "single_choice", prompt: "速度と時間のグラフの傾きは何を表しますか？",
      options: ["移動距離", "加速度", "平均の速さ"].map((label, i) => ({ id: String(i), label })) },
    { id: "q2", required: true, question_type: "text", prompt: "今日の授業で気づいたことを書いてください。" },
    { id: "q3", required: false, question_type: "multiple_choice", prompt: "もう一度練習したい内容を選んでください。",
      options: ["グラフの読み方", "単位の換算", "加速度の計算"].map((label, i) => ({ id: String(i), label })) },
  ];
  const titles = ["運動と力の振り返り", "実験前の予想とその理由", "授業の理解度チェック", "力のつり合い", "波の性質", "光の屈折", "電流と電圧", "運動量の保存"];
  const runs = titles.map((title, i) => ({ id: "r" + i, title, started_at: new Date(2026, 11, 22 - i, 13, 52),
    status: i ? "closed" : "open", questions }));
  window.runs = runs;
  runs[2].questions = [{ ...questions[1], image_path: "example.png", prompt: "図の形を説明してください。" }];
  runs[3].questions = [{ ...questions[1], prompt: "a".repeat(1000) }];
  const saved = new Map();
  const calls = window.calls = [];
  return {
    enabled: true, getActiveRun: async () => runs.find(r => r.status === "open"),
    getRun: async id => runs.find(r => r.id === id),
    listMyRunHistory: async () => {
      if (window.historyOffline) throw new Error("offline");
      return runs;
    },
    getQuestionImageUrl: async () => document.getElementById("whiteboard").toDataURL(),
    getMyResponses: async id => id === "r0" ? [...saved.values()] : id === "r3" ? [] : [
      { run_question_id: "q1", selected_option_ids: ["1"] },
      { run_question_id: "q2", answer_text: "グラフの傾きが一定なら加速度も一定になる。" },
    ],
    submitResponse: async data => {
      calls.push(data);
      if (window.hold === data.questionId) await new Promise(resolve => { window.release = resolve; });
      if (window.fail === data.questionId) throw new Error("送信できませんでした。");
      const answer = { run_question_id: data.questionId, answer_text: data.answerText, selected_option_ids: data.selectedOptionIds };
      saved.set(data.questionId, answer);
      return answer;
    },
  };
}

async function run() {
  const dir = "output/playwright/student-forms/";
  fs.mkdirSync(dir, { recursive: true });
  await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
  const origin = "http://127.0.0.1:" + server.address().port;
  const browser = await chromium.launch({ channel: process.env.PLAYWRIGHT_CHANNEL || "msedge", headless: true });
  try {
    const page = await browser.newPage({ viewport: { width: 1366, height: 768 }, hasTouch: true });
    const errors = [];
    page.on("pageerror", error => { errors.push(error.message); console.error(error.stack); });
    page.setDefaultTimeout(6500);
    await page.route("**/*", route => route.request().url().startsWith(origin + "/") ? route.continue() : route.abort());
    await page.route(origin + "/js/form-api.js*", route => route.fulfill({
      contentType: "text/javascript", body: "export const formApi = (" + fixture.toString() + ")();",
    }));
    await page.route(origin + "/js/supabase-api.js*", async route => {
      const response = await route.fetch();
      const body = (await response.text())
        .replace("const handlers=new Map();", "const handlers=window.handlers=new Map();")
        .replace("on(name,fn){handlers.set(name,fn);}", `on(name,fn){
          const prev=handlers.get(name);
          handlers.set(name,payload=>{ prev?.(payload); return fn(payload); });
        }`);
      await route.fulfill({ response, body });
    });
    await page.addInitScript(() => { window.pdfjsLib = { GlobalWorkerOptions: {} }; });
    const shot = async name => {
      await page.mouse.move(2, 2);
      await page.screenshot({ path: dir + name + ".png", animations: "disabled" });
    };
    const size = (width, height) => page.setViewportSize({ width, height });
    const emit = (event, data) => page.evaluate(([event, data]) => window.handlers.get(event)(data), [event, data]);
    const issues = [];
    const checkLayout = async name => {
      for (const [width, height] of [[320,568],[360,640],[390,844],[568,320],[600,800],[683,384],[768,1024],[1024,768],[1366,768]]) {
        await size(width, height);
        const problems = await page.evaluate(() => {
          const dialog = document.querySelector("#studentFormImageBackdrop:not(.hidden) .student-form-image-dialog, #studentFormBackdrop .student-form-dialog");
          const issues = [];
          for (const el of [dialog, ...dialog.querySelectorAll("*")]) {
            if (el.clientWidth && el.scrollWidth > el.clientWidth + 2 && !el.matches("input,textarea,svg,svg *,#studentFormImageTitle")) {
              issues.push([el.id || el.className, el.clientWidth, el.scrollWidth]);
            }
          }
          for (const el of dialog.querySelectorAll("header button, footer button, .student-form-progress button")) {
            if (!el.getClientRects().length) continue;
            const r = el.getBoundingClientRect();
            if (r.top < 0 || r.bottom > innerHeight || r.left < 0 || r.right > innerWidth || r.height < 38) issues.push([el.id, r.toJSON()]);
          }
          const scroller = dialog.querySelector(".student-form-view:not(.hidden) .student-form-questions");
          if (scroller && scroller.clientHeight < 100) issues.push(["short", scroller.clientHeight]);
          return issues;
        });
        if (problems.length) issues.push({ name, width, problems });
        if (width === 320 || width === 568 || width === 768) await shot(name + "-" + width);
      }
    };
    await page.goto(origin + "/student.html?lesson=1");
    await page.waitForFunction(() => !document.body.dataset.library && window.handlers?.has("teacher-form-opened"));
    await emit("teacher-form-opened", { classCode: "DEMO", runId: "r0" });
    await page.waitForSelector('[data-run-question-id="q1"]');
    await page.waitForFunction(() => document.querySelector("#studentFormTitle").textContent === "運動と力の振り返り");
    await shot("questions");
    assert(await page.isDisabled(".student-form-submit"));
    await page.locator(".student-form-option").nth(1).tap();
    await shot("selected");
    await checkLayout("selected");
    await size(320, 568);
    assert(await page.locator(".student-form-submit").first().evaluate(el =>
      el.getBoundingClientRect().bottom <= document.getElementById("studentFormQuestions").getBoundingClientRect().bottom));
    await size(390, 844);
    await shot("mobile-selected");
    const submit = page.locator(".student-form-question-actions button").first();
    await submit.tap();
    await page.waitForSelector(".student-form-question.is-answered");
    await shot("mobile-sent");
    await size(1366, 768);
    await shot("sent");
    await page.tap("#studentFormJump");
    assert(await page.isVisible('[data-run-question-id="q2"]:focus'));
    const answer = page.locator("#studentFormQuestions textarea");
    const multi = page.locator('[data-run-question-id="q3"] .student-form-option');
    await answer.fill("グラフの傾きが一定なら、加速度も一定になる。");
    await multi.first().tap();
    await multi.last().tap();
    await shot("batch");
    await checkLayout("batch");
    await page.tap("#studentFormDoneBtn");
    await size(320, 568);
    await shot("chip-320");
    await page.tap("#studentFormChip");
    await size(1366, 768);
    assert.match(await answer.inputValue(), /加速度/);
    await page.evaluate(() => { window.hold = "q2"; });
    await page.tap("#studentFormSendAll");
    await page.waitForFunction(() => !!window.release);
    assert(await page.isDisabled("#studentFormSendAll"));
    await answer.fill("送信中に入力した回答");
    await multi.last().tap();
    await page.evaluate(() => { window.release(); window.hold = ""; });
    await page.waitForSelector("#studentFormSendAll:enabled");
    assert.equal(await page.evaluate(() => window.calls.length), 2, "edits after clicking send must not be submitted");
    assert.equal(await answer.inputValue(), "送信中に入力した回答");
    assert.equal(await page.innerText('[data-run-question-id="q2"] .student-form-saved-label'), "変更は未送信");
    await page.evaluate(() => { window.fail = "q3"; });
    await page.tap("#studentFormSendAll");
    await page.waitForSelector('[data-run-question-id="q3"].is-error');
    assert(await page.isVisible('[data-run-question-id="q2"].is-answered'));
    assert.equal(await page.innerText("#studentFormDoneBtn"), "あとで続ける");
    await shot("retry");
    await page.evaluate(() => { window.fail = ""; });
    await page.tap('[data-run-question-id="q3"] .student-form-submit');
    await page.waitForFunction(() => document.querySelector("#studentFormDoneBtn").textContent === "回答完了");
    assert.deepEqual(await page.evaluate(() => window.calls.map(call => call.questionId)), ["q1","q2","q2","q3","q3"]);
    assert.equal(await page.innerText("#studentFormProgress"), "3 / 3問を送信済み");
    await shot("complete");
    await answer.fill("変更");
    await page.tap('[data-run-question-id="q2"] .student-form-restore');
    assert.equal(await answer.inputValue(), "送信中に入力した回答");
    await page.tap("#studentFormHistoryTab");
    await shot("history");
    await page.evaluate(() => { window.historyOffline = true; });
    await emit("realtime-reconnected", { classCode: "DEMO", nickname: "04" });
    await page.waitForSelector(".student-form-history-empty button");
    await page.evaluate(() => { window.historyOffline = false; });
    await page.tap(".student-form-history-empty button");
    await page.waitForSelector(".student-form-history-card");
    await page.evaluate(() => { window.runs[3].title = "長いフォーム名".repeat(16); });
    await page.tap("#studentFormHistoryTab");
    await checkLayout("history");
    await page.locator(".student-form-history-card button").nth(1).tap();
    await page.waitForSelector(".student-form-history-answer");
    await shot("detail");
    await page.keyboard.press("Escape");
    await page.fill("#studentFormSearch", "該当なし");
    await page.tap(".student-form-history-empty button");
    await page.fill("#studentFormSearch", "授業");
    await page.tap(".student-form-history-card button");
    await page.tap(".student-form-history-answer img");
    await page.waitForFunction(() => document.getElementById("studentFormImageFull").naturalWidth > 0);
    await shot("image");
    await page.keyboard.press("Escape");
    assert(await page.isVisible(".student-form-image-expand:focus"));
    await page.tap(".student-form-history-detail-header button");
    assert.equal(await page.inputValue("#studentFormSearch"), "授業");
    await page.fill("#studentFormSearch", "");
    await size(320, 568);
    const last = page.locator(".student-form-history-card button").last();
    await last.scrollIntoViewIfNeeded();
    const y = await page.locator("#studentFormHistoryList").evaluate(el => el.scrollTop);
    assert(y > 0);
    await last.tap();
    await page.tap(".student-form-history-detail-header button");
    assert.equal(await page.locator("#studentFormHistoryList").evaluate(el => el.scrollTop), y);
    await page.locator(".student-form-history-card button").nth(3).tap();
    await page.waitForSelector(".student-form-history-answer");
    await checkLayout("long");
    await page.tap("#studentFormActiveTab");
    await answer.fill("次のフォームには引き継がない回答");
    await multi.nth(1).tap();
    await page.evaluate(() => { window.hold = "q2"; window.release = null; });
    await page.tap("#studentFormSendAll");
    await page.waitForFunction(() => !!window.release);
    await page.evaluate(() => { window.runs[0].status = "closed"; });
    await emit("teacher-form-closed", { classCode: "DEMO", runId: "r0" });
    await page.waitForSelector("#studentFormHistoryView:not(.hidden)");
    await page.evaluate(() => { window.release(); window.runs[3].status = "open"; });
    await emit("teacher-form-opened", { classCode: "DEMO", runId: "r3" });
    await page.waitForSelector("#studentFormActiveView:not(.hidden)");
    assert.equal(await answer.inputValue(), "");
    assert.equal(await page.evaluate(() => window.calls.length), 6);
    assert.equal(await page.locator("#studentFormQuestions").evaluate(el => el.scrollTop), 0);
    await checkLayout("long-active");
    await size(390, 844);
    await answer.focus();
    await page.evaluate(() => {
      Object.defineProperty(visualViewport, "height", { configurable: true, value: 435 });
      visualViewport.dispatchEvent(new Event("resize"));
    });
    assert(await page.locator("#studentFormDoneBtn").evaluate(el => el.getBoundingClientRect().bottom <= 435));
    await page.evaluate(() => {
      delete visualViewport.height;
      visualViewport.dispatchEvent(new Event("resize"));
    });
    assert.deepEqual(issues, []);
    assert.deepEqual(errors, []);
    console.log("Student forms passed: 9 sizes, entry, progress, single and batch submissions, edits, retry, history, image and run changes.");
  } finally {
    await browser.close();
  }
}

run().catch(error => { console.error(error); process.exitCode = 1; }).finally(() => server.close());
