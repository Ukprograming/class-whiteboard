// Local board + mock account/storage. WebKit taps, synthetic multi-touch, and
// desktop mouse input in the same session to catch input-mode regressions.
const assert = require("node:assert/strict");
const { webkit, devices } = require(process.env.PLAYWRIGHT_MODULE || "playwright");
const server = require("./preview-clear-blue.cjs");

async function check(page, role) {
  const teacher = role === "teacher";
  const canvas = page.locator("#whiteboard");
  const tool = name => page.tap('#wbSidebar [data-tool="' + name + '"]');
  const shot = name => page.screenshot({ path: "output/playwright/ipad/" + role + "-" + name + ".png", scale: "css" });
  const tap = ([x, y]) => page.touchscreen.tap(Math.round(x), Math.round(y));
  const point = (id, ax = .5, ay = .5) => canvas.evaluate((el, [id, ax, ay]) => {
    const wb = el.whiteboardInstance, obj = wb.objects.find(o => o.id === id);
    const p = wb._worldToScreen(obj.x + obj.width * ax, obj.y + obj.height * ay);
    return [Math.round(p.x), Math.round(p.y)];
  }, [id, ax, ay]);
  const read = () => canvas.evaluate(el => {
    const wb = el.whiteboardInstance;
    const note = wb.objects.find(o => o.id === "note-one");
    return { x: note?.x, y: note?.y, width: note?.width, history: wb.history.length,
      rev: wb.changeRevision, dirty: wb.isDirty(), objects: wb.objects.length, strokes: wb.strokes.length };
  });
  const touch = (type, ...points) => canvas.evaluate((el, { type, points }) => {
    const list = points.map(([x,y],i) => document.createTouch(window, el, i+1, x, y, x, y));
    const active = document.createTouchList(...list);
    const prev = el.contacts || [];
    const changed = type === "touchstart" ? list.slice(prev.length)
      : type === "touchmove" ? list : prev.slice(list.length);
    el.contacts = list;
    el.dispatchEvent(new TouchEvent(type, { bubbles: true, cancelable: true, touches: active,
      targetTouches: active, changedTouches: document.createTouchList(...changed) }));
  }, {type, points});
  const doubleTap = async pos => {
    await tap(pos);
    await page.waitForTimeout(75);
    await tap(pos);
  };
  const rotate = async (width, height) => {
    await page.setViewportSize({width,height});
    await page.waitForFunction(width => document.querySelector("#whiteboard")?.clientWidth === width, width);
    await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
  };
  await page.waitForFunction(() => document.querySelector("#whiteboard").whiteboardInstance?.pages.length === 3);
  await page.tap("#zoomLevel");
  await rotate(768,1024);
  assert((await point("note-two",1))[0] <= 768, "fit follows rotation");
  await shot("fit-portrait");
  await tool("select");
  const initial = await read();
  const [x,y] = await point("note-one");
  for (const distance of [3,18]) {
    await touch("touchstart",[x,y]);
    await touch("touchmove",[x+distance,y+2]);
    await touch("touchstart",[x+distance,y+2],[x-110,y]);
    await touch("touchmove",[x+32,y+2],[x-130,y]);
    await touch("touchend");
    assert.deepEqual(await read(), initial, "pinch rolls back drag before history and save");
    await page.tap("#zoomLevel");
  }
  await tap([x,y]);
  await shot("selection");
  assert(await page.isVisible("#deleteBtn"));
  const [right,bottom] = await point("note-one",1,1);
  assert.equal(await canvas.evaluate((el,[x,y]) =>
    el.whiteboardInstance._hitTestResizeHandle(x,y), [right+14,bottom]), null,
    "the wider corner target does not apply to mouse input");
  await touch("touchstart",[right+14,bottom]);
  await touch("touchmove",[right+32,bottom+30]);
  assert((await read()).width > initial.width, "finger near handle resizes");
  await touch("touchstart",[right+32,bottom+30],[x,y]);
  await touch("touchend");
  assert.deepEqual(await read(),initial,"interrupted resize reverts");
  await page.tap("#duplicateTouchBtn");
  assert.equal((await read()).objects,initial.objects+1);
  await page.tap("#deleteBtn");
  assert.equal((await read()).objects,initial.objects);
  await page.tap("#undoBtn");
  assert.equal((await read()).objects,initial.objects+1);
  await page.tap("#redoBtn");
  await doubleTap([x,y]);
  const editor = page.locator("#boardContainer textarea");
  await editor.waitFor({state:"visible"});
  assert(await editor.evaluate(el => el === document.activeElement));
  await page.keyboard.insertText("観察結果");
  await shot("sticky-edit");
  await tap([225,210]);
  assert.equal(await canvas.evaluate(el => el.whiteboardInstance.objects.find(o=>o.id==="note-one").text),"観察結果");
  await doubleTap(await point("lesson-title",.2));
  await editor.waitFor({state:"visible"});
  await page.keyboard.press("Enter");
  await tap([x,y]);
  await page.tap("#editTouchBtn");
  await editor.waitFor({state:"visible"});
  await page.keyboard.press("Enter");

  // A mouse still sees the original controls and uses double-click and Backspace.
  await page.mouse.click(x,y);
  assert.equal(await page.isVisible("#deleteBtn"),!teacher);
  assert.equal(await page.isVisible("#duplicateTouchBtn"),false);
  assert.equal(await editor.isVisible(),false);
  await page.mouse.dblclick(x,y);
  await editor.waitFor({state:"visible"});
  await page.keyboard.press("Enter");
  await editor.waitFor({state:"hidden"});
  await page.waitForFunction(() => document.activeElement.tagName !== "TEXTAREA");
  await page.mouse.click(x,y);
  await page.keyboard.press("Backspace");
  assert.equal((await read()).objects,initial.objects-1);
  await page.tap("#undoBtn");

  const link = await canvas.evaluate(el => el.whiteboardInstance.pasteLink("https://example.org/").id);
  const linkPos = await point(link);
  await doubleTap(linkPos);
  assert.deepEqual(await page.evaluate(()=>window.opened),["https://example.org/"]);
  await page.tap("#openLinkTouchBtn");
  assert.equal(await page.evaluate(()=>window.opened.length),2);

  for (const name of ["shape","pen"]) {
    await tool(name);
    const before = await read();
    await touch("touchstart",[300,150]);
    await touch("touchmove",[348,184]);
    await touch("touchstart",[348,184],[445,200]);
    await touch("touchend");
    assert.deepEqual(await read(),before, name + " interrupted by pinch leaves no mark or undo entry");
  }
  const pixels = () => canvas.evaluate(el => {
    const k = el.width / el.clientWidth;
    return Array.from(el.getContext("2d").getImageData(294*k,144*k,12*k,12*k).data);
  });
  const empty = await pixels();
  await tap([300,150]);
  assert.notDeepEqual(await pixels(),empty,"a tap makes a visible dot");
  await page.tap("#undoBtn");
  assert.deepEqual(await pixels(),empty);
  await page.tap("#redoBtn");
  assert.notDeepEqual(await pixels(),empty);
  await tool("eraser");
  await tap([300,150]);
  assert.deepEqual(await pixels(),empty);

  await tool("table");
  await tap([162,375]);
  await page.keyboard.insertText("測定");
  await tap([170,160]);
  await doubleTap([211,389]);
  assert(await editor.evaluate(el => {
    const r = el.getBoundingClientRect();
    return document.activeElement === el && document.elementFromPoint(r.x+r.width/2,r.y+r.height/2) === el;
  }),"cell editor is unobscured");
  await shot("table-edit");
  await page.keyboard.press("Enter");
  await page.tap("#zoomInBtn");
  await tool("text");
  await tap([482,300]);
  await page.keyboard.insertText("入力中です");
  await rotate(1024,768);
  assert(await canvas.evaluate(el => {
    const wb=el.whiteboardInstance, obj=wb.editingObj;
    const p=wb._worldToScreen(obj.x,obj.y), r=wb.textEditor.getBoundingClientRect();
    return document.activeElement===wb.textEditor && wb.textEditor.value==="入力中です" &&
      Math.abs(p.x-r.x)<1 && Math.abs(p.y-r.y)<1;
  }),"editor follows the board on rotation");
  await shot("rotation-edit");
  await page.keyboard.press("Enter");

  const [picker] = await Promise.all([page.waitForEvent("filechooser"),page.tap("#cameraCaptureBtn")]);
  assert.equal(await picker.element().getAttribute("capture"),"environment");
  assert.equal(await page.locator("#mediaInput").getAttribute("capture"),null);
  const png = await page.screenshot({clip:{x:120,y:140,width:64,height:64}});
  await picker.setFiles({name:"sample.png",mimeType:"image/png",buffer:png});
  await page.waitForFunction(()=>document.querySelector("#whiteboard").whiteboardInstance.objects.at(-1)?.kind==="image");
  await page.tap("#fileMenuBtn");
  await page.tap(teacher?"#teacherOpenSaveDialogBtn":"#studentSaveBoardBtn");
  await page.fill("#boardDialogFileNameInput","タッチ操作の確認");
  await page.tap("#boardDialogSaveBtn");
  await page.locator("#boardDialogOverlay").waitFor({state:"hidden"});
  await page.tap("#fileMenuBtn");
  await page.tap(teacher?"#teacherOpenLoadDialogBtn":"#studentLoadBoardBtn");
  const item=page.locator(".lib-file").filter({hasText:"タッチ操作の確認"});
  await item.locator(".lib-open").tap();
  await page.locator("#classLibrary").waitFor({state:"hidden"});
  await page.waitForFunction(()=>document.querySelector("#whiteboard").whiteboardInstance.objects.some(o=>o.text==="観察結果"));
  const loaded = await read();
  assert.equal(loaded.x,initial.x);
  assert.equal(loaded.y,initial.y);
  console.log(role,"passed: fit, pinch, handles, edit, duplicate, delete, mouse, link, dot, table, rotate, capture file, save and single-tap reopen");
}

async function run() {
  await new Promise(resolve=>server.listen(0,"127.0.0.1",resolve));
  const origin="http://127.0.0.1:"+server.address().port;
  const browser=await webkit.launch();
  try {
    for (const role of ["teacher","student"]) {
      const page=await browser.newPage(devices["iPad Mini landscape"]);
      await page.route(/^https?:/,r=>r.request().url().startsWith(origin+"/") ? r.continue() : r.abort());
      await page.addInitScript(()=>{
        window.pdfjsLib={GlobalWorkerOptions:{}};
        window.opened=[];
        window.open=url=>{ window.opened.push(url);return null; };
      });
      const errors=[];
      page.on("pageerror",e=>errors.push(e.message));
      page.on("dialog",async d=>{
        if (!d.message().includes("保存しました")) errors.push(d.message());
        await d.dismiss();
      });
      page.setDefaultTimeout(8000);
      try {
        await page.goto(origin+"/"+role+".html?lesson=1");
        await check(page,role);
        assert.deepEqual(errors,[]);
      } catch(error) {
        console.error(role,errors);
        await page.screenshot({path:"output/playwright/ipad/edit-error.png",scale:"css"});
        throw error;
      } finally { await page.close(); }
    }
  } finally { await browser.close(); }
}
run().catch(error=>{ console.error(error); process.exitCode=1; }).finally(()=>server.close());
