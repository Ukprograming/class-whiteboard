// Exercise the teacher UI with local sample questions and answers only.
const { chromium } = require(process.env.PLAYWRIGHT_MODULE || "playwright");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const server = require("./preview-clear-blue.cjs");

function fixture() {
  const questions = [
    { id: "q1", question_type: "single_choice", prompt: "速度と時間のグラフの傾きは何を表しますか？",
      options: ["移動距離", "加速度", "平均の速さ"].map((label, i) => ({ id: String(i), label })) },
    { id: "q2", question_type: "text", prompt: "今日の授業で気づいたことを書いてください。" },
    { id: "q3", question_type: "multiple_choice", prompt: "もう一度練習したい内容を選んでください。",
      options: ["グラフの読み方", "単位の換算"].map((label, i) => ({ id: String(i), label })) },
  ];
  const titles = ["運動と力の振り返り", "実験前の予想とその理由", "授業の理解度チェック", "力のつり合い", "波の性質", "光の屈折", "電流と電圧", "運動量の保存"];
  const templates = titles.map((title, i) => ({
    title, id: "t" + i, questions: questions.slice(0, 3 - i % 3), updated_at: new Date(2026, 11, 21 - i, 14, 15),
  }));
  if (location.search.includes("empty")) templates.length = 0;
  const runs = templates.map((t, i) => ({ ...t, id: "r" + i, status: "closed", started_at: t.updated_at }));
  const roster = Array.from({ length: 32 }, (_, i) => ({ id: "s" + i, display_name: "生徒 " + (i + 1), student_login_id: "id-" + i }));
  const answers = ["傾きが一定なら、加速度も一定になる。", "同じ時間で速さが同じだけ変わった。", "グラフの面積から移動距離も求められる。"];
  const responses = roster.slice(0, 24).flatMap((student, i) => [
    { student_id: student.id, student, run_question_id: "q1", selected_option_ids: [i < 4 ? "0" : i < 22 ? "1" : "2"] },
    { student_id: student.id, student, run_question_id: "q2", answer_text: answers[i % answers.length] },
  ]);
  let active = null;
  return {
    enabled: true, listTemplates: async () => templates, listRunHistory: async () => runs,
    getActiveRun: async () => active, getRun: async id => runs.find(run => run.id === id),
    getRoster: async () => roster, getResponses: async () => responses,
    subscribeToResponses: (_id, refresh) => { window.refreshForm = refresh; return () => {}; },
    startRun: async id => {
      active = { ...templates.find(t => t.id === id), id: "live", status: "open", started_at: new Date() };
      runs.unshift(active);
      return active.id;
    },
    closeRun: async () => { active.status = "closed"; active = null; },
    saveTemplate: async data => {
      templates.unshift({ ...data, id: "new", updated_at: new Date(),
        questions: data.questions.map(q => ({ ...q, question_type: q.questionType })) });
    },
  };
}

async function run() {
  const dir = "output/playwright/form-center/";
  fs.mkdirSync(dir, { recursive: true });
  await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
  const origin = "http://127.0.0.1:" + server.address().port;
  const browser = await chromium.launch({ channel: process.env.PLAYWRIGHT_CHANNEL || "msedge", headless: true });
  try {
    const page = await browser.newPage({ viewport: { width: 1366, height: 768 }, hasTouch: true });
    const errors = [];
    page.on("pageerror", e => { errors.push(e.message); console.error(e.stack); });
    page.setDefaultTimeout(4500);
    await page.route("**/*", route => route.request().url().startsWith(origin + "/") ? route.continue() : route.abort());
    await page.route(origin + "/js/form-api.js*", route => route.fulfill({
      contentType: "text/javascript", body: "export const formApi = (" + fixture.toString() + ")();",
    }));
    await page.addInitScript(() => { window.pdfjsLib = { GlobalWorkerOptions: {} }; });
    const shot = async name => {
      await page.mouse.move(3, 3);
      await page.screenshot({ path: dir + name + ".png", animations: "disabled" });
    };
    const sizes = [[320, 568], [360, 640], [390, 844], [520, 740], [600, 800], [683, 384], [768, 1024], [1024, 768], [1366, 768]];
    const issues = [];
    const checkLayout = async (state, root = "#formPanel") => {
      for (const [width, height] of sizes) {
        await page.setViewportSize({ width, height });
        const overflow = await page.locator(root).evaluate(container => {
          const problems = [container, ...container.querySelectorAll("*")].filter(el =>
            el.clientWidth && el.scrollWidth > el.clientWidth + 2 &&
            !el.matches("input, textarea, select, .form-response-table-scroll, th, td, svg, svg *")
          ).map(el => [el.id || el.className, el.clientWidth, el.scrollWidth]);
          const shell = container.querySelector(".form-response-table-shell");
          if (shell && shell.clientHeight && shell.scrollHeight > shell.clientHeight + 1) {
            problems.push(["table clipped", shell.clientHeight, shell.scrollHeight]);
          }
          return problems;
        });
        if (overflow.length) issues.push({ state, width, overflow });
        if (width === 320 || (state === "presentation" && width === 768)) await shot(state + "-" + width);
      }
    };
    await page.goto(origin + "/teacher.html?lesson=1");
    await page.tap("#formToggleBtn");
    await page.waitForSelector("#formLiveEmpty");
    await page.waitForSelector("#formRecentList article");
    assert.equal(await page.locator("#formRecentList article").count(), 3);
    await shot("empty");
    await checkLayout("empty");
    await page.tap("#formLiveOpenTemplatesBtn");
    await page.waitForSelector("#formTemplateList article");
    await shot("templates");
    await page.fill("#formTemplateSearch", "運動");
    assert.equal(await page.locator("#formTemplateList article").count(), 2);
    await page.fill("#formTemplateSearch", "一致しない");
    await page.click("#formTemplateList .form-empty-state button");
    assert.equal(await page.locator("#formTemplateList article").count(), 8);
    await page.tap("#formExcelBtn");
    await page.tap('#formTemplateList [data-action="more"]');
    await checkLayout("tools");
    const download = page.waitForEvent("download");
    await page.click('#formTemplateList [data-action="export"]');
    assert.match((await download).suggestedFilename(), /\.xlsx$/);
    await page.setInputFiles("#formQuestionImportFile", "public/templates/form-question-template.xlsx");
    await page.waitForSelector("#formEditorBackdrop:not(.hidden)");
    assert.match(await page.textContent("#formEditorHeading"), /Excel/);
    page.once("dialog", dialog => dialog.accept());
    await page.click("#formEditorCancelBtn");
    await page.tap("#formExcelBtn");
    await page.tap('#formTemplateList [data-action="more"]');
    await page.click("#formCreateBtn");
    await shot("editor");
    await page.focus("#formEditorSaveBtn");
    await page.keyboard.press("Tab");
    assert(await page.isVisible("#formEditorCloseBtn:focus"));
    await page.keyboard.press("Shift+Tab");
    assert(await page.isVisible("#formEditorSaveBtn:focus"));
    await page.click("#formEditorSaveBtn");
    assert(await page.isVisible('#formEditorTitle[aria-invalid="true"]:focus'));
    await page.fill("#formEditorTitle", "グラフから読み取れること");
    await page.click("#formEditorSaveBtn");
    assert(await page.isVisible('textarea[aria-invalid="true"]:focus'));
    await page.fill("#formQuestionEditorList textarea", "グラフから何がわかりましたか？");
    await page.tap('[data-add-form-question="single_choice"]');
    await page.locator("#formQuestionEditorList textarea").last().fill("等加速度直線運動ですか？");
    await page.tap('[data-option-action="add"]');
    const options = page.locator("#formQuestionEditorList [data-option-field]");
    await options.nth(0).fill("はい");
    await options.nth(1).fill("いいえ");
    await options.nth(2).fill("判断できない");
    const type = page.locator("#formQuestionEditorList select").last();
    await type.selectOption("text");
    await type.selectOption("single_choice");
    assert.equal(await options.nth(2).inputValue(), "判断できない");
    await checkLayout("editor", ".form-editor-dialog");
    page.once("dialog", dialog => dialog.dismiss());
    await page.keyboard.press("Escape");
    assert(await page.isVisible("#formEditorBackdrop"));
    await page.click("#formEditorSaveBtn");
    await page.waitForSelector("#formEditorBackdrop.hidden", { state: "attached" });
    assert.equal(await page.locator("#formTemplateList h4").first().textContent(), "グラフから読み取れること");
    await page.click('[data-form-tab="live"]');
    await page.locator('#formRecentList [data-action="start"]').nth(1).tap();
    await page.waitForFunction(() => document.querySelector("#formResponseCount").textContent === "24");
    assert.equal(await page.locator("#formResponseProgress").evaluate(el => el.style.width), "75%");
    await shot("live");
    await checkLayout("live");
    await page.tap('[data-form-tab="templates"]');
    assert(await page.isDisabled('#formTemplateList [data-action="start"]'));
    await page.tap("#formActiveNotice");
    await page.tap("#formLiveTableViewBtn");
    await page.tap("#formLiveStudentNamesToggle");
    assert.match(await page.innerText("#formLiveResults"), /生徒 1/);
    await checkLayout("table");
    const table = page.locator("#formLiveResults .form-response-table-scroll");
    const previous = await table.elementHandle();
    await table.evaluate(el => { el.scrollTop = 65; el.scrollLeft = 80; window.refreshForm(); });
    await previous.waitForElementState("hidden");
    assert.deepEqual(await table.evaluate(el => [el.scrollTop, el.scrollLeft]), [65, 80]);
    await table.evaluate(el => { el.scrollTop = el.scrollHeight; el.scrollLeft = el.scrollWidth; });
    assert(await table.evaluate(el => {
      const cell = el.querySelector("tr:last-child td:last-child").getBoundingClientRect();
      const area = el.getBoundingClientRect();
      return cell.bottom <= area.bottom + 1 && cell.right <= area.right + 1;
    }));
    await page.click("#formPresentResultsBtn");
    assert.doesNotMatch(await page.innerText("#formPresentedResults"), /生徒 1/);
    await shot("presentation");
    await checkLayout("presentation", ".form-results-dialog");
    await page.tap("#formPresentedTableViewBtn");
    assert.doesNotMatch(await page.innerText("#formPresentedResults"), /生徒 1/);
    await page.tap("#formPresentedStudentNamesToggle");
    await page.click("#formResultsCloseBtn");
    await page.click("#formPresentResultsBtn");
    assert.equal(await page.getAttribute("#formPresentedStudentNamesToggle", "aria-checked"), "false");
    await page.keyboard.press("Escape");
    await page.tap("#formLiveStudentNamesToggle");
    await page.tap("#formLiveAggregateViewBtn");
    await page.setViewportSize({ width: 390, height: 844 });
    await shot("mobile-live");
    await page.click('[data-form-tab="history"]');
    await page.waitForSelector("#formHistoryList article");
    await shot("mobile-history");
    await page.fill("#formHistorySearch", "運動");
    assert.equal(await page.locator("#formHistoryList article").count(), 3);
    await page.setViewportSize({ width: 320, height: 568 });
    await page.tap('#formHistoryList [data-action="view"]');
    await page.waitForSelector("#formHistoryBackBtn");
    await shot("history-result-320");
    await page.click("#formHistoryBackBtn");
    assert.equal(await page.inputValue("#formHistorySearch"), "運動");
    await page.fill("#formHistorySearch", "");
    const last = page.locator('#formHistoryList [data-action="view"]').last();
    await last.scrollIntoViewIfNeeded();
    const scroll = await page.locator("#formHistoryView").evaluate(el => el.scrollTop);
    assert(scroll > 0);
    await last.tap();
    await page.waitForSelector("#formHistoryBackBtn");
    await page.keyboard.press("Escape");
    assert.equal(await page.locator("#formHistoryView").evaluate(el => el.scrollTop), scroll);
    await page.click('[data-form-tab="live"]');
    page.once("dialog", dialog => dialog.accept());
    await page.tap("#formCloseRunBtn");
    await page.waitForSelector("#formLiveEmpty");
    await page.goto(origin + "/teacher.html?lesson=1&empty=1");
    await page.tap("#formToggleBtn");
    await page.waitForSelector('#formLiveEmpty:visible');
    assert.equal(await page.innerText("#formWelcomeAction"), "Excelから作成");
    await shot("first-use");
    await page.tap("#formLiveOpenTemplatesBtn");
    assert(await page.isVisible("#formExcelTools"));
    await page.tap("#formCreateBtn");
    await page.click("#formEditorCloseBtn");
    await page.tap('[data-form-tab="live"]');
    await page.tap("#formCreateBtn");
    await page.fill("#formEditorTitle", "授業の振り返り".repeat(12));
    await page.fill("#formQuestionEditorList textarea", "a".repeat(600));
    await page.tap("#formEditorSaveBtn");
    await page.tap('#formTemplateList [data-action="start"]');
    await page.waitForSelector("#formLiveResults .form-result-card");
    assert(await page.locator("#formLiveResults").evaluate(el =>
      el.clientHeight >= 100 && el.clientWidth === el.scrollWidth));
    assert.deepEqual(issues, []);
    assert.deepEqual(errors, []);
    console.log("Form center passed: creation, validation, Excel, search, live updates, projection privacy, history and layout.");
  } finally {
    await browser.close();
  }
}

run().catch(error => { console.error(error); process.exitCode = 1; }).finally(() => server.close());
