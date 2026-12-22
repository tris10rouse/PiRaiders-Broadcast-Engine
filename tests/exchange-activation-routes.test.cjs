'use strict';
// BE-006 item 5a part 2: the route steps the Windows exchange activation proof
// takes, run here against the real web adapter and source service on the 5a-1
// synthetic folder (a trusted synthetic runtime stands in for Caspar). The
// Windows job itself runs only on hosted Windows (full-app-proof.yml).
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs/promises'),path=require('node:path'),os=require('node:os'),http=require('node:http');
const {spawnSync}=require('node:child_process');
const express=require('express'),session=require('express-session'),exphbs=require('express-handlebars');
const {createGameDayWeb}=require('../scripts/lib/game-day-web.cjs');
const {buildExchangeActivationFixture,ACTIVATION_PICTURES}=require('../scripts/exchange-activation-fixture.cjs');
const routes=require('../scripts/exchange-activation-routes.cjs');
const ROOT=path.join(__dirname,'..'),VIEWS=path.join(ROOT,'views');

async function proofMachine(t,options){
  const parent=await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(),'PiRaiders activation routes ')));
  t.after(()=>fs.rm(parent,{recursive:true,force:true,maxRetries:10,retryDelay:100}));
  const appRoot=path.join(parent,'app');await fs.mkdir(path.join(appRoot,'config'),{recursive:true});await fs.writeFile(path.join(appRoot,'config','spx.json'),'{}');
  const built=await buildExchangeActivationFixture({root:path.join(parent,'proof'),...options,machine:{spxConfigFile:'config/spx.json',
    caspar:{executable:path.join(appRoot,'components','casparcg.exe'),cwd:path.join(appRoot,'components')},output:{type:'none'},
    rossTalk:{host:'127.0.0.1',port:7788,allowedSenders:['127.0.0.1'],commandMap:{1:'launch',8:'stop'}}}});
  return{parent,appRoot,built};
}
async function serve(t,options){
  const prior=global.config;global.config={general:{username:'',password:''}};
  const app=express();app.engine('handlebars',exphbs.engine({extname:'.handlebars'}));app.set('view engine','handlebars');app.set('views',VIEWS);
  const server=http.createServer(app);await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
  const port=server.address().port,origin='http://127.0.0.1:'+port,web=createGameDayWeb({port,...options});
  app.use(web.guard);app.use(session({secret:'synthetic-activation-routes',resave:false,saveUninitialized:false}));app.use(web.router);
  t.after(async()=>{await web.close();await new Promise(resolve=>server.close(resolve));global.config=prior;});
  const texts=[],requests=[];
  function request(url,{method='GET',headers={},json}={}){requests.push({method,url});return new Promise((resolve,reject)=>{const req=http.request({hostname:'127.0.0.1',port,path:url,method,agent:false,
    headers:{Host:'127.0.0.1:'+port,...(json===undefined?{}:{'Content-Type':'application/json'}),...headers}},res=>{const chunks=[];res.on('data',c=>chunks.push(c));
    res.on('end',()=>{const text=Buffer.concat(chunks).toString();texts.push(text);let value;try{value=JSON.parse(text);}catch{}resolve({status:res.statusCode,value});});});
    req.on('error',reject);req.end(json===undefined?undefined:JSON.stringify(json));});}
  const page=await new Promise((resolve,reject)=>http.get({hostname:'127.0.0.1',port,path:'/game-day',agent:false,headers:{Host:'127.0.0.1:'+port}},res=>{const c=[];res.on('data',x=>c.push(x));res.on('end',()=>resolve({text:Buffer.concat(c).toString(),headers:res.headers}));}).on('error',reject));
  const token=/name="piraiders-csrf" content="([a-f0-9]{64})"/.exec(page.text)[1],cookie=page.headers['set-cookie'][0].split(';')[0];
  requests.length=0;
  return{texts,requests,client:{get:url=>request(url,{headers:{Cookie:cookie}}),
    post:(url,json)=>request(url,{method:'POST',json,headers:{Origin:origin,Cookie:cookie,'X-PiRaiders-CSRF':token,'Sec-Fetch-Site':'same-origin','Sec-Fetch-Mode':'cors','Sec-Fetch-Dest':'empty'}})}};
}
function syntheticRuntime(seen){
  return async(profile,options)=>{
    seen.window=profile.productionWindow;seen.prepared=await options.preparedMedia.initial({privateRoots:options.privateRoots});let state='prepared';
    return{candidateAdmissionToken:()=>options.preparedMedia.admissionToken(),start:async()=>{state='ready';},close:async()=>{state='closed';options.preparedMedia.close();},
      snapshot:()=>({preparing:false,state,ready:state==='ready',windowAllowed:false}),dispatch:async action=>{seen.actions.push(action);return{ok:true};}};
  };
}

// Q-127: a synthetic game whose warm-up begins a lead after now, in the
// contract's Central instants, and the walk's clock: the acceptance pass's
// clock is the test's, which the walk's waits move on (no timer fires).
test('the game window starts its warm-up a lead after now, in whole seconds with the Central offset',()=>{
  const now=Date.parse('2026-11-20T17:00:00.750Z'),w=routes.gameWindow(now,{leadMs:90000});
  assert.equal(w.startsAt,'2026-11-20T11:16:31-06:00');assert.equal(w.endsAt,'2026-11-20T11:46:31-06:00');
  assert.equal(w.warmUpAtMs,Date.parse('2026-11-20T17:01:31Z'));assert.ok(w.warmUpAtMs>=now+90000);
  assert.equal(Date.parse(w.startsAt),w.startMs);assert.equal(Date.parse(w.endsAt),w.endMs);
  assert.equal(routes.gameWindow(Date.parse('2026-07-04T12:00:00Z'),{leadMs:0,durationMs:3600000}).startsAt,'2026-07-04T07:15:00-05:00','summer time');
  assert.throws(()=>routes.gameWindow(1.5),{code:'WINDOW_OPTIONS_INVALID'});
  assert.throws(()=>routes.gameWindow(now,{durationMs:0}),{code:'WINDOW_OPTIONS_INVALID'});
  assert.throws(()=>routes.gameWindow(now,{leadMs:-1}),{code:'WINDOW_OPTIONS_INVALID'});
  assert.throws(()=>routes.gameWindow(now,{durationMs:25*3600000}),{code:'WINDOW_OPTIONS_INVALID'});
});
function testClock(nowMs=Math.floor(Date.now()/1000)*1000){
  const clock={t:nowMs};
  clock.acceptance={nowMs:()=>clock.t,setTimeout:()=>({unref(){}}),clearTimeout:()=>{}};
  clock.now=()=>clock.t;clock.sleep=async ms=>{clock.t+=ms;await new Promise(r=>setTimeout(r,ms>1000?0:20));};
  return clock;
}
// Every route the walk sent, method and path.
function sent(s){return s.requests.map(r=>r.method+' '+r.url);}
const OLD_ROUTES=/\/game-day\/api\/(source\/(review|approve|revoke)|prepare|activate|discard)$/;

test('the expected frames follow the published order: launch, Next twice, Previous',()=>{
  const {expectedFrames}=require('../scripts/smoke-exchange-activation-windows.cjs');
  const plan=expectedFrames(ACTIVATION_PICTURES);
  assert.deepEqual(plan.map(x=>x.step),['launch','next-rosstalk','next-route','previous-route']);
  assert.deepEqual(plan.map(x=>x.rgb),[0,1,2,1].map(i=>[...ACTIVATION_PICTURES[i].rgb]));
  for(const x of plan)assert.match(x.name,/^[a-z0-9-]+$/,'evidence file names are fixed and path-free');
  assert.equal(new Set(plan.map(x=>x.name)).size,plan.length);
  assert.throws(()=>expectedFrames(ACTIVATION_PICTURES.slice(0,2)),/ACTIVATION_ORDER/);
});

test('the proof steps: the game accepted and its media loaded by itself, then one start once its warm-up begins; no review, approve or prepare',async t=>{
  const clock=testClock(),window=routes.gameWindow(clock.t,{leadMs:10*60000});
  const {parent,appRoot,built}=await proofMachine(t,{broadcastWindow:window}),seen={actions:[]};
  const s=await serve(t,{appRoot,machineFile:built.machineFile,configFile:path.join(appRoot,'config','spx.json'),runtimeFactory:syntheticRuntime(seen),sourceAcceptance:clock.acceptance});
  await routes.refreshSource(s.client);
  const flow=await routes.loadAndStart(s.client,{selectionId:built.selectionId,window,now:clock.now,sleep:clock.sleep});
  assert.match(flow.eventId,/^game-[a-f0-9]{40}$/);
  assert.ok(clock.t>=window.warmUpAtMs,'started only once the warm-up began');assert.ok(flow.waitedMs>0,'it waited for the warm-up');
  assert.deepEqual(seen.window,{start:new Date(window.startMs).toISOString(),end:new Date(window.endMs).toISOString(),prewarmMinutes:15},'the catalog\'s window, the Engine\'s warm-up on top, reaches the runtime');
  assert.equal(seen.prepared.deck.slides.length,ACTIVATION_PICTURES.length);
  const st=(await s.client.get('/game-day/api/state')).value.state;assert.equal(st.state,'active');assert.equal(st.active.eventId,flow.eventId);
  await routes.command(s.client,'next');await routes.command(s.client,'previous');await routes.command(s.client,'stop');
  assert.deepEqual(seen.actions,['next','previous','stop']);
  assert.deepEqual(sent(s).filter(r=>OLD_ROUTES.test(r)),[],'no review, approve, revoke, prepare, activate or discard: '+sent(s).join(', '));
  assert.equal(sent(s).filter(r=>r==='POST /game-day/api/start').length,1,'one start');
  assert.equal(routes.namesPrivatePath(s.texts,[parent,built.sourceRoot,...built.privateRoots]),false,'no route answer names a private path');
});

test('a game first read in its warm-up is held, never accepted: the walk stops with a fixed code and starts nothing',async t=>{
  const clock=testClock(),window=routes.gameWindow(clock.t,{leadMs:0});clock.t=window.warmUpAtMs+1000;
  const {appRoot,built}=await proofMachine(t,{broadcastWindow:window}),seen={actions:[]};
  const s=await serve(t,{appRoot,machineFile:built.machineFile,configFile:path.join(appRoot,'config','spx.json'),runtimeFactory:syntheticRuntime(seen),sourceAcceptance:clock.acceptance});
  await routes.refreshSource(s.client);
  await assert.rejects(routes.loadAndStart(s.client,{selectionId:built.selectionId,window,now:clock.now,sleep:clock.sleep}),e=>e.code==='MEDIA_HELD_IN_GAME'&&e.answerCode==='HELD_IN_GAME');
  assert.equal(seen.prepared,undefined,'nothing prepared');assert.deepEqual(sent(s).filter(r=>r==='POST /game-day/api/start'),[]);
});

test('a game without a window waits for the Scheduler: the walk stops with its code',async t=>{
  const clock=testClock(),window=routes.gameWindow(clock.t);
  const {appRoot,built}=await proofMachine(t);
  const s=await serve(t,{appRoot,machineFile:built.machineFile,configFile:path.join(appRoot,'config','spx.json'),runtimeFactory:syntheticRuntime({actions:[]}),sourceAcceptance:clock.acceptance});
  await routes.refreshSource(s.client);
  await assert.rejects(routes.loadAndStart(s.client,{selectionId:built.selectionId,window,now:clock.now,sleep:clock.sleep}),e=>e.code==='MEDIA_NOT_LOADED'&&e.answerCode==='WINDOW_NOT_DEFINED');
  await assert.rejects(routes.mediaLoaded(s.client,{selectionId:'not-published',timeoutMs:1000,now:clock.now,sleep:clock.sleep}),{code:'MEDIA_NOT_LISTED'});
  await assert.rejects(routes.loadAndStart(s.client,{selectionId:built.selectionId,window:{}}),{code:'ROUTE_OPTIONS_INVALID'});
});

test('a refresh while the page\'s own refresh runs is refused; the proof waits for the page\'s refresh and then succeeds',async t=>{
  const clock=testClock(),window=routes.gameWindow(clock.t,{leadMs:10*60000});
  const {appRoot,built}=await proofMachine(t,{broadcastWindow:window}),seen={actions:[]};
  const s=await serve(t,{appRoot,machineFile:built.machineFile,configFile:path.join(appRoot,'config','spx.json'),runtimeFactory:syntheticRuntime(seen),sourceAcceptance:clock.acceptance});
  // Nothing refreshed yet: the wait does not mistake "not read" for settled.
  await assert.rejects(routes.pageRefreshSettled(s.client,{timeoutMs:600,intervalMs:100}),{code:'PAGE_SOURCE_REFRESH_NOT_SETTLED'});
  // Two refreshes at once (the page's own and the proof's): not both succeed.
  // (Up to five tries: on a loaded machine one request can finish before the other arrives.)
  let both;for(let i=0;i<5;i++){both=await Promise.all([s.client.post('/game-day/api/source/refresh',{}),s.client.post('/game-day/api/source/refresh',{})]);if(both.some(r=>r.status!==200))break;}
  const answers=JSON.stringify(both.map(r=>[r.status,r.value?.code??null]));
  assert.ok(both.some(r=>r.status===200),'one refresh succeeds: '+answers);
  assert.ok(both.some(r=>r.status===409&&['CATALOG_REFRESH_SUPERSEDED','BUSY'].includes(r.value.code)),'the other is refused: '+answers);
  // The page's refresh in flight; the proof waits for it, then walks the routes.
  const page=s.client.post('/game-day/api/source/refresh',{});
  const settled=await routes.pageRefreshSettled(s.client,{timeoutMs:20000,intervalMs:20});
  assert.equal((await page).status,200);assert.equal(settled.catalog.available,true);
  const flow=await routes.loadAndStart(s.client,{selectionId:built.selectionId,window,now:clock.now,sleep:clock.sleep});
  assert.match(flow.eventId,/^game-[a-f0-9]{40}$/);
});

test('a refused route names its HTTP status and fixed code, never its text; status keeps only codes and flags',async()=>{
  const refusing={get:async()=>({status:200,value:{ok:true,state:{expectedEventId:null,expectedSelection:0}}}),post:async()=>({status:503,value:{ok:false,code:'SOURCE_ROOT_MISMATCH',detail:'C:\\private\\x'}})};
  await assert.rejects(routes.refreshSource(refusing),
    e=>e.code==='SOURCE_REFRESH_FAILED'&&e.routeStatus===503&&e.answerCode==='SOURCE_ROOT_MISMATCH'&&!JSON.stringify(e).includes('private'));
  await assert.rejects(routes.startMedia(refusing,'game-'+'a'.repeat(40)),e=>e.code==='START_FAILED'&&e.routeStatus===503&&e.answerCode==='SOURCE_ROOT_MISMATCH');
  const noisy={post:async()=>({status:500,value:{ok:false,code:'not a code: C:\\private'}}),get:async()=>({status:500})};
  await assert.rejects(routes.refreshSource(noisy),e=>e.answerCode===null&&e.routeStatus===500);
  await assert.rejects(routes.mediaLoaded(noisy,{selectionId:'x'}),e=>e.code==='SOURCE_LOADING_FAILED'&&e.routeStatus===500);
  // A loading answer with a selection failed, or held, stops at once with its code; unprintable codes are dropped.
  const loading=selections=>({get:async()=>({status:200,value:{ok:true,loading:{selections}}}),post:async()=>{throw Error('no post expected');}});
  await assert.rejects(routes.mediaLoaded(loading([{selectionId:'x',state:'FAILED',code:'LOAD_FAILED'}]),{selectionId:'x'}),e=>e.code==='MEDIA_NOT_LOADED'&&e.answerCode==='LOAD_FAILED');
  await assert.rejects(routes.mediaLoaded(loading([{selectionId:'x',state:'FAILED',code:'C:\\private'}]),{selectionId:'x'}),e=>e.code==='MEDIA_NOT_LOADED'&&e.answerCode===null);
  await assert.rejects(routes.mediaLoaded(loading([{selectionId:'x',state:'LOADING',code:'LOAD_PAUSED'}]),{selectionId:'x'}),{code:'MEDIA_HELD_IN_GAME'});
  await assert.rejects(routes.mediaLoaded(loading([{selectionId:'x',state:'READY',code:null,gameId:'C:\\private'}]),{selectionId:'x'}),{code:'MEDIA_ID_MISSING'});
  await assert.rejects(routes.mediaLoaded(loading([{selectionId:'x',state:'READY'},{selectionId:'x',state:'READY'}]),{selectionId:'x'}),{code:'MEDIA_LISTED_TWICE'});
  assert.equal(await routes.mediaLoaded(loading([{selectionId:'x',state:'READY',code:null,gameId:'game-'+'b'.repeat(40)}]),{selectionId:'x'}),'game-'+'b'.repeat(40));
  // The warm-up wait never starts early.
  let t=1000;assert.equal(await routes.warmUpBegun(5000,{marginMs:500,now:()=>t,sleep:async ms=>{t+=ms;}}),4500);assert.ok(t>=5500);
  assert.equal(await routes.warmUpBegun(0,{now:()=>t,sleep:async()=>{throw Error('no wait expected');}}),0);
  // A clock that wakes early still waits out the margin after the warm-up.
  t=1000;await routes.warmUpBegun(5000,{marginMs:500,now:()=>t,sleep:async ms=>{t+=Math.min(ms,300);}});assert.ok(t>=5500&&t<5800);
  // A media still loading stops at its timeout, with the last code it named.
  t=0;const slow=loading([{selectionId:'x',state:'LOADING',code:'LOAD_RUNNING'}]);
  await assert.rejects(routes.mediaLoaded(slow,{selectionId:'x',timeoutMs:1000,now:()=>t,sleep:async ms=>{if((t+=ms)>5000)throw Error('no timeout');}}),e=>e.code==='MEDIA_LOAD_TIMEOUT'&&e.answerCode==='LOAD_RUNNING');assert.ok(t>=1000&&t<1500);
  const status=routes.sourceStatusCodes({ok:true,status:{scope:'x',providerId:'secret-provider',closed:false,catalog:{available:false,code:'SOURCE_UNAVAILABLE'},
    provider:{busy:false,closed:false,observationRevision:'abc'},approvals:{read:true,revision:0,code:null,rolledBack:false,closed:false,where:'C:\\private'}}});
  assert.deepEqual(status,{closed:false,catalog:{available:false,code:'SOURCE_UNAVAILABLE'},provider:{busy:false,closed:false},approvals:{read:true,revision:0,code:null,rolledBack:false,closed:false}});
  assert.equal(routes.sourceStatusCodes(null),null);
});

test('the private-path check sees raw and JSON-escaped paths',()=>{
  const p=path.join(os.tmpdir(),'proof','private');
  assert.equal(routes.namesPrivatePath(['{"ok":true}'],[p]),false);
  assert.equal(routes.namesPrivatePath(['x '+p],[p]),true);
  assert.equal(routes.namesPrivatePath([JSON.stringify({where:'C:\\proof\\private'})],['C:\\proof\\private']),true);
});

test('the Windows proof refuses to run anywhere but Windows',{skip:process.platform==='win32'},()=>{
  const r=spawnSync(process.execPath,[path.join(ROOT,'scripts','smoke-exchange-activation-windows.cjs')],{cwd:ROOT,encoding:'utf8',timeout:60000});
  assert.equal(r.status,1);assert.match(r.stderr,/^EXCHANGE_ACTIVATION_PROOF_FAILED\s*$/);assert.equal(r.stdout,'');
});

test('the workflow runs the exchange activation proof as its own Windows job beside the full-app proof',async()=>{
  // A Windows checkout may turn line endings into CRLF.
  const yml=(await fs.readFile(path.join(ROOT,'.github','workflows','full-app-proof.yml'),'utf8')).replace(/\r\n/g,'\n');
  const jobs=yml.split(/\n  (?=[a-z-]+:\n)/);
  const job=jobs.find(j=>j.startsWith('actual-exchange-activation-private-ndi:'));assert.ok(job,'job present');
  assert.match(job,/runs-on: windows-latest/);assert.match(job,/node scripts\/smoke-exchange-activation-windows\.cjs/);
  assert.match(job,/node scripts\/prepare-caspar-proof\.cjs/);assert.match(job,/node scripts\/prepare-ndi-proof\.cjs/);
  assert.match(job,/path: build\/exchange-activation-proof-evidence/);
  assert.ok(jobs.some(j=>j.startsWith('actual-full-app-private-ndi:')&&/node scripts\/smoke-full-app-windows\.cjs\n/.test(j)),'the full-app proof job is unchanged');
});
