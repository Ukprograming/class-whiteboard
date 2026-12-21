// Real student and teacher modules with local mock data, no production calls.
const {chromium} = require(process.env.PLAYWRIGHT_MODULE || 'playwright');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const server = require('./preview-clear-blue.cjs');
const dir = 'output/playwright/classroom/';
fs.mkdirSync(dir,{recursive:true});
async function run(){
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
  const origin='http://127.0.0.1:'+server.address().port;
  const browser=await chromium.launch({channel:process.env.PLAYWRIGHT_CHANNEL || 'msedge',headless:true});
  const errors=[], issues=[];
  const ctx=await browser.newContext({viewport:{width:1366,height:768}});
  await ctx.route('**/*',r=>r.request().url().startsWith(origin+'/')?r.continue():r.abort());
  // Relay the exact JPEG from the teacher to the student through our local fixture.
  let delivered;
  await ctx.exposeFunction('captureFeedback',payload=>{delivered=payload;return true});
  await ctx.route(origin+'/js/supabase-api.js*',async route=>{
    const response=await route.fetch();
    const body=(await response.text())
      .replace("async emit(name,payload){","async emit(name,payload){if(name==='teacherShareToStudent')return window.captureFeedback(payload);")
      .replace("const handlers=new Map();","const handlers=window.fixtureHandlers=new Map();");
    await route.fulfill({response,body});
  });
  await ctx.addInitScript(()=>{window.pdfjsLib={GlobalWorkerOptions:{}}});
  const page=await ctx.newPage();
  page.on('pageerror',e=>{errors.push(e.message);console.log(e.stack)});
  page.setDefaultTimeout(3800);
  const shot=async name=>page.screenshot({path:dir+name+'.png'});
  const check=async (name,selector,widths=[1366,1024,768,390,320])=>{
    for(const width of widths){
      const height=width===768?1024:width===320?568:width===683?384:768;
      await page.setViewportSize({width,height});
      await page.waitForTimeout(125);
      if(name==='modal') {
        const bounds=await page.evaluate(()=>{
          const canvas=document.getElementById('studentModalOverlayCanvas');
          const c=canvas.parentNode, panel=document.getElementById('studentModalSidebar');
          const rect=e=>{const r=e.getBoundingClientRect();return [r.x,r.y,r.width,r.height,getComputedStyle(e).inset,e.style.cssText]};
          const zoom=document.querySelector('.modal-view-tools');
          const fits = c.getBoundingClientRect().right <= (panel.offsetWidth < c.parentNode.clientWidth ? panel.getBoundingClientRect().left : innerWidth)+1 &&
            c.getBoundingClientRect().bottom <= zoom.getBoundingClientRect().top+1;
          return {fits,frame:rect(c.parentNode),canvas:rect(c),sidebar:rect(panel),zoom:rect(zoom)};
        });
        if(!bounds.fits)issues.push({name,width,...bounds});
      }
      const out=await page.evaluate(sel=>[...document.querySelectorAll(sel)].filter(e=>{
        const r=e.getBoundingClientRect();
        return r.width>0 && r.height>0 && getComputedStyle(e).visibility==='visible' &&
          (r.right>innerWidth+1 || r.left< -1 || r.top< -1 || r.bottom>innerHeight+1);
      }).map(e=>e.id||e.className),selector);
      if(out.length)issues.push({name,width,out});
      await shot(name+'-'+width);
    }
    await page.setViewportSize({width:1366,height:768});
  };
  try {
    for(const role of ['teacher','student','login']){
      await page.goto(origin+'/'+(role==='login'?'student.html?login=1':role+'.html?lesson=1'));
      await page.waitForTimeout(1200);
      if(role==='login'){
        await check(role,'#studentLoginForm button, #studentLoginForm input');
        await page.keyboard.press('Tab');
        assert.equal(await page.evaluate(()=>document.activeElement.id),'loginClassCode');
        await shot('login-focus');
        for(let i=0;i<9;i++){
          await page.keyboard.press('Tab');
          assert(await page.evaluate(()=>!!document.activeElement.closest('#studentLoginOverlay')));
        }
        continue;
      }
      await check(role,'.floating-topbar button:not(.page-tab), .floating-bottom-right select, .floating-bottom-right button',[1366,1280,1200,1024,800,768,390,320]);
      await page.setViewportSize({width:390,height:768});
      await page.click('#pageMenuBtn');
      await shot(role+'-pages');
      await page.click('#pageMenuBtn');
      await page.setViewportSize({width:1366,height:768});
      await page.waitForTimeout(200);
      const pen = page.locator('#wbSidebar [data-tool="pen"]');
      await pen.click();
      if (!await page.isVisible('#penSettings')) await pen.click();
      assert(await page.isVisible('#penSettings'));
      await shot(role+'-pen');
      await page.click('#sidebarToggle');
      await page.click('#sidebarToggle');
      assert(!await page.isVisible('#penSettings'));
      await page.click('#wbSidebar [data-tool="select"]');
      await page.mouse.click(840,409);
      await shot(role+'-single');
      if(await page.isVisible('#lockBtn')){
        assert(!await page.isVisible('#groupBtn'));
        await page.click('#lockBtn');
        await shot(role+'-lock');
        assert.equal(await page.getAttribute('#lockBtn','aria-label'),'ロック解除');
        await page.click('#lockBtn');
        await page.mouse.move(721,300);
        await page.mouse.down();
        await page.mouse.move(1286,590,{steps:12});
        await page.mouse.up();
        await shot(role+'-multi');
        if(await page.isVisible('#groupBtn')){
          await page.click('#groupBtn');
          await shot(role+'-group');
          assert.equal(await page.getAttribute('#groupBtn','aria-label'),'グループ解除');
          await page.click('#groupBtn');
        }else issues.push(role+' multi');
      }else issues.push(role+' single');
      await page.mouse.click(730,600);
      await page.selectOption('#backgroundStyleControl',{index:1});
      await shot(role+'-ruled');
      if(role==='teacher'){
        await page.click('#teacherModeStudentView');
        await check('grid','#studentFilters button, .floating-topbar button:not(.page-tab)');
        await page.click('[data-filter="notebook"]');
        assert.equal(await page.locator('.tile').count(),2);
        const first = page.locator('.tile-open').first();
        await first.focus();
        await page.keyboard.press('Enter');
        await page.waitForTimeout(350);
        assert.equal(await page.textContent('#modalPosition'),'1 / 2');
        assert.equal(await page.textContent('#modalNextName'),'生徒05へ');
        await page.click('#modalBackToList');
        assert(await first.evaluate(e=>document.activeElement===e));
        await page.click('[data-filter="all"]');
        await page.locator('.tile-open').first().click();
        await page.waitForTimeout(650);
        await check('modal','.modal-header-overlay button, .modal-view-tools button, .modal-tool-strip button, .correction-actions button',[1366,1024,768,683,390,320]);
        await page.click('#modalZoomIn');
        await page.click('#modalFollow');
        await page.click('#modalFit');
        await page.click('#studentModalNextBtn');
        await page.waitForTimeout(650);
        await shot('notebook');
        if(await page.isEnabled('#modalShareToStudentBtn')){
          const area=await page.locator('#studentModalOverlayCanvas').boundingBox();
          const mark=(x,y)=>page.mouse.move(area.x+x*area.width,area.y+y*area.height,{steps:10});
          await mark(.35,.60);
          await page.mouse.down();
          await mark(.37,.63);
          await mark(.41,.53);
          await page.mouse.up();
          await page.click('#modalShareToStudentBtn');
          await page.locator('#modalChatMessages img').waitFor();
          await shot('sent');
          assert.equal(delivered.studentSocketId,'demo-1');
          assert.match(delivered.imageData,/^data:image\/jpeg;base64,/);
          await page.click('#modalRestoreFeedbackBtn');
          await page.waitForTimeout(250);
          await page.click('#modalRestoreFeedbackBtn');
          await page.locator('#modalShareToStudentBtn:enabled').waitFor();
        }else issues.push('feedback disabled');
        await page.click('#teacherModeWhiteboard');
        assert(!await page.isVisible('#studentModalBackdrop'));
      }else{
        await page.setViewportSize({width:1024,height:768});
        await page.waitForFunction(()=>document.querySelector('#whiteboard').clientWidth===1024);
        await page.evaluate(()=>document.querySelector('#whiteboard').whiteboardInstance.fitNewMaterial());
        assert(await page.evaluate(()=>{
          const wb=document.querySelector('#whiteboard').whiteboardInstance;
          const bounds=wb.contentBounds();
          return bounds.x*wb.scale+wb.offsetX>78 && (bounds.x+bounds.width)*wb.scale+wb.offsetX<=1024;
        }));
        await shot('student-fit');
        await page.click('#zoomInBtn');
        const zoom=await page.innerText('#zoomLevel');
        await page.locator('#pageTabs .page-tab').nth(1).click();
        await page.locator('#pageTabs .page-tab').first().click();
        assert.equal(await page.innerText('#zoomLevel'),zoom);
        assert.equal(await page.evaluate(()=>Math.round(document.querySelector('#whiteboard').whiteboardInstance.scale*100)+'%'),zoom);
        await page.click('#studentModeNotebook');
        await check('setup','#startCameraBtn,#notebookBackBtn');
        await page.evaluate(payload=>fixtureHandlers.get('teacherSharedImage')(payload),delivered);
        await page.click('#chatToggleBtn');
        const image=page.locator('.chat-correction img');
        await image.waitFor();
        assert.equal(await image.getAttribute('src'),delivered.imageData);
        await page.waitForTimeout(450);
        await shot('chat');
        await image.click();
        await page.locator('#feedbackZoomInBtn:enabled').waitFor();
        await shot('feedback');
        await page.keyboard.press('Escape');
      }
    }
    assert.deepEqual(errors,[]);
    assert.deepEqual(issues,[]);
    console.log('Classroom UI passed on local fixtures');
  } finally { await shot('last'); console.log(JSON.stringify(issues)); await browser.close(); }
}
run().catch(e=>{console.error(e);process.exitCode=1}).finally(()=>server.close());
