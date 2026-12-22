// Local classroom fixtures. No account credentials or live realtime service.
const assert = require("node:assert/strict");
const { chromium, webkit, devices } = require(process.env.PLAYWRIGHT_MODULE || "playwright");
const server = require("./preview-clear-blue.cjs");

async function checkLayout(page, selector) {
  const issues = await page.locator(selector).evaluate(panel => {
    const issues = [];
    for (const el of panel.querySelectorAll("textarea, button, select, input, [role=log]")) {
      const r = el.getBoundingClientRect();
      if (!el.getClientRects().length || el.closest("[role=log] button, #chatContacts button")) continue;
      if (r.left < -1 || r.right > innerWidth + 1 || r.top < -1 || r.bottom > innerHeight + 1 ||
          r.height < 30 || el.scrollWidth > el.clientWidth + 1 && el.matches("[role=log], [data-chat-template]")) {
        issues.push([el.id || el.className, r.toJSON(), el.scrollWidth, el.clientWidth]);
      }
    }
    return issues;
  });
  assert.deepEqual(issues, [], selector + " " + JSON.stringify([page.viewportSize(), issues]));
}

async function verify(browser, touch) {
  const origin = "http://127.0.0.1:" + server.address().port;
  const context = await browser.newContext(touch ? devices["iPad (gen 7)"] : { viewport: { width: 1366, height: 768 } });
  await context.route("**/*", r => r.request().url().startsWith(origin + "/") ? r.continue() : r.abort());
  await context.route(origin + "/js/supabase-api.js*", async route => {
    const response = await route.fetch();
    const body = (await response.text())
      .replace("const handlers=new Map();", "const handlers=window.handlers=new Map();window.sent=[];")
      .replace("async emit(name,payload){", `async emit(name,payload){
        if(name.includes("-chat-to-")){
          window.sent.push({name,...payload});
          return !window.failSend;
        }`);
    await route.fulfill({ response, body });
  });
  await context.addInitScript(() => { window.pdfjsLib = { GlobalWorkerOptions: {} }; });
  const page = await context.newPage();
  page.setDefaultTimeout(6000);
  const errors = [];
  page.on("pageerror", error => errors.push(error.message));
  const click = sel => touch ? page.tap(sel) : page.click(sel);
  const receive = (id, message, templateKind = "") => page.evaluate(([id, message, templateKind]) => {
    window.handlers.get("chat-message")({
      toRole: id === null ? "student" : "teacher", fromSocketId: "demo-" + id,
      fromNickname: id === null ? "先生" : "生徒0" + (id + 1), message, templateKind,
    });
  }, [id, message, templateKind]);
  const lastSent = () => page.evaluate(() => window.sent.at(-1));
  const text = sel => page.locator(sel).innerText();
  const input = page.locator("#chatInput");
  const log = page.locator("#chatMessages");
  const sizes = [[320, 568], [390, 750], [568, 320], [683, 384], [768, 1024], [1366, 768]];
  async function size(width, height) {
    await page.setViewportSize({ width, height });
    await page.evaluate(() => new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r))));
  }

  await page.goto(origin + "/teacher.html?lesson=1");
  await page.waitForFunction(() => document.querySelectorAll("#chatTargetSelect option").length === 7);
  await receive(0, "質問です", "question");
  await receive(0, "速さの単位は？");
  await receive(1, "できました", "check");
  assert.equal(await text("#chatNotifyDot"), "2");
  await click("#chatToggleBtn");
  if (touch) assert.notEqual(await page.evaluate(() => document.activeElement.id), "chatSearch");
  assert.equal(await input.isVisible(), false);
  assert.equal(await page.locator(".chat-contact").count(), 6);
  await click("#chatUnreadFilter");
  assert.equal(await page.locator(".chat-contact").count(), 2);
  await page.fill("#chatSearch", "生徒０１");
  assert.equal(await page.locator(".chat-contact").count(), 1);
  await click(".chat-contact");
  assert.equal(await text("#chatHomeCount"), "1");
  assert.equal(await page.inputValue("#chatTargetSelect"), "demo-0");
  assert.equal(await log.locator(".chat-message-row").count(), 2);
  assert(!/できました/.test(await log.innerText()));
  await input.fill("生徒01宛");
  await receive(2, "別の生徒の質問");
  assert.equal(await text("#chatHomeCount"), "2");
  assert.equal(await input.inputValue(), "生徒01宛");
  assert(!/別の生徒/.test(await log.innerText()));
  await page.selectOption("#chatTargetSelect", "demo-3");
  assert.equal(await input.inputValue(), "");
  assert.match(await input.getAttribute("aria-label"), /生徒04/);
  assert.match(await log.innerText(), /まだメッセージはありません/);
  assert(await page.isDisabled("#chatSendBtn"));
  await page.selectOption("#chatTargetSelect", "demo-0");
  assert.equal(await input.inputValue(), "生徒01宛");
  await input.dispatchEvent("keydown", { key: "Enter", isComposing: true });
  assert.equal(await lastSent(), undefined);
  await input.press("End");
  await input.press("Shift+Enter");
  await page.keyboard.insertText("２行目");
  await input.press("Enter");
  assert.equal((await lastSent()).targetSocketId, "demo-0");
  assert.equal((await lastSent()).message, "生徒01宛\n２行目");
  assert.equal(await input.inputValue(), "");
  await page.evaluate(() => { window.failSend = true; });
  await input.fill("生徒01に再送");
  await click("#chatSendBtn");
  await page.locator(".chat-retry").waitFor();
  await page.selectOption("#chatTargetSelect", "demo-3");
  assert.equal(await page.locator(".chat-retry").count(), 0);
  await page.evaluate(() => { window.failSend = false; });
  await page.selectOption("#chatTargetSelect", "demo-0");
  await click(".chat-retry");
  assert.equal((await lastSent()).targetSocketId, "demo-0");
  assert.equal((await lastSent()).message, "生徒01に再送");
  await receive(0, "a".repeat(800));
  for (const dims of sizes) {
    await size(...dims);
    await checkLayout(page, "#chatPanel");
  }
  await log.evaluate(el => { el.scrollTop = 0; });
  await log.evaluate(() => new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r))));
  await receive(0, "追加の質問");
  assert(await page.isVisible("#chatPanel .chat-jump"));
  await page.selectOption("#chatTargetSelect", "demo-3");
  assert.equal(await text("#chatHomeCount"), "3", "the unread student we left is now counted");
  await page.selectOption("#chatTargetSelect", "demo-0");
  assert.equal(await text("#chatHomeCount"), "2");
  await click("#chatHomeBtn");
  await page.fill("#chatSearch", "");
  assert.equal(await page.locator(".chat-contact").count(), 2);
  await page.keyboard.press("Escape");
  assert.equal(await page.getAttribute("#chatToggleBtn", "aria-expanded"), "false");
  assert.equal(await page.evaluate(() => document.activeElement.id), "chatToggleBtn");
  await click("#teacherModeStudentView");
  await click(".student-tile-chat-alert");
  assert.equal(await page.inputValue("#chatTargetSelect"), "demo-1");
  await click("#chatCloseBtn");
  await click(".tile-open");
  await page.fill("#modalChatInput", "この生徒だけ");
  await click('[data-modal-chat-reaction="clap"]');
  assert.equal((await lastSent()).reaction, "clap");
  assert.equal(await page.inputValue("#modalChatInput"), "この生徒だけ");
  await click("#studentModalNextBtn");
  assert.equal(await page.inputValue("#modalChatInput"), "");
  await page.fill("#modalChatInput", "確認しました");
  await click("#modalChatSendBtn");
  assert.equal((await lastSent()).targetSocketId, "demo-1");
  for (const dims of sizes) {
    await size(...dims);
    if (!await page.isVisible("#modalChatInput")) await click("#modalToggleChat");
    await checkLayout(page, "#modalChatPanel");
    if (await page.isVisible("#modalToggleChat")) {
      assert(await page.evaluate(() => {
        const toggle = document.getElementById("modalToggleChat");
        const r = toggle.getBoundingClientRect();
        const panel = document.getElementById("modalChatPanel").getBoundingClientRect();
        return panel.bottom <= r.top && toggle.contains(document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2));
      }), "The chat must leave its close button accessible at " + dims.join("x"));
    }
  }
  await page.goto(origin + "/student.html?lesson=1");
  await page.waitForFunction(() => document.querySelectorAll("#pageTabs .page-tab").length >= 3);
  await receive(null, "テスト");
  await click("#chatToggleBtn");
  assert(!await page.isVisible("#chatNotifyDot"));
  if (touch) assert.notEqual(await page.evaluate(() => document.activeElement.id), "chatInput");
  await input.fill("  ");
  assert(await page.isDisabled("#chatSendBtn"));
  await input.fill("質問を書いています");
  await click('[data-chat-reaction="idea"]');
  assert.equal((await lastSent()).reaction, "idea");
  await click('[data-chat-template-kind="repeat"]');
  assert.equal((await lastSent()).templateKind, "repeat");
  assert.equal(await input.inputValue(), "質問を書いています");
  await page.evaluate(() => { window.failSend = true; });
  await click("#chatSendBtn");
  await page.locator(".chat-retry").waitFor();
  await page.evaluate(() => { window.failSend = false; });
  await input.fill("次の質問");
  await click(".chat-retry");
  await page.locator(".chat-retry").waitFor({ state: "detached" });
  assert.equal((await lastSent()).message, "質問を書いています");
  assert.equal(await input.inputValue(), "次の質問");
  for (const dims of sizes) {
    await size(...dims);
    await checkLayout(page, "#chatPanel");
  }
  await page.evaluate(() => {
    for (let i = 0; i < 22; i++) window.handlers.get("chat-message")({ toRole: "student", message: "説明 " + i });
  });
  await log.evaluate(el => { el.scrollTop = 12; });
  await log.evaluate(() => new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r))));
  await receive(null, "最新のメッセージ");
  assert.equal(await log.evaluate(el => el.scrollTop), 12);
  await click(".chat-jump");
  assert(await log.evaluate(el => el.scrollHeight - el.scrollTop - el.clientHeight < 2));
  assert.deepEqual(errors, []);
  await context.close();
}

async function run() {
  await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
  const touch = process.argv.includes("--webkit");
  const browser = touch ? await webkit.launch() : await chromium.launch({ channel: process.env.PLAYWRIGHT_CHANNEL || "msedge" });
  try {
    await verify(browser, touch);
    console.log("Chat passed on local fixtures:", touch ? "WebKit touch" : "Chromium desktop");
  } finally {
    await browser.close();
  }
}
run().catch(error => { console.error(error); process.exitCode = 1; }).finally(() => server.close());
