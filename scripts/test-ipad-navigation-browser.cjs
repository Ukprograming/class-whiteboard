// WebKit on iPad profiles. Native Playwright taps and synthetic multi-touch events.
const { webkit, devices } = require(process.env.PLAYWRIGHT_MODULE || "playwright");
const assert = require("node:assert/strict");
const server = require("./preview-clear-blue.cjs");

function near(actual, expected, tolerance = 0.01) {
  assert(Math.abs(actual - expected) < tolerance, `${actual} should be close to ${expected}`);
}

async function read(canvas) {
  return canvas.evaluate(async el => {
    await new Promise(resolve => requestAnimationFrame(resolve));
    const board = el.whiteboardInstance || window.readModal();
    const { width, height } = el.getBoundingClientRect();
    const { scale, offsetX: x, offsetY: y, tool, history, strokes, changeRevision } = board;
    return { scale, x, y, tool, changes: [strokes.length, history.length, changeRevision],
      first: strokes.at(-1)?.points[0], center: board._screenToWorld(width/2, height/2),
      page: [window.scrollX, window.scrollY, window.visualViewport.scale] };
  });
}

async function verify(page, name, modal) {
  const canvas = page.locator(modal ? "#studentModalOverlayCanvas" : "#whiteboard");
  const level = page.locator(modal ? "#modalZoomLevel" : "#zoomLevel");
  if (modal) await page.locator("#modalToolPen:enabled").waitFor();
  await level.tap();
  const start = await read(canvas);
  assert.equal(start.tool, "pen");
  const startPercent = parseFloat(await level.innerText());
  const nextPercent = startPercent - startPercent % 10 + 10;
  await page.tap(modal ? "#modalZoomIn" : "#zoomInBtn");
  const plus = await read(canvas);
  assert.equal(plus.scale, nextPercent / 100);
  near(plus.center.x, start.center.x);
  near(plus.center.y, start.center.y);
  await page.tap(modal ? "#modalZoomOut" : "#zoomOutBtn");
  const back = await read(canvas);
  near(back.scale, Math.max((nextPercent - 10) / 100, Math.min(.2, start.scale)), 1e-6);
  near(back.center.x, start.center.x);
  near(back.center.y, start.center.y);
  await level.tap();
  const box = await canvas.boundingBox();
  const x = Math.round(box.x + box.width * .54), y = Math.round(box.y + box.height * .5);
  assert(await canvas.evaluate((el, [x, y]) => getComputedStyle(el).touchAction === "none" &&
    document.elementFromPoint(x, y) === el, [x, y]));

  const touch = (type, points, stylus = false) => canvas.evaluate((el, { type, points, stylus }) => {
    const list = points.map(([x, y], i) => {
      const t = document.createTouch(window, el, i + 1, x, y, x, y);
      if (stylus && i === 0) Object.defineProperty(t, "touchType", { value: "stylus" });
      return t;
    });
    const active = document.createTouchList(...list);
    const previous = el.previousContacts || [];
    const changed = type === "touchmove" ? list :
      type === "touchstart" ? list.slice(previous.length) : previous.slice(list.length);
    el.previousContacts = list;
    const event = new TouchEvent(type, {
      bubbles: true, cancelable: true, touches: active, targetTouches: active,
      changedTouches: document.createTouchList(...changed)
    });
    // WebKit copies each Touch when constructing a TouchEvent, omitting
    // synthetic touchType properties. Keep the tagged contacts for this case.
    if (stylus) {
      Object.defineProperty(event, "touches", { value: list });
      Object.defineProperty(event, "changedTouches", { value: changed });
    }
    el.dispatchEvent(event);
    if (type === "touchstart" && !event.defaultPrevented) throw Error("Unclaimed canvas touch");
  }, { type, points, stylus });
  await touch("touchstart", [[x-75,y]]);
  await touch("touchstart", [[x-75,y],[x+75,y]]);
  await touch("touchmove", [[x-56,y+20],[x+96,y+20]]);
  const pan = await read(canvas);
  near(pan.scale, start.scale, 1e-6);
  near(pan.x, start.x+20);
  near(pan.y, start.y+20);
  await touch("touchmove", [[x-130,y+20],[x+170,y+20]]);
  await touch("touchend", [[x-130,y+20]]);
  await touch("touchmove", [[x-95,y+32]]);
  await touch("touchend", []);
  const zoom = await read(canvas);
  assert(zoom.scale > 1.4*start.scale && zoom.scale < 1.7*start.scale);
  near((x+20-box.x-zoom.x)/zoom.scale, (x-box.x-start.x)/start.scale);
  near((y+20-box.y-zoom.y)/zoom.scale, (y-box.y-start.y)/start.scale);
  assert.deepEqual(zoom.changes, start.changes);
  assert.deepEqual(zoom.page, start.page);
  const pinchPercent = parseFloat(await level.innerText());
  await page.tap(modal ? "#modalZoomIn" : "#zoomInBtn");
  const snapped = await read(canvas);
  assert.equal(snapped.scale, (pinchPercent - pinchPercent % 10 + 10) / 100);
  near(snapped.center.x, zoom.center.x);
  near(snapped.center.y, zoom.center.y);
  await touch("touchstart", [[x,y]]);
  await touch("touchcancel", []);
  assert.deepEqual((await read(canvas)).changes, start.changes);

  for (const stylus of [false, true]) {
    const beforeDrawing = await read(canvas);
    await touch("touchstart", [[x,y]], stylus);
    if (stylus) {
      assert(await canvas.evaluate(el => (el.whiteboardInstance || window.readModal()).isDrawingStroke),
        "Pencil contact starts immediately");
      await touch("touchstart", [[x,y],[x+90,y+65]], true);
      await touch("touchmove", [[x+8,y+9],[x+145,y+82]], true);
      await touch("touchend", [[x+8,y+9]], true);
      const palm = await read(canvas);
      near(palm.scale, beforeDrawing.scale);
      near(palm.x, beforeDrawing.x);
      near(palm.y, beforeDrawing.y);
    }
    await touch("touchmove", [[x+14,y+18]], stylus);
    await touch("touchmove", [[x+50,y-30]], stylus);
    await touch("touchend", [], stylus);
    const ink = await read(canvas);
    assert.equal(ink.changes[0], start.changes[0]+1);
    if (stylus) {
      const last = await canvas.evaluate(el => (el.whiteboardInstance || window.readModal()).strokes.at(-1).points.at(-1));
      near(last.x * ink.scale + ink.x, x+50-box.x);
      near(last.y * ink.scale + ink.y, y-30-box.y);
    }
    near(ink.first.x * ink.scale + ink.x, x-box.x);
    near(ink.first.y * ink.scale + ink.y, y-box.y);
    if (stylus) await page.screenshot({ path: `output/playwright/ipad/${name}.png`, scale: "css" });
    await page.tap(modal ? "#modalToolEraser" : '#wbSidebar [data-tool="eraser"]');
    await touch("touchstart", [[x,y]]);
    await touch("touchmove", [[x+6,y]]);
    await touch("touchstart", [[x,y],[x+90,y]]);
    await touch("touchmove", [[x-22,y],[x+68,y]]);
    await touch("touchend", []);
    assert.deepEqual((await read(canvas)).changes, ink.changes);
    await page.touchscreen.tap(x-22,y);
    assert.equal((await read(canvas)).changes[0], start.changes[0]);
    await page.tap(modal ? "#modalToolPen" : '#wbSidebar [data-tool="pen"]');
  }
  const before = await read(canvas);
  const { width, height } = page.viewportSize();
  await page.setViewportSize({ width: height, height: width });
  await page.waitForFunction(old => innerWidth !== old, width);
  await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
  const after = await read(canvas);
  near(after.scale, before.scale, 1e-6);
  near(after.center.x, before.center.x, 1);
  near(after.center.y, before.center.y, 1);
  await level.tap();
  await page.setViewportSize({ width, height });
  console.log(name, "passed");
}

async function run() {
  await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
  const origin = "http://127.0.0.1:" + server.address().port;
  const browser = await webkit.launch();
  try {
    for (const profile of ["iPad Mini","iPad Mini landscape","iPad Pro 11","iPad Pro 11 landscape"]) {
      const context = await browser.newContext(devices[profile]);
      await context.route("**/*", route => route.request().url().startsWith(origin+"/") ? route.continue() : route.abort());
      await context.route(origin+"/js/teacher.js?*", async route => {
        const response = await route.fetch();
        await route.fulfill({ response, body: await response.text()+"\nwindow.readModal = () => modalBoard;" });
      });
      await context.addInitScript(() => { window.pdfjsLib = { GlobalWorkerOptions: {} }; });
      const page = await context.newPage();
      const errors = [];
      page.on("pageerror", error => errors.push(error.message));
      page.setDefaultTimeout(9000);
      try {
        for (const role of ["teacher","student"]) {
          await page.goto(origin+"/"+role+".html?lesson=1");
          await page.waitForFunction(() => document.querySelector("#whiteboard").whiteboardInstance?.pages.length === 3);
          await verify(page, profile+"-"+role, false);
          if (role === "student") continue;
          await page.tap("#teacherModeStudentView");
          await page.locator(".tile-open").first().tap();
          await verify(page, profile+"-correction", true);
          await page.tap("#studentModalNextBtn");
          await verify(page, profile+"-notebook", true);
        }
        assert.deepEqual(errors, []);
      } catch (error) {
        console.error(profile, errors);
        await page.screenshot({ path: "output/playwright/ipad/error.png", scale: "css" });
        throw error;
      } finally {
        await context.close();
      }
    }
  } finally {
    await browser.close();
  }
}
run().catch(error => { console.error(error); process.exitCode = 1; }).finally(() => server.close());
