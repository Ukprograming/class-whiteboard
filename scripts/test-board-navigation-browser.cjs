// Run with the local classroom fixture. No connection to a real class.
const { chromium } = require(process.env.PLAYWRIGHT_MODULE || "playwright");
const assert = require("node:assert/strict");
const server = require("./preview-clear-blue.cjs");

function near(actual, expected, tolerance = 1e-6) {
  assert(Math.abs(actual - expected) < tolerance, `${actual} should be close to ${expected}`);
}

async function run() {
  await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
  const origin = "http://127.0.0.1:" + server.address().port;
  const browser = await chromium.launch({ channel: process.env.PLAYWRIGHT_CHANNEL || "msedge" });
  try {
    const context = await browser.newContext({
      viewport: { width: 1280, height: 800 }, deviceScaleFactor: 2, hasTouch: true
    });
    await context.route("**/*", route => route.request().url().startsWith(origin + "/") ? route.continue() : route.abort());
    // Read the current modal instance without exposing it in the production UI.
    await context.route(origin + "/js/teacher.js?*", async route => {
      const response = await route.fetch();
      await route.fulfill({ response, body: await response.text() + "\nwindow.readModal = () => modalBoard;" });
    });
    await context.addInitScript(() => { window.pdfjsLib = { GlobalWorkerOptions: {} }; });
    const page = await context.newPage();
    page.setDefaultTimeout(6000);
    const errors = [];
    page.on("pageerror", error => errors.push(error.message));
    const cdp = await context.newCDPSession(page);
    const touch = (type, ...points) => cdp.send("Input.dispatchTouchEvent", {
      type, touchPoints: points.map(([x, y], id) => ({ x, y, id }))
    });
    const read = async canvas => canvas.evaluate(async el => {
      await new Promise(resolve => requestAnimationFrame(resolve));
      const board = el.whiteboardInstance || window.readModal();
      const { scale, offsetX: x, offsetY: y, strokes, history, changeRevision } = board;
      const { width, height } = el.getBoundingClientRect();
      const center = board._screenToWorld(width / 2, height / 2);
      return { scale, x, y, center, count: strokes.length, history: history.length, changeRevision,
        last: strokes.at(-1)?.points[0], tool: board.tool };
    });
    async function check(name, modal) {
      const canvas = page.locator(modal ? "#studentModalOverlayCanvas" : "#whiteboard");
      const level = page.locator(modal ? "#modalZoomLevel" : "#zoomLevel");
      if (modal) await page.locator("#modalToolPen:enabled").waitFor();
      await level.click();
      const start = await read(canvas);
      assert.equal(start.tool, "pen");
      const startPercent = parseFloat(await level.innerText());
      const nextPercent = startPercent - startPercent % 10 + 10;
      await page.click(modal ? "#modalZoomIn" : "#zoomInBtn");
      const plus = await read(canvas);
      assert.equal(plus.scale, nextPercent / 100);
      near(plus.center.x, start.center.x);
      near(plus.center.y, start.center.y);
      assert.equal(await level.innerText(), nextPercent + "%");
      await page.click(modal ? "#modalZoomOut" : "#zoomOutBtn");
      const back = await read(canvas);
      near(back.scale, Math.max((nextPercent - 10) / 100, Math.min(.2, start.scale)));
      near(back.center.x, start.center.x);
      near(back.center.y, start.center.y);
      // The fitted view can fall between steps. Restore it before testing gestures.
      await level.click();

      const box = await canvas.boundingBox();
      const x = Math.round(box.x + box.width * .42), y = Math.round(box.y + box.height * .54);
      const wheel = (deltaY, options = {}) => canvas.evaluate((el, init) => {
        if (el.dispatchEvent(new WheelEvent("wheel", init))) throw Error("wheel reached page");
      }, { clientX: x, clientY: y, cancelable: true, deltaY, ...options });
      await wheel(-1, { ctrlKey: true });
      const fine = await read(canvas);
      assert(fine.scale > start.scale && fine.scale < start.scale * 1.01);
      near((x - box.x - fine.x) / fine.scale, (x - box.x - start.x) / start.scale);
      near((y - box.y - fine.y) / fine.scale, (y - box.y - start.y) / start.scale);
      await wheel(1, { ctrlKey: true });
      await wheel(-120, { ctrlKey: true });
      const large = await read(canvas);
      near(large.scale, start.scale * 1.05);
      await wheel(120, { ctrlKey: true });
      await wheel(2, { deltaMode: 1, shiftKey: true });
      await wheel(18, { deltaX: 7 });
      const pan = await read(canvas);
      near(pan.x, start.x - 39);
      near(pan.y, start.y - 18);
      await page.mouse.move(x, y);
      await page.mouse.down({ button: "right" });
      await page.mouse.move(x + 39, y + 18, { steps: 4 });
      await page.mouse.up({ button: "right" });
      const restored = await read(canvas);
      near(restored.x, start.x);
      near(restored.y, start.y);

      if (!modal) {
        for (const [button, expected] of [["#zoomInBtn", [120, 130]], ["#zoomOutBtn", [110, 100]]]) {
          await touch("touchStart", [x - 80, y]);
          await touch("touchStart", [x - 80, y], [x + 80, y]);
          await touch("touchMove", [x - 98, y], [x + 99, y]);
          await touch("touchEnd");
          const pinched = await read(canvas);
          assert.equal(await level.innerText(), "113%");
          for (const percent of expected) {
            await page.click(button);
            const snapped = await read(canvas);
            assert.equal(snapped.scale, percent / 100);
            assert.equal(await level.innerText(), percent + "%");
            near(snapped.center.x, pinched.center.x);
            near(snapped.center.y, pinched.center.y);
          }
          await level.click();
        }
        // A fractional wheel adjustment can still read 100%. The next click must visibly move.
        for (const [delta, button, expected] of [[1, "#zoomInBtn", 1.1], [-1, "#zoomOutBtn", .9]]) {
          await wheel(delta, { ctrlKey: true });
          assert.equal(await level.innerText(), "100%");
          await page.click(button);
          assert.equal((await read(canvas)).scale, expected);
          await level.click();
        }
      }

      await touch("touchStart", [x - 80, y]);
      await touch("touchStart", [x - 80, y], [x + 80, y]);
      await touch("touchMove", [x - 61, y + 25], [x + 101, y + 25]);
      const parallel = await read(canvas);
      near(parallel.scale, start.scale);
      near(parallel.x, start.x + 20, .1);
      near(parallel.y, start.y + 25, .1);
      await touch("touchMove", [x - 140, y + 25], [x + 180, y + 25]);
      await touch("touchEnd");
      const pinch = await read(canvas);
      assert(pinch.scale > start.scale * 1.4 && pinch.scale < start.scale * 1.7);
      near((x + 20 - box.x - pinch.x) / pinch.scale, (x - box.x - start.x) / start.scale, .1);
      near((y + 25 - box.y - pinch.y) / pinch.scale, (y - box.y - start.y) / start.scale, .1);
      for (const key of ["tool", "count", "history", "changeRevision"]) assert.equal(pinch[key], start[key], key);
      await touch("touchStart", [x, y]);
      await touch("touchMove", [x + 17, y + 18]);
      await touch("touchMove", [x + 54, y - 31]);
      await touch("touchEnd");
      const ink = await read(canvas);
      assert.equal(ink.count, start.count + 1);
      near(ink.last.x * ink.scale + ink.x, x - box.x, .1);
      near(ink.last.y * ink.scale + ink.y, y - box.y, .1);
      await page.screenshot({ path: `output/playwright/navigation/${name}.png`, scale: "css" });
      await page.click(modal ? "#modalToolEraser" : '#wbSidebar [data-tool="eraser"]');
      await touch("touchStart", [x, y]);
      await touch("touchStart", [x, y], [x + 120, y]);
      await touch("touchMove", [x - 30, y], [x + 90, y]);
      await touch("touchEnd");
      const erased = await read(canvas);
      assert.equal(erased.tool, "eraser");
      assert.equal(erased.count, ink.count, "two-finger pan must not erase the new mark");
      assert.equal(erased.history, ink.history);
      await touch("touchStart", [x - 30, y]);
      await touch("touchEnd");
      assert.equal((await read(canvas)).count, start.count, "single tap still erases");
      // A burst of wheel inputs must clamp, and reversing direction must work immediately.
      await canvas.evaluate(el => {
        for (const [deltaY, limit] of [[-120, 5], [120, .2]]) {
          for (let i = 0; i < 80; i++) el.dispatchEvent(new WheelEvent("wheel", { deltaY, ctrlKey: true }));
          const board = el.whiteboardInstance || window.readModal();
          if (board.scale !== limit) throw Error("zoom limit " + limit);
        }
      });
      await wheel(-120, { metaKey: true });
      near((await read(canvas)).scale, .21);
      await level.click();
      near((await read(canvas)).scale, start.scale);
      await page.click(modal ? "#modalToolPen" : '#wbSidebar [data-tool="pen"]');
      console.log(name, "passed at DPR 2");
    }
    for (const role of ["teacher", "student"]) {
      await page.goto(origin + "/" + role + ".html?lesson=1");
      await page.waitForFunction(() => document.querySelector("#whiteboard").whiteboardInstance?.pages.length === 3);
      await page.click('#wbSidebar [data-tool="pen"]');
      await check(role, false);
      if (role === "student") break;
      await page.click("#teacherModeStudentView");
      await page.locator(".tile-open").first().click();
      await check("correction", true);
      await page.click("#studentModalNextBtn");
      await check("notebook", true);
      const overlay = page.locator("#studentModalOverlayCanvas");
      await page.click("#modalZoomIn");
      const before = await read(overlay);
      await page.setViewportSize({ width: 390, height: 844 });
      await page.waitForFunction(() => window.readModal()?.viewSize.width < 390);
      const after = await read(overlay);
      near(after.scale, before.scale);
      near(after.center.x, before.center.x);
      near(after.center.y, before.center.y);
      await page.click("#modalFit");
      const fit = await read(overlay);
      assert(fit.scale < .2);
      assert.equal(await page.innerText("#modalZoomLevel"), (fit.scale * 100).toFixed(1) + "%");
      await page.click("#modalZoomOut");
      near((await read(overlay)).scale, fit.scale);
      await page.click("#modalZoomIn");
      near((await read(overlay)).scale, fit.scale < .1 ? .1 : .2);
      await page.setViewportSize({ width: 1280, height: 800 });
    }
    assert.deepEqual(errors, []);
  } finally {
    await browser.close();
  }
}
run().catch(error => { console.error(error); process.exitCode = 1; }).finally(() => server.close());
