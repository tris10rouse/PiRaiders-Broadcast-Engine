'use strict';
// The Game Day page of a source machine in a real browser: the games this PC
// knows, each with its load state (Q-118, Q-085 part 4a; BE-006 item 4b
// before it), and no Approve, Check or Revoke anywhere on the page. A scripted
// server drives paging, states, stale and unavailable catalogs; two more tests
// run the real web adapter and the real source service on temporary synthetic
// folders. Every name is synthetic.
const nodeTest=require('node:test'),{before,after}=nodeTest;
// No wait in this file may hang the suite: CI's Linux job once sat 16 minutes
// after test 10 until the job timed out (and the same happened locally). Each
// test has a bound, so its after hooks release held answers and the file ends
// with a named failure; a held answer the page never asks for fails by name.
const TEST_TIMEOUT_MS=120000;
const test=(name,fn)=>nodeTest.test(name,{timeout:TEST_TIMEOUT_MS},fn);
function within(promise,ms,code){let timer;return Promise.race([promise,new Promise((_,reject)=>{timer=setTimeout(()=>reject(Error(code)),ms);})]).finally(()=>clearTimeout(timer));}
// A held late answer is "finished" when the browser's own Resource Timing list
// holds one more completed answer for its route. Playwright's response.finished()
// is not used: under load (fence 67, 8 copies on 2 busy CPUs) Chromium's DevTools
// reported fully read answers as failed (net::ERR_ABORTED) while the page read
// every body without an error and Resource Timing recorded the whole download;
// finished() then never settled and the test failed HELD_ANSWER_NOT_FINISHED.
const finishedAnswers=(page,route)=>page.evaluate(r=>performance.getEntriesByType('resource').filter(e=>new URL(e.name).pathname==='/game-day/api/'+r).length,route);
async function moreFinished(page,route,count,ms=15000){
  try{await page.waitForFunction(([r,n])=>performance.getEntriesByType('resource').filter(e=>new URL(e.name).pathname==='/game-day/api/'+r).length>n,[route,count],{timeout:ms});}
  catch{throw Error('HELD_ANSWER_NOT_FINISHED');}
}
const assert=require('node:assert/strict');
const fs=require('node:fs/promises');
const http=require('node:http');
const path=require('node:path');
const {evidenceShot}=require('./evidence-shot.cjs');
const crypto=require('node:crypto');
const {once}=require('node:events');
const {chromium}=require('playwright');
const express=require('express'),session=require('express-session'),exphbs=require('express-handlebars');
const root=path.resolve(__dirname,'../..');
const VIEW=path.join(root,'views','view-game-day.handlebars');
const evidence=process.env.PIRAIDERS_UI_EVIDENCE_DIR?path.resolve(process.env.PIRAIDERS_UI_EVIDENCE_DIR):path.join(root,'build','game-day-ui-browser');
let browser;
before(async()=>{const executablePath=process.env.PIRAIDERS_BROWSER_EXECUTABLE;if(executablePath)assert.ok(path.isAbsolute(executablePath));await fs.mkdir(evidence,{recursive:true});browser=await chromium.launch({headless:true,...(executablePath?{executablePath}:{}),args:['--no-sandbox']});});
after(()=>browser?.close());

function deferred(){let resolve;const promise=new Promise(done=>resolve=done);return{promise,resolve};}
const pad=n=>String(n).padStart(2,'0');
const LONG='Synthetic game with a deliberately long name that has to wrap on a narrow phone screen';
function catalog(){
  const events=[];
  for(let i=1;i<=30;i++){
    const key='EV-'+pad(i);
    events.push({eventKey:key,displayName:i===2?LONG:'Synthetic game '+pad(i),eventDate:'2026-10-'+pad(i),eventType:'Synthetic',homeSchool:'Synthetic',venue:'Synthetic field',
      playbackArea:'Stadium Playback',boardOnly:false,eventBoard:{boardKey:'BOARD-MAIN',displayName:'Synthetic main board'},eligibility:{eligible:true,reasonCodes:[]},timingProposal:null,selectionCount:1});
  }
  return{events};
}
const counts=(o={})=>({ready:0,loading:0,waiting:0,failed:0,finished:0,...o});
// One game in each state the loading route answers (Q-096), the rest still loading.
function loadingAnswer(){
  const games=[
    {eventKey:'EV-01',state:'READY',code:null,counts:counts({ready:2})},
    {eventKey:'EV-02',state:'LOADING',code:'HELD_IN_GAME',counts:counts({loading:1})},
    {eventKey:'EV-03',state:'WAITING',code:'MEDIA_INCOMPLETE',counts:counts({waiting:1})},
    {eventKey:'EV-04',state:'COULD_NOT_LOAD',code:'SOURCE_ASSET_MISSING',counts:counts({failed:1,ready:1})},
    {eventKey:'EV-05',state:'NO_MEDIA',code:null,counts:counts()},
    {eventKey:'EV-06',state:'READY',code:null,counts:counts({ready:1,waiting:1})},
    {eventKey:'EV-07',state:'FINISHED',code:'EVENT_FINISHED',counts:counts({finished:1})},
    {eventKey:'EV-08',state:'WAITING',code:'WINDOW_NOT_DEFINED',counts:counts({waiting:1})}];
  for(let i=9;i<=29;i++)games.push({eventKey:'EV-'+pad(i),state:'LOADING',code:null,counts:counts({loading:1})});
  return{code:null,at:null,loading:true,games,selections:[]};
}
async function scripted(t,{width=1440,height=1000,refreshCode=null}={}){
  const data=catalog();
  const model={revision:'a'.repeat(64),sequence:7,available:false,statusHidden:false,refreshCode,pageCode:null,hold:null,requests:[],
    // Q-006: the next refresh is overtaken by a newer one (another tab); status then reads no catalog with notReadCode.
    supersede:false,notReadCode:'CATALOG_NOT_READ',held:[],loading:loadingAnswer(),loadingOk:true,media:[]};
  const summary=()=>({scope:'source-catalog-metadata',ready:false,revision:model.revision,feedId:'synthetic-feed',epoch:1,schoolYear:'2026-2027',catalogSequence:model.sequence,eventCount:data.events.length});
  const html=await exphbs.create({extname:'.handlebars'}).render(VIEW,{csrfToken:'c'.repeat(64),sourceMode:true},{layout:false});
  const server=http.createServer(async(req,res)=>{try{
    const url=new URL(req.url,'http://fixture');
    if(url.pathname==='/game-day'){res.writeHead(200,{'Content-Type':'text/html','Content-Security-Policy':"default-src 'self'; script-src 'self'; style-src 'self'; connect-src 'self'; img-src 'self'; frame-ancestors 'none'"});res.end(html);return;}
    const assets={'/css/piraiders-game-day.css':['static/css/piraiders-game-day.css','text/css'],'/js/piraiders-game-day.js':['static/js/piraiders-game-day.js','text/javascript']};
    if(assets[url.pathname]){const[file,type]=assets[url.pathname];res.writeHead(200,{'Content-Type':type});res.end(await fs.readFile(path.join(root,file)));return;}
    if(!url.pathname.startsWith('/game-day/api/')){res.writeHead(404,{'Content-Type':'text/plain'});res.end('Not found');return;}
    res.setHeader('Content-Type','application/json');res.setHeader('Cache-Control','no-store');
    let bytes='';for await(const part of req)bytes+=part;const body=bytes?JSON.parse(bytes):null;
    const route=url.pathname.replace('/game-day/api/','');model.requests.push({method:req.method,route,body,csrf:req.headers['x-piraiders-csrf']});
    const answer=(status,value)=>{res.statusCode=status;res.end(JSON.stringify(value));};
    if(route==='source/status'&&req.method==='GET'){const live=model.available&&!model.statusHidden;
      return answer(200,{ok:true,ready:false,status:{scope:'exchange-source-service',ready:false,catalog:{available:live,code:live?null:model.notReadCode}},catalog:{available:live,catalog:live?summary():null}});}
    if(route==='source/loading'&&req.method==='GET')return model.loadingOk?answer(200,{ok:true,ready:false,loading:model.loading}):answer(200,{ok:true,ready:false,loading:{games:'unreadable'}});
    if(route==='source/refresh'&&req.method==='POST'){
      if(model.supersede){model.supersede=false;model.available=false;return answer(409,{ok:false,ready:false,code:'CATALOG_REFRESH_SUPERSEDED'});}
      if(model.refreshCode){model.available=false;return answer(model.refreshCode==='BUSY'?409:503,{ok:false,ready:false,code:model.refreshCode});}
      model.available=true;return answer(200,{ok:true,ready:false,catalogSequence:model.sequence,catalog:summary()});}
    if(route==='source/events'&&req.method==='POST'){
      const hold=model.hold;if(hold&&body.offset===hold.offset){model.hold=null;model.held.push(hold);hold.entered.resolve();await hold.release.promise;}
      if(model.pageCode)return answer(409,{ok:false,ready:false,code:model.pageCode});
      if(!model.available)return answer(409,{ok:false,ready:false,code:'CATALOG_UNAVAILABLE'});
      if(body.revision!==model.revision)return answer(409,{ok:false,ready:false,code:'CATALOG_REVISION_STALE'});
      const rows=data.events;
      return answer(200,{ok:true,...summary(),offset:body.offset,limit:body.limit,total:rows.length,nextOffset:body.offset+body.limit<rows.length?body.offset+body.limit:null,events:rows.slice(body.offset,body.offset+body.limit)});}
    // The ordinary playback reads (item 4d): nothing accepted yet.
    if(route==='state'&&req.method==='GET')return answer(200,{ok:true,state:{expectedEventId:null,expectedSelection:0,active:null,candidate:null,operation:null,preparing:false,physicalBarrier:false,closed:false,lastError:null}});
    if(route==='events'&&req.method==='GET')return answer(200,{ok:true,events:model.media});
    answer(503,{ok:false,code:'SOURCE_PLAYBACK_NOT_READY'});
  }catch{res.statusCode=500;res.end(JSON.stringify({ok:false,code:'FIXTURE_FAILED'}));}});
  server.listen(0,'127.0.0.1');await once(server,'listening');const origin='http://127.0.0.1:'+server.address().port;
  const context=await browser.newContext({viewport:{width,height},timezoneId:'America/Chicago'}),page=await context.newPage();const pageErrors=[];page.on('pageerror',error=>pageErrors.push(error.message));
  // A held answer is released even when a test fails, so the server can close.
  t.after(async()=>{model.hold?.release.resolve();for(const hold of model.held)hold.release.resolve();await context.close();await new Promise(resolve=>server.close(resolve));assert.deepEqual(pageErrors,[]);});
  // Resource Timing keeps 250 entries by default; the status poll must not crowd out a late answer.
  await context.addInitScript(()=>performance.setResourceTimingBufferSize(10000));
  await page.goto(origin+'/game-day');
  return{page,model,data};
}
// Only the source reads, the pairing read (Q-056) and the two playback reads
// (state and the accepted list, item 4d): nothing prepares, activates or
// plays, and nothing reviews, approves or revokes (Q-118).
function onlySource(model){
  for(const r of model.requests)if(r.method==='GET'&&(r.route==='state'||r.route==='events'||r.route==='diagnostics'||r.route==='source/reports'||r.route==='source/loading'))continue;
  else assert.match(r.route,/^source\/(status|refresh|events)$/,r.method+' '+r.route);
  for(const r of model.requests.filter(r=>r.method==='POST'))assert.equal(r.csrf,'c'.repeat(64),'every POST carries the page token');
}
const summaryText=page=>page.locator('#source-summary').textContent();
const SUMMARY='School year 2026-2027 · 30 games · catalog 7';
const game=(page,key)=>page.locator('#source-events li[data-event-key="'+key+'"]');
const gameText=async(page,key)=>(await game(page,key).innerText()).replace(/\s+/g,' ').trim();
// His words (Q-085, Dec 3): "playback system", never "board"; "media", never
// "board button"; nothing on the page approves, checks or revokes.
async function hisWords(page){
  const text=await page.locator('body').innerText();
  // The page's own words; a key the Scheduler sends (BOARD-…, upper case) is its data, not a word.
  assert.doesNotMatch(text,/\b[Bb]oards?\b/,'no "board" on the page');
  assert.doesNotMatch(text,/\b[Bb]uttons?\b/,'no "button" on the page');
  assert.doesNotMatch(text,/exchange events|approved for this pc/i);
  assert.equal(await page.getByRole('button',{name:/approve|revoke|check this/i}).count(),0,'no Approve, Revoke or Check');
  assert.equal(await page.locator('#source-window, #source-review, #source-check, #source-approve, #source-revoke, #source-selections, input[type=datetime-local]').count(),0,'no approval form or button drill-in');
}

async function gamesList(t,{width,height}){
  const {page,model}=await scripted(t,{width,height});
  await page.getByText(SUMMARY,{exact:true}).waitFor();
  assert.equal(await page.locator('#page-lead').textContent(),'This PC loads the media the Scheduler assigns to it. Check here that it’s ready.');
  assert.equal(await page.locator('#source-heading').textContent(),'Games on this PC');
  assert.equal(await page.locator('#source-events > li').count(),25,'first page of games');
  await page.waitForFunction(()=>document.querySelector('#source-events li[data-event-key="EV-01"]')?.dataset.state==='READY');
  assert.equal(await gameText(page,'EV-01'),'Synthetic game 01 2026-10-01 · Synthetic · Synthetic field Ready All its media is loaded on this PC.');
  assert.equal(await gameText(page,'EV-02'),LONG+' 2026-10-02 · Synthetic · Synthetic field Loading This game is on now. A change to its media loads after it ends.');
  assert.equal(await gameText(page,'EV-03'),'Synthetic game 03 2026-10-03 · Synthetic · Synthetic field Waiting for the Scheduler The Scheduler has not finished this game’s media yet.');
  assert.equal(await gameText(page,'EV-04'),'Synthetic game 04 2026-10-04 · Synthetic · Synthetic field Could not load This PC could not load some of its media. It tries again by itself. SOURCE_ASSET_MISSING');
  assert.equal(await gameText(page,'EV-05'),'Synthetic game 05 2026-10-05 · Synthetic · Synthetic field No media assigned');
  assert.equal(await gameText(page,'EV-06'),'Synthetic game 06 2026-10-06 · Synthetic · Synthetic field Ready 1 of 2 media loaded on this PC. The rest waits for the Scheduler.');
  assert.equal(await gameText(page,'EV-07'),'Synthetic game 07 2026-10-07 · Synthetic · Synthetic field Finished');
  assert.equal(await gameText(page,'EV-08'),'Synthetic game 08 2026-10-08 · Synthetic · Synthetic field Waiting for the Scheduler The Scheduler has not set this game’s times yet.');
  assert.equal(await gameText(page,'EV-09'),'Synthetic game 09 2026-10-09 · Synthetic · Synthetic field Loading Loading its media onto this PC.');
  assert.equal(await page.locator('#source-events button').count(),0,'a game is a line to read, not a choice to make');
  assert.equal(await page.locator('#events-heading').textContent(),'Media on this PC');
  await page.getByText('No media is loaded on this PC yet. It loads by itself when the Scheduler assigns it.',{exact:true}).waitFor();
  assert.equal(await page.locator('#prepare').textContent(),'Prepare selected media');
  await page.getByRole('button',{name:'Show more games'}).click();
  await page.locator('#source-events > li').nth(29).waitFor();assert.equal(await page.locator('#source-events > li').count(),30);
  assert.equal(await page.locator('#source-more-events').isVisible(),false,'no more pages');
  assert.equal(await gameText(page,'EV-30'),'Synthetic game 30 2026-10-30 · Synthetic · Synthetic field Not checked yet This PC has not checked this game’s media yet.','a game the loading answer does not name');
  await hisWords(page);
  const w=await page.evaluate(()=>({scroll:document.documentElement.scrollWidth,client:document.documentElement.clientWidth,
    widest:Math.max(...[...document.querySelectorAll('#source-section *')].map(e=>e.getBoundingClientRect().right))}));
  assert.ok(w.scroll<=w.client,'no horizontal page scroll: '+JSON.stringify(w));
  assert.ok(w.widest<=w.client,'nothing in the games list is cut off: '+JSON.stringify(w));
  await game(page,'EV-02').scrollIntoViewIfNeeded();
  await evidenceShot(page,path.join(evidence,'game-day-source-games-'+width+'.png'));
  const pages=model.requests.filter(r=>r.route==='source/events');
  assert.ok(pages.every(r=>r.body.limit===25&&r.body.revision==='a'.repeat(64)));
  assert.deepEqual(pages.map(r=>r.body.offset),[0,25]);
  onlySource(model);
}
test('source machine: each game with its state, in his words, and nothing to approve (1440 px)',t=>gamesList(t,{width:1440,height:1000}));
test('source machine at 390 px: the games and their states fit without sideways scrolling',t=>gamesList(t,{width:390,height:844}));

test('source machine: a game’s state changes on screen by itself, and an unreadable answer shows not checked',async t=>{
  const {page,model}=await scripted(t);
  await page.getByText(SUMMARY,{exact:true}).waitFor();
  await page.waitForFunction(()=>document.querySelector('#source-events li[data-event-key="EV-09"]')?.dataset.state==='LOADING');
  model.loading={...model.loading,games:model.loading.games.map(g=>g.eventKey==='EV-09'?{eventKey:'EV-09',state:'READY',code:null,counts:counts({ready:1})}:g)};
  await page.waitForFunction(()=>document.querySelector('#source-events li[data-event-key="EV-09"]')?.dataset.state==='READY',null,{timeout:10000});
  assert.equal(await gameText(page,'EV-09'),'Synthetic game 09 2026-10-09 · Synthetic · Synthetic field Ready All its media is loaded on this PC.');
  model.loadingOk=false;
  await page.waitForFunction(()=>document.querySelector('#source-events li[data-event-key="EV-01"]')?.dataset.state==='UNKNOWN',null,{timeout:10000});
  assert.equal(await gameText(page,'EV-01'),'Synthetic game 01 2026-10-01 · Synthetic · Synthetic field Not checked yet This PC has not checked this game’s media yet.');
  onlySource(model);
});

// Review of Q-118: the media list follows the poll. When a game turns Ready
// its media is offered without "Refresh list" or a reload.
test('source machine: media a game loads shows in the media list by itself, and Prepare is offered',async t=>{
  const {page,model}=await scripted(t);
  await page.getByText(SUMMARY,{exact:true}).waitFor();
  await page.waitForFunction(()=>document.querySelector('#source-events li[data-event-key="EV-09"]')?.dataset.state==='LOADING');
  await page.locator('#event-select option',{hasText:'No media loaded yet'}).waitFor({state:'attached'});
  assert.equal(await page.locator('#prepare').isDisabled(),true,'nothing to prepare yet');
  const before=model.requests.filter(r=>r.route==='events').length;
  model.media=[{eventId:'synthetic-media-09',displayName:'Synthetic media 09',status:'available'}];
  model.loading={...model.loading,games:model.loading.games.map(g=>g.eventKey==='EV-09'?{eventKey:'EV-09',state:'READY',code:null,counts:counts({ready:1})}:g)};
  await page.waitForFunction(()=>document.querySelector('#source-events li[data-event-key="EV-09"]')?.dataset.state==='READY',null,{timeout:10000});
  await page.locator('#event-select option',{hasText:'Synthetic media 09'}).waitFor({state:'attached',timeout:10000});
  assert.equal(await page.locator('#event-select').inputValue(),'synthetic-media-09');
  await page.locator('#prepare:not([disabled])').waitFor({timeout:10000});
  assert.ok(model.requests.filter(r=>r.route==='events').length>before,'the media list was read again');
  // An unchanged poll does not read the media list again and again.
  const settled=model.requests.filter(r=>r.route==='events').length;
  const polls=model.requests.filter(r=>r.route==='source/loading').length;
  await new Promise(resolve=>setTimeout(resolve,7000));
  assert.ok(model.requests.filter(r=>r.route==='source/loading').length>polls,'the poll went on');
  assert.equal(model.requests.filter(r=>r.route==='events').length,settled,'no read while nothing changed');
  onlySource(model);
});

test('source machine: a changed catalog empties the list until the operator checks again',async t=>{
  const {page,model}=await scripted(t);
  await page.getByText(SUMMARY,{exact:true}).waitFor();
  // Read in another tab: the status poll sees a different revision.
  model.revision='e'.repeat(64);model.sequence=8;
  await page.getByText('The Scheduler’s catalog changed since this list was read. Check again to see the current games.',{exact:true}).waitFor({timeout:8000});
  assert.equal(await page.locator('#source-events-block').isVisible(),false);
  await page.locator('#source-problem-refresh').click();
  await page.getByText('School year 2026-2027 · 30 games · catalog 8',{exact:true}).waitFor();
  assert.equal(await page.locator('#source-problem').isVisible(),false);
  // A page that answers stale (status cannot see the change) does the same.
  model.statusHidden=true;model.revision='f'.repeat(64);
  await page.getByRole('button',{name:'Show more games'}).click();
  await page.getByText('The Scheduler’s catalog changed since this list was read. Check again to see the current games.',{exact:true}).waitFor();
  assert.equal(await page.locator('#source-events-block').isVisible(),false);
  // A busy source keeps the list.
  model.statusHidden=false;await page.locator('#source-problem-refresh').click();await page.getByText('School year 2026-2027 · 30 games · catalog 8',{exact:true}).waitFor();
  await page.locator('#source-events > li').nth(24).waitFor();
  model.pageCode='BUSY';await page.getByRole('button',{name:'Show more games'}).click();
  await page.getByText('The exchange folder is being read. Try again in a moment.',{exact:true}).waitFor();
  assert.equal(await page.locator('#source-events > li').count(),25,'the list stays while the source is busy');
  onlySource(model);
});

// Q-006: the page's own refresh is overtaken while a newer one (another tab,
// or the activation proof) is still reading. After an earlier good refresh the
// service's status then reads no catalog and no code, so the page shows the
// catalog unavailable. When the newer refresh succeeds, the status poll must
// show its catalog without the operator pressing anything.
test('source machine: an overtaken refresh shows the newer catalog once it is read',async t=>{
  const {page,model}=await scripted(t);
  await page.getByText(SUMMARY,{exact:true}).waitFor();
  model.supersede=true;model.notReadCode=null;
  await page.getByRole('button',{name:'Check for new media',exact:true}).click();
  await page.getByText('The Scheduler’s catalog is not available right now. Check again to read it.',{exact:true}).waitFor();
  assert.equal(await page.locator('#source-events-block').isVisible(),false,'no list from the overtaken refresh');
  // The newer refresh finishes with a new catalog.
  model.revision='e'.repeat(64);model.sequence=8;model.available=true;
  await page.getByText('School year 2026-2027 · 30 games · catalog 8',{exact:true}).waitFor({timeout:10000});
  await page.locator('#source-events > li').nth(24).waitFor();
  assert.equal(await page.locator('#source-problem').isVisible(),false);
  assert.equal(model.requests.filter(r=>r.route==='source/refresh').length,2,'the page sent no refresh of its own');
  assert.ok(model.requests.filter(r=>r.route==='source/events').at(-1).body.revision==='e'.repeat(64));
  onlySource(model);
});

test('source machine: an unreachable or wrong exchange folder shows no games and recovers when checked again',async t=>{
  const {page,model}=await scripted(t,{refreshCode:'SOURCE_UNAVAILABLE'});
  await page.getByText('The exchange folder could not be reached. Check that the synced folder is on this PC, then check again.',{exact:true}).waitFor();
  assert.equal(await summaryText(page),'No games are shown.');assert.equal(await page.locator('#source-events-block').isVisible(),false);
  model.refreshCode='SOURCE_ROOT_MISMATCH';await page.locator('#source-problem-refresh').click();
  await page.getByText('The exchange folder is not the one this PC was set up with. Nothing was read. Check this PC’s setup before checking again.',{exact:true}).waitFor();
  model.refreshCode=null;await page.locator('#source-problem-refresh').click();
  await page.getByText(SUMMARY,{exact:true}).waitFor();
  assert.equal(await page.locator('#source-problem').isVisible(),false);
  assert.equal(await page.getByText('Connected to application',{exact:true}).count(),1);
  onlySource(model);
});

test('source machine: a late page from an earlier catalog never lands in the newer list',async t=>{
  const {page,model}=await scripted(t);
  await page.getByText(SUMMARY,{exact:true}).waitFor();
  const hold={offset:25,entered:deferred(),release:deferred()};model.hold=hold;
  await page.getByRole('button',{name:'Show more games'}).click();await within(hold.entered.promise,15000,'HELD_PAGE_NOT_ASKED');
  // A newer catalog is read while that page is held.
  model.revision='e'.repeat(64);model.sequence=8;
  await page.getByRole('button',{name:'Check for new media',exact:true}).click();
  await page.getByText('School year 2026-2027 · 30 games · catalog 8',{exact:true}).waitFor();await page.locator('#source-events > li').nth(24).waitFor();
  const done=await finishedAnswers(page,'source/events');
  hold.release.resolve();await moreFinished(page,'source/events',done);
  await page.evaluate(()=>new Promise(resolve=>setTimeout(resolve,200)));
  assert.equal(await page.locator('#source-events > li').count(),25,'only the newer catalog’s first page');
  onlySource(model);
});

// The real adapter, guard, view and source service, driven by a real browser.
test('source machine end to end: the real web adapter and source service list a published synthetic game with its state',async t=>{
  const {fixture,source,copy}=require('../exchange-provider-fixtures.cjs');
  const {createGameDayWeb}=require('../../scripts/lib/game-day-web.cjs');
  const f=await fixture(t),m=source();await f.publish(m);
  await fs.mkdir(path.join(f.parent,'config'),{recursive:true});await fs.writeFile(path.join(f.parent,'config','spx.json'),'{}');
  const raw={schemaVersion:1,spxConfigFile:'config/spx.json',catalogDirectory:path.join(f.parent,'catalog'),mediaRoot:f.config.sourceRoot,cacheRoot:f.config.cacheDir,runtimeRoot:path.join(f.parent,'runtime'),
    caspar:{executable:path.join(f.parent,'components','casparcg.exe'),cwd:path.join(f.parent,'components')},output:{type:'none'},
    rossTalk:{host:'127.0.0.1',port:7788,allowedSenders:['127.0.0.1'],commandMap:{1:'launch',8:'stop'}},
    source:{providerId:'approved-feed',journalDirectory:f.config.journalDir,journalStoreId:f.config.storeId,approvalDirectory:path.join(f.parent,'private','approvals'),
      approvalStoreId:crypto.randomUUID(),expectedCanonicalRoot:f.config.sourceRoot,binding:copy(f.config.binding)}};
  const machineFile=path.join(f.parent,'machine-'+crypto.randomUUID()+'.json');await fs.writeFile(machineFile,JSON.stringify(raw));
  // Setup makes the approval list (a setup step), so the acceptance pass can run.
  const {createExchangeApprovalStore}=require('../../scripts/lib/exchange-approval-store.cjs');
  await fs.mkdir(path.dirname(raw.source.approvalDirectory),{recursive:true});
  assert.equal((await createExchangeApprovalStore().initialize(raw.source.approvalDirectory,raw.source.approvalStoreId)).ok,true);
  const prior=global.config;global.config={general:{username:'',password:''}};
  const app=express();app.engine('handlebars',exphbs.engine({extname:'.handlebars'}));app.set('view engine','handlebars');app.set('views',path.join(root,'views'));
  const server=http.createServer(app);await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));const port=server.address().port;
  const web=createGameDayWeb({port,appRoot:f.parent,machineFile,configFile:path.join(f.parent,'config','spx.json')});
  // As in server.js, the SPX static folder is served beside the Game Day router.
  app.use(express.static(path.join(root,'static')));
  app.use(web.guard);app.use(session({secret:'synthetic-source-browser',resave:false,saveUninitialized:false}));app.use(web.router);
  const context=await browser.newContext({viewport:{width:1280,height:900}}),page=await context.newPage();const pageErrors=[],answers=[];
  page.on('pageerror',error=>pageErrors.push(error.message));page.on('response',r=>{if(r.url().includes('/game-day/api/'))answers.push(r.text().catch(()=>''));});
  t.after(async()=>{await context.close();await web.close();await new Promise(resolve=>server.close(resolve));global.config=prior;});
  await page.goto('http://127.0.0.1:'+port+'/game-day');
  await page.getByText('School year '+m.schoolYear+' · 1 game · catalog '+m.generationSequence,{exact:true}).waitFor({timeout:20000});
  const item=page.locator('#source-events li[data-event-key="'+m.event.eventKey+'"]');
  await item.waitFor();
  assert.ok((await item.innerText()).startsWith(m.event.displayName),'the game is listed by its name');
  // The real service's answer: this fixture's game has no times from the Scheduler (Q-095, Q-096).
  await page.waitForFunction(key=>document.querySelector('#source-events li[data-event-key="'+key+'"]')?.dataset.state==='WAITING',m.event.eventKey,{timeout:20000});
  assert.ok((await item.innerText()).replace(/\s+/g,' ').endsWith('Waiting for the Scheduler The Scheduler has not set this game’s times yet.'));
  await hisWords(page);
  assert.equal(await page.getByText('Connected to application',{exact:true}).count(),1);
  for(const text of await Promise.all(answers))for(const p of [f.parent,f.config.sourceRoot,f.config.cacheDir,f.config.journalDir])assert.equal(text.includes(p)||text.includes(JSON.stringify(p).slice(1,-1)),false,'no private path reaches the page');
  assert.deepEqual(pageErrors,[]);
});

// Item 4d part 2: the whole source flow through the real adapter, the real
// source service and approval store, with a trusted synthetic runtime (no
// Caspar here): accepted, prepare, revoked while prepared (activation refused),
// accepted again, prepare, activate, play and stop. Desktop and 390 px.
// Q-118: the page has no Approve or Revoke. The acceptance pass (Q-095) does
// that on the service's own clock, which createGameDayWeb does not let a test
// set and which finds this fixture's game over; so the test makes the same
// accept and revoke through the routes, outside the page's own controls.
// Q-119 moves this walk onto the acceptance pass with an injected clock.
async function realSourcePlayback(t,{width,height}){
  const {fixture,source,copy}=require('../exchange-provider-fixtures.cjs');
  const {createGameDayWeb}=require('../../scripts/lib/game-day-web.cjs');
  const {createExchangeApprovalStore}=require('../../scripts/lib/exchange-approval-store.cjs');
  const f=await fixture(t),m=source();await f.publish(m);
  await fs.mkdir(path.join(f.parent,'config'),{recursive:true});await fs.writeFile(path.join(f.parent,'config','spx.json'),'{}');
  const raw={schemaVersion:1,spxConfigFile:'config/spx.json',catalogDirectory:path.join(f.parent,'catalog'),mediaRoot:f.config.sourceRoot,cacheRoot:f.config.cacheDir,runtimeRoot:path.join(f.parent,'runtime'),
    caspar:{executable:path.join(f.parent,'components','casparcg.exe'),cwd:path.join(f.parent,'components')},output:{type:'none'},
    rossTalk:{host:'127.0.0.1',port:7788,allowedSenders:['127.0.0.1'],commandMap:{1:'launch',8:'stop'}},
    source:{providerId:'approved-feed',journalDirectory:f.config.journalDir,journalStoreId:f.config.storeId,approvalDirectory:path.join(f.parent,'private','approvals'),
      approvalStoreId:crypto.randomUUID(),expectedCanonicalRoot:f.config.sourceRoot,binding:copy(f.config.binding)}};
  const machineFile=path.join(f.parent,'machine-'+crypto.randomUUID()+'.json');await fs.writeFile(machineFile,JSON.stringify(raw));
  // Setting up the approval list is a setup step, never a screen action.
  await fs.mkdir(path.dirname(raw.source.approvalDirectory),{recursive:true});
  assert.equal((await createExchangeApprovalStore().initialize(raw.source.approvalDirectory,raw.source.approvalStoreId)).ok,true);
  const seen={actions:[],closes:0,starts:0};
  const runtimeFactory=async(profile,options)=>{
    await options.preparedMedia.initial({privateRoots:options.privateRoots});
    let state='prepared',index=null;
    return{candidateAdmissionToken:()=>options.preparedMedia.admissionToken(),start:async()=>{seen.starts++;state='ready';},close:async()=>{seen.closes++;state='closed';options.preparedMedia.close();},
      snapshot:()=>({preparing:false,state,ready:state==='ready',windowAllowed:false,index,slideCount:1,mode:'manual',output:'none'}),
      dispatch:async action=>{seen.actions.push(action);if(action==='launch')index=0;return{ok:true};}};
  };
  const prior=global.config;global.config={general:{username:'',password:''}};
  const app=express();app.engine('handlebars',exphbs.engine({extname:'.handlebars'}));app.set('view engine','handlebars');app.set('views',path.join(root,'views'));
  const server=http.createServer(app);await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));const port=server.address().port;
  const web=createGameDayWeb({port,appRoot:f.parent,machineFile,configFile:path.join(f.parent,'config','spx.json'),runtimeFactory});
  app.use(express.static(path.join(root,'static')));
  app.use(web.guard);app.use(session({secret:'synthetic-source-playback',resave:false,saveUninitialized:false}));app.use(web.router);
  const context=await browser.newContext({viewport:{width,height},timezoneId:'America/Chicago'}),page=await context.newPage();const pageErrors=[],answers=[],posts=[];
  page.on('pageerror',error=>pageErrors.push(error.message));
  page.on('response',r=>{if(r.url().includes('/game-day/api/')){answers.push(r.text().catch(()=>''));if(r.request().method()==='POST')posts.push(r.url().replace(/^.*\/game-day\/api\//,''));}});
  t.after(async()=>{await context.close();await web.close();await new Promise(resolve=>server.close(resolve));global.config=prior;});
  const fits=async label=>{const w=await page.evaluate(()=>({scroll:document.documentElement.scrollWidth,client:document.documentElement.clientWidth,
    widest:Math.max(...[...document.querySelectorAll('main *')].filter(e=>e.getClientRects().length&&!e.closest('[hidden]')&&getComputedStyle(e).position!=='fixed').map(e=>e.getBoundingClientRect().right))}));
    assert.ok(w.scroll<=w.client&&w.widest<=w.client+0.5,label+': no sideways scrolling '+JSON.stringify(w));};
  await page.goto('http://127.0.0.1:'+port+'/game-day');
  await page.getByText('School year '+m.schoolYear+' · 1 game · catalog '+m.generationSequence,{exact:true}).waitFor({timeout:20000});
    assert.equal(await page.getByText('Connected to application',{exact:true}).count(),1);
  if(width>620){
    // Desktop: the games above the media list, playback beside both.
    const [catalogBox,approvedBox,playbackBox]=await Promise.all(['#source-section','#prepare-section','.playback-section'].map(s=>page.locator(s).boundingBox()));
    assert.ok(approvedBox.y>=catalogBox.y+catalogBox.height-1&&Math.abs(approvedBox.x-catalogBox.x)<1,'media list under the games');
    assert.ok(playbackBox.x>=catalogBox.x+catalogBox.width-1&&Math.abs(playbackBox.y-catalogBox.y)<1,'playback beside them');
  }
  // Stand-in for the acceptance pass: review then approve (or revoke) through the routes.
  let routeWrites=0;
  const byRoute=async kind=>{routeWrites+=kind==='approve'?2:1;
    const code=await page.evaluate(async([kind,identityTuple])=>{const csrf=document.querySelector('meta[name="piraiders-csrf"]').content;
      const post=(route,body)=>fetch('/game-day/api/'+route,{method:'POST',credentials:'same-origin',headers:{'Content-Type':'application/json','X-PiRaiders-CSRF':csrf},body:JSON.stringify(body)}).then(r=>r.json());
      if(kind==='revoke'){const r=await post('source/revoke',{identityTuple});return r.ok?'ok':r.code;}
      const review=await post('source/review',{identityTuple});if(!review.ok)return review.code;
      const r=await post('source/approve',{identityTuple,inspectionRevision:review.inspection.revision,productionWindow:{start:'2026-10-23T23:00:00.000Z',end:'2026-10-24T04:45:00.000Z',prewarmMinutes:15}});return r.ok?'ok':r.code;},[kind,m.identityTuple]);
    assert.equal(code,'ok',kind+' through the route');
    await page.getByRole('button',{name:'Refresh list'}).click();
  };
  const approve=async()=>{await byRoute('approve');await page.getByText('Preparing reads this PC’s copy of the media; it does not change active output.',{exact:true}).waitFor();};
  await page.getByText('No media is loaded on this PC yet. It loads by itself when the Scheduler assigns it.',{exact:true}).waitFor();
  await hisWords(page);
  await approve();
  const option=await page.locator('#event-select option:checked').textContent();
  assert.ok(option.startsWith(m.button.displayLabel+' · '),'the accepted media is listed by its label: '+option);
  await page.getByRole('button',{name:'Prepare selected media'}).click();
  await page.getByText('Media prepared. Review it, then activate it.',{exact:true}).waitFor({timeout:20000});
  await page.waitForFunction(()=>document.activeElement?.id==='candidate-heading');
  assert.equal(await page.locator('#candidate-status').textContent(),'Media prepared on this PC. Not activated.');
  assert.equal(await page.locator('#activate').isDisabled(),false);
  await fits('prepared');
  await evidenceShot(page,path.join(evidence,'game-day-source-prepared-'+width+'.png'));
  // Revoked while prepared: the list empties and activation is refused; nothing starts.
  await byRoute('revoke');
  await page.locator('#event-select option',{hasText:'No media loaded yet'}).waitFor({state:'attached'});
  assert.equal(await page.locator('#prepare').isDisabled(),true);
  await page.getByRole('button',{name:'Activate event'}).click();
  await page.locator('#notice[data-tone=error]').waitFor();
  const refusal=await page.locator('#notice').textContent();
  assert.equal(refusal,'This PC no longer accepts that media: the Scheduler removed or changed it. Nothing new was started. Its current media loads by itself; prepare it again when its game shows Ready.','activation refused in plain words');
  assert.equal(seen.starts,0,'nothing started after the revocation');
  assert.equal(await page.locator('#launch').isDisabled(),true);
  await fits('refused');
  await evidenceShot(page,path.join(evidence,'game-day-source-revoked-'+width+'.png'));
  // Approve again, discard the old preparation, prepare again, activate, play and stop.
  await approve();
  if(await page.locator('#candidate').isVisible()){await page.getByRole('button',{name:'Discard'}).click();await page.getByText('Prepared event discarded.',{exact:true}).waitFor();}
  await page.getByRole('button',{name:'Prepare selected media'}).click();
  await page.getByText('Media prepared. Review it, then activate it.',{exact:true}).waitFor({timeout:20000});
  await page.getByRole('button',{name:'Activate event'}).click();
  await page.getByText('Event activated. Launch starts at slide 1.',{exact:true}).waitFor({timeout:20000});
  await page.locator('#launch:not([disabled])').waitFor();
  await page.locator('#launch').click();await page.getByText('Launch acknowledged.',{exact:true}).waitFor();
  await page.locator('#stop').click();await page.getByText('Black output acknowledged. The sender remains governed by its production window.',{exact:true}).waitFor();
  assert.deepEqual(seen.actions,['launch','stop']);assert.equal(seen.starts,1);
  assert.ok(posts.every(route=>/^(source\/(refresh|events|review|approve|revoke)|prepare|activate|discard|command)$/.test(route)),'only the ordinary and source routes: '+posts.join(','));
  assert.equal(posts.filter(route=>/^source\/(review|approve|revoke)$/.test(route)).length,routeWrites,'the page itself reviewed, approved and revoked nothing');
  await hisWords(page);
  await fits('playing');
  await evidenceShot(page,path.join(evidence,'game-day-source-playing-'+width+'.png'));
  for(const text of await Promise.all(answers))for(const p of [f.parent,f.config.sourceRoot,f.config.cacheDir,f.config.journalDir])assert.equal(text.includes(p)||text.includes(JSON.stringify(p).slice(1,-1)),false,'no private path reaches the page');
  assert.deepEqual(pageErrors,[]);
}
test('source machine end to end: accepted, prepared, revoked while prepared, then accepted again and played (desktop)',t=>realSourcePlayback(t,{width:1280,height:900}));
test('source machine end to end at 390 px: the same flow fits without sideways scrolling',t=>realSourcePlayback(t,{width:390,height:844}));
test('a held answer the page never asks for fails by name instead of hanging the suite',async()=>{
  const started=Date.now();await assert.rejects(within(new Promise(()=>{}),50,'HELD_REVIEW_NOT_ASKED'),/^Error: HELD_REVIEW_NOT_ASKED$/);
  assert.ok(Date.now()-started<5000);assert.equal(await within(Promise.resolve('asked'),50,'UNUSED'),'asked');
});
test('a held answer that never finishes fails by name, and a finished one is counted by the browser',async t=>{
  const {page,model}=await scripted(t);
  await page.getByText(SUMMARY,{exact:true}).waitFor();
  const hold={offset:25,entered:deferred(),release:deferred()};model.hold=hold;
  const done=await finishedAnswers(page,'source/events');
  await page.getByRole('button',{name:'Show more games'}).click();await within(hold.entered.promise,15000,'HELD_PAGE_NOT_ASKED');
  const started=Date.now();await assert.rejects(moreFinished(page,'source/events',done,300),/^Error: HELD_ANSWER_NOT_FINISHED$/);
  assert.ok(Date.now()-started<5000,'the wait is bounded');
  hold.release.resolve();await moreFinished(page,'source/events',done);
  assert.equal(await finishedAnswers(page,'source/events'),done+1,'the released answer is counted once');
  await page.locator('#source-events > li').nth(29).waitFor();
});
