'use strict';
// BE-006 item 4a: the source browsing routes of the Game Day web adapter on a
// loader-made source machine. Real HTTP, the real view, the real source
// service on temporary folders; every identity, label and path is synthetic.
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs/promises'),path=require('node:path'),http=require('node:http'),crypto=require('node:crypto');
const express=require('express'),session=require('express-session'),exphbs=require('express-handlebars');
const {createGameDayWeb}=require('../scripts/lib/game-day-web.cjs');
const {fixture,source,seal,copy}=require('./exchange-provider-fixtures.cjs');
const VIEWS=path.join(__dirname,'..','views');

async function machineFile(f,{expectedCanonicalRoot=f.config.sourceRoot,remoteGameDay}={}){
  await fs.mkdir(path.join(f.parent,'config'),{recursive:true});await fs.writeFile(path.join(f.parent,'config','spx.json'),'{}');
  const raw={schemaVersion:1,spxConfigFile:'config/spx.json',catalogDirectory:path.join(f.parent,'catalog'),
    mediaRoot:f.config.sourceRoot,cacheRoot:f.config.cacheDir,runtimeRoot:path.join(f.parent,'runtime'),
    caspar:{executable:path.join(f.parent,'components','casparcg.exe'),cwd:path.join(f.parent,'components')},output:{type:'none'},
    rossTalk:{host:'127.0.0.1',port:7788,allowedSenders:['127.0.0.1'],commandMap:{1:'launch',8:'stop'}},
    source:{providerId:'approved-feed',journalDirectory:f.config.journalDir,journalStoreId:f.config.storeId,
      approvalDirectory:path.join(f.parent,'private','approvals'),approvalStoreId:crypto.randomUUID(),
      expectedCanonicalRoot,binding:copy(f.config.binding)},...(remoteGameDay?{remoteGameDay}:{})};
  const file=path.join(f.parent,'machine-'+crypto.randomUUID()+'.json');await fs.writeFile(file,JSON.stringify(raw));return file;
}
async function serve(t,options,{username='',password='',store}={}){
  const prior=global.config;global.config={general:{username,password}};
  const app=express();app.engine('handlebars',exphbs.engine({extname:'.handlebars'}));app.set('view engine','handlebars');app.set('views',VIEWS);
  const server=http.createServer(app);await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
  const port=server.address().port,origin='http://127.0.0.1:'+port;
  const {create=createGameDayWeb,...given}=options(port),web=create({port,...given});
  app.use(web.guard);app.use(session({secret:'synthetic-source-web',resave:false,saveUninitialized:false,...(store?{store}:{})}));app.use(web.router);
  let stopped=false;const stop=async()=>{if(stopped)return;stopped=true;await web.close();await new Promise(resolve=>server.close(resolve));global.config=prior;};
  t.after(stop);
  function request(url,{method='GET',headers={},json,from,raw}={}){return new Promise((resolve,reject)=>{const req=http.request({hostname:'127.0.0.1',port,path:url,method,agent:false,...(from?{localAddress:from}:{}),
    headers:{Host:'127.0.0.1:'+port,...(json===undefined?{}:{'Content-Type':'application/json'}),...headers}},res=>{const chunks=[];res.on('data',c=>chunks.push(c));
    res.on('end',()=>{const text=Buffer.concat(chunks).toString();let value;try{value=JSON.parse(text);}catch{}resolve({status:res.statusCode,headers:res.headers,text,value});});});
    req.setTimeout(30000,()=>req.destroy(Error('NO_ANSWER')));req.on('error',reject);req.end(raw!==undefined?raw:json===undefined?undefined:JSON.stringify(json));});}
  async function page(extra={}){const response=await request('/game-day',extra),match=/name="piraiders-csrf" content="([a-f0-9]{64})"/.exec(response.text);
    return{response,token:match?.[1],cookie:response.headers['set-cookie']?.[0].split(';')[0]};}
  return{web,request,origin,stop,page,
    post:(p,url,json,extra={})=>request(url,{method:'POST',json,headers:{Origin:origin,Cookie:p.cookie,'X-PiRaiders-CSRF':p.token,'Sec-Fetch-Site':'same-origin','Sec-Fetch-Mode':'cors','Sec-Fetch-Dest':'empty',...extra}})};
}
function noPaths(text,f){for(const p of [f.parent,f.config.sourceRoot,f.config.cacheDir,f.config.journalDir,path.join(f.parent,'private')])assert.equal(text.includes(p)||text.includes(JSON.stringify(p).slice(1,-1)),false,'no private path in a response');}

test('a source machine serves path-free catalog pages behind the page token; playback lists only approvals',async t=>{
  const f=await fixture(t),m=source();await f.publish(m);
  const file=await machineFile(f),s=await serve(t,()=>({appRoot:f.parent,machineFile:file,configFile:path.join(f.parent,'config','spx.json')}));
  const p=await s.page();assert.equal(p.response.status,200);assert.match(p.token,/^[a-f0-9]{64}$/);
  assert.match(p.response.text,/<h2 id="tray-heading"/,'the media of the game leads (issue #310)');
  assert.doesNotMatch(p.response.text,/id="source-(approve|revoke|check|window|review|selections)"/,'nothing to approve, check or revoke on the page (Q-118)');
  // Q-126: one press, Start, on each game; no media list, Prepare, Activate or Discard.
  assert.doesNotMatch(p.response.text,/id="(prepare-section|event-select|prepare|candidate|activate|discard)"/,'nothing to prepare, activate or discard on the page (Q-126)');
  assert.doesNotMatch(p.response.text,/not built yet/,'no notice that playback is missing');
  assert.match(p.response.text,/<body data-page="game-day" data-mode="source">/);for(const n of [1,2,3])assert.match(p.response.text,new RegExp('class="output[^"]*"[^>]*data-output="'+n+'"'));
  const responses=[];const keep=r=>{responses.push(r.text);return r;};
  // Item 4d: a source machine has a playback manager whose catalog is this
  // PC's approvals. With no approval store set up there is nothing to list,
  // and Stop with nothing playing is simply not ready.
  const state=keep(await s.request('/game-day/api/state',{headers:{Cookie:p.cookie}}));
  assert.equal(state.status,200);assert.equal(state.value.state.state,'idle');assert.equal(state.value.state.active,null);
  const listed=keep(await s.request('/game-day/api/events',{headers:{Cookie:p.cookie}}));
  assert.equal(listed.status,422);assert.deepEqual(listed.value,{ok:false,code:'CATALOG_INVALID'},'no approval store yet');
  const stop=keep(await s.post(p,'/game-day/api/command',{action:'stop',expectedEventId:null,expectedSelection:0}));
  assert.equal(stop.status,409);assert.equal(stop.value.code,'NOT_READY');
  // Before a refresh nothing is browsable.
  const before=keep(await s.request('/game-day/api/source/status',{headers:{Cookie:p.cookie}}));
  assert.equal(before.status,200);assert.equal(before.value.ready,false);assert.equal(before.value.status.catalog.code,'CATALOG_NOT_READ');
  assert.deepEqual(before.value.catalog,{available:false,catalog:null});
  // Q-096: what this PC loaded by itself, per game; nothing before the first pass.
  const notYet=keep(await s.request('/game-day/api/source/loading',{headers:{Cookie:p.cookie}}));
  assert.equal(notYet.status,200);assert.deepEqual(notYet.value,{ok:true,ready:false,loading:{code:'LOADING_NOT_RUN',at:null,loading:false,games:[],selections:[]}});
  assert.equal((await s.post(p,'/game-day/api/source/loading',{})).status,404,'a read only: nothing to post');
  const early=keep(await s.post(p,'/game-day/api/source/events',{revision:'0'.repeat(64),offset:0,limit:50}));
  assert.equal(early.status,409);assert.equal(early.value.code,'CATALOG_UNAVAILABLE');
  // Refresh, then page through events and one event's selections.
  const refreshed=keep(await s.post(p,'/game-day/api/source/refresh',{}));
  assert.equal(refreshed.status,200,refreshed.text);assert.equal(refreshed.value.ok,true);assert.equal(refreshed.value.ready,false);
  const revision=refreshed.value.catalog.revision;assert.match(revision,/^[a-f0-9]{64}$/);
  const events=keep(await s.post(p,'/game-day/api/source/events',{revision,offset:0,limit:50}));
  assert.equal(events.status,200);assert.equal(events.value.ready,false);assert.deepEqual(events.value.events.map(e=>e.eventKey),[m.event.eventKey]);
  const selections=keep(await s.post(p,'/game-day/api/source/selections',{revision,eventKey:m.event.eventKey,offset:0,limit:50}));
  assert.equal(selections.status,200);assert.deepEqual(selections.value.selections.map(x=>x.identityTuple),[m.identityTuple]);
  assert.equal(selections.value.selections[0].displayLabel,m.button.displayLabel,'the full source label');
  const after=keep(await s.request('/game-day/api/source/status',{headers:{Cookie:p.cookie}}));
  assert.equal(after.value.status.catalog.available,true);assert.equal(after.value.catalog.available,true);
  // No approval store here: the acceptance pass cannot run, so nothing is loaded.
  const unread=keep(await s.request('/game-day/api/source/loading',{headers:{Cookie:p.cookie}}));
  assert.equal(unread.value.loading.code,'LOADING_NOT_RUN');assert.deepEqual(unread.value.loading.games,[]);
  // The service's own codes keep their meaning over HTTP.
  const stale=keep(await s.post(p,'/game-day/api/source/events',{revision:'1'.repeat(64),offset:0,limit:50}));assert.equal(stale.status,409);assert.equal(stale.value.code,'CATALOG_REVISION_STALE');
  const missing=keep(await s.post(p,'/game-day/api/source/selections',{revision,eventKey:'no-such-event',offset:0,limit:50}));assert.equal(missing.status,404);assert.equal(missing.value.code,'CATALOG_EVENT_MISSING');
  const beyond=keep(await s.post(p,'/game-day/api/source/events',{revision,offset:5,limit:50}));assert.equal(beyond.status,400);assert.equal(beyond.value.code,'CATALOG_QUERY_INVALID');
  for(const r of responses)noPaths(r,f);
  // Close shuts the service; its provider boundary is free for a new adapter.
  await s.stop();
  const again=await serve(t,()=>({appRoot:f.parent,machineFile:file,configFile:path.join(f.parent,'config','spx.json')}));
  const p2=await again.page();assert.equal(p2.response.status,200,'a second adapter can open the same machine after close');
  assert.equal((await again.post(p2,'/game-day/api/source/refresh',{})).status,200);
});

test('Q-156: a loaded source machine starts the update look with its service and manager, and closing the page closes the look',async t=>{
  const f=await fixture(t),m=source();await f.publish(m);
  const file=await machineFile(f),started=[];let closes=0;
  const startLook=options=>{started.push(options);return{status:()=>({code:'UPDATE_NOT_LOOKED'}),close:async()=>{closes++;}};};
  const s=await serve(t,()=>({appRoot:f.parent,machineFile:file,configFile:path.join(f.parent,'config','spx.json'),startLook}));
  assert.equal(s.web.updateState(),null,'nothing until the machine is loaded');
  assert.equal((await s.page()).response.status,200);
  assert.equal(started.length,1);
  const [given]=started;
  assert.equal(given.appRoot,f.parent);
  assert.equal(given.machine.source.providerId,'approved-feed');
  assert.equal(typeof given.source.courierControl.close,'function','the source service');
  assert.equal(typeof given.source.gameWindows,'function');
  assert.equal(typeof given.manager.snapshot,'function','the playback manager');
  assert.deepEqual(s.web.updateState(),{code:'UPDATE_NOT_LOOKED'});
  await given.beforeExit();
  assert.equal(closes,1,'the restart closes the page, and with it the look');
  assert.equal(s.web.updateState(),null);
  await s.web.close();
  assert.equal(closes,1,'closed once');
  assert.throws(()=>createGameDayWeb({port:1,appRoot:f.parent,machineFile:file,startLook:'no'}),{code:'APP_CONFIG_INVALID'});
});

test('Q-158: the tray state and Diagnostics carry the look\'s state in plain words, the same words in both',async t=>{
  const f=await fixture(t),m=source();await f.publish(m);
  const file=await machineFile(f);
  let state={code:'UPDATE_WAIT_NIGHT',installed:'1.4.2',offered:'1.4.3',mode:'safe',refused:[{version:'1.5.0',code:'UPDATE_NOTE_MAC'}],wentBack:null,failed:null};
  const startLook=()=>({status:()=>{if(state===null)throw Error('C:\\private');return state;},close:async()=>{}});
  const s=await serve(t,()=>({appRoot:f.parent,machineFile:file,configFile:path.join(f.parent,'config','spx.json'),startLook}));
  const p=await s.page();
  const words={line:'Updating tonight to 1.4.3',mode:'Updates: Safe (game season)',diagnose:'Update 1.4.3 held: UPDATE_WAIT_NIGHT · Update 1.5.0 refused: UPDATE_NOTE_MAC'};
  const tray=await s.request('/game-day/internal/tray-state');
  assert.equal(tray.status,200);assert.deepEqual(tray.value.update,words);
  const diag=await s.request('/game-day/api/diagnostics',{headers:{Cookie:p.cookie}});
  assert.equal(diag.status,200);assert.deepEqual(diag.value.diagnostics.update,words);
  state={code:'UPDATE_NONE',installed:'1.4.2',offered:null,mode:'fast',refused:[],wentBack:null,failed:null};
  assert.deepEqual((await s.request('/game-day/internal/tray-state')).value.update,{line:'Version 1.4.2 · up to date',mode:'Updates: Fast (testing)',diagnose:null});
  state=null;
  const broken=await s.request('/game-day/internal/tray-state');
  assert.equal(broken.status,200);assert.equal(broken.value.update,null,'a status that fails says nothing');assert.doesNotMatch(broken.text,/private/);
});

test('source routes keep the exact HTTP schema, CSRF and Origin rules',async t=>{
  const f=await fixture(t),m=source();await f.publish(m);
  const file=await machineFile(f),s=await serve(t,()=>({appRoot:f.parent,machineFile:file,configFile:path.join(f.parent,'config','spx.json')}));
  const p=await s.page(),revision=(await s.post(p,'/game-day/api/source/refresh',{})).value.catalog.revision;
  const bad=[['refresh',{extra:true}],['refresh',[]],['events',{revision,offset:0}],['events',{revision,offset:0,limit:65}],['events',{revision,offset:0,limit:0}],
    ['events',{revision,offset:-1,limit:10}],['events',{revision:'A'.repeat(64),offset:0,limit:10}],['events',{revision,offset:0,limit:10,extra:1}],['events',{revision,offset:'0',limit:10}],
    ['selections',{revision,offset:0,limit:10}],['selections',{revision,eventKey:'',offset:0,limit:10}],['selections',{revision,eventKey:'a\u0000b',offset:0,limit:10}],
    ['selections',{revision,eventKey:'x'.repeat(129),offset:0,limit:10}],['selections',{revision,eventKey:7,offset:0,limit:10}]];
  for(const[name,json]of bad){const r=await s.post(p,'/game-day/api/source/'+name,json);assert.equal(r.status,400,name+' '+JSON.stringify(json));assert.deepEqual(r.value,{ok:false,code:'INVALID_REQUEST'});}
  assert.equal((await s.post(p,'/game-day/api/source/refresh',{},{'X-PiRaiders-CSRF':'f'.repeat(64)})).value.code,'CSRF_DENIED');
  assert.equal((await s.post(p,'/game-day/api/source/refresh',{},{Origin:'https://foreign.invalid'})).value.code,'ORIGIN_DENIED');
  assert.equal((await s.request('/game-day/api/source/refresh',{headers:{Cookie:p.cookie}})).status,405,'refresh is POST only');
  assert.equal((await s.request('/game-day/api/source/status?x=1',{headers:{Cookie:p.cookie}})).status,400,'no query strings');
  const unknown=await s.post(p,'/game-day/api/source/prepare',{});assert.equal(unknown.status,404,'no source preparation route in this slice');
  // Item 4c bodies are exact too.
  const tupleBody=[...m.identityTuple],win={start:'2026-10-23T18:00:00-05:00',end:'2026-10-23T23:45:00-05:00',prewarmMinutes:15};
  const badApproval=[['review',{}],['review',{identityTuple:tupleBody.slice(0,4)}],['review',{identityTuple:[...tupleBody.slice(0,4),7]}],['review',{identityTuple:[...tupleBody.slice(0,4),'x'.repeat(201)]}],
    ['review',{identityTuple:[...tupleBody.slice(0,4),'a\u0007b']}],['review',{identityTuple:tupleBody,extra:1}],['revoke',{identityTuple:'2026-2027'}],
    ['approve',{identityTuple:tupleBody,inspectionRevision:'0'.repeat(64)}],['approve',{identityTuple:tupleBody,inspectionRevision:'Z'.repeat(64),productionWindow:win}],
    ['approve',{identityTuple:tupleBody,inspectionRevision:'0'.repeat(64),productionWindow:{start:win.start,end:win.end}}],
    ['approve',{identityTuple:tupleBody,inspectionRevision:'0'.repeat(64),productionWindow:{...win,prewarmMinutes:61}}],
    ['approve',{identityTuple:tupleBody,inspectionRevision:'0'.repeat(64),productionWindow:{...win,start:'x'.repeat(41)}}],
    ['approve',{identityTuple:tupleBody,inspectionRevision:'0'.repeat(64),productionWindow:{...win,note:'x'}}]];
  for(const[name,json]of badApproval){const r=await s.post(p,'/game-day/api/source/'+name,json);assert.equal(r.status,400,name+' '+JSON.stringify(json));assert.deepEqual(r.value,{ok:false,code:'INVALID_REQUEST'});}
  assert.equal((await s.post(p,'/game-day/api/source/approve',{identityTuple:tupleBody,inspectionRevision:'0'.repeat(64),productionWindow:win},{'X-PiRaiders-CSRF':'f'.repeat(64)})).value.code,'CSRF_DENIED');
  assert.equal((await s.post(p,'/game-day/api/source/revoke',{identityTuple:tupleBody},{Origin:'https://foreign.invalid'})).value.code,'ORIGIN_DENIED');
  // The retained-root check still applies through HTTP.
  const g=await fixture(t);await g.publish(source());
  const wrongFile=await machineFile(g,{expectedCanonicalRoot:path.join(g.parent,'retained elsewhere')});
  const w=await serve(t,()=>({appRoot:g.parent,machineFile:wrongFile,configFile:path.join(g.parent,'config','spx.json')}));
  const wp=await w.page(),refused=await w.post(wp,'/game-day/api/source/refresh',{});
  assert.equal(refused.status,503);assert.deepEqual(refused.value,{ok:false,ready:false,code:'SOURCE_ROOT_MISMATCH'});noPaths(refused.text,g);
});

test('source routes follow the existing SPX login policy',async t=>{
  const f=await fixture(t);await f.publish(source());
  const file=await machineFile(f),s=await serve(t,()=>({appRoot:f.parent,machineFile:file,configFile:path.join(f.parent,'config','spx.json')}),{username:'operator',password:'synthetic'});
  const r=await s.request('/game-day/api/source/status');assert.equal(r.status,401);assert.equal(r.value.code,'AUTH_REQUIRED');
  const loading=await s.request('/game-day/api/source/loading');assert.equal(loading.status,401);assert.equal(loading.value.code,'AUTH_REQUIRED');
  for(const url of ['/game-day/api/library','/game-day/library/media-'+'0'.repeat(40)+'/1','/game-day/api/lineup/game-a','/game-day/output/1/1/'+'0'.repeat(16)]){const r=await s.request(url);assert.equal(r.status,401,url);assert.equal(r.value.code,'AUTH_REQUIRED',url);}
  const page=await s.request('/game-day');assert.equal(page.status,302,'the page sends an unsigned-in operator to the SPX login');
});

test('a local-folder adapter has no source routes, and the trusted options are exact',async t=>{
  const calls=[];const manager={snapshot:()=>({state:'idle'}),listEvents:async()=>({ok:true,events:[]}),prepare:async()=>({ok:true}),activate:async()=>({ok:true}),
    discardCandidate:async()=>({ok:true}),endDeadEvent:async()=>({ok:true}),stopEverything:async()=>{calls.push('stop');return{ok:true};},dispatch:async action=>{calls.push(action);return{ok:true};},close:()=>Promise.resolve({ok:true})};
  const root=path.join(__dirname,'..');
  const s=await serve(t,()=>({manager,appRoot:root}));const p=await s.page();
  assert.equal((await s.request('/game-day/api/source/status',{headers:{Cookie:p.cookie}})).status,404);
  assert.equal((await s.post(p,'/game-day/api/source/refresh',{})).status,404);
  assert.equal((await s.request('/game-day/api/source/loading',{headers:{Cookie:p.cookie}})).status,404,'no loading state without the exchange');
  assert.equal((await s.request('/game-day/api/state',{headers:{Cookie:p.cookie}})).status,200,'local playback is unchanged');
  assert.equal((await s.post(p,'/game-day/api/command',{action:'stop',expectedEventId:null,expectedSelection:0})).status,200);assert.deepEqual(calls,['stop']);
  assert.ok(!p.response.text.includes('exchange folder'),'no source notice on a local-folder machine');
  assert.ok(p.response.text.includes('<body data-page="game-day" data-mode="local">')&&!p.response.text.includes('source-section'),'no exchange catalog screen on a local-folder machine');
  const service={refreshCatalog:async()=>{throw Object.assign(Error('C:\\private\\path'),{code:'X'});},catalogState:()=>({available:false,catalog:null}),
    catalogEventsPage:()=>{throw Error('boom');},catalogSelectionsPage:()=>({ok:false,code:'BUSY'}),
    reviewSelection:async()=>{throw Error('C:\\private\\review');},confirmSelection:async()=>({ok:false,code:'APPROVAL_CONFLICT'}),revokeSelection:async()=>({ok:false,code:'APPROVAL_MISSING'}),status:()=>({ready:false}),close:()=>{}};
  assert.throws(()=>createGameDayWeb({port:1,appRoot:root,manager,sourceService:service}),{code:'APP_CONFIG_INVALID'});
  assert.throws(()=>createGameDayWeb({port:1,appRoot:root,sourceService:{...service,close:undefined}}),{code:'APP_CONFIG_INVALID'});
  const fake=await serve(t,()=>({sourceService:service,appRoot:root}));const fp=await fake.page();
  const thrown=await fake.post(fp,'/game-day/api/source/refresh',{});assert.equal(thrown.status,503);assert.deepEqual(thrown.value,{ok:false,code:'SOURCE_SERVICE_FAILED'});
  assert.ok(!thrown.text.includes('private'),'a thrown error never reaches the page');
  assert.deepEqual((await fake.post(fp,'/game-day/api/source/events',{revision:'0'.repeat(64),offset:0,limit:1})).value,{ok:false,code:'SOURCE_SERVICE_FAILED'});
  assert.equal((await fake.post(fp,'/game-day/api/source/selections',{revision:'0'.repeat(64),eventKey:'e',offset:0,limit:1})).status,409);
  // Item 4c: the confirmation methods are part of the exact service shape.
  for(const name of ['reviewSelection','confirmSelection','revokeSelection'])
    assert.throws(()=>createGameDayWeb({port:1,appRoot:root,sourceService:{...service,[name]:undefined}}),{code:'APP_CONFIG_INVALID'});
  const tupleBody=['2026-2027','EV','BOARD','event','label'];
  const review=await fake.post(fp,'/game-day/api/source/review',{identityTuple:tupleBody});
  assert.deepEqual([review.status,review.value],[503,{ok:false,code:'SOURCE_SERVICE_FAILED'}]);assert.ok(!review.text.includes('private'));
  const windowBody={start:'2026-10-23T18:00:00-05:00',end:'2026-10-23T23:45:00-05:00',prewarmMinutes:15};
  assert.equal((await fake.post(fp,'/game-day/api/source/approve',{identityTuple:tupleBody,inspectionRevision:'0'.repeat(64),productionWindow:windowBody})).status,409);
  assert.equal((await fake.post(fp,'/game-day/api/source/revoke',{identityTuple:tupleBody})).status,503);
});

// Item 4c over real HTTP: review, approve and revoke with the real service
// and the real approval store on temporary synthetic folders.
test('a source machine reviews, approves and revokes one selection over HTTP, path-free',async t=>{
  const {createExchangeApprovalStore}=require('../scripts/lib/exchange-approval-store.cjs');
  const f=await fixture(t),m=source();await f.publish(m);
  const file=await machineFile(f),raw=JSON.parse(await fs.readFile(file,'utf8'));
  const s=await serve(t,()=>({appRoot:f.parent,machineFile:file,configFile:path.join(f.parent,'config','spx.json')}));
  const p=await s.page(),responses=[];const keep=r=>{responses.push(r.text);return r;};
  const tupleBody=[...m.identityTuple],win={start:'2026-10-23T18:00:00-05:00',end:'2026-10-23T23:45:00-05:00',prewarmMinutes:20};
  // No approval store yet: review still shows the selection; nothing can be written.
  const first=keep(await s.post(p,'/game-day/api/source/review',{identityTuple:tupleBody}));
  assert.equal(first.status,200,first.text);assert.equal(first.value.approval.read,false);assert.equal(first.value.approval.code,'APPROVAL_MISSING');
  assert.equal(first.value.inspection.selection.displayLabel,m.button.displayLabel);assert.equal(first.value.admissionEligible,true);
  const noStore=keep(await s.post(p,'/game-day/api/source/approve',{identityTuple:tupleBody,inspectionRevision:first.value.inspection.revision,productionWindow:win}));
  assert.equal(noStore.status,503);assert.equal(noStore.value.code,'APPROVAL_MISSING');
  await fs.mkdir(path.dirname(raw.source.approvalDirectory),{recursive:true});
  assert.equal((await createExchangeApprovalStore().initialize(raw.source.approvalDirectory,raw.source.approvalStoreId)).ok,true);
  // Q-096: with the store, a refresh accepts what it can; this game has no
  // broadcast window, so it waits for the Scheduler, never a failed load.
  assert.equal(keep(await s.post(p,'/game-day/api/source/refresh',{})).status,200);
  let loading;
  for(let i=0;i<400;i++){loading=keep(await s.request('/game-day/api/source/loading',{headers:{Cookie:p.cookie}}));if(!loading.value.loading.loading)break;await new Promise(r=>setTimeout(r,5));}
  assert.equal(loading.status,200);assert.equal(loading.value.loading.code,null);
  assert.deepEqual(loading.value.loading.games,[{eventKey:m.event.eventKey,state:'WAITING',code:'WINDOW_NOT_DEFINED',counts:{ready:0,loading:0,waiting:1,failed:0,finished:0},reason:null}]);
  assert.deepEqual(loading.value.loading.selections,[{selectionId:m.selectionId,eventKey:m.event.eventKey,mediaId:loading.value.loading.selections[0].mediaId,gameId:loading.value.loading.selections[0].gameId,state:'WAITING',code:'WINDOW_NOT_DEFINED',loadingNow:false}]);
  assert.match(loading.value.loading.selections[0].mediaId,/^sel-[a-f0-9]{40}$/,'the playback id, never a path or label');
  assert.match(loading.value.loading.selections[0].gameId,/^game-[a-f0-9]{40}$/,'the id the start route takes');
  const review=keep(await s.post(p,'/game-day/api/source/review',{identityTuple:tupleBody}));
  assert.deepEqual(review.value.approval,{read:true,code:null,revision:0,record:null});
  const stale=keep(await s.post(p,'/game-day/api/source/approve',{identityTuple:tupleBody,inspectionRevision:'0'.repeat(64),productionWindow:win}));
  assert.equal(stale.status,409);assert.equal(stale.value.code,'APPROVAL_INSPECTION_STALE');
  const backwards=keep(await s.post(p,'/game-day/api/source/approve',{identityTuple:tupleBody,inspectionRevision:review.value.inspection.revision,productionWindow:{...win,start:win.end,end:win.start}}));
  assert.equal(backwards.status,400);assert.equal(backwards.value.code,'APPROVAL_WINDOW_INVALID');
  const approved=keep(await s.post(p,'/game-day/api/source/approve',{identityTuple:tupleBody,inspectionRevision:review.value.inspection.revision,productionWindow:win}));
  assert.equal(approved.status,200,approved.text);
  assert.deepEqual(approved.value,{ok:true,ready:false,changed:true,revision:1,approval:{productionWindow:{start:'2026-10-23T23:00:00.000Z',end:'2026-10-24T04:45:00.000Z',prewarmMinutes:20},current:true,offlinePinned:false}});
  const status=keep(await s.request('/game-day/api/source/status',{headers:{Cookie:p.cookie}}));
  assert.equal(status.value.status.approvals.read,true);assert.equal(status.value.status.approvals.revision,1);assert.equal(status.value.status.ready,false);
  assert.deepEqual(keep(await s.post(p,'/game-day/api/source/review',{identityTuple:tupleBody})).value.approval.record,approved.value.approval);
  // The approval is now the one selection playback can prepare (item 4d).
  const events=keep(await s.request('/game-day/api/events',{headers:{Cookie:p.cookie}}));
  assert.equal(events.status,200,events.text);assert.equal(events.value.events.length,1);assert.match(events.value.events[0].eventId,/^game-[a-f0-9]{40}$/);
  const revoked=keep(await s.post(p,'/game-day/api/source/revoke',{identityTuple:tupleBody}));
  assert.equal(revoked.status,200);assert.deepEqual(revoked.value,{ok:true,ready:false,changed:true,revision:2,approval:null});
  assert.equal((await createExchangeApprovalStore().open(raw.source.approvalDirectory,raw.source.approvalStoreId)).approvals.length,0,'the store holds the revocation');
  assert.deepEqual(keep(await s.request('/game-day/api/events',{headers:{Cookie:p.cookie}})).value,{ok:true,events:[]},'a revoked selection leaves the list');
  for(const r of responses)noPaths(r,f);
});

// Item 4d over real HTTP: an approved selection is prepared, started, played
// and stopped through the ordinary playback routes. The runtime is a trusted
// synthetic one (no Caspar here); it receives the service's own driver.
test('a source machine prepares, starts and stops an approved selection over HTTP',async t=>{
  const {createExchangeApprovalStore}=require('../scripts/lib/exchange-approval-store.cjs');
  const {isExchangePreparedMedia}=require('../scripts/lib/exchange-source-provider.cjs');
  const f=await fixture(t),m=source();await f.publish(m);
  const file=await machineFile(f),raw=JSON.parse(await fs.readFile(file,'utf8'));
  await fs.mkdir(path.dirname(raw.source.approvalDirectory),{recursive:true});
  assert.equal((await createExchangeApprovalStore().initialize(raw.source.approvalDirectory,raw.source.approvalStoreId)).ok,true);
  const seen={profiles:[],actions:[],closes:0,fail:false};
  const runtimeFactory=async(profile,options)=>{
    assert.equal(isExchangePreparedMedia(options.preparedMedia,profile),true);seen.profiles.push(profile);
    if(seen.fail)throw Object.assign(Error('PROFILE_PATHS'),{code:'PROFILE_PATHS'});
    await options.preparedMedia.initial({privateRoots:options.privateRoots});
    let state='prepared';
    return{candidateAdmissionToken:()=>options.preparedMedia.admissionToken(),start:async()=>{state='ready';},close:async()=>{seen.closes++;state='closed';options.preparedMedia.close();},
      snapshot:()=>({preparing:false,state,ready:state==='ready',windowAllowed:false}),dispatch:async action=>{seen.actions.push(action);return{ok:true};}};
  };
  assert.throws(()=>createGameDayWeb({port:1,appRoot:f.parent,runtimeFactory:'no',machineFile:file}),{code:'APP_CONFIG_INVALID'});
  assert.throws(()=>createGameDayWeb({port:1,appRoot:f.parent,runtimeFactory,sourceService:{}}),{code:'APP_CONFIG_INVALID'});
  const s=await serve(t,()=>({appRoot:f.parent,machineFile:file,configFile:path.join(f.parent,'config','spx.json'),runtimeFactory}));
  const p=await s.page(),responses=[];const keep=r=>{responses.push(r.text);return r;};
  const tupleBody=[...m.identityTuple],win={start:'2026-10-23T18:00:00-05:00',end:'2026-10-23T23:45:00-05:00',prewarmMinutes:20};
  assert.equal(keep(await s.post(p,'/game-day/api/source/refresh',{})).status,200,'the catalog says each button\'s output');
  const review=keep(await s.post(p,'/game-day/api/source/review',{identityTuple:tupleBody}));
  assert.equal(keep(await s.post(p,'/game-day/api/source/approve',{identityTuple:tupleBody,inspectionRevision:review.value.inspection.revision,productionWindow:win})).status,200);
  const events=keep(await s.request('/game-day/api/events',{headers:{Cookie:p.cookie}})),id=events.value.events[0].eventId;
  const request=async extra=>{const st=(await s.request('/game-day/api/state',{headers:{Cookie:p.cookie}})).value.state;return{expectedEventId:st.expectedEventId,expectedSelection:st.expectedSelection,...extra};};
  // A runtime that cannot be built is a plain preparation failure.
  seen.fail=true;const failed=keep(await s.post(p,'/game-day/api/prepare',await request({eventId:id})));
  assert.equal(failed.status,422);assert.equal(failed.value.code,'PREPARE_FAILED');seen.fail=false;
  const prepared=keep(await s.post(p,'/game-day/api/prepare',await request({eventId:id})));
  assert.equal(prepared.status,200,prepared.text);
  const profile=seen.profiles.at(-1);assert.deepEqual(profile.media.identityTuple,tupleBody);assert.equal(profile.productionWindow.prewarmMinutes,20);
  assert.equal(profile.caspar.runtimeDir,path.join(raw.runtimeRoot,id,'output-1'));assert.equal(profile.media.cacheDir,raw.cacheRoot);
  const activated=keep(await s.post(p,'/game-day/api/activate',await request({candidateId:prepared.value.candidateId})));
  assert.equal(activated.status,200,activated.text);
  const state=keep(await s.request('/game-day/api/state',{headers:{Cookie:p.cookie}})).value.state;
  assert.equal(state.state,'active');assert.equal(state.active.eventId,id);assert.equal(state.active.runtime.ready,true);
  assert.equal(state.receiverVerified,false);assert.equal(state.boardVerified,false);
  assert.equal(keep(await s.post(p,'/game-day/api/command',await request({action:'next'}))).status,200);
  assert.equal(keep(await s.post(p,'/game-day/api/command',await request({action:'stop'}))).status,200);
  assert.deepEqual(seen.actions,['next','stop']);
  // A source route for preparation still does not exist: playback uses the ordinary routes.
  assert.equal((await s.post(p,'/game-day/api/source/prepare',{})).status,404);
  for(const r of responses)noPaths(r,f);
  // Close stops the runtime first, then frees the provider for a new adapter.
  await s.stop();assert.equal(seen.closes,1);
  const again=await serve(t,()=>({appRoot:f.parent,machineFile:file,configFile:path.join(f.parent,'config','spx.json'),runtimeFactory}));
  const p2=await again.page();assert.equal(p2.response.status,200);
  assert.equal((await again.request('/game-day/api/events',{headers:{Cookie:p2.cookie}})).value.events[0].eventId,id,'the same id after a restart');
});

test('Q-157: Update now from the tray (this PC, exact Origin) and from Game Day (page token) asks the look, and answers its code only',async t=>{
  const f=await fixture(t),m=source();await f.publish(m);
  const file=await machineFile(f),pressed=[];let answer={code:'UPDATE_ASK_GAME_SOON',offered:'1.4.3',installed:'1.4.2',mode:'safe'},hold=null;
  const startLook=()=>({status:()=>({code:'UPDATE_NOT_LOOKED'}),close:async()=>{},updateNow:async options=>{pressed.push(options);if(hold)await hold;return answer;}});
  const s=await serve(t,()=>({appRoot:f.parent,machineFile:file,configFile:path.join(f.parent,'config','spx.json'),startLook,updateNowWaitMs:200}));
  const p=await s.page();assert.equal(p.response.status,200);
  assert.match((await s.request('/game-day/settings',{headers:{Cookie:p.cookie}})).text,/<button id="update-now"[^>]*>Update now<\/button>/,'Settings has Update now on this PC');
  const tray=(json,headers={})=>s.request('/game-day/internal/update-now',{method:'POST',json,headers:{Origin:s.origin,...headers}});
  const asked=await tray({confirmed:false});
  assert.equal(asked.status,200);assert.deepEqual(asked.value,{ok:true,update:{code:'UPDATE_ASK_GAME_SOON',offered:'1.4.3'}});
  assert.equal(asked.headers['set-cookie'],undefined);
  answer={code:'UPDATE_INSTALLING',offered:'1.4.3',mode:'safe'};
  assert.deepEqual((await tray({confirmed:true})).value.update,{code:'UPDATE_INSTALLING',offered:'1.4.3'});
  assert.deepEqual(pressed,[{confirmed:false},{confirmed:true}]);
  answer={code:'UPDATE_WAIT_GAME_ON',offered:'1.4.3'};
  assert.deepEqual((await s.post(p,'/game-day/api/update-now',{confirmed:true})).value,{ok:true,update:{code:'UPDATE_WAIT_GAME_ON',offered:'1.4.3'}});
  assert.equal(pressed.length,3);
  for(const json of [{},{confirmed:'yes'},{confirmed:true,extra:1},[]])assert.equal((await tray(json)).status,400,JSON.stringify(json));
  assert.equal((await s.post(p,'/game-day/api/update-now',{confirmed:1})).status,400);
  assert.equal((await s.request('/game-day/internal/update-now',{method:'POST',json:{confirmed:true}})).status,403,'no Origin');
  assert.equal((await tray({confirmed:true},{Origin:'https://foreign.invalid'})).status,403);
  assert.equal((await tray({confirmed:true},{'Sec-Fetch-Site':'cross-site'})).status,403);
  assert.equal((await s.request('/game-day/internal/update-now',{method:'POST',headers:{Origin:s.origin,'Content-Type':'text/plain'}})).status,415);
  assert.equal((await s.request('/game-day/internal/update-now')).status,405);
  assert.equal((await s.post(p,'/game-day/api/update-now',{confirmed:true},{'X-PiRaiders-CSRF':'f'.repeat(64)})).status,403,'the page needs its token');
  assert.equal(pressed.length,3,'nothing refused reached the look');
  answer={code:'C:\\private\\path',offered:'../x'};
  assert.deepEqual((await tray({confirmed:false})).value.update,{code:'UPDATE_LOOK_FAILED',offered:null},'never anything but a code and a version');
  hold=new Promise(()=>{});
  assert.deepEqual((await tray({confirmed:false})).value.update,{code:'UPDATE_NOW_WAITING',offered:null},'a look still deciding answers waiting');
  await s.web.close();
  assert.equal((await tray({confirmed:false})).value.code,'CLOSED');
  assert.throws(()=>createGameDayWeb({port:1,appRoot:f.parent,machineFile:file,updateNowWaitMs:0}),{code:'APP_CONFIG_INVALID'});
});

function updateLookStandIn(answer=async()=>({code:'UPDATE_NONE',offered:'1.4.3'})){
  const pressed=[],made=[];
  const startLook=()=>{const look={status:()=>({code:'UPDATE_NOT_LOOKED'}),close:async()=>{},updateNow:options=>{pressed.push(options);return answer(options);}};made.push(look);return look;};
  return{pressed,made,startLook};
}
function relay(web,{url,method='POST',headers={},socket,mark=true}){
  return new Promise((resolve,reject)=>{
    const lower=Object.fromEntries(Object.entries(headers).map(([k,v])=>[k.toLowerCase(),v]));
    const req=Object.setPrototypeOf({url,originalUrl:url,method,headers:lower,rawHeaders:Object.entries(headers).flat(),socket},express.request);
    const res={set(){return this;},setHeader(){},getHeader(){},status(status){this.statusCode=status;return this;},json(value){resolve({status:this.statusCode,value});}};
    const routed=()=>web.router.handle(req,res,error=>error?reject(error):resolve({passed:true}));
    if(mark)web.guard(req,res,routed);else routed();
  });
}

test('Q-157: the tray route answers only over 127.0.0.1, and only behind the guard',async t=>{
  const f=await fixture(t),m=source();await f.publish(m);
  const file=await machineFile(f),look=updateLookStandIn();
  const s=await serve(t,()=>({appRoot:f.parent,machineFile:file,configFile:path.join(f.parent,'config','spx.json'),startLook:look.startLook}));
  const host=new URL(s.origin).host,url='/game-day/internal/update-now';
  assert.equal((await s.request(url,{method:'POST',json:{confirmed:false},headers:{Origin:s.origin}})).status,200,'this PC over 127.0.0.1 is answered');
  const headers={Host:host,Origin:s.origin,'Content-Type':'application/json'};
  for(const local of ['::1','127.0.0.2']){
    const relayed=await relay(s.web,{url,headers,socket:{remoteAddress:'127.0.0.1',localAddress:local}});
    assert.deepEqual(relayed,{status:403,value:{ok:false,code:'LOCAL_ONLY'}},'a loopback peer on another local address: '+local);
  }
  const unguarded=await relay(s.web,{url,headers,socket:{remoteAddress:'127.0.0.1',localAddress:'127.0.0.1'},mark:false});
  assert.deepEqual(unguarded,{passed:true},'a request the guard never saw is not this route\'s');
  assert.equal(look.pressed.length,1,'nothing relayed reached the look');
});

test('Q-157: the tray route reads at most 256 bytes of plain JSON: a longer or compressed body is refused unread',async t=>{
  const f=await fixture(t),m=source();await f.publish(m);
  const file=await machineFile(f),look=updateLookStandIn();
  const s=await serve(t,()=>({appRoot:f.parent,machineFile:file,configFile:path.join(f.parent,'config','spx.json'),startLook:look.startLook}));
  const post=(raw,more={})=>s.request('/game-day/internal/update-now',{method:'POST',raw,headers:{Origin:s.origin,'Content-Type':'application/json',...more}});
  const padded=n=>'{"confirmed":false}'+' '.repeat(n-19);
  assert.equal((await post(padded(256))).status,200,'256 bytes are read');
  const long=await post(padded(257));
  assert.equal(long.status,413);assert.deepEqual(long.value,{ok:false,code:'INVALID_JSON'});
  const zipped=await post(require('node:zlib').gzipSync('{"confirmed":false}'),{'Content-Encoding':'gzip'});
  assert.equal(zipped.status,415);assert.deepEqual(zipped.value,{ok:false,code:'INVALID_JSON'});
  assert.equal(look.pressed.length,1,'only the 256-byte body reached the look');
});

test('Q-157: a look that fails answers UPDATE_LOOK_FAILED, path-free; each press\'s wait is cleared once answered',async t=>{
  const f=await fixture(t),m=source();await f.publish(m);
  let fail=null;
  const file=await machineFile(f),look=updateLookStandIn(()=>{if(fail==='sync')throw Error(f.parent);if(fail==='reject')return Promise.reject(Error(f.parent));return Promise.resolve({code:'UPDATE_NONE',offered:'1.4.3'});});
  const WAIT=4321,s=await serve(t,()=>({appRoot:f.parent,machineFile:file,configFile:path.join(f.parent,'config','spx.json'),startLook:look.startLook,updateNowWaitMs:WAIT}));
  const tray=()=>s.request('/game-day/internal/update-now',{method:'POST',json:{confirmed:false},headers:{Origin:s.origin}});
  const p=await s.page();
  for(const how of ['reject','sync']){
    fail=how;
    const failed=await tray();
    assert.equal(failed.status,503,how);assert.deepEqual(failed.value,{ok:false,code:'UPDATE_LOOK_FAILED'});noPaths(failed.text,f);
    const page=await s.post(p,'/game-day/api/update-now',{confirmed:false});
    assert.equal(page.status,503,how);assert.deepEqual(page.value,{ok:false,code:'UPDATE_LOOK_FAILED'});
  }
  fail=null;
  const made=[],cleared=new Set(),{setTimeout:set,clearTimeout:clear}=globalThis;
  globalThis.setTimeout=(fn,ms,...rest)=>{const handle=set(fn,ms,...rest);if(ms===WAIT)made.push(handle);return handle;};
  globalThis.clearTimeout=handle=>{cleared.add(handle);return clear(handle);};
  try{
    assert.equal((await tray()).value.update.code,'UPDATE_NONE');
    fail='reject';assert.equal((await tray()).status,503);
  }finally{globalThis.setTimeout=set;globalThis.clearTimeout=clear;}
  assert.equal(made.length,2,'one wait per press');
  for(const handle of made)assert.ok(cleared.has(handle),'the wait is cleared when the look answers first');
});

test('Q-157: a web closed while the machine file loads starts no update look',async t=>{
  const f=await fixture(t),m=source();await f.publish(m);
  const file=await machineFile(f),look=updateLookStandIn();
  const s=await serve(t,()=>({appRoot:f.parent,machineFile:file,configFile:path.join(f.parent,'config','spx.json'),startLook:look.startLook}));
  const closing=s.web.close();
  const late=await s.request('/game-day/internal/update-now',{method:'POST',json:{confirmed:false},headers:{Origin:s.origin}});
  assert.equal(late.status,503);assert.equal(late.value.code,'CLOSED');
  await closing;
  assert.equal(look.made.length,0,'no look started after the close');
  assert.equal(s.web.updateState(),null);
});

test('Q-157: Game Day on a listed computer has no Update now; on this PC it has',async t=>{
  const f=await fixture(t),m=source();await f.publish(m);
  const file=await machineFile(f,{remoteGameDay:{allowedAddresses:['127.0.0.2']}}),look=updateLookStandIn();
  const store=new session.MemoryStore(),sid=crypto.randomBytes(24).toString('hex');
  await new Promise((resolve,reject)=>store.set(sid,{cookie:{originalMaxAge:null,expires:null,httpOnly:true,path:'/'},user:'operator'},e=>e?reject(e):resolve()));
  const cookie='connect.sid='+encodeURIComponent('s:'+require('cookie-signature').sign(sid,'synthetic-source-web'));
  const s=await serve(t,()=>({appRoot:f.parent,machineFile:file,configFile:path.join(f.parent,'config','spx.json'),startLook:look.startLook}),{username:'operator',password:'hashed-existing-policy',store});
  const here=await s.page({headers:{Cookie:cookie}});
  assert.equal(here.response.status,200);const hereSettings=await s.request('/game-day/settings',{headers:{Cookie:cookie}});
  assert.equal(hereSettings.status,200);assert.match(hereSettings.text,/id="update-section"/);assert.match(hereSettings.text,/<button id="update-now"/);
  const remote=await s.page({from:'127.0.0.2',headers:{Cookie:cookie}});
  assert.equal(remote.response.status,200,remote.response.text);assert.match(remote.response.text,/id="tray-heading"/,'the listed computer gets Game Day');
  const remoteSettings=await s.request('/game-day/settings',{from:'127.0.0.2',headers:{Cookie:cookie}});
  assert.equal(remoteSettings.status,200,remoteSettings.text);assert.match(remoteSettings.text,/id="update-heading"/,'the listed computer gets Settings');
  for(const text of [remote.response.text,remoteSettings.text])assert.doesNotMatch(text,/id="update-(section|now|ask|yes|no)"/,'and no Update now');
  assert.equal(look.pressed.length,0);
});

test('Q-165: both machine kinds keep his output moves beside their runtime folders',async t=>{
  const managers=require('../scripts/lib/game-day-manager.cjs'),webFile=require.resolve('../scripts/lib/game-day-web.cjs'),original=managers.createGameDayManager,cached=require.cache[webFile];
  t.after(()=>{managers.createGameDayManager=original;require.cache[webFile]=cached;});
  let made=null;managers.createGameDayManager=options=>made=original(options);delete require.cache[webFile];
  const {createGameDayWeb:create}=require(webFile);
  for(const kind of ['source','local']){
    const f=await fixture(t),file=await machineFile(f),raw=JSON.parse(await fs.readFile(file,'utf8'));
    if(kind==='local'){delete raw.source;await fs.writeFile(file,JSON.stringify(raw));}
    made=null;const s=await serve(t,()=>({create,appRoot:f.parent,machineFile:file,configFile:path.join(f.parent,'config','spx.json')}));
    assert.equal((await s.request('/game-day/api/state')).status,200,kind);
    assert.equal((await made.moveItem({eventId:'game-one',itemId:'game-one',output:3})).ok,true,kind);
    assert.deepEqual(JSON.parse(await fs.readFile(path.join(raw.runtimeRoot,'output-moves.json'),'utf8')).games,[{game:'game-one',moves:[{item:'game-one',output:3}]}],kind);
    await s.stop();
  }
});

test('the Library lists what is on this PC with its coming games, serves its pictures here only, and names no path or id on the way',async t=>{
  const {stageExchangeSnapshot}=require('../scripts/lib/exchange-snapshot.cjs'),{createExchangeApprovalStore}=require('../scripts/lib/exchange-approval-store.cjs');
  const f=await fixture(t),m=source();await f.publish(m);await stageExchangeSnapshot({sourceRoot:f.config.sourceRoot,cacheDir:f.config.cacheDir,manifest:copy(m)});
  const file=await machineFile(f),s=await serve(t,()=>({appRoot:f.parent,machineFile:file,configFile:path.join(f.parent,'config','spx.json')}));
  const p=await s.page(),get=(url,extra={})=>s.request(url,{headers:{Cookie:p.cookie,...extra}});
  assert.match((await get('/game-day/library')).text,/<body data-page="library" data-mode="source">/);
  // No approval store yet: the media still shows, its games are not known.
  const before=await get('/game-day/api/library');assert.equal(before.status,200);noPaths(before.text,f);
  assert.deepEqual(before.value.library.media.map(({name,pictures,games})=>({name,pictures,games})),[{name:m.identityTuple[4],pictures:3,games:null}]);
  const {approvalDirectory,approvalStoreId}=JSON.parse(await fs.readFile(file,'utf8')).source;await fs.mkdir(path.dirname(approvalDirectory),{recursive:true});
  await createExchangeApprovalStore().initialize(approvalDirectory,approvalStoreId);
  assert.equal((await get('/game-day/api/library')).value.library.media[0].games,0);
  const id=before.value.library.media[0].id,picture='/game-day/library/'+id+'/1';
  const shown=await get(picture,{'Sec-Fetch-Site':'same-origin','Sec-Fetch-Mode':'no-cors','Sec-Fetch-Dest':'image'});
  assert.equal(shown.status,200);assert.match(shown.headers['content-type'],/^image\/(png|jpeg)$/);assert.equal(shown.headers['cache-control'],'no-store');
  assert.equal((await get(picture,{'Sec-Fetch-Site':'cross-site','Sec-Fetch-Dest':'image'})).value.code,'FETCH_DENIED','another site cannot show it');
  for(const url of ['/game-day/library/'+id+'/0','/game-day/library/'+id+'/9','/game-day/library/media-'+'0'.repeat(40)+'/1','/game-day/library/'+id.slice(6)+'/1'])assert.equal((await get(url)).status,404,url);
  assert.equal((await s.post(p,'/game-day/api/library',{})).status,404,'nothing to press');
  assert.equal((await get('/game-day/api/state')).value.state.state,'idle');
});

test('one game\'s media for Game Day: names, pictures, outputs and his moves, with no path and no key; the preview needs what the output holds now',async t=>{
  const {createExchangeApprovalStore}=require('../scripts/lib/exchange-approval-store.cjs');
  const f=await fixture(t),raw=source(),soon=hours=>{
    const at=Math.floor(Date.now()/1000)*1000+hours*3600000,zone=new Intl.DateTimeFormat('en-US',{timeZone:'America/Chicago',timeZoneName:'longOffset'}).formatToParts(at).find(part=>part.type==='timeZoneName').value.slice(3);
    return new Date(at+Number(zone.slice(0,3))*3600000).toISOString().slice(0,19)+zone;
  };
  raw.event.timing={timeZone:'America/Chicago',eventStartsAt:null,startSource:'missing',eventEndsAt:null,endSource:'missing',broadcastWindow:{startsAt:soon(24),endsAt:soon(30),startSource:'override',endSource:'override'},operatingWindow:null,unavailableReasons:[]};
  const m=seal(raw);await f.publish(m);const file=await machineFile(f),{approvalDirectory,approvalStoreId}=JSON.parse(await fs.readFile(file,'utf8')).source;
  await fs.mkdir(path.dirname(approvalDirectory),{recursive:true});await createExchangeApprovalStore().initialize(approvalDirectory,approvalStoreId);
  const s=await serve(t,()=>({appRoot:f.parent,machineFile:file,configFile:path.join(f.parent,'config','spx.json')})),p=await s.page(),get=url=>s.request(url,{headers:{Cookie:p.cookie}});
  assert.equal((await s.post(p,'/game-day/api/source/refresh',{})).status,200);
  let game=null;for(let n=0;n<200&&!game;n++){game=(await get('/game-day/api/source/loading')).value.loading.selections.find(row=>row.state==='READY')?.gameId;if(!game)await new Promise(done=>setTimeout(done,20));}
  assert.ok(game,'the game loaded by itself');
  const read=async()=>{const r=await get('/game-day/api/lineup/'+game);assert.equal(r.status,200,r.text);noPaths(r.text,f);for(const key of [m.identityTuple[1],m.identityTuple[2],...m.assets.map(asset=>asset.sha256)])assert.equal(r.text.includes(key),false,'no key: '+key);return r.value.lineup;};
  const first=await read();assert.equal(first.items.length,1);const [item]=first.items;
  assert.equal(item.name,m.identityTuple[4]);assert.equal(item.pictures,3);assert.equal(item.output,1);assert.equal(item.moved,false);assert.equal(item.state,'READY');
  const shown=await get('/game-day/library/'+item.media+'/1');assert.equal(shown.status,200,'its picture is the Library\'s');
  assert.equal((await s.post(p,'/game-day/api/move',{eventId:game,itemId:item.id,output:3})).status,200);
  assert.deepEqual((({output,moved})=>({output,moved}))((await read()).items[0]),{output:3,moved:true});
  assert.equal((await s.post(p,'/game-day/api/move',{eventId:game,itemId:item.id,output:null})).status,200);
  assert.deepEqual((({output,moved})=>({output,moved}))((await read()).items[0]),{output:null,moved:true});
  const refused=await s.post(p,'/game-day/api/start',{eventId:game,expectedEventId:null,expectedSelection:0});assert.equal(refused.status,422);assert.equal(refused.value.code,'LINEUP_EMPTY');
  for(const url of ['/game-day/api/lineup/media-none','/game-day/output/1/1/'+'0'.repeat(16),'/game-day/output/4/1/'+'0'.repeat(16),'/game-day/output/1/0/'+'0'.repeat(16)])assert.equal((await get(url)).status,404,url);
});
