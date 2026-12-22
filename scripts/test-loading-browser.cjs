// Gate the local preview APIs so each pending state is observable without sleeps.
const assert = require("node:assert/strict");
const fs = require("node:fs");
const { chromium } = require(process.env.PLAYWRIGHT_MODULE || "playwright");
const server = require("./preview-clear-blue.cjs");
const output = "output/playwright/loading/";

async function check(browser, origin, role) {
  const mobile = role === "student";
  const page = await browser.newPage({
    viewport: mobile ? { width: 375, height: 720 } : { width: 1366, height: 768 },
    hasTouch: mobile, reducedMotion: mobile ? "reduce" : "no-preference",
  });
  const errors = [], alerts = [];
  page.on("pageerror", error => errors.push(error.message));
  page.on("dialog", dialog => { alerts.push(dialog.message()); void dialog.accept(); });
  page.setDefaultTimeout(6000);
  await page.route("**/*", async route => {
    const url = new URL(route.request().url());
    if (url.origin !== origin) return route.abort();
    if (!["/js/supabase-api.js", "/js/form-api.js"].includes(url.pathname)) return route.continue();
    const response = await route.fetch();
    const code = await response.text();
    const body = url.pathname.endsWith("/form-api.js")
      ? code + '\nwindow.gate(formApi, "listRunHistory");'
      : code.replace("async emit(name,payload){", "async emit(name,payload){await window.delay(name);") + `
        for (const method of ["listStudentClasses","signInStudent","signInTeacher","getProfile"]) window.gate(authApi, method);
        for (const method of ["listClasses","listStudents"]) window.gate(managementApi, method);
        for (const method of ["readLibrary","loadBoard","saveBoard"]) window.gate(boardApi, method);`;
    await route.fulfill({ response, body });
  });
  await page.addInitScript(() => {
    window.calls = {};
    window.gates = new Map();
    window.hold = name => {
      let release;
      const promise = new Promise(resolve => { release = resolve; });
      window.gates.set(name, { promise, release });
    };
    window.delay = async name => {
      window.calls[name] = (window.calls[name] || 0) + 1;
      if (await window.gates.get(name)?.promise) throw new Error("テスト用の通信エラー");
    };
    window.gate = (api, name) => {
      const method = api[name];
      api[name] = async (...args) => { await window.delay(name); return method(...args); };
    };
    for (const name of ["getProfile", "signInStudent", "signInTeacher", "listClasses", "listStudentClasses", "join-class",
      "join-teacher", "readLibrary", "loadBoard", "saveBoard", "listRunHistory"]) window.hold(name);
  });
  const release = async (name, fail = false) => {
    await page.waitForFunction(key => window.calls[key], name);
    await page.evaluate(([key, error]) => {
      window.gates.get(key).release(error);
      window.gates.delete(key);
    }, [name, fail]);
  };
  const hold = name => page.evaluate(key => window.hold(key), name);
  const shot = name => page.screenshot({ path: output + role + "-" + name + ".png" });
  const status = page.locator("#loadingStatus");
  const idle = () => page.locator("#loadingStatus:empty").waitFor({ state: "attached" });
  const card = page.locator(".lib-class").first();
  const join = mobile ? "join-class" : "join-teacher";
  const enter = () => mobile ? card.tap() : card.click();
  await page.goto(origin + (mobile ? "/student.html?login=1" : "/teacher-login.html"));
  if (mobile) {
    await page.fill("#loginNickname", "04");
    await page.fill("#loginStudentPassword", "preview1");
    await page.tap("#studentLoginForm button[type=submit]");
    await page.waitForSelector('#studentLoginForm button[aria-busy="true"]');
    await shot("login");
    await release("signInStudent");
  } else {
    await page.fill("#teacherEmail", "demo@example.test");
    await page.fill("#teacherPassword", "fixture-only");
    await page.click("[data-teacher-login-form] button[type=submit]");
    await page.waitForSelector('[data-teacher-login-form] button[aria-busy="true"]');
    await release("signInTeacher");
    await page.waitForURL("**/teacher.html?auth=supabase");
    assert.match(await status.innerText(), /ログイン状態/);
    await release("getProfile");
  }
  await page.waitForSelector(".lib-classes .loading-inline");
  await release(mobile ? "listStudentClasses" : "listClasses");
  await card.waitFor();
  if (!mobile) {
    await hold("listClasses");
    await hold("listStudents");
    await page.locator("#classLibrary").getByText("クラス・生徒管理").click();
    await page.waitForSelector("#classManagementStatus.loading-inline");
    await release("listClasses");
    await page.waitForSelector("#classManagementStudentList .loading-inline");
    await release("listStudents", true);
    await page.waitForSelector("#classManagementStatus.is-error");
    assert.equal(await page.locator("#classManagementBackdrop .loading-inline").count(), 0);
    await page.click("#classManagementRefreshBtn");
    await page.waitForSelector(".class-management-student-row");
    await page.click("#classManagementCloseBtn");
    await card.waitFor();
  }
  await page.waitForFunction(() => [...document.querySelectorAll(".lib-class img")].every(img => img.naturalWidth));
  await enter();
  assert.match(await status.innerText(), /物理基礎[\s\S]*クラスを開いています/);
  assert.equal(await status.evaluate(n => !!n.closest("[inert]")), false);
  assert.equal(await status.evaluate(n => getComputedStyle(n,"::before").animationName), mobile ? "none" : "loading-spin");
  assert(await status.evaluate(n => n.getBoundingClientRect().left > 0 && n.getBoundingClientRect().right < innerWidth));
  await card.evaluate(n => n.click());
  assert.equal(await page.evaluate(name => window.calls[name], join), 1);
  await shot("class");
  await release(join, true);
  await page.waitForSelector("#classLibrary:not([inert]) .lib-class:not([aria-busy])");
  await idle();
  assert.equal(alerts.length, 1);
  assert.match(alerts[0], /物理基礎/);
  assert(await card.evaluate(n => n === document.activeElement));
  await enter();
  await page.waitForSelector(".lib-results .loading-inline");
  await idle();
  await shot("files");
  await release("readLibrary", true);
  await page.getByRole("button", { name: "再読み込み", exact: true }).click();
  await page.waitForSelector(".lib-preview canvas");
  if (!mobile) {
    await hold("listStudents");
    await page.getByText("生徒のファイル", { exact: true }).click();
    await page.waitForSelector(".lib-roster .loading-inline");
    await page.getByText("自分のファイル", { exact: true }).click();
    await release("listStudents");
    await page.waitForSelector(".lib-preview canvas");
    assert.equal(await page.locator(".lib-roster").count(), 0);
  }
  const file = page.locator(".lib-file").filter({ hasText: "速度と時間" });
  if (mobile) await file.tap(); else await file.dblclick();
  await status.filter({ hasText: "ファイルを開いています" }).waitFor();
  assert.match(await status.innerText(), /速度と時間/);
  await shot("open");
  await release("loadBoard");
  await page.waitForSelector("#classLibrary", { state: "hidden" });
  await idle();
  await page.click("#fileMenuBtn");
  await page.click("#" + role + "OverwriteSaveBtn");
  await status.filter({ hasText: "保存しています" }).waitFor();
  assert.equal(await status.evaluate(n => getComputedStyle(n).pointerEvents), "none");
  assert(await status.evaluate(n => {
    const a = n.getBoundingClientRect();
    const b = document.querySelector(".floating-bottom-right").getBoundingClientRect();
    return a.right <= b.left || a.bottom <= b.top;
  }), "Saving status should leave the toolbar visible");
  await shot("save");
  // Exercise overlapping tasks and user cancellation of a multi-page PDF.
  await hold("pdf");
  await page.evaluate(() => {
    window.pdfjsLib = { getDocument: () => ({ promise: window.delay("pdf").then(() => ({ numPages: 2 })) }) };
  });
  await page.setInputFiles("#pdfInput", { name: "demo.pdf", mimeType: "application/pdf", buffer: Buffer.from("%PDF") });
  await status.filter({ hasText: "PDF" }).waitFor();
  await release("pdf");
  await page.waitForSelector(".pdf-import-dialog");
  await status.filter({ hasText: "保存しています" }).waitFor();
  await page.click(".pdf-import-cancel");
  await page.waitForSelector("#pdfInput:enabled", { state: "attached" });
  await release("saveBoard");
  await idle();
  if (!mobile) {
    await page.click("#formToggleBtn");
    await page.click('[data-form-tab="history"]');
    await page.waitForSelector("#formPanelStatus.loading-inline");
    await page.waitForFunction(() => getComputedStyle(document.querySelector("#formPanel")).opacity === "1");
    await shot("form");
    await release("listRunHistory", true);
    await page.waitForSelector("#formPanelStatus.is-error:not(.loading-inline)");
  }
  assert.deepEqual(errors, []);
  await page.close();
  console.log(role, "loading, double activation, failure, retry and cleanup passed");
}

(async () => {
  fs.mkdirSync(output, { recursive: true });
  await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
  const origin = "http://127.0.0.1:" + server.address().port;
  const browser = await chromium.launch({ channel: process.env.PLAYWRIGHT_CHANNEL || "msedge" });
  try {
    for (const role of ["teacher","student"]) await check(browser, origin, role);
  } finally { await browser.close(); }
})().catch(error => { console.error(error); process.exitCode = 1; }).finally(() => server.close());
