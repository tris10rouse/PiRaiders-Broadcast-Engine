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
const {servePage}=require('../fixtures/game-day-page.cjs');
const crypto=require('node:crypto');
const {once}=require('node:events');
const {chromium}=require('playwright');
const express=require('express'),session=require('express-session'),exphbs=require('express-handlebars');
const {updateView}=require('../../scripts/lib/engine-update-words.cjs');
const root=path.resolve(__dirname,'../..');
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
    {eventKey:'EV-04',state:'COULD_NOT_LOAD',code:'MEDIA_FILE_MISSING',reason:'file-missing',counts:counts({failed:1,ready:1})},
    {eventKey:'EV-05',state:'NO_MEDIA',code:null,counts:counts()},
    {eventKey:'EV-06',state:'READY',code:null,counts:counts({ready:1,waiting:1})},
    {eventKey:'EV-07',state:'FINISHED',code:'EVENT_FINISHED',counts:counts({finished:1})},
    {eventKey:'EV-08',state:'WAITING',code:'WINDOW_NOT_DEFINED',counts:counts({waiting:1})}];
  // Q-098: each reason a load can fail with, a reason this page does not know, and none.
  const failed=[['STORAGE_FULL','storage-full'],['HASH_MISMATCH','file-changed'],['IMAGE_DECODE_FAILED','picture-unreadable'],['TOTAL_LIMIT','too-large'],
    ['COORDINATOR_TIMEOUT','too-slow'],['METADATA_SCHEMA_INVALID','checks-failed'],['APPROVAL_WRITE_FAILED','other'],['NEWER_CODE','a-newer-reason'],['OLDER_CODE',undefined]];
  failed.forEach(([code,reason],i)=>games.push({eventKey:'EV-'+pad(10+i),state:'COULD_NOT_LOAD',code,...(reason===undefined?{}:{reason}),counts:counts({failed:1})}));
  games.push({eventKey:'EV-09',state:'LOADING',code:null,counts:counts({loading:1})});
  for(let i=10+failed.length;i<=29;i++)games.push({eventKey:'EV-'+pad(i),state:'LOADING',code:null,counts:counts({loading:1})});
  // Q-126: EV-01's two loaded media and EV-06's one, each with its game's playback id (Q-171).
  const selections=[
    {selectionId:'sel_01a',eventKey:'EV-01',mediaId:'sel-01a',gameId:'game-01',state:'READY',code:null,loadingNow:false},
    {selectionId:'sel_01b',eventKey:'EV-01',mediaId:'sel-01b',gameId:'game-01',state:'READY',code:null,loadingNow:false},
    {selectionId:'sel_06a',eventKey:'EV-06',mediaId:'sel-06a',gameId:'game-06',state:'READY',code:null,loadingNow:false},
    {selectionId:'sel_06b',eventKey:'EV-06',mediaId:'sel-06b',gameId:'game-06',state:'WAITING',code:'MEDIA_INCOMPLETE',loadingNow:false},
    {selectionId:'sel_09a',eventKey:'EV-09',mediaId:'sel-09a',gameId:'game-09',state:'LOADING',code:null,loadingNow:true}];
  return{code:null,at:null,loading:true,games,selections};
}
async function scripted(t,{width=1440,height=1000,refreshCode=null,updateHere=false,address='/game-day'}={}){
  const data=catalog();
  const model={revision:'a'.repeat(64),sequence:7,available:false,statusHidden:false,refreshCode,pageCode:null,hold:null,requests:[],
    // Q-006: the next refresh is overtaken by a newer one (another tab); status then reads no catalog with notReadCode.
    supersede:false,notReadCode:'CATALOG_NOT_READ',held:[],loading:loadingAnswer(),loadingOk:true,
    media:[{eventId:'game-01',displayName:'Synthetic game 01',status:'available'},
      {eventId:'game-06',displayName:'Synthetic game 06',status:'available'}],
    active:null,selection:0,updateAnswers:[],updateView:undefined,setAsideEvents:[]};
  const summary=()=>({scope:'source-catalog-metadata',ready:false,revision:model.revision,feedId:'synthetic-feed',epoch:1,schoolYear:'2026-2027',catalogSequence:model.sequence,eventCount:data.events.length,setAsideEvents:model.setAsideEvents});
  const server=http.createServer(async(req,res)=>{try{
    const url=new URL(req.url,'http://fixture');
    if(await servePage(req,res,{sourceMode:true,updateHere}))return;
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
      const end=body.offset+Math.min(body.limit,25);
      return answer(200,{ok:true,...summary(),offset:body.offset,limit:body.limit,total:rows.length,nextOffset:end<rows.length?end:null,events:rows.slice(body.offset,end)});}
    if(route.startsWith('lineup/')&&req.method==='GET'){const known=model.loading.selections?.filter(row=>row.gameId===route.slice(7))||[];
      return known.length?answer(200,{ok:true,lineup:{name:'Synthetic',date:null,items:known.map((row,i)=>({id:row.mediaId,name:'Synthetic media '+(i+1),output:1,media:null,pictures:row.state==='READY'?3:null,state:row.state,code:row.code,moved:false}))}}):answer(404,{ok:false,code:'NOT_FOUND'});}
    // The ordinary playback reads (item 4d): nothing accepted yet.
    if(route==='state'&&req.method==='GET')return answer(200,{ok:true,state:{expectedEventId:model.active?model.active.eventId:null,expectedSelection:model.selection,active:model.active,candidate:null,operation:null,preparing:false,physicalBarrier:false,closed:false,lastError:null}});
    if(route==='events'&&req.method==='GET')return answer(200,{ok:true,events:model.media});
    if(route==='diagnostics'&&req.method==='GET'&&model.updateView!==undefined)return answer(200,{ok:true,diagnostics:{states:{},update:model.updateView}});
    if(route==='update-now'&&req.method==='POST'){const[status,value]=model.updateAnswers.shift()||[200,{ok:true,update:{code:'UPDATE_NONE',offered:null}}];if(value===null){res.statusCode=status;res.setHeader('Content-Type','text/plain');return res.end('not json');}return answer(status,value);}
    answer(503,{ok:false,code:'SOURCE_PLAYBACK_NOT_READY'});
  }catch{res.statusCode=500;res.end(JSON.stringify({ok:false,code:'FIXTURE_FAILED'}));}});
  server.listen(0,'127.0.0.1');await once(server,'listening');const origin='http://127.0.0.1:'+server.address().port;
  const context=await browser.newContext({viewport:{width,height},timezoneId:'America/Chicago'}),page=await context.newPage();const pageErrors=[];page.on('pageerror',error=>pageErrors.push(error.message));
  // A held answer is released even when a test fails, so the server can close.
  t.after(async()=>{model.hold?.release.resolve();for(const hold of model.held)hold.release.resolve();await context.close();await new Promise(resolve=>server.close(resolve));assert.deepEqual(pageErrors,[]);});
  // Resource Timing keeps 250 entries by default; the status poll must not crowd out a late answer.
  await context.addInitScript(()=>performance.setResourceTimingBufferSize(10000));
  await page.goto(origin+address);
  return{page,model,data};
}
// Only reads, and the one refresh: nothing prepares, starts or plays, and nothing reviews, approves or revokes (Q-118).
function onlySource(model){
  for(const r of model.requests)assert.match(r.route,r.method==='GET'?/^(state|events|outputs|this-pc|diagnostics|clear-out|lineup\/[a-z0-9-]+|source\/(status|reports|loading))$/:/^source\/(refresh|events)$/,r.method+' '+r.route);
  for(const r of model.requests.filter(r=>r.method==='POST'))assert.equal(r.csrf,'c'.repeat(64),'every POST carries the page token');
}
const labels=page=>page.locator('#game-select option').allTextContents();
const listed=(page,count)=>page.waitForFunction(n=>document.querySelectorAll('#game-select option').length===n,count,{timeout:15000});
const saysGame=(page,text)=>page.waitForFunction(value=>document.getElementById('game-state').textContent.replace(/\s+/g,' ').trim()===value,text,{timeout:15000}).catch(async()=>assert.equal((await page.locator('#game-state').textContent()).replace(/\s+/g,' ').trim(),text));
const choose=async(page,name)=>{const all=await labels(page),index=all.findIndex(label=>label.startsWith(name));assert.ok(index>=0,name);const list=page.locator('#game-select');if(await list.isVisible())await list.selectOption({index});else await page.locator('[data-game]').nth(index).click();};
// Nothing on the page approves, checks, revokes, prepares or starts, and no key, code or path is on it.
async function hisWords(page){
  const text=await page.locator('body').innerText()+(await labels(page)).join('\n');
  assert.doesNotMatch(text,/exchange events|\b(approved?|prepared?|preparing|activated?)\b/i);
  assert.doesNotMatch(text,/\bEV-|BOARD-|\b[A-Z0-9]+_[A-Z0-9_]+\b|[A-Za-z]:\\|\b[a-f0-9]{12,}\b|undefined|\bnull\b/);
  assert.equal(await page.getByRole('button',{name:/^(approve|revoke|check this|prepare|activate|discard|start)/i}).count(),0);
}
const fits=async(page,label)=>{const w=await page.evaluate(()=>({scroll:document.documentElement.scrollWidth,client:document.documentElement.clientWidth,
  widest:Math.max(...[...document.querySelectorAll('main *')].filter(e=>e.getClientRects().length&&!e.closest('select')).map(e=>e.getBoundingClientRect().right))}));
  assert.ok(w.scroll<=w.client&&w.widest<=w.client+0.5,label+': nothing cut off '+JSON.stringify(w));};
const WINDOW=' Its outputs turn on by themselves in its window.';

test('source machine: every game to choose, each with its state in his words, and nothing to approve or start',async t=>{
  const {page,model}=await scripted(t);await listed(page,29);
  const all=await labels(page);assert.ok(all[1].startsWith(LONG+' · '));assert.ok(!all.some(label=>label.startsWith('Synthetic game 07')),'a finished game is not offered');
  const DRIVE_COPYING='Google Drive may still be copying it; this PC tries again by itself.';
  const said={'01':'Ready. All its media is loaded on this PC.'+WINDOW,'03':'Waiting for the Scheduler. The Scheduler has not finished this game’s media yet.','04':'Could not load. A picture or video for this game is not in the Scheduler’s folder on this PC yet. '+DRIVE_COPYING,
    '05':'No media assigned.','06':'Ready. 1 of 2 media loaded on this PC. The rest waits for the Scheduler.'+WINDOW,'08':'Waiting for the Scheduler. The Scheduler has not set this game’s times yet.','09':'Loading. Loading its media onto this PC.'+WINDOW,
    // Q-098: each reason a load can fail with, in plain words, without its code.
    10:'Could not load. This PC’s disk is full, so this game’s media could not be saved. Free some space; this PC tries again by itself.',11:'Could not load. A picture changed while this PC copied it, or does not match what the Scheduler sent. '+DRIVE_COPYING,
    12:'Could not load. A picture for this game could not be opened: the file is damaged or is not a PNG or JPEG. Replace it in the Scheduler.',13:'Could not load. This game’s media is more than this PC loads: too many pictures, or pictures too big. Make it smaller in the Scheduler.',
    14:'Could not load. Loading this game’s media took too long. This PC tries again by itself.',15:'Could not load. The Scheduler’s files for this game did not pass this PC’s checks. Publish it again from the Scheduler.',
    16:'Could not load. This PC could not load some of its media. It tries again by itself.',17:'Could not load. This PC could not load some of its media. It tries again by itself.',18:'Could not load. This PC could not load some of its media. It tries again by itself.',
    30:'Not checked yet. This PC has not checked this game’s media yet.'};
  for(const [n,text] of Object.entries(said)){await choose(page,'Synthetic game '+n);await saysGame(page,text);}
  await choose(page,LONG);await saysGame(page,'Loading. This game is on now. A change to its media loads after it ends, or now if Send now is pressed in the Scheduler.');
  await choose(page,'Synthetic game 05');assert.equal(await page.locator('#tray-items').textContent(),'No media is assigned to this game.');
  await choose(page,'Synthetic game 06');await page.locator('.item').nth(1).waitFor();assert.deepEqual(await page.locator('.output[data-output="1"] .item-note').allTextContents(),['3 pictures','Waiting for the Scheduler']);
  assert.equal(await page.locator('[data-play]:enabled').count(),0,'nothing plays before a game is on');
  for(const width of [1440,390]){await page.setViewportSize({width,height:900});await fits(page,width);await hisWords(page);await evidenceShot(page,path.join(evidence,'game-day-source-games-'+width+'.png'));}
  const pages=model.requests.filter(r=>r.route==='source/events');assert.deepEqual(pages.map(r=>r.body.offset),[0,25],'every page once, then only when the list changes');onlySource(model);
});

test('Q-083: each set-aside game is named in one plain line and the rest stay usable',async t=>{
  const {page,model}=await scripted(t);await listed(page,29);assert.equal(await page.locator('#source-set-aside').isVisible(),false,'nothing set aside, nothing shown');
  model.setAsideEvents=[{eventKey:'EV-AS1',displayName:LONG+' set aside'},{eventKey:'EV-AS2',displayName:null}];
  await page.getByRole('button',{name:'Check for new media'}).click();await page.locator('#source-set-aside').waitFor();
  assert.deepEqual(await page.locator('#source-set-aside li').allTextContents(),[LONG+' set aside can’t be shown: the Scheduler sent it in a form this PC can’t read. The rest is fine.','One game can’t be shown: the Scheduler sent it in a form this PC can’t read. The rest is fine.']);
  assert.equal((await labels(page)).length,29);for(const width of [1440,390]){await page.setViewportSize({width,height:900});await fits(page,width);await hisWords(page);await evidenceShot(page,path.join(evidence,'game-day-source-set-aside-'+width+'.png'));}
  model.setAsideEvents=[];await page.locator('#source-set-aside').waitFor({state:'hidden',timeout:10000});onlySource(model);
});

test('source machine: a game’s state changes on screen by itself, and an unreadable answer shows not checked',async t=>{
  const {page,model}=await scripted(t);await listed(page,29);await choose(page,'Synthetic game 09');await saysGame(page,'Loading. Loading its media onto this PC.'+WINDOW);
  model.loading={...model.loading,games:model.loading.games.map(g=>g.eventKey==='EV-09'?{eventKey:'EV-09',state:'READY',code:null,counts:counts({ready:1})}:g)};await saysGame(page,'Ready. All its media is loaded on this PC.'+WINDOW);
  model.loadingOk=false;await choose(page,'Synthetic game 03');await saysGame(page,'Not checked yet. This PC has not checked this game’s media yet.');onlySource(model);
});

test('source machine: a changed list is shown by itself, a page that fails says why and the list stays, and his choice stays',async t=>{
  const {page,model,data}=await scripted(t);await listed(page,29);await choose(page,'Synthetic game 03');
  data.events[2].displayName='Synthetic renamed game';model.revision='e'.repeat(64);model.sequence=8;
  await page.waitForFunction(()=>document.querySelector('#game-select').selectedOptions[0].textContent.startsWith('Synthetic renamed game'),null,{timeout:10000});
  model.pageCode='BUSY';model.revision='f'.repeat(64);await page.getByText('The Scheduler’s folder is being read. Try again in a moment.',{exact:true}).waitFor({timeout:10000});assert.equal((await labels(page)).length,29,'the list stays');
  model.pageCode=null;await page.locator('#source-problem').waitFor({state:'hidden',timeout:10000});
  // A page asked for under an older list never lands in the newer one.
  const hold={offset:25,entered:deferred(),release:deferred()};model.hold=hold;model.revision='1'.repeat(64);await within(hold.entered.promise,15000,'HELD_PAGE_NOT_ASKED');
  data.events[2].displayName='Synthetic newest game';model.revision='2'.repeat(64);const done=await finishedAnswers(page,'source/events');hold.release.resolve();await moreFinished(page,'source/events',done);
  await page.waitForFunction(()=>document.querySelector('#game-select').selectedOptions[0].textContent.startsWith('Synthetic newest game')&&document.getElementById('source-problem').hidden,null,{timeout:10000});assert.equal((await labels(page)).length,29);onlySource(model);
});

test('source machine: a refresh overtaken by a newer one shows the newer list once it is read',async t=>{
  const {page,model}=await scripted(t);await listed(page,29);const refreshes=()=>model.requests.filter(r=>r.route==='source/refresh').length;assert.equal(refreshes(),1,'the page asks once by itself');
  model.supersede=true;model.notReadCode='CATALOG_UNAVAILABLE';await page.getByRole('button',{name:'Check for new media'}).click();await page.getByText('The Scheduler’s list of games is not available right now. Check again to read it.',{exact:true}).waitFor();
  model.revision='e'.repeat(64);model.available=true;await page.locator('#source-problem').waitFor({state:'hidden',timeout:10000});await listed(page,29);assert.equal(refreshes(),2,'no refresh of its own');onlySource(model);
});

test('source machine: with the folder gone, the games this PC has are still offered, and it recovers when checked again',async t=>{
  const {page,model}=await scripted(t,{refreshCode:'SOURCE_UNAVAILABLE'});model.notReadCode='SOURCE_UNAVAILABLE';
  await page.getByText('The Scheduler’s folder could not be reached. Check that Google Drive for desktop is running and signed in.',{exact:true}).waitFor();await listed(page,2);
  assert.deepEqual(await labels(page),['Synthetic game 01','Synthetic game 06']);await page.locator('.item').first().waitFor();await hisWords(page);
  model.refreshCode='SOURCE_ROOT_MISMATCH';model.notReadCode='SOURCE_ROOT_MISMATCH';await page.getByRole('button',{name:'Check for new media'}).click();await page.getByText('The Scheduler’s folder is not the one this PC was set up with. Nothing was read. Check this PC’s setup.',{exact:true}).waitFor();
  model.refreshCode=null;await page.getByRole('button',{name:'Check for new media'}).click();await listed(page,29);await page.locator('#source-problem').waitFor({state:'hidden'});onlySource(model);
});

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
  await page.waitForFunction(name=>document.querySelector('#game-select').textContent.startsWith(name),m.event.displayName,{timeout:20000});
  // The real service's answer: this fixture's game has no times from the Scheduler (Q-095, Q-096).
  await saysGame(page,'Waiting for the Scheduler. The Scheduler has not set this game’s times yet.');
  await hisWords(page);
  assert.equal(await page.getByText('Connected to application',{exact:true}).count(),1);
  for(const text of await Promise.all(answers))for(const p of [f.parent,f.config.sourceRoot,f.config.cacheDir,f.config.journalDir])assert.equal(text.includes(p)||text.includes(JSON.stringify(p).slice(1,-1)),false,'no private path reaches the page');
  assert.deepEqual(pageErrors,[]);
});

// Item 4d part 2: the whole source flow through the real adapter, the real
// source service and approval store, with a trusted synthetic runtime (no
// Caspar here). Q-126: nothing is approved or prepared on the page or by the
// test. The acceptance pass (Q-095) accepts the game on an injected clock
// (a trusted web-adapter seam, never HTTP) before its warm-up, the media
// loads by itself (Q-096) and the game shows Ready with Start. A press after
// the media was revoked behind the page is refused in plain words and starts
// nothing; once the pass accepts it again, one press starts it; Launch and
// Stop. Desktop and 390 px.
const {timedSource,beforeGame,stillOutputs}=require('./source-acceptance.cjs');
async function realSourcePlayback(t,{width,height}){
  const {fixture,copy}=require('../exchange-provider-fixtures.cjs');
  const {createGameDayWeb}=require('../../scripts/lib/game-day-web.cjs');
  const {createExchangeApprovalStore}=require('../../scripts/lib/exchange-approval-store.cjs');
  const f=await fixture(t),m=timedSource();await f.publish(m);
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
      snapshot:()=>({preparing:false,state,ready:state==='ready',windowAllowed:true,index,slideCount:1,mode:'manual',output:'none'}),
      dispatch:async action=>{seen.actions.push(action);if(action==='launch')index=0;if(action==='stop')index=null;return{ok:true};}};
  };
  const prior=global.config;global.config={general:{username:'',password:''}};
  const app=express();app.engine('handlebars',exphbs.engine({extname:'.handlebars'}));app.set('view engine','handlebars');app.set('views',path.join(root,'views'));
  const server=http.createServer(app);await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));const port=server.address().port;
  const web=createGameDayWeb({port,appRoot:f.parent,machineFile,configFile:path.join(f.parent,'config','spx.json'),runtimeFactory,startOpener:stillOutputs,sourceAcceptance:beforeGame()});
  app.use(express.static(path.join(root,'static')));
  app.use(web.guard);app.use(session({secret:'synthetic-source-playback',resave:false,saveUninitialized:false}));app.use(web.router);
  const context=await browser.newContext({viewport:{width,height},timezoneId:'America/Chicago'}),page=await context.newPage();const pageErrors=[],answers=[],posts=[];
  page.on('pageerror',error=>pageErrors.push(error.message));
  page.on('response',r=>{if(r.url().includes('/game-day/api/')){answers.push(r.text().catch(()=>''));if(r.request().method()==='POST')posts.push(r.url().replace(/^.*\/game-day\/api\//,''));}});
  t.after(async()=>{await context.close();await web.close();await new Promise(resolve=>server.close(resolve));global.config=prior;});
  const origin='http://127.0.0.1:'+port;
  // The page's own day is the game's, so Settings offers it as today's.
  await page.clock.setFixedTime('2026-10-01T18:00:00Z');await page.goto(origin+'/game-day');
  // The page's own refresh ran the acceptance pass; the media loaded by itself.
  await saysGame(page,'Ready. All its media is loaded on this PC.'+WINDOW);assert.ok((await labels(page))[0].startsWith(m.event.displayName+' · '));
  await page.locator('.item').waitFor();assert.deepEqual(await page.locator('.output[data-output="1"] .item-name').allTextContents(),[m.button.displayLabel],'the media is named by its label');
  await hisWords(page);await fits(page,'ready');await evidenceShot(page,path.join(evidence,'game-day-source-ready-'+width+'.png'));
  // Moved off and back, saved by the real routes, before the game starts.
  await page.locator('.item').click();await page.locator('[data-move=none]').click();await page.locator('.chip').waitFor();await page.locator('[data-move="1"]:enabled').click();await page.locator('.output[data-output="1"] .item').waitFor();
  // The Scheduler's media revoked outside the page: a start is refused and nothing starts or stays prepared.
  const csrf=await page.locator('meta[name="piraiders-csrf"]').getAttribute('content'),post=async(route,data)=>(await context.request.post(origin+'/game-day/api/'+route,{headers:{Origin:origin,'X-PiRaiders-CSRF':csrf,'Content-Type':'application/json'},data:JSON.stringify(data)})).json();
  const game=(await (await context.request.get(origin+'/game-day/api/events')).json()).events[0];assert.equal(game.displayName,m.event.displayName,'a game goes by its name');
  assert.equal((await post('source/revoke',{identityTuple:m.identityTuple})).ok,true,'revoked outside the page');
  assert.equal((await post('start',{eventId:game.eventId,expectedEventId:null,expectedSelection:0})).code,'CATALOG_INVALID');assert.equal(seen.starts,0,'nothing started after the revocation');
  // Checking again runs the pass, which accepts it again; one press in Settings starts it.
  await page.getByRole('button',{name:'Check for new media',exact:true}).click();await saysGame(page,'Ready. All its media is loaded on this PC.'+WINDOW);
  await page.goto(origin+'/game-day/settings#ndi-outputs');await page.getByRole('button',{name:'Start NDI output now for '+m.event.displayName,exact:true}).click();
  await page.getByText('Started. Play its media on Game Day.',{exact:true}).waitFor({timeout:20000});
  await page.locator('header.pr-tabs').getByRole('link',{name:'Game Day',exact:true}).click();await page.locator('[data-play]:enabled').click();await page.locator('#notice').getByText(m.button.displayLabel+' is on Output 1.',{exact:true}).waitFor();
  await page.locator('.output[data-output="1"]').getByText('Plays on this page',{exact:true}).waitFor();await page.locator('#stop').click();await page.locator('.pr-said').getByText('Every output is black.',{exact:true}).waitFor();
  assert.deepEqual(seen.actions,['launch','stop']);assert.equal(seen.starts,1);
  assert.ok(posts.every(route=>/^(source\/(refresh|events)|start|move|command)$/.test(route)),posts.join(','));assert.equal(posts.filter(route=>route==='start').length,1,'one press');
  await hisWords(page);await fits(page,'playing');await evidenceShot(page,path.join(evidence,'game-day-source-playing-'+width+'.png'));
  for(const text of await Promise.all(answers))for(const p of [f.parent,f.config.sourceRoot,f.config.cacheDir,f.config.journalDir])assert.equal(text.includes(p)||text.includes(JSON.stringify(p).slice(1,-1)),false,'no private path reaches the page');
  assert.deepEqual(pageErrors,[]);
}
test('source machine end to end: accepted by itself, loaded, moved, refused once revoked, then started with one press in Settings and played (desktop)',t=>realSourcePlayback(t,{width:1280,height:900}));
test('source machine end to end at 390 px: the same flow fits without sideways scrolling',t=>realSourcePlayback(t,{width:390,height:844}));
// Q-133 (Q-111 part 3): during its game, media held in it shows Loading; once
// the Scheduler's Send now mark for it is in the exchange folder, checking
// again accepts and loads it and the game shows Ready. The real adapter,
// service and cache; the pass's clock is inside the game (a trusted seam).
test('source machine end to end: during the game, media sent now goes from Loading to Ready',async t=>{
  const {fixture,copy,image,seal,source}=require('../exchange-provider-fixtures.cjs');
  const {createGameDayWeb}=require('../../scripts/lib/game-day-web.cjs');
  const {createExchangeApprovalStore}=require('../../scripts/lib/exchange-approval-store.cjs');
  const f=await fixture(t),first=timedSource();await f.publish(first);
  await fs.mkdir(path.join(f.parent,'config'),{recursive:true});await fs.writeFile(path.join(f.parent,'config','spx.json'),'{}');
  const raw={schemaVersion:1,spxConfigFile:'config/spx.json',catalogDirectory:path.join(f.parent,'catalog'),mediaRoot:f.config.sourceRoot,cacheRoot:f.config.cacheDir,runtimeRoot:path.join(f.parent,'runtime'),
    caspar:{executable:path.join(f.parent,'components','casparcg.exe'),cwd:path.join(f.parent,'components')},output:{type:'none'},
    rossTalk:{host:'127.0.0.1',port:7788,allowedSenders:['127.0.0.1'],commandMap:{1:'launch',8:'stop'}},
    source:{providerId:'approved-feed',journalDirectory:f.config.journalDir,journalStoreId:f.config.storeId,approvalDirectory:path.join(f.parent,'private','approvals'),
      approvalStoreId:crypto.randomUUID(),expectedCanonicalRoot:f.config.sourceRoot,binding:copy(f.config.binding)}};
  const machineFile=path.join(f.parent,'machine-'+crypto.randomUUID()+'.json');await fs.writeFile(machineFile,JSON.stringify(raw));
  await fs.mkdir(path.dirname(raw.source.approvalDirectory),{recursive:true});
  assert.equal((await createExchangeApprovalStore().initialize(raw.source.approvalDirectory,raw.source.approvalStoreId)).ok,true);
  const during=Date.parse('2026-10-24T01:00:00Z'),press=during-10*60000;let now=during-86400000;
  const prior=global.config;global.config={general:{username:'',password:''}};
  const app=express();app.engine('handlebars',exphbs.engine({extname:'.handlebars'}));app.set('view engine','handlebars');app.set('views',path.join(root,'views'));
  const server=http.createServer(app);await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));const port=server.address().port;
  const web=createGameDayWeb({port,appRoot:f.parent,machineFile,configFile:path.join(f.parent,'config','spx.json'),
    sourceAcceptance:{nowMs:()=>now,setTimeout:()=>({unref(){}}),clearTimeout:()=>{}}});
  app.use(express.static(path.join(root,'static')));
  app.use(web.guard);app.use(session({secret:'synthetic-send-now',resave:false,saveUninitialized:false}));app.use(web.router);
  const context=await browser.newContext({viewport:{width:1280,height:900},timezoneId:'America/Chicago'}),page=await context.newPage();const pageErrors=[],answers=[];
  await page.clock.setFixedTime(now); // the page's clock is in the game too, as on the PC
  page.on('pageerror',error=>pageErrors.push(error.message));page.on('response',r=>{if(r.url().includes('/game-day/api/'))answers.push(r.text().catch(()=>''));});
  t.after(async()=>{await context.close();await web.close();await new Promise(resolve=>server.close(resolve));global.config=prior;});
  await page.goto('http://127.0.0.1:'+port+'/game-day');
  await saysGame(page,'Ready. All its media is loaded on this PC.'+WINDOW);
  // In its game new pictures arrive, no Send now: held.
  const pictures=[image('png',125),image('jpeg',125)],m=source(pictures);m.generationSequence=first.generationSequence+1;m.event.timing=copy(first.event.timing);seal(m);await f.publish(m);
  for(const [index,bytes] of pictures.entries())await f.write(m.assets[index].deliveryPath,bytes);
  now=during;await page.clock.setFixedTime(now);
  await page.getByRole('button',{name:'Check for new media',exact:true}).click();
  await saysGame(page,'Loading. This game is on now. A change to its media loads after it ends, or now if Send now is pressed in the Scheduler.');
  await evidenceShot(page,path.join(evidence,'game-day-send-now-held.png'));
  // The Scheduler's Send now, pressed in this game, beside the catalog.
  await f.write('send-now.json',{contractVersion:'piraiders-send-now/1',feedId:f.config.binding.feedId,epoch:f.config.binding.epoch,catalogSequence:m.generationSequence,
    generatedAt:new Date(press).toISOString(),marks:[{eventKey:m.event.eventKey,selectionId:m.selectionId,generationSequence:m.generationSequence,
      sendNow:new Date(press).toISOString(),until:'2026-10-24T04:45:00.000Z'}]});
  await page.getByRole('button',{name:'Check for new media',exact:true}).click();
  await saysGame(page,'Ready. All its media is loaded on this PC.'+WINDOW);
  await hisWords(page);
  await evidenceShot(page,path.join(evidence,'game-day-send-now-ready.png'));
  for(const text of await Promise.all(answers))for(const p of [f.parent,f.config.sourceRoot,f.config.cacheDir,f.config.journalDir])assert.equal(text.includes(p)||text.includes(JSON.stringify(p).slice(1,-1)),false,'no private path reaches the page');
  assert.deepEqual(pageErrors,[]);
});
test('a held answer the page never asks for fails by name instead of hanging the suite',async()=>{
  const started=Date.now();await assert.rejects(within(new Promise(()=>{}),50,'HELD_REVIEW_NOT_ASKED'),/^Error: HELD_REVIEW_NOT_ASKED$/);
  assert.ok(Date.now()-started<5000);assert.equal(await within(Promise.resolve('asked'),50,'UNUSED'),'asked');
});
test('a held answer that never finishes fails by name, and a finished one is counted by the browser',async t=>{
  const {page,model}=await scripted(t);await listed(page,29);
  const hold={offset:25,entered:deferred(),release:deferred()};model.hold=hold;model.revision='e'.repeat(64);await within(hold.entered.promise,15000,'HELD_PAGE_NOT_ASKED');const done=await finishedAnswers(page,'source/events');
  const started=Date.now();await assert.rejects(moreFinished(page,'source/events',done,300),/^Error: HELD_ANSWER_NOT_FINISHED$/);assert.ok(Date.now()-started<5000,'the wait is bounded');
  hold.release.resolve();await moreFinished(page,'source/events',done);assert.equal(await finishedAnswers(page,'source/events'),done+1,'the released answer is counted once');
});

test('Q-158: Settings › Updates says what the update is doing, in the tray menu\'s words, and keeps up as it changes',async t=>{
  const {page,model}=await scripted(t,{updateHere:true,address:'/game-day/settings#updates'});
  model.updateView=updateView({code:'UPDATE_WAIT_NIGHT',installed:'1.4.2',offered:'1.4.3',mode:'safe',refused:[],wentBack:null,failed:null});
  await page.getByText('Connected to application',{exact:true}).waitFor();
  const seen=()=>page.evaluate(()=>({line:document.getElementById('update-line').textContent,mode:document.getElementById('update-mode').hidden?null:document.getElementById('update-mode').textContent}));
  await page.waitForFunction(()=>document.getElementById('update-line').textContent==='Updating tonight to 1.4.3');
  assert.deepEqual(await seen(),{line:'Updating tonight to 1.4.3',mode:'Updates: Safe (game season)'});
  await evidenceShot(page,path.join(evidence,'game-day-update-line.png'));
  model.updateView=updateView({code:'UPDATE_NONE',installed:'1.4.2',offered:null,mode:'fast',refused:[],wentBack:null,failed:null});
  await page.waitForFunction(()=>document.getElementById('update-line').textContent==='Version 1.4.2 · up to date');
  assert.deepEqual(await seen(),{line:'Version 1.4.2 · up to date',mode:'Updates: Fast (testing)'});
  model.updateView=updateView({code:'UPDATE_WAIT_WENT_BACK',installed:'1.4.2',offered:'1.4.3',mode:null,refused:[],wentBack:{from:'1.4.3',to:'1.4.2',code:'UPDATE_DID_NOT_START'},failed:null});
  await page.waitForFunction(()=>document.getElementById('update-line').textContent==='Went back to 1.4.2: the update did not start');
  assert.equal((await seen()).mode,null,'no mode known: no mode line');
  model.updateView=null;
  await page.waitForFunction(()=>document.getElementById('update-line').textContent==='Updates are not running on this PC.');
});

test('Q-157: Update now on this PC: near a game it asks first; Cancel asks nothing more, a yes presses again; every answer in his words',async t=>{
  const {page,model}=await scripted(t,{updateHere:true,address:'/game-day/settings#updates'});
  await page.getByText('Connected to application',{exact:true}).waitFor();
  const presses=()=>model.requests.filter(r=>r.route==='update-now');
  const shown=async()=>page.evaluate(()=>({now:!document.getElementById('update-now').hidden,ask:!document.getElementById('update-ask').hidden,
    message:document.getElementById('update-message').hidden?null:document.getElementById('update-message').textContent,tone:document.getElementById('update-message').dataset.tone,
    focus:document.activeElement?.id,busy:document.getElementById('update-now').disabled}));
  assert.deepEqual(await shown(),{now:true,ask:false,message:null,tone:'',focus:'',busy:false},'only the button at first');
  const ask=[200,{ok:true,update:{code:'UPDATE_ASK_GAME_SOON',offered:'1.4.3'}}];
  model.updateAnswers.push(ask);
  await page.getByRole('button',{name:'Update now',exact:true}).click();
  await page.locator('#update-ask').waitFor();
  assert.equal(await page.locator('#update-ask-text').textContent(),'A game starts within 2 hours. Update PiRaiders now anyway?');
  assert.deepEqual(await shown(),{now:false,ask:true,message:null,tone:'',focus:'update-ask-text',busy:false},'the question replaces the button');
  assert.deepEqual(presses().map(r=>[r.method,r.body,r.csrf]),[['POST',{confirmed:false},'c'.repeat(64)]]);
  await page.getByRole('button',{name:'Cancel'}).click();
  assert.deepEqual(await shown(),{now:true,ask:false,message:null,tone:'',focus:'update-now',busy:false},'Cancel: back to the button, nothing said');
  assert.equal(presses().length,1,'Cancel sends nothing');
  model.updateAnswers.push(ask,[200,{ok:true,update:{code:'UPDATE_INSTALLING',offered:'1.4.3'}}]);
  await page.getByRole('button',{name:'Update now',exact:true}).click();
  await page.locator('#update-ask').waitFor();
  await page.getByRole('button',{name:'Update now anyway'}).click();
  await page.locator('#update-message[data-tone="success"]').waitFor();
  assert.deepEqual(await shown(),{now:true,ask:false,message:'Updating to 1.4.3. PiRaiders restarts by itself when it is ready.',tone:'success',focus:'update-now',busy:false});
  assert.deepEqual(presses().map(r=>r.body),[{confirmed:false},{confirmed:false},{confirmed:true}],'only the yes is confirmed');
  const said=async(answerWith,words)=>{
    model.updateAnswers.push(answerWith);const before=presses().length;
    await page.getByRole('button',{name:'Update now',exact:true}).click();
    await page.waitForFunction(text=>document.getElementById('update-now').disabled===false&&document.getElementById('update-message').textContent===text,words,{timeout:10000});
    const now=await shown();assert.equal(now.ask,false,words);assert.equal(now.message,words);assert.equal(now.tone,'');assert.equal(presses().length,before+1);
  };
  await said([200,{ok:true,update:{code:'UPDATE_WAIT_GAME_ON',offered:'1.4.3'}}],'A game is on. PiRaiders updates after it ends.');
  await said([200,{ok:true,update:{code:'UPDATE_GOING_BACK',offered:null}}],'PiRaiders is going back to the version it ran before. It restarts by itself.');
  await said([409,{ok:false,code:'UPDATE_NOT_RUNNING'}],'Updates are not running on this PC.');
  await said([503,{ok:false,code:'UPDATE_LOOK_FAILED'}],'The update could not be finished now. PiRaiders keeps running the version it has and tries again by itself.');
  await said([503,null],'PiRaiders did not answer. Try again in a minute.');
});
