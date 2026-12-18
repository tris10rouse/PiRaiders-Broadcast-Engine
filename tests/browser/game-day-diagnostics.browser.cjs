'use strict';
// BE-006 part 5c-2: the diagnostics panel on the Game Day page, in a real
// browser. The scripted server answers the diagnostics route with the real
// model (scripts/lib/game-day-diagnostics.cjs) over stand-in inputs, so the
// page shows what the route would answer. Every name is synthetic.
const nodeTest=require('node:test'),{before,after}=nodeTest;
const test=(name,fn)=>nodeTest.test(name,{timeout:90000},fn);
const assert=require('node:assert/strict');
const fs=require('node:fs/promises');
const http=require('node:http');
const path=require('node:path');
const {evidenceShot}=require('./evidence-shot.cjs');
const {once}=require('node:events');
const {chromium}=require('playwright');
const exphbs=require('express-handlebars');
const {diagnose}=require('../../scripts/lib/game-day-diagnostics.cjs');
const {trayState,TRAY_CODES}=require('../../scripts/lib/tray-state.cjs');
const root=path.resolve(__dirname,'../..');
const VIEW=path.join(root,'views','view-game-day.handlebars');
const evidence=process.env.PIRAIDERS_UI_EVIDENCE_DIR?path.resolve(process.env.PIRAIDERS_UI_EVIDENCE_DIR):path.join(root,'build','game-day-ui-browser');
let browser;
before(async()=>{const executablePath=process.env.PIRAIDERS_BROWSER_EXECUTABLE;if(executablePath)assert.ok(path.isAbsolute(executablePath));await fs.mkdir(evidence,{recursive:true});browser=await chromium.launch({headless:true,...(executablePath?{executablePath}:{}),args:['--no-sandbox']});});
after(()=>browser?.close());
function deferred(){let resolve;const promise=new Promise(done=>resolve=done);return{promise,resolve};}
const NAMES=['exchangeFolder','catalogSequence','approvals','prepared','renderer','ndiSender'];
const pageState={state:'idle',closed:false,expectedEventId:null,expectedSelection:0,lastError:null,active:null,candidate:null,operation:null,preparing:false,listing:false,physicalBarrier:false};

async function scripted(t,{sourceMode=true,width=1440,height=1000}={}){
  // What the stand-in source service and manager report; diagnose() turns it into the route's answer.
  const model={root:{code:null},catalog:{available:true,catalog:{catalogSequence:7}},status:{catalog:{code:null},approvals:{read:true}},
    snapshot:{active:{cleanup:'open',runtime:{state:'ready',ready:true,output:'ndi'}},candidate:null},tray:undefined,
    caspar:{from:'bundle',renderer:'software',layout:'ready',code:null},override:null,fail:0,hold:null,reads:0};
  const source={rootState:async()=>model.root,catalogState:()=>model.catalog,status:()=>model.status};
  const manager={snapshot:()=>model.snapshot};
  const html=await exphbs.create({extname:'.handlebars'}).render(VIEW,{csrfToken:'c'.repeat(64),sourceMode},{layout:false});
  const server=http.createServer(async(req,res)=>{try{
    const url=new URL(req.url,'http://fixture');
    if(url.pathname==='/game-day'){res.writeHead(200,{'Content-Type':'text/html','Content-Security-Policy':"default-src 'self'; script-src 'self'; style-src 'self'; connect-src 'self'; img-src 'self'; frame-ancestors 'none'"});res.end(html);return;}
    const assets={'/css/piraiders-game-day.css':['static/css/piraiders-game-day.css','text/css'],'/js/piraiders-game-day.js':['static/js/piraiders-game-day.js','text/javascript']};
    if(assets[url.pathname]){const[file,type]=assets[url.pathname];res.writeHead(200,{'Content-Type':type});res.end(await fs.readFile(path.join(root,file)));return;}
    res.setHeader('Content-Type','application/json');res.setHeader('Cache-Control','no-store');
    const route=url.pathname.replace('/game-day/api/','');const answer=(status,value)=>{res.statusCode=status;res.end(JSON.stringify(value));};
    if(route==='diagnostics'&&req.method==='GET'){
      model.reads++;const hold=model.hold;model.hold=null;if(hold){hold.entered.resolve();await hold.release.promise;}
      if(model.fail)return answer(model.fail,{ok:false,code:'STATE_UNAVAILABLE'});
      // Q-020: the web adapter adds which Caspar runs beside the six states.
      // Q-124: and the tray's state, by the real rule (scripts/lib/tray-state.cjs).
      let diagnostics=model.override;
      if(!diagnostics){diagnostics={...await diagnose({source:sourceMode?source:null,manager}),caspar:model.caspar};diagnostics.tray=model.tray===undefined?trayState({app:'ready',diagnostics,playback:model.snapshot}):model.tray;}
      return answer(200,{ok:true,diagnostics});
    }
    if(route==='state'&&req.method==='GET')return answer(200,{ok:true,state:pageState});
    if(route==='events'&&req.method==='GET')return answer(200,{ok:true,events:[]});
    if(route==='source/status'&&req.method==='GET')return answer(200,{ok:true,ready:false,status:{scope:'exchange-source-service',ready:false,catalog:{available:false,code:'SOURCE_UNAVAILABLE'}},catalog:{available:false,catalog:null}});
    if(route==='source/refresh'&&req.method==='POST')return answer(503,{ok:false,ready:false,code:'SOURCE_UNAVAILABLE'});
    return answer(404,{ok:false,code:'NOT_FOUND'});
  }catch{res.statusCode=500;res.end(JSON.stringify({ok:false,code:'FIXTURE_FAILED'}));}});
  server.listen(0,'127.0.0.1');await once(server,'listening');const origin='http://127.0.0.1:'+server.address().port;
  const context=await browser.newContext({viewport:{width,height}}),page=await context.newPage(),errors=[];
  page.on('pageerror',error=>errors.push(error.message));
  t.after(async()=>{model.hold?.release.resolve();await context.close();await new Promise(resolve=>server.close(resolve));assert.deepEqual(errors,[]);});
  return{page,model,origin};
}
const rows=page=>page.evaluate(names=>names.map(n=>document.getElementById('diag-'+n).firstChild?.textContent??''),NAMES);
const codes=page=>page.evaluate(names=>names.map(n=>document.querySelector('#diag-'+n+' .diag-code')?.textContent??null),NAMES);
async function readAgain(page,model){const before=model.reads;await page.locator('#diagnostics-refresh').click();await page.waitForFunction(()=>!document.querySelector('#diagnostics-refresh').hasAttribute('aria-busy'));assert.ok(model.reads>before);}
const caspar=page=>page.evaluate(()=>{const e=document.getElementById('diag-caspar');return{text:e.firstChild?.textContent??'',lines:[...e.querySelectorAll('.diag-code')].map(x=>x.textContent),tone:e.dataset.tone};});
function noClaims(texts){for(const text of texts){assert.doesNotMatch(text,/\bready\b/i);assert.doesNotMatch(text,/on air|on-air|receiver|board input|discovered/i);}}

test('source machine: six distinct states, loading, keyboard re-read, faults and an unreadable answer',async t=>{
  const {page,model,origin}=await scripted(t);
  const first=deferred(),entered=deferred();model.hold={entered,release:first};
  // Q-008: the page's own 5 s bound on a GET is real time. A cold first page
  // on hosted Windows took over 5 s (job 139667346571), so that bound aborted
  // the read this test holds. The page's clock stands still while it is held.
  await page.clock.install();await page.clock.pauseAt(Date.now()+1000);
  await page.goto(origin+'/game-day');await entered.promise;
  await new Promise(resolve=>setTimeout(resolve,5500));
  assert.equal(await page.locator('#diagnostics-summary').textContent(),'Reading diagnostics…');
  assert.deepEqual(await rows(page),NAMES.map(()=>'Reading…'));
  first.resolve();await page.clock.resume();await page.waitForFunction(()=>document.querySelector('#diagnostics-summary').textContent.startsWith('Diagnostics read.'));
  // Everything up: still six separate statements, none of them "ready" or "on air".
  const up=await rows(page);
  assert.deepEqual(up,['This PC can read the exchange folder.','The Scheduler’s list of games was read (number 7).','This PC’s approval list was read.','No game’s media is set up on this PC.','The graphics for the active event answered.','This PC’s NDI output is running.']);
  assert.equal(new Set(up).size,6);noClaims(up);assert.deepEqual(await codes(page),[null,null,null,null,null,null]);
  assert.equal(await page.locator('#diagnostics dt').count(),8,'six states, the graphics renderer and updates');
  assert.equal(await page.locator('#diag-update').textContent(),'Updates are not running on this PC.','no update look here');
  // Q-020: the renderer the bundled Caspar uses, and the ndi.video link beside the NDI sender.
  assert.deepEqual(await caspar(page),{text:'Drawn in software, without a graphics card (bundled Mesa).',lines:['renderer: software'],tone:''});
  const link=page.locator('#ndi-link');
  assert.equal(await link.getAttribute('href'),'https://ndi.video');assert.equal(await link.getAttribute('rel'),'noopener noreferrer');assert.ok(await link.isVisible());
  assert.equal(await link.evaluate(a=>a.closest('[data-state]').dataset.state),'ndiSender','the link sits in the NDI sender row');
  assert.match(await page.locator('#diagnostics-note').textContent(),/NDI® is a registered trademark of Vizrt NDI AB\./);
  assert.equal(await page.locator('#diagnostics dt').nth(6).textContent(),'NDI® sender');
  await evidenceShot(page,path.join(evidence,'game-day-diagnostics-source-desktop.png'));
  // The live status line stays the same across quiet reads; the time is outside it.
  const live=await page.locator('#diagnostics-summary').textContent();
  assert.doesNotMatch(live,/\d:\d\d/);assert.equal(await page.locator('#diagnostics-summary').getAttribute('aria-live'),'polite');
  assert.match(await page.locator('#diagnostics-time').textContent(),/^Read at \d/);
  assert.equal(await page.locator('#diagnostics-time').evaluate(e=>e.closest('[aria-live]')),null);
  await readAgain(page,model);assert.equal(await page.locator('#diagnostics-summary').textContent(),live);
  // Desktop layout: under both columns, full width, three per row.
  const desk=await page.evaluate(()=>{const w=document.querySelector('.workspace').getBoundingClientRect(),d=document.querySelector('#diagnostics-section').getBoundingClientRect(),p=document.querySelector('.playback-section').getBoundingClientRect(),src=document.querySelector('#source-section').getBoundingClientRect();
    const r=[...document.querySelectorAll('#diagnostics > div')].map(x=>x.getBoundingClientRect());return{full:Math.abs(d.width-w.width)<=2,below:d.top>=Math.max(p.bottom,src.bottom)-1,cols:new Set(r.map(x=>Math.round(x.left))).size};});
  assert.deepEqual(desk,{full:true,below:true,cols:3});

  // The re-read button is reached by Tab from the page's own controls.
  await page.locator('#source-refresh').focus();let reached=false;
  for(let i=0;i<60&&!reached;i++){await page.keyboard.press('Tab');reached=await page.evaluate(()=>document.activeElement?.id==='diagnostics-refresh');}
  assert.ok(reached,'Tab reaches Read diagnostics again');
  await page.keyboard.press('Tab');assert.equal(await page.evaluate(()=>document.activeElement?.id),'ndi-link','Tab then reaches the ndi.video link');
  assert.notEqual(await page.locator('#ndi-link').evaluate(a=>getComputedStyle(a).outlineStyle),'none','the link shows its focus');
  await page.locator('#diagnostics-refresh').focus();

  // Faults: each state says its own thing, with its code.
  model.root={code:'SOURCE_UNAVAILABLE'};model.catalog={available:false};model.status={catalog:{code:'CATALOG_UNAVAILABLE'},approvals:{read:false,code:'APPROVAL_STORE_UNREADABLE'}};
  model.snapshot={active:{cleanup:'open',runtime:{state:'starting',ready:false,output:'ndi'}},candidate:{cleanup:'open'}};
  const before=model.reads;await page.keyboard.press('Enter');await page.waitForFunction(n=>!document.querySelector('#diagnostics-refresh').hasAttribute('aria-busy'),before);assert.ok(model.reads>before);
  await page.waitForFunction(()=>document.getElementById('diag-exchangeFolder').firstChild?.textContent==='This PC cannot reach the exchange folder. Check that Google Drive for desktop is running and signed in.');
  const down=await rows(page);
  assert.deepEqual(down,['This PC cannot reach the exchange folder. Check that Google Drive for desktop is running and signed in.','No list of games from the Scheduler could be read yet. This PC tries again by itself.','This PC’s approval list could not be read.','A game’s media is set up on this PC, not started yet.','Waiting for the graphics of the active event to answer.','This PC’s NDI output is starting.']);noClaims(down);
  assert.deepEqual(await codes(page),['SOURCE_UNAVAILABLE','CATALOG_UNAVAILABLE','APPROVAL_STORE_UNREADABLE',null,null,null]);
  assert.equal(await page.locator('#diag-exchangeFolder').getAttribute('data-tone'),'attention');
  assert.equal(await page.locator('#diag-prepared').getAttribute('data-tone'),'');

  model.root={code:'SOURCE_ROOT_MISMATCH'};model.snapshot={active:null,candidate:{cleanup:'failed'}};model.status={catalog:{code:null},approvals:{}};
  await readAgain(page,model);
  assert.deepEqual((await rows(page)).filter((_,i)=>[0,2,3,4,5].includes(i)),['This is not the exchange folder this PC was set up with. Check this PC’s setup.','This PC has not read its approval list yet.','A game that ended could not be closed on this PC.','No event is active on this PC.','This PC’s NDI output is not running.']);
  assert.equal(await page.locator('#diag-prepared').getAttribute('data-tone'),'attention');

  // Q-020: the graphics card, a software copy that could not be made, and a machine file's own Caspar.
  model.caspar={from:'bundle',renderer:'gpu',layout:'not-needed',code:null};await readAgain(page,model);
  assert.deepEqual(await caspar(page),{text:'Drawn by this PC’s graphics card.',lines:['renderer: gpu'],tone:''});
  model.caspar={from:'bundle',renderer:'software',layout:'failed',code:'SOFTWARE_LAYOUT_FAILED'};await readAgain(page,model);
  assert.deepEqual(await caspar(page),{text:'Drawing in software could not be set up on this PC.',lines:['renderer: software','SOFTWARE_LAYOUT_FAILED'],tone:'attention'});
  await evidenceShot(page,path.join(evidence,'game-day-diagnostics-renderer-failed.png'));
  model.caspar={from:'machine-file',renderer:'unknown',layout:'not-needed',code:null};await readAgain(page,model);
  assert.deepEqual(await caspar(page),{text:'Set by this PC’s own Caspar.',lines:[],tone:''});
  model.caspar={from:'machine-file',renderer:'software',layout:'not-needed',code:null};await readAgain(page,model);
  assert.deepEqual(await caspar(page),{text:'Drawn in software (Mesa) by this PC’s own Caspar.',lines:['renderer: software'],tone:''});
  // Values the page does not know are never echoed; no caspar answer is not known.
  for(const value of [{from:'bundle',renderer:'<b>gpu</b>'},{from:'elsewhere',renderer:'gpu'},'gpu',null]){
    model.caspar=value;await readAgain(page,model);
    assert.deepEqual(await caspar(page),{text:'Not known',lines:[],tone:'attention'},JSON.stringify(value));
  }
  model.caspar={from:'bundle',renderer:'software',layout:'ready',code:null};
  // A state value the page does not know is never echoed; a missing one is not known.
  model.override={scope:'game-day-diagnostics',ready:false,mode:'source',states:{exchangeFolder:{state:'on-air',code:'ON_AIR'},catalogSequence:{state:'read',code:null,sequence:'7'},approvals:{state:'readable',code:'<b>x</b>'},prepared:{state:'none',code:null},renderer:{state:'acknowledged',code:null}},neverClaimed:[]};
  await readAgain(page,model);
  assert.deepEqual(await rows(page),['Not known','Not known','This PC’s approval list was read.','No game’s media is set up on this PC.','The graphics for the active event answered.','Not known']);
  assert.deepEqual(await codes(page),[null,null,null,null,null,null]);
  assert.equal(await page.locator('#diagnostics b').count(),0);

  // The route fails: every row unavailable, not the last answer.
  model.override=null;model.fail=500;await readAgain(page,model);
  assert.deepEqual(await rows(page),NAMES.map(()=>'Unavailable'));
  assert.deepEqual(await caspar(page),{text:'Unavailable',lines:[],tone:'attention'});
  assert.equal(await page.locator('#diagnostics-summary').textContent(),'Diagnostics could not be read. Check the connection to the application, then read them again.');
  await evidenceShot(page,path.join(evidence,'game-day-diagnostics-source-unavailable.png'));
  model.fail=0;await readAgain(page,model);assert.equal((await rows(page))[0],'This is not the exchange folder this PC was set up with. Check this PC’s setup.');
});

test('a read held past the page\'s 5 s bound shows could not be read, then a re-read recovers',async t=>{
  const {page,model,origin}=await scripted(t);
  const held=deferred(),entered=deferred();model.hold={entered,release:held};
  await page.clock.install();await page.clock.pauseAt(Date.now()+1000);
  await page.goto(origin+'/game-day');await entered.promise;
  await page.clock.runFor(4900);
  assert.equal(await page.locator('#diagnostics-summary').textContent(),'Reading diagnostics…');
  await page.clock.runFor(200);
  await page.waitForFunction(()=>document.querySelector('#diagnostics-summary').textContent.startsWith('Diagnostics could not be read.'));
  assert.deepEqual(await rows(page),NAMES.map(()=>'Unavailable'));
  held.resolve();await page.clock.resume();await readAgain(page,model);
  assert.equal(await page.locator('#diagnostics-summary').textContent(),'Diagnostics read. They are read again every few seconds.');
});

test('after an access answer the page stops reading diagnostics, also on the button',async t=>{
  const {page,model,origin}=await scripted(t,{sourceMode:false});
  model.fail=401;await page.goto(origin+'/game-day');
  await page.getByText('Sign-in required',{exact:true}).waitFor();
  await page.waitForFunction(()=>!document.querySelector('#diagnostics-refresh').hasAttribute('aria-busy'));
  const reads=model.reads;await page.locator('#diagnostics-refresh').click();await new Promise(resolve=>setTimeout(resolve,5600));
  assert.equal(model.reads,reads,'no diagnostics read once sign-in is required');
  assert.deepEqual(await rows(page),NAMES.map(()=>'Unavailable'));
});

test('local machine at 390 px: exchange states not used, one column, no sideways scroll',async t=>{
  const {page,model,origin}=await scripted(t,{sourceMode:false,width:390,height:844});
  model.snapshot={active:{cleanup:'open',runtime:{state:'ready',ready:true,output:'none'}},candidate:null};
  await page.goto(origin+'/game-day');await page.waitForFunction(()=>document.querySelector('#diagnostics-summary').textContent.startsWith('Diagnostics read.'));
  const texts=await rows(page);
  assert.deepEqual(texts,['Not used on this PC.','Not used on this PC.','Not used on this PC.','No game’s media is set up on this PC.','The graphics for the active event answered.','NDI output is turned off on this PC.']);noClaims(texts);
  await page.locator('#diagnostics-section').scrollIntoViewIfNeeded();assert.ok(await page.locator('#diagnostics-section').isVisible());
  const layout=await page.evaluate(()=>{const s=document.scrollingElement,m=document.querySelector('main');const r=[...document.querySelectorAll('#diagnostics > div')].map(d=>d.getBoundingClientRect());
    const row=document.querySelector('#diagnostics > div'),dt=row.querySelector('dt').getBoundingClientRect(),dd=row.querySelector('dd').getBoundingClientRect();
    return{page:s.scrollWidth-s.clientWidth,main:m.scrollWidth-m.clientWidth,lefts:new Set(r.map(x=>Math.round(x.left))).size,stacked:dd.top>=dt.bottom-1&&Math.abs(dd.left-dt.left)<2,
      below:document.querySelector('#diagnostics-section').getBoundingClientRect().top>=document.querySelector('.playback-section').getBoundingClientRect().bottom-1};});
  assert.equal(layout.page,0);assert.ok(layout.main<=0,'main does not scroll sideways');assert.equal(layout.lefts,1,'one column');
  // Q-124: a plain sentence under its name at 390 px (it no longer fits beside it).
  assert.ok(layout.stacked,'the sentence sits under its name, left-aligned');assert.ok(layout.below,'below playback');
  // Q-020 at 390 px: the renderer row and the ndi.video link fit, the link on its own line inside the NDI sender row.
  assert.deepEqual(await caspar(page),{text:'Drawn in software, without a graphics card (bundled Mesa).',lines:['renderer: software'],tone:''});
  const ndi=await page.evaluate(()=>{const row=document.querySelector('[data-state=ndiSender]').getBoundingClientRect(),dd=document.getElementById('diag-ndiSender').getBoundingClientRect(),a=document.getElementById('ndi-link').getBoundingClientRect();
    return{inside:a.left>=row.left-1&&a.right<=row.right+1&&a.bottom<=row.bottom+1,below:a.top>=dd.bottom-1,visible:a.width>0&&a.height>0};});
  assert.deepEqual(ndi,{inside:true,below:true,visible:true});
  await evidenceShot(page,path.join(evidence,'game-day-diagnostics-local-390.png'));
});

// Q-124: the tray's Diagnose opens /game-day#diagnostics-section. The section
// leads with what the icon by the clock says, in plain words (every tray code
// worded), then each line as a plain sentence, the fixed code small beside it.
const lead=page=>page.evaluate(()=>{const e=document.getElementById('diagnostics-lead');return{state:e.dataset.state,head:document.getElementById('diag-lead-state').textContent,
  text:document.getElementById('diag-lead-text').firstChild?.textContent??'',code:e.querySelector('.diag-code')?.textContent??null};});
for(const [width,height] of [[1440,1000],[390,844]])test(`Q-124: Diagnose at ${width} px: in view, the icon's state first in plain words, each line a sentence`,async t=>{
  const {page,model,origin}=await scripted(t,{width,height});
  await page.goto(origin+'/game-day#diagnostics-section');
  await page.waitForFunction(()=>document.querySelector('#diagnostics-summary').textContent.startsWith('Diagnostics read.'));
  // Opened at the Diagnostics section: its heading is in view.
  await page.waitForFunction(()=>{const r=document.getElementById('diagnostics-heading').getBoundingClientRect();return r.top>=0&&r.bottom<=innerHeight;});
  assert.deepEqual(await lead(page),{state:'ready',head:'Nothing needs you.',text:'This PC’s own checks below are fine.',code:null});
  // Each line is a sentence, not a code: it ends with a full stop and has spaces in it.
  for(const text of await rows(page)){assert.match(text,/ .*\.$/,text);assert.doesNotMatch(text,/^[A-Z0-9_]+$/);}
  noClaims([(await lead(page)).text]);
  const layout=await page.evaluate(()=>{const s=document.scrollingElement,l=document.getElementById('diagnostics-lead').getBoundingClientRect(),d=document.getElementById('diagnostics').getBoundingClientRect();return{side:s.scrollWidth-s.clientWidth,above:l.bottom<=d.top+1};});
  assert.deepEqual(layout,{side:0,above:true},'no sideways scroll; the plain line comes before the six');
  await evidenceShot(page,path.join(evidence,`game-day-diagnose-ready-${width}.png`));
  // The exchange folder gone: the icon says needs you, and so does the page, with what to do.
  model.root={code:'SOURCE_UNAVAILABLE'};await readAgain(page,model);
  assert.deepEqual(await lead(page),{state:'needs-you',head:'Needs you.',text:'This PC cannot reach the exchange folder. Check that Google Drive for desktop is running and signed in.',code:'EXCHANGE_FOLDER_UNREACHABLE'});
  await evidenceShot(page,path.join(evidence,`game-day-diagnose-needs-you-${width}.png`));
  // Something being set up: working, nothing to do.
  model.root={code:null};model.snapshot={active:null,candidate:null,preparing:true};await readAgain(page,model);
  assert.deepEqual(await lead(page),{state:'working',head:'Working.',text:'A game’s media is being set up on this PC. Nothing to do.',code:'PREPARING'});
  // Every tray code has its words and its own state; nothing is echoed that the page does not know.
  for(const code of TRAY_CODES){
    const state=code==='READY'?'ready':require('../../scripts/lib/tray-state.cjs').TRAY_WORKING_CODES.includes(code)?'working':'needs-you';
    model.tray={state,code,gameOn:false};await readAgain(page,model);
    const shown=await lead(page);assert.equal(shown.state,state,code);assert.notEqual(shown.text,'This PC did not say how it is.',code);
    assert.match(shown.text,/ .*\.$/,code);noClaims([shown.text]);
  }
  for(const value of [{state:'ready',code:'NOT_A_CODE'},{state:'ready',code:'APP_STOPPED'},{state:'<b>x</b>',code:'READY'},'ready',null]){
    model.tray=value;await readAgain(page,model);
    assert.deepEqual(await lead(page),{state:'unknown',head:'Not known.',text:'This PC did not say how it is.',code:null},JSON.stringify(value));
  }
  model.tray=undefined;model.fail=500;await readAgain(page,model);
  assert.deepEqual(await lead(page),{state:'unknown',head:'Unavailable.',text:'Diagnostics could not be read.',code:null});
});
