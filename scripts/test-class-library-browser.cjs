// Local preview only. Auth, storage and realtime are fixtures.
const { chromium } = require(process.env.PLAYWRIGHT_MODULE || "playwright");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const server = require("./preview-clear-blue.cjs");
const { testManagement, testTouch } = require("./test-library-operations-browser.cjs");
const output = "output/playwright/library/";
fs.mkdirSync(output, { recursive: true });
async function run() {
  await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
  const origin = "http://127.0.0.1:" + server.address().port;
  const browser = await chromium.launch({ channel:process.env.PLAYWRIGHT_CHANNEL || "msedge",headless:true });
  const page = await browser.newPage({ viewport:{ width:1366, height:768 } });
  const errors = [], joins = [], loads = [];
  page.setDefaultTimeout(5500);
  await page.route("**/*", route => route.request().url().startsWith(origin + "/") ? route.continue() : route.abort());
  await page.exposeFunction("recordJoin", payload => joins.push(payload));
  await page.exposeFunction("recordLoad", payload => loads.push(payload));
  await page.route(origin+"/js/supabase-api.js*", async route => {
    const response=await route.fetch();
    const body=(await response.text())
      .replace("async emit(name,payload){","async emit(name,payload){ if(['join-class','join-teacher'].includes(name)) await window.recordJoin(payload);") + `
      const {loadBoard, readLibrary} = boardApi;
      boardApi.loadBoard = async p => { await window.recordLoad(p); return loadBoard(p); };
      boardApi.readLibrary = async p => {
        if (p.studentId !== 'student-2') return readLibrary(p);
        await new Promise(resolve=>setTimeout(resolve,350));
        return {files:[], folders:[]};
      };`;
    await route.fulfill({response,body});
  });
  await page.addInitScript(()=>{window.pdfjsLib={GlobalWorkerOptions:{}}});
  page.on("pageerror", e => { errors.push(e.message); console.log(e.stack); });
  page.on("console", e => {
    if (e.type()==="error" && !/ERR_FAILED|配布されたファイルはゴミ箱に移動できません/.test(e.text())) console.log(e.text().slice(0,190));
  });
  page.on("dialog", d => { console.log(d.message()); void d.accept(); });
  const shot = async name => page.screenshot({path:output + name + ".png"});
  const size = async width => {
    await page.setViewportSize({ width, height:width===320?568:768 });
    await page.mouse.move(1,1);
    await page.waitForTimeout(120);
    const overflow = await page.locator("#classLibrary").evaluate(n=>n.scrollWidth-n.clientWidth);
    assert(overflow<=1,"library overflows at "+width+"px by "+overflow);
    const preview = page.locator(".lib-preview").first();
    if (await preview.count()) {
      const {columns, clipped} = await preview.evaluate(node => ({
        columns: getComputedStyle(node.closest(".lib-grid")).gridTemplateColumns.split(" ").length,
        clipped: node.scrollWidth > node.clientWidth + 1 || node.scrollHeight > node.clientHeight + 1,
      }));
      assert.equal(columns, width <= 560 ? 2 : width <= 1080 ? 4 : 6, "file columns at "+width+"px");
      assert(!clipped, "file preview clipped at "+width+"px");
    }
  };
  const enter = async () => {
    await page.locator(".lib-class").first().click();
    await page.waitForSelector(".lib-preview canvas");
  };
  try {
    await page.goto(origin + "/student.html?login=1");
    await page.fill("#loginClassCode","DEMO");
    await page.fill("#loginNickname","04");
    await page.fill("#loginStudentPassword","preview1");
    await page.click("#studentLoginForm button[type=submit]");
    await page.waitForSelector(".lib-class");
    assert.equal(joins.length,0);
    assert.equal(await page.locator(".lib-class").count(),6);
    await page.waitForFunction(()=>Array.from(document.querySelectorAll(".lib-class img")).every(n=>n.naturalWidth>0));
    await shot("classes");
    await page.getByText("クラスを追加",{exact:true}).click();
    await page.waitForSelector(".lib-link[open]");
    await page.fill('.lib-link [name="classCode"]', "OTHER");
    await page.fill('.lib-link [name="studentLoginId"]', "99");
    await page.fill('.lib-link [name="password"]', "fixture-only");
    await page.getByText("連携して追加",{exact:true}).click();
    await page.waitForSelector(".lib-link .lib-message:text('プレビューでは連携できません')");
    assert.equal(await page.inputValue('.lib-link [name="password"]'), "");
    await page.keyboard.press("Escape");
    await size(390); await shot("classes-mobile"); await size(320); await size(1366);
    await enter();
    assert.equal(joins.at(-1).nickname,"04");
    await page.waitForTimeout(300);
    await shot("student");
    await size(390); await shot("student-mobile"); await size(320); await size(768); await size(1366);
    const cover = await page.waitForSelector(".lib-file:has-text('速度と時間') canvas");
    assert.equal(await page.locator(".lib-file").count(),3, "root should not repeat files in subfolders");
    const search = page.locator("#classLibrary .lib-search");
    await search.fill("自由");
    assert.equal(await page.locator(".lib-file").count(),1);
    await search.fill("実験レポート");
    assert.equal(await page.locator(".lib-folder").count(),1);
    await search.fill("存在しないファイル");
    assert.match(await page.locator(".lib-results .lib-message").textContent(),/ありません|見つかりません/);
    await search.fill("");
    await page.waitForSelector(".lib-file:has-text('速度と時間') canvas");
    assert(await cover.evaluate(n=>n === [...document.querySelectorAll(".lib-file")].find(f=>f.textContent.includes("速度と時間")).querySelector("canvas")), "search must reuse the existing cover");
    const assignment = page.locator(".lib-file").filter({hasText:"配布ファイル"});
    await assignment.locator(".lib-more").click();
    assert(await page.getByRole("menuitem",{name:"配布ファイルは削除不可"}).isDisabled());
    await page.keyboard.press("Escape");
    await page.keyboard.press("Delete");
    await page.locator(".lib-toast").filter({hasText:"ゴミ箱に移動できません"}).waitFor();
    assert(await assignment.isVisible());
    await page.keyboard.press("Escape");
    await page.locator(".lib-folder").filter({hasText:"力学"}).dblclick();
    await page.locator(".lib-folder").filter({hasText:"運動"}).dblclick();
    assert.equal(await page.locator(".lib-file").count(),3);
    await page.locator(".lib-file").filter({hasText:"運動と力"}).dblclick();
    await page.waitForSelector("#classLibrary",{state:"hidden"});
    assert.equal(loads.at(-1).folderPath,"力学/運動");
    assert.equal(await page.evaluate(()=>document.querySelector("#whiteboard").whiteboardInstance.objects[0].text),"運動と力");
    await page.click("#fileMenuBtn"); await page.click("#studentLoadBoardBtn");
    await page.locator(".lib-view[data-view=recent]").click();
    await page.locator(".lib-file").filter({hasText:"運動と力"}).waitFor();
    assert.equal(await page.locator(".lib-file").count(),1);
    await page.locator("#classLibrary").getByText("クラス一覧",{exact:true}).click();
    await page.waitForSelector(".lib-class");
    await page.locator(".lib-class").nth(1).click();
    await page.waitForSelector(".lib-results .lib-message");
    assert.equal(joins.at(-1).classCode,"MATH2");
    await page.click(".lib-new");
    await page.getByRole("menuitem",{name:/新しいフォルダー/}).click();
    await page.fill("dialog.lib-dialog input[type=text]","授業メモ");
    await page.click("dialog.lib-dialog button.primary");
    await page.locator(".lib-folder").filter({hasText:"授業メモ"}).dblclick();
    await page.click(".lib-new");
    await page.getByRole("menuitem",{name:/新しいファイル/}).click();
    await page.waitForSelector("#classLibrary",{state:"hidden"});
    await page.click("#fileMenuBtn"); await page.click("#studentSaveBoardBtn");
    assert.equal(await page.inputValue("#boardDialogFolderInput"),"授業メモ","new files inherit their folder");
    await page.fill("#boardDialogFileNameInput","本日の内容");
    await page.click("#boardDialogSaveBtn");
    await page.waitForSelector("#boardDialogOverlay",{state:"hidden"});
    await page.click("#fileMenuBtn"); await page.click("#studentLoadBoardBtn");
    await page.locator(".lib-file").filter({hasText:"本日の内容"}).waitFor();
    await page.goto(origin+"/teacher.html");
    await page.waitForSelector(".lib-class");
    assert.equal(joins.length,2);
    await shot("teacher-classes");
    await enter(); await shot("teacher");
    await size(320); await size(768); await size(1366);
    await page.getByText("生徒のファイル",{exact:true}).click();
    await page.locator(".lib-student").nth(1).click();
    await page.locator(".lib-student").nth(3).click();
    await page.waitForTimeout(450);
    await page.locator(".lib-folder").filter({hasText:"力学"}).dblclick();
    await page.locator(".lib-folder").filter({hasText:"運動"}).dblclick();
    await page.waitForSelector(".lib-preview canvas");
    assert.equal(await page.locator(".lib-new:visible").count(),0,"teachers cannot create students' files here");
    await page.locator(".lib-file").first().click();
    await page.keyboard.press("Delete");
    await page.keyboard.press("F2");
    assert.equal(await page.locator("dialog.lib-dialog[open]").count(),0);
    assert.equal(await page.locator(".lib-file").count(),3,"read-only roster ignores destructive shortcuts");
    await page.keyboard.press("Escape");
    await shot("roster");
    await size(390); await shot("roster-mobile"); await size(320); await size(768); await size(1024); await size(1366);
    await page.locator(".lib-file").first().dblclick();
    await page.waitForSelector("#classLibrary",{state:"hidden"});
    assert.equal(loads.at(-1).role,"student");
    assert.equal(loads.at(-1).nickname,"04");
    assert.equal(loads.at(-1).studentId,"student-4");
    await page.click("#fileMenuBtn"); await page.click("#teacherOpenLoadDialogBtn");
    await page.locator(".lib-tab").first().click();
    await page.locator(".lib-file").first().dblclick();
    await page.waitForSelector("#classLibrary",{state:"hidden"});
    assert.equal(loads.at(-1).role,"teacher");
    await page.click("#fileMenuBtn"); await page.click("#teacherOpenLoadDialogBtn");
    await page.click("#teacherModeStudentView");
    await page.waitForSelector("#studentViewContainer");
    assert(await page.locator("#classLibrary").isHidden());
    assert.deepEqual(errors,[]);
    console.log("Class tiles, login, folders, search, empty state, new board, roster race, owner routing, mode switch and widths passed.");
    await page.goto(origin+"/teacher.html");
    await enter();
    await testManagement(page, shot);
    assert.deepEqual(errors,[]);
    await testTouch(browser, origin, output);
  } catch(error) {
    await shot("failure");
    console.error(await page.locator("#classLibrary, .lib-menu, dialog[open], .lib-toast").allTextContents());
    throw error;
  } finally { await browser.close(); }
}
run().catch(error=>{console.error(error);process.exitCode=1;}).finally(()=>server.close());
