// Called by test-class-library-browser.cjs, with all non-local requests blocked.
const assert = require("node:assert/strict");

async function withinViewport(page, locator) {
  await locator.waitFor();
  const { width, height } = page.viewportSize();
  const box = await locator.boundingBox();
  assert(box && box.x >= -1 && box.y >= -1 && box.x + box.width <= width + 1 && box.y + box.height <= height + 1,
    "Menu or dialog extends outside the viewport: " + JSON.stringify(box));
}

async function testManagement(page, shot) {
  const root = page.locator("#classLibrary");
  const tile = (cls, name) => root.locator(cls).filter({ has: page.getByRole("button", {name, exact:true}) });
  const file = name => tile(".lib-file", name);
  const folder = name => tile(".lib-folder", name);
  const selected = root.locator(".lib-item.is-selected");
  const menu = page.locator(".lib-menu");
  const dialog = page.locator("dialog.lib-dialog[open]");
  const submit = () => dialog.locator("button.primary").click();
  const entry = name => page.getByRole("menuitem", {name});
  const choose = async (item, action) => {
    await item.locator(".lib-more").click();
    await entry(action).click();
  };
  const view = label => root.getByRole("button",{name:label, exact:true}).click();
  const press = key => page.keyboard.press(key);
  const leave = () => root.getByText("クラス一覧", {exact:true}).click();
  const enter = cls => page.locator(".lib-class").nth(cls).click();
  const gone = locator => locator.waitFor({state:"hidden"});
  const nameInput = dialog.locator("input[type=text]");
  const createOrRename = async label => {
    await nameInput.fill(label);
    await submit();
    await gone(dialog);
  };

  // A click selects without entering the board. Right-click and the overlay
  // share the same actions and should not pass events to the whiteboard.
  const speed = file("速度と時間");
  await speed.click();
  assert.equal(await selected.count(), 1);
  assert(await root.isVisible());
  await speed.click({button:"right"});
  await withinViewport(page, menu);
  for (const label of ["コピーを作成","他のクラスへコピー","名前を変更","ゴミ箱に移動"]) {
    assert(await entry(label).isVisible(), "missing " + label);
  }
  await shot("file-menu");
  await press("Escape");
  await choose(speed, "ファイル情報");
  assert.match(await dialog.locator(".lib-info").innerText(), /クラス直下/);
  await press("Escape");
  await speed.click();
  await press("Space");
  await dialog.locator("canvas").waitFor();
  await shot("file-preview");
  await press("Escape");
  await gone(dialog);
  await press("Escape");

  await root.locator(".lib-new").click();
  await withinViewport(page, menu);
  await shot("new-menu");
  await entry("新しいフォルダー").click();
  await nameInput.fill("単元/番号");
  await submit();
  assert(await nameInput.evaluate(el=>!el.validity.valid), "reject path separators in a single name");
  await createOrRename("授業準備");
  const prep = folder("授業準備");
  await prep.dblclick();
  await press("Control+Shift+n");
  await createOrRename("授業案");
  await folder("授業案").waitFor();
  await root.getByRole("button",{name:"戻る",exact:true}).click();
  await prep.waitFor();
  await root.getByRole("button",{name:"進む",exact:true}).click();
  await folder("授業案").waitFor();
  await press("Alt+ArrowUp");
  await prep.waitFor();
  await speed.dragTo(prep);
  await gone(speed);
  await prep.dblclick();
  await speed.waitFor();
  await shot("nested");
  await root.locator(".lib-crumb").filter({hasText:"クラス直下"}).click();
  await prep.waitFor();
  await press("Control+z");
  await speed.waitFor();

  // Ctrl-drag keeps the original, hovering over a folder opens it, and a
  // breadcrumb can receive a drop from a deeper level.
  const wave = file("波の基本"), slope = file("斜面上の運動");
  await page.keyboard.down("Control");
  try { await wave.dragTo(prep); } finally { await page.keyboard.up("Control"); }
  await page.locator(".lib-toast").filter({hasText:"コピーしました"}).waitFor();
  assert(await wave.isVisible());
  const start = await slope.boundingBox(), end = await prep.boundingBox();
  await page.mouse.move(start.x+60,start.y+40);
  await page.mouse.down();
  try {
    await page.mouse.move(end.x+45,end.y+30,{steps:12});
    await page.mouse.move(end.x+65,end.y+30,{steps:4});
    await root.locator(".lib-folder.is-drop").waitFor();
    await root.locator(".lib-results .lib-folder").filter({hasText:"授業案"}).waitFor();
    const drop = await root.locator(".lib-results .lib-folder").first().boundingBox();
    await page.mouse.move(drop.x+80,drop.y+30,{steps:6});
  } finally { await page.mouse.up(); }
  await wave.waitFor();
  await folder("授業案").dblclick();
  await slope.dragTo(root.locator(".lib-crumb").first());
  await gone(slope);
  await root.locator(".lib-crumb").first().click();
  await slope.waitFor();

  // Copy, paste, rename and undo inside a previously empty folder.
  await speed.click();
  await press("Control+c");
  await prep.dblclick();
  await gone(speed);
  await press("Control+v");
  await speed.waitFor();
  await speed.click();
  await press("F2");
  await createOrRename("導入の問い");
  const question = file("導入の問い");
  await question.waitFor();
  await press("Control+z");
  await speed.waitFor();
  await choose(speed, "名前を変更");
  await createOrRename("導入の問い");
  await choose(question, "コピーを作成");
  const duplicate = file("導入の問い のコピー");
  await duplicate.waitFor();
  await duplicate.click();
  await press("Control+x");
  await press("Alt+ArrowUp");
  await prep.waitFor();
  await press("Control+v");
  await duplicate.waitFor();
  assert(await speed.isVisible(), "copy leaves its source intact");
  await choose(duplicate, /^移動/);
  await dialog.locator(".lib-destination").selectOption("授業準備/授業案");
  await submit();
  await gone(duplicate);
  await page.locator(".lib-toast button").click();
  await duplicate.waitFor();
  console.log("File menu, preview, folder creation, invalid name, drag-and-drop, copy, paste, rename, cut, move and undo passed.");

  await choose(duplicate, "お気に入りに追加");
  await view("お気に入り");
  await duplicate.waitFor();
  assert.equal(await root.locator(".lib-file").count(), 1);
  await view(/^ファイル$/);
  await choose(speed, "先頭に固定");
  await root.locator(".lib-file").first().filter({hasText:"速度と時間"}).waitFor();
  await press("Escape");
  await root.locator(".lib-tools").click();
  await withinViewport(page, menu);
  await shot("view-menu");
  await entry("リスト").click();
  await root.locator(".lib-results[data-layout=list]").waitFor();
  await root.locator(".lib-file").last().scrollIntoViewIfNeeded();
  await root.locator(".lib-file").last().locator("canvas").waitFor();
  await shot("list");
  await root.locator(".lib-tools").scrollIntoViewIfNeeded();
  await root.locator(".lib-tools").click();
  await entry(/サムネイル\s*大/).click();
  await root.locator(".lib-results[data-layout=grid][data-size=large]").waitFor();
  await root.locator(".lib-tools").click();
  await entry(/サムネイル\s*小/).click();
  await root.locator(".lib-results[data-layout=grid][data-size=small]").waitFor();
  await root.locator(".lib-tools").click();
  await entry(/サムネイル\s*中/).click();
  await root.locator(".lib-tools").click();
  await entry("名前順").click();
  const names = () => root.locator(".lib-file .lib-open").evaluateAll(nodes=>nodes.map(n=>n.title));
  const ascending = await names();
  await root.locator(".lib-tools").click();
  await entry("降順").click();
  assert.deepEqual(await names(), ["速度と時間", ...ascending.slice(1).reverse()]);
  await root.locator(".lib-tools").click();
  await entry("更新日時順").click();
  await choose(prep, "フォルダーの色");
  await entry("緑").click();
  await prep.locator(".lib-open [data-lucide=folder-solid][style*=color]").waitFor();
  await press("Escape");
  await speed.click();
  await duplicate.click({modifiers:["Control"]});
  assert.equal(await selected.count(), 2);
  await press("Escape");
  assert.equal(await selected.count(), 0);
  await root.locator(".lib-file").first().click();
  await root.locator(".lib-file").nth(2).click({modifiers:["Shift"]});
  assert.equal(await selected.count(), 3);
  await shot("multiple");
  await press("Control+a");
  assert.equal(await selected.count(), await root.locator(".lib-item").count());
  await press("Escape");
  const last = await root.locator(".lib-file").last().boundingBox();
  const startX = last.x+last.width+25;
  await page.mouse.click(startX, last.y+12, {button:"right"});
  await entry("新しいフォルダー").waitFor();
  await entry("貼り付け").waitFor();
  await press("Escape");
  await page.mouse.move(startX, last.y+12);
  await page.mouse.down();
  await page.mouse.move(last.x-40, last.y+60, {steps:6});
  await page.mouse.up();
  assert.equal(await selected.count(), 2, "rectangle selects only enclosed tiles");
  await press("Escape");
  await page.waitForTimeout(100); // allow the post-drag click guard to expire
  await speed.click();
  await press("ArrowRight");
  assert.equal(await speed.locator(".lib-open").getAttribute("aria-pressed"), "false");
  await press("ArrowLeft");
  assert.equal(await speed.locator(".lib-open").getAttribute("aria-pressed"), "true");
  await duplicate.click({modifiers:["Control"]});
  await press("Delete");
  await gone(speed);
  await gone(duplicate);
  await press("Control+z");
  await duplicate.waitFor();
  assert(await speed.isVisible());

  await duplicate.click();
  await press("Delete");
  await gone(duplicate);
  await view("ゴミ箱");
  await duplicate.waitFor();
  await shot("trash");
  await choose(duplicate, "復元");
  await gone(duplicate);
  await view(/^ファイル$/);
  await duplicate.waitFor();
  await choose(duplicate, "ゴミ箱に移動");
  await gone(duplicate);
  await view("ゴミ箱");
  await choose(duplicate, "完全に削除");
  await withinViewport(page, dialog);
  await press("Escape");
  await duplicate.waitFor();
  await choose(duplicate, "完全に削除");
  await submit();
  await gone(duplicate);
  await view(/^ファイル$/);
  await prep.waitFor();
  await choose(prep, "ゴミ箱に移動");
  await submit();
  await gone(prep);
  await view("ゴミ箱");
  await prep.waitFor();
  assert.equal(await root.locator(".lib-item").count(), 1, "only the root of the trashed subtree is shown");
  await choose(prep, "復元");
  await gone(prep);
  await view(/^ファイル$/);
  await prep.dblclick();
  await question.waitFor();
  await folder("授業案").waitFor();
  console.log("Favorites, pinning, Ctrl/Shift selections, trash, cancellation, permanent deletion and subtree restoration passed.");

  // Verify two destination catalogues by navigating through the real class
  // switch, including the intentional full-page reload on this path.
  await choose(question, "他のクラスへコピー");
  const target = code => dialog.locator(".lib-target").filter({hasText:code});
  assert.equal(await target("DEMO").count(), 0);
  assert(await dialog.locator("button.primary").isDisabled());
  for (const code of ["MATH2", "ENG2"]) {
    await target(code).locator("input").check();
    await target(code).locator(".lib-destination").waitFor();
  }
  await dialog.getByLabel("元のフォルダー構成を維持").check();
  await withinViewport(page, dialog);
  await shot("targets");
  await submit();
  await gone(dialog);
  await question.waitFor();
  await leave();
  await enter(1);
  await prep.dblclick();
  await question.waitFor();
  await choose(question, "名前を変更");
  await createOrRename("数学の問い");
  await file("数学の問い").waitFor();
  await leave();
  await enter(2);
  await prep.dblclick();
  await question.waitFor();
  await leave();
  await enter(0);
  await question.waitFor(); // original, at the last open folder
  assert.equal(await file("数学の問い").count(), 0);
  await choose(question, "他のクラスへコピー");
  await target("ENG2").locator("input").check();
  await target("ENG2").locator(".lib-destination").selectOption("授業準備");
  await submit();
  await dialog.getByText("同じ名前の項目があります").waitFor();
  await shot("conflict");
  await dialog.getByText("別名で保存").click();
  await gone(dialog);
  await leave();
  await enter(2);
  await duplicate.waitFor();
  assert(await question.isVisible());
  await duplicate.click();
  await press("Control+c");
  await leave();
  await enter(1);
  await file("数学の問い").waitFor();
  await press("Control+v");
  await duplicate.waitFor();
  await press("Alt+ArrowUp");
  await prep.click();
  await press("Control+d");
  const cloned = folder("授業準備 のコピー");
  await cloned.click();
  await press("Enter");
  await file("数学の問い").waitFor();
  await duplicate.waitFor();
  console.log("Multi-class copies, preserved hierarchy, independent edits, conflicts, remembered locations, cross-class clipboard and folder copies passed.");
  await press("Alt+ArrowUp");
  await choose(cloned, "名前を変更");
  await createOrRename("来週の教材");
  const next = folder("来週の教材");
  await choose(next, /^移動/);
  await dialog.locator(".lib-destination").selectOption("授業準備");
  await submit();
  await gone(next);
  await prep.dblclick();
  await choose(next, "他のクラスへコピー");
  await target("LANG2").locator("input").check();
  await submit();
  await gone(dialog);
  await leave();
  await enter(3);
  await next.dblclick();
  await file("数学の問い").waitFor();
  await duplicate.waitFor();
  await press("Alt+ArrowUp");
  await choose(next, "ゴミ箱に移動");
  await submit();
  await gone(next);
  await press("Control+Shift+n");
  await createOrRename("来週の教材");
  await view("ゴミ箱");
  await choose(next, "復元");
  await createOrRename("復元した教材");
  await view(/^ファイル$/);
  await next.waitFor();
  await folder("復元した教材").dblclick();
  await file("数学の問い").waitFor();
  await duplicate.waitFor();
  console.log("Folder rename, move, transfer to another class and restore under a new name passed.");
}

async function testTouch(browser, origin, output) {
  const page = await browser.newPage({ viewport:{width:390, height:768}, hasTouch:true, isMobile:true });
  const errors = [];
  page.setDefaultTimeout(5500);
  page.on("pageerror", error => errors.push(error.message));
  await page.route("**/*", r => r.request().url().startsWith(origin + "/") ? r.continue() : r.abort());
  await page.addInitScript(()=>{window.pdfjsLib={GlobalWorkerOptions:{}}});
  try {
    await page.goto(origin + "/student.html");
    await page.locator(".lib-class").first().tap();
    await page.locator(".lib-folder").filter({hasText:"力学"}).tap();
    await page.locator(".lib-folder").filter({hasText:"運動"}).tap();
    const first = page.locator(".lib-file").first();
    await first.locator("canvas").waitFor();
    await first.tap();
    await page.waitForSelector("#classLibrary", {state:"hidden"});
    await page.locator("#fileMenuBtn").tap();
    await page.locator("#studentLoadBoardBtn").tap();
    await first.locator("canvas").waitFor();
    await first.locator(".lib-more").tap();
    await withinViewport(page, page.locator(".lib-menu"));
    await page.waitForTimeout(300); // let the browser tap highlight fade
    await page.screenshot({path:output+"touch-menu.png"});
    await page.keyboard.press("Escape");
    const box = await first.boundingBox();
    const cdp = await page.context().newCDPSession(page);
    await cdp.send("Input.dispatchTouchEvent", {
      type:"touchStart", touchPoints:[{x:box.x+box.width/2,y:box.y+box.height/2}],
    });
    await page.waitForTimeout(750);
    await cdp.send("Input.dispatchTouchEvent", {type:"touchEnd",touchPoints:[]});
    await withinViewport(page, page.locator(".lib-menu"));
    await page.getByRole("menuitem", {name:/^開く/}).tap();
    await page.waitForSelector("#classLibrary", {state:"hidden"});
    assert.deepEqual(errors, []);
    console.log("Mobile emulation: single taps, overlay and long press passed.");
  } catch (error) {
    await page.screenshot({path:output+"touch-failure.png"});
    throw error;
  } finally { await page.close(); }
}

module.exports = { testManagement, testTouch };
