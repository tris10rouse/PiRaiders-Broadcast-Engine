'use strict';
// BE-006 item 5c part 1: six distinct diagnostic states, one model and a
// read-only route. Real HTTP, the real view and the real source service on
// temporary synthetic folders; every identity, label and path is synthetic.
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs/promises'),path=require('node:path'),http=require('node:http'),crypto=require('node:crypto');
const express=require('express'),session=require('express-session'),exphbs=require('express-handlebars');
const {createGameDayWeb}=require('../scripts/lib/game-day-web.cjs');
const {diagnose,DIAGNOSTIC_STATES,NEVER_CLAIMED}=require('../scripts/lib/game-day-diagnostics.cjs');
const {fixture,source,copy}=require('./exchange-provider-fixtures.cjs');
const {selectionId}=require('../scripts/lib/exchange-fingerprints.cjs');
const VIEWS=path.join(__dirname,'..','views');
const SIX=['exchangeFolder','catalogSequence','approvals','prepared','renderer','ndiSender'];

const {switcherTable,sendersChange}=require('../scripts/lib/switcher-table.cjs');
async function machineFile(f){
  await fs.mkdir(path.join(f.parent,'config'),{recursive:true});await fs.writeFile(path.join(f.parent,'config','spx.json'),'{}');
  const raw={schemaVersion:1,spxConfigFile:'config/spx.json',catalogDirectory:path.join(f.parent,'catalog'),
    mediaRoot:f.config.sourceRoot,cacheRoot:f.config.cacheDir,runtimeRoot:path.join(f.parent,'runtime'),
    caspar:{executable:path.join(f.parent,'components','casparcg.exe'),cwd:path.join(f.parent,'components')},output:{type:'none'},
    rossTalk:{host:'127.0.0.1',port:7788,allowedSenders:['127.0.0.1'],commandMap:{1:'launch',8:'stop'}},
    source:{providerId:'approved-feed',journalDirectory:f.config.journalDir,journalStoreId:f.config.storeId,
      approvalDirectory:path.join(f.parent,'private','approvals'),approvalStoreId:crypto.randomUUID(),
      expectedCanonicalRoot:f.config.sourceRoot,binding:copy(f.config.binding)}};
  const file=path.join(f.parent,'machine-'+crypto.randomUUID()+'.json');await fs.writeFile(file,JSON.stringify(raw));return{file,raw};
}
async function serve(t,options,{username='',password=''}={}){
  const prior=global.config;global.config={general:{username,password}};
  const app=express();app.engine('handlebars',exphbs.engine({extname:'.handlebars'}));app.set('view engine','handlebars');app.set('views',VIEWS);
  const server=http.createServer(app);await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
  const port=server.address().port,origin='http://127.0.0.1:'+port;
  const web=createGameDayWeb({port,...options});
  app.use(web.guard);app.use(session({secret:'synthetic-diagnostics',resave:false,saveUninitialized:false}));app.use(web.router);
  let stopped=false;const stop=async()=>{if(stopped)return;stopped=true;await web.close();await new Promise(resolve=>server.close(resolve));global.config=prior;};
  t.after(stop);
  function request(url,{method='GET',headers={},json}={}){return new Promise((resolve,reject)=>{const req=http.request({hostname:'127.0.0.1',port,path:url,method,agent:false,
    headers:{Host:'127.0.0.1:'+port,...(json===undefined?{}:{'Content-Type':'application/json'}),...headers}},res=>{const chunks=[];res.on('data',c=>chunks.push(c));
    res.on('end',()=>{const text=Buffer.concat(chunks).toString();let value;try{value=JSON.parse(text);}catch{}resolve({status:res.statusCode,text,value,headers:res.headers});});});
    req.on('error',reject);req.end(json===undefined?undefined:JSON.stringify(json));});}
  async function page(){const response=await request('/game-day'),match=/name="piraiders-csrf" content="([a-f0-9]{64})"/.exec(response.text);
    return{response,token:match?.[1],cookie:response.headers['set-cookie']?.[0].split(';')[0]};}
  const post=(p,url,json)=>request(url,{method:'POST',json,headers:{Origin:origin,Cookie:p.cookie,'X-PiRaiders-CSRF':p.token,'Sec-Fetch-Site':'same-origin','Sec-Fetch-Mode':'cors','Sec-Fetch-Dest':'empty'}});
  return{request,page,post,stop};
}
function states(value){return Object.fromEntries(SIX.map(k=>[k,value.states[k].state]));}
function noPaths(text,f){for(const p of [f.parent,f.config.sourceRoot,f.config.cacheDir,f.config.journalDir])assert.equal(text.includes(p)||text.includes(JSON.stringify(p).slice(1,-1)),false,'no private path in a diagnostics answer');}
function onlySix(value){
  assert.deepEqual(Object.keys(value.states),SIX,'exactly six states, in order');assert.deepEqual([...DIAGNOSTIC_STATES],SIX);
  assert.deepEqual([...value.neverClaimed],['sourceDiscovered','receiverConnected','boardInputSelected','onAir']);
  assert.equal(value.ready,false);
  // No field anywhere implies on air, a receiver or the board.
  const text=JSON.stringify({...value,neverClaimed:undefined});
  assert.doesNotMatch(text,/air|receiver|board|discovered|verified/i);
}

// Fakes shaped like the real service status and manager snapshot.
function fakeSource({root=null,catalog={available:true,catalog:{catalogSequence:7}},approvals={read:true,code:null,closed:false},catalogCode=null}={}){
  return{rootState:async()=>typeof root==='function'?root():({code:root}),catalogState:()=>catalog,
    status:()=>({catalog:{available:catalog.available,code:catalogCode},approvals})};
}
function runtime(extra){return{state:'ready',ready:true,output:'ndi',lastError:null,...extra};}
function fakeManager({candidate=null,active=null,preparing=false,operation=null}={}){return{snapshot:()=>({candidate,active,preparing,operation})};}

test('each state comes from its own input and never merges with another',async()=>{
  const all=await diagnose({source:fakeSource(),manager:fakeManager({candidate:{cleanup:'open'},active:{cleanup:'open',runtime:runtime()}})});
  onlySix(all);assert.equal(all.mode,'source');
  assert.deepEqual(states(all),{exchangeFolder:'reachable',catalogSequence:'read',approvals:'readable',prepared:'prepared',renderer:'acknowledged',ndiSender:'running'});
  assert.equal(all.states.catalogSequence.sequence,7);
  for(const k of SIX)assert.equal(all.states[k].code,null);
  // Exchange folder: its own codes only.
  assert.deepEqual((await diagnose({source:fakeSource({root:'SOURCE_UNAVAILABLE'})})).states.exchangeFolder,{state:'unreachable',code:'SOURCE_UNAVAILABLE'});
  assert.deepEqual((await diagnose({source:fakeSource({root:'SOURCE_ROOT_MISMATCH'})})).states.exchangeFolder,{state:'mismatch',code:'SOURCE_ROOT_MISMATCH'});
  assert.deepEqual((await diagnose({source:fakeSource({root:()=>{throw Error('C:\\private\\root');}})})).states.exchangeFolder,{state:'unknown',code:'STATE_UNAVAILABLE'});
  // A folder gone does not change the catalog or approvals states, and back.
  const gone=await diagnose({source:fakeSource({root:'SOURCE_UNAVAILABLE'})});
  assert.deepEqual([gone.states.catalogSequence.state,gone.states.approvals.state],['read','readable']);
  // Catalog sequence: read only with an available catalog and an integer sequence.
  assert.deepEqual((await diagnose({source:fakeSource({catalog:{available:false,catalog:null},catalogCode:'CATALOG_NOT_READ'})})).states.catalogSequence,{state:'unavailable',code:'CATALOG_NOT_READ',sequence:null});
  assert.equal((await diagnose({source:fakeSource({catalog:{available:true,catalog:{catalogSequence:'7'}}})})).states.catalogSequence.state,'unavailable');
  // Q-082: the set-aside count beside the sequence; 0 when none; nothing when unavailable.
  const aside=[{eventKey:'EVENT-A',code:'EVENT_BOARD_MISMATCH'},{eventKey:'EVENT-B',code:'EVENT_HEADER_CONFLICT'}];
  assert.deepEqual((await diagnose({source:fakeSource({catalog:{available:true,catalog:{catalogSequence:7,setAside:aside}}})})).states.catalogSequence,{state:'read',code:null,sequence:7,setAside:2});
  assert.deepEqual((await diagnose({source:fakeSource({catalog:{available:true,catalog:{catalogSequence:7,setAside:[]}}})})).states.catalogSequence,{state:'read',code:null,sequence:7,setAside:0});
  assert.equal(Object.hasOwn((await diagnose({source:fakeSource({catalog:{available:false,catalog:null}})})).states.catalogSequence,'setAside'),false);
  // Approvals: readable, unreadable with its code, or not read yet.
  assert.deepEqual((await diagnose({source:fakeSource({approvals:{read:false,code:'APPROVAL_STORE_CORRUPT',closed:false}})})).states.approvals,{state:'unreadable',code:'APPROVAL_STORE_CORRUPT'});
  assert.deepEqual((await diagnose({source:fakeSource({approvals:{read:false,code:null,closed:false}})})).states.approvals,{state:'not-read',code:null});
  assert.deepEqual((await diagnose({source:fakeSource({approvals:{read:false,code:'APPROVAL_NOT_READ',closed:false}})})).states.approvals,{state:'not-read',code:'APPROVAL_NOT_READ'});
  assert.deepEqual((await diagnose({source:fakeSource({approvals:{read:false,code:'APPROVAL_ROLLBACK',closed:false}})})).states.approvals,{state:'unreadable',code:'APPROVAL_ROLLBACK'});
  // A code that is not a code never reaches the answer.
  assert.deepEqual((await diagnose({source:fakeSource({approvals:{read:false,code:'C:\\private\\x',closed:false}})})).states.approvals,{state:'unreadable',code:'STATE_UNAVAILABLE'});
  // Prepared is the candidate only; an active event is not "prepared".
  assert.equal((await diagnose({manager:fakeManager({active:{cleanup:'open',runtime:runtime()}})})).states.prepared.state,'none');
  assert.equal((await diagnose({manager:fakeManager({preparing:true})})).states.prepared.state,'preparing');
  assert.deepEqual((await diagnose({manager:fakeManager({candidate:{cleanup:'failed'}})})).states.prepared,{state:'cleanup',code:'CLOSE_FAILED'});
  // Renderer acknowledged is not NDI running: an event outside its window, or with no output.
  const waiting=await diagnose({manager:fakeManager({active:{cleanup:'open',runtime:runtime({state:'waiting',ready:false})}})});
  assert.deepEqual([waiting.states.renderer.state,waiting.states.ndiSender.state],['waiting','not-running']);
  const noOutput=await diagnose({manager:fakeManager({active:{cleanup:'open',runtime:runtime({output:'none'})}})});
  assert.deepEqual([noOutput.states.renderer.state,noOutput.states.ndiSender.state],['acknowledged','not-configured']);
  const starting=await diagnose({manager:fakeManager({active:{cleanup:'open',runtime:runtime({state:'starting',ready:false})}})});
  assert.deepEqual([starting.states.renderer.state,starting.states.ndiSender.state],['waiting','starting']);
  // A runtime that says ready without being in its ready state is not running.
  assert.equal((await diagnose({manager:fakeManager({active:{cleanup:'open',runtime:runtime({state:'waiting',ready:true})}})})).states.ndiSender.state,'not-running');
  const closing=await diagnose({manager:fakeManager({active:{cleanup:'closing',runtime:runtime()}})});
  assert.deepEqual([closing.states.renderer.state,closing.states.ndiSender.state],['not-active','not-running']);
  // A local machine has no exchange states; a failing manager is unknown, not idle.
  const local=await diagnose({manager:{snapshot:()=>{throw Error('C:\\private\\boom');}}});
  assert.equal(local.mode,'local');onlySix(local);
  assert.deepEqual(states(local),{exchangeFolder:'not-used',catalogSequence:'not-used',approvals:'not-used',prepared:'unknown',renderer:'unknown',ndiSender:'unknown'});
  assert.equal(local.states.renderer.code,'STATE_UNAVAILABLE');assert.doesNotMatch(JSON.stringify(local),/private/);
  assert.equal((await diagnose({source:fakeSource()})).states.renderer.code,'SOURCE_PLAYBACK_NOT_READY','no manager is its own code');
  assert.deepEqual([...NEVER_CLAIMED],['sourceDiscovered','receiverConnected','boardInputSelected','onAir']);
});

// Q-098 (Q-085 part 5): beside the six states, what this PC loaded by itself:
// games per load state and each code that holds games back with its reason.
// Counts and codes only, never an event key; the six states are unchanged.
test('the loading summary: games per state, each could-not-load code with its reason and count, never a game',async()=>{
  const c=(o={})=>({ready:0,loading:0,waiting:0,failed:0,finished:0,...o});
  const games=[{eventKey:'EVENT-SECRET-1',state:'READY',code:null,counts:c({ready:1})},{eventKey:'EVENT-SECRET-2',state:'COULD_NOT_LOAD',code:'MEDIA_FILE_MISSING',counts:c({failed:1})},
    {eventKey:'EVENT-SECRET-3',state:'COULD_NOT_LOAD',code:'MEDIA_FILE_MISSING',counts:c({failed:1})},{eventKey:'EVENT-SECRET-4',state:'COULD_NOT_LOAD',code:'STORAGE_FULL',counts:c({failed:1})},
    {eventKey:'EVENT-SECRET-5',state:'COULD_NOT_LOAD',code:'C:\\private\\x',counts:c({failed:1})},{eventKey:'EVENT-SECRET-6',state:'WAITING',code:'MEDIA_INCOMPLETE',counts:c({waiting:1})},
    {eventKey:'EVENT-SECRET-7',state:'NO_MEDIA',code:null,counts:c()},{eventKey:'EVENT-SECRET-8',state:'FINISHED',code:'EVENT_FINISHED',counts:c({finished:1})},{eventKey:'EVENT-SECRET-9',state:'LOADING',code:null,counts:c({loading:1})}];
  const value=await diagnose({source:{...fakeSource(),loadingState:()=>({code:null,at:null,loading:true,games,selections:[]})}});
  onlySix(value);
  assert.deepEqual(JSON.parse(JSON.stringify(value.loading)),{state:'read',code:null,games:{ready:1,loading:1,waiting:1,couldNotLoad:4,noMedia:1,finished:1},
    couldNotLoad:[{code:'MEDIA_FILE_MISSING',reason:'file-missing',games:2},{code:'STATE_UNAVAILABLE',reason:'other',games:1},{code:'STORAGE_FULL',reason:'storage-full',games:1}]});
  assert.doesNotMatch(JSON.stringify(value),/EVENT-SECRET|private/,'no game and no path');
  // The pass's own code (the exchange folder gone) is kept beside the counts.
  assert.equal((await diagnose({source:{...fakeSource(),loadingState:()=>({code:'SOURCE_UNAVAILABLE',loading:false,games:[]})}})).loading.code,'SOURCE_UNAVAILABLE');
  // At most 16 codes, the ones holding back the most games first.
  const many=Array.from({length:20},(_,i)=>({eventKey:'E'+i,state:'COULD_NOT_LOAD',code:'CODE_'+String.fromCharCode(65+i),counts:c({failed:1})}));
  many.push({eventKey:'E-x',state:'COULD_NOT_LOAD',code:'CODE_T',counts:c({failed:1})});
  const capped=(await diagnose({source:{...fakeSource(),loadingState:()=>({code:null,loading:false,games:many})}})).loading;
  assert.equal(capped.couldNotLoad.length,16);assert.deepEqual({...capped.couldNotLoad[0]},{code:'CODE_T',reason:'other',games:2});assert.equal(capped.games.couldNotLoad,21);
  // Before the first pass, with loading off, without the function, when it throws, and in local mode.
  assert.deepEqual({...(await diagnose({source:{...fakeSource(),loadingState:()=>({code:'LOADING_NOT_RUN',loading:false,games:[]})}})).loading},{state:'not-run',code:'LOADING_NOT_RUN',games:null,couldNotLoad:[]});
  assert.equal((await diagnose({source:{...fakeSource(),loadingState:()=>({code:'LOADING_OFF',loading:false,games:[]})}})).loading.state,'off');
  assert.deepEqual({...(await diagnose({source:fakeSource()})).loading},{state:'unknown',code:'STATE_UNAVAILABLE',games:null,couldNotLoad:[]});
  assert.deepEqual({...(await diagnose({source:{...fakeSource(),loadingState:()=>{throw Error('C:\\private\\boom');}}})).loading},{state:'unknown',code:'STATE_UNAVAILABLE',games:null,couldNotLoad:[]});
  assert.equal((await diagnose({manager:fakeManager()})).loading.state,'not-used');
});

test('the route reads six path-free states on a source machine, through a folder that goes and comes back',async t=>{
  const {createExchangeApprovalStore}=require('../scripts/lib/exchange-approval-store.cjs');
  const f=await fixture(t),m=source();await f.publish(m);
  const {file,raw}=await machineFile(f);
  await fs.mkdir(path.dirname(raw.source.approvalDirectory),{recursive:true});
  assert.equal((await createExchangeApprovalStore().initialize(raw.source.approvalDirectory,raw.source.approvalStoreId)).ok,true);
  const runtimeFactory=async(profile,options)=>{
    await options.preparedMedia.initial({privateRoots:options.privateRoots});let state='prepared';
    return{candidateAdmissionToken:()=>options.preparedMedia.admissionToken(),start:async()=>{state='ready';},close:async()=>{state='closed';options.preparedMedia.close();},
      snapshot:()=>({preparing:false,state,ready:state==='ready',windowAllowed:false}),dispatch:async()=>({ok:true})};
  };
  const s=await serve(t,{appRoot:f.parent,machineFile:file,configFile:path.join(f.parent,'config','spx.json'),runtimeFactory});
  const p=await s.page(),answers=[];
  const read=async()=>{const r=await s.request('/game-day/api/diagnostics',{headers:{Cookie:p.cookie}});answers.push(r.text);assert.equal(r.status,200,r.text);assert.equal(r.value.ok,true);onlySix(r.value.diagnostics);return r.value.diagnostics;};
  let d=await read();assert.equal(d.mode,'source');
  assert.deepEqual(states(d),{exchangeFolder:'reachable',catalogSequence:'unavailable',approvals:'not-read',prepared:'none',renderer:'not-active',ndiSender:'not-running'});
  assert.equal(d.states.catalogSequence.code,'CATALOG_NOT_READ');
  assert.equal((await s.post(p,'/game-day/api/source/refresh',{})).status,200);
  d=await read();assert.equal(d.states.catalogSequence.state,'read');assert.ok(Number.isSafeInteger(d.states.catalogSequence.sequence));
  const status=(await s.request('/game-day/api/source/status',{headers:{Cookie:p.cookie}})).value;
  assert.equal(d.states.catalogSequence.sequence,status.catalog.catalog.catalogSequence,'the sequence the catalog was read at');
  // Approve, prepare and activate: approvals read, then prepared, then the renderer acknowledged.
  const tuple=[...m.identityTuple],win={start:'2026-10-23T18:00:00-05:00',end:'2026-10-23T23:45:00-05:00',prewarmMinutes:20};
  const review=await s.post(p,'/game-day/api/source/review',{identityTuple:tuple});
  assert.equal((await s.post(p,'/game-day/api/source/approve',{identityTuple:tuple,inspectionRevision:review.value.inspection.revision,productionWindow:win})).status,200);
  const id=(await s.request('/game-day/api/events',{headers:{Cookie:p.cookie}})).value.events[0].eventId;
  const body=async extra=>{const st=(await s.request('/game-day/api/state',{headers:{Cookie:p.cookie}})).value.state;return{expectedEventId:st.expectedEventId,expectedSelection:st.expectedSelection,...extra};};
  const prepared=await s.post(p,'/game-day/api/prepare',await body({eventId:id}));assert.equal(prepared.status,200,prepared.text);
  d=await read();assert.deepEqual([d.states.approvals.state,d.states.prepared.state,d.states.renderer.state],['readable','prepared','not-active']);
  assert.equal((await s.post(p,'/game-day/api/activate',await body({candidateId:prepared.value.candidateId}))).status,200);
  d=await read();
  assert.deepEqual(states(d),{exchangeFolder:'reachable',catalogSequence:'read',approvals:'readable',prepared:'none',renderer:'acknowledged',ndiSender:'not-configured'});
  // The exchange folder goes away: only that state changes; it comes back.
  const away=f.config.sourceRoot+'-away';await fs.rename(f.config.sourceRoot,away);
  d=await read();assert.deepEqual(d.states.exchangeFolder,{state:'unreachable',code:'SOURCE_UNAVAILABLE'});
  assert.deepEqual([d.states.catalogSequence.state,d.states.approvals.state,d.states.renderer.state],['read','readable','acknowledged']);
  await fs.rename(away,f.config.sourceRoot);
  d=await read();assert.deepEqual(d.states.exchangeFolder,{state:'reachable',code:null});
  // A file where the folder was is not a reachable folder (review, fence 77).
  await fs.rename(f.config.sourceRoot,away);await fs.writeFile(f.config.sourceRoot,'not a folder');
  d=await read();assert.deepEqual(d.states.exchangeFolder,{state:'unreachable',code:'SOURCE_UNAVAILABLE'});
  await fs.rm(f.config.sourceRoot);await fs.rename(away,f.config.sourceRoot);
  d=await read();assert.deepEqual(d.states.exchangeFolder,{state:'reachable',code:null});
  // A plain read: no POST, and login policy as for every Game Day route.
  assert.equal((await s.post(p,'/game-day/api/diagnostics',{})).status,404);
  for(const text of answers)noPaths(text,f);
});

// Q-082: the receipt's set-aside events reach the refresh answer, status and
// Diagnose by event key and fixed code only; a clean catalog counts 0.
test('the refresh answer, status and Diagnose carry the set-aside events, never a path, board or label',async t=>{
  const f=await fixture(t),m=source(),published=await f.publish(m);
  const good=published.catalog.events[0],bad=JSON.parse(JSON.stringify(good)),tuple=[m.identityTuple[0],'EVENT-BAD','','event','old'],id=selectionId(tuple);
  bad.eventKey='EVENT-BAD';bad.displayName='Synthetic set-aside game';bad.eventBoard={boardKey:'BOARD-SET-ASIDE',displayName:'Synthetic set-aside board'};
  bad.selections=[{...published.entry,selectionId:id,identityTuple:tuple,targetBoardKey:null,manifestState:'removed',displayLabel:'Synthetic old button',
    manifestPath:'selections/'+id+'/generations/'+published.entry.generation+'/manifest.json'}];
  await f.write('catalog.json',{...published.catalog,events:[good,bad]});
  const {file}=await machineFile(f);
  const s=await serve(t,{appRoot:f.parent,machineFile:file,configFile:path.join(f.parent,'config','spx.json')});
  const p=await s.page(),texts=[],get=async url=>{const r=await s.request(url,{headers:{Cookie:p.cookie}});texts.push(r.text);assert.equal(r.status,200,r.text);return r.value;};
  const want=[{eventKey:'EVENT-BAD',code:'EVENT_BOARD_MISMATCH'}];
  const refreshed=await s.post(p,'/game-day/api/source/refresh',{});texts.push(refreshed.text);assert.equal(refreshed.status,200,refreshed.text);
  assert.deepEqual(refreshed.value.catalog.setAside,want,'the refresh answer');assert.equal(refreshed.value.catalog.eventCount,1);
  const status=await get('/game-day/api/source/status');
  assert.deepEqual(status.catalog.catalog.setAside,want,'the status route');
  for(const item of status.catalog.catalog.setAside)assert.deepEqual(Object.keys(item),['eventKey','code'],'event key and fixed code only');
  const d=(await get('/game-day/api/diagnostics')).diagnostics;onlySix(d);
  assert.deepEqual(d.states.catalogSequence,{state:'read',code:null,sequence:published.catalog.catalogSequence,setAside:1});
  // Q-124: the route carries the icon's own state, so Diagnose says what the icon says.
  assert.deepEqual(d.tray,{state:'needs-you',code:'CATALOG_EVENTS_SET_ASIDE',gameOn:false});
  for(const text of texts){noPaths(text,f);assert.doesNotMatch(text,/Synthetic set-aside|Synthetic old button|BOARD-SET-ASIDE|selections\//);}
  // The bad event gone: a clean catalog sets nothing aside and counts 0.
  await f.write('catalog.json',{...published.catalog,catalogSequence:published.catalog.catalogSequence+1});
  assert.equal((await s.post(p,'/game-day/api/source/refresh',{})).status,200);
  assert.deepEqual((await get('/game-day/api/source/status')).catalog.catalog.setAside,[]);
  assert.equal((await get('/game-day/api/diagnostics')).diagnostics.states.catalogSequence.setAside,0);
});

test('the route on a local machine, on an injected service and behind the SPX login',async t=>{
  const root=path.join(__dirname,'..');
  const manager={snapshot:()=>({state:'idle',candidate:null,active:null,preparing:false,operation:null}),listEvents:async()=>({ok:true,events:[]}),prepare:async()=>({ok:true}),
    activate:async()=>({ok:true}),discardCandidate:async()=>({ok:true}),endDeadEvent:async()=>({ok:true}),dispatch:async()=>({ok:true}),close:()=>Promise.resolve({ok:true})};
  const s=await serve(t,{manager,appRoot:root});const p=await s.page();
  const local=(await s.request('/game-day/api/diagnostics',{headers:{Cookie:p.cookie}})).value.diagnostics;
  onlySix(local);assert.equal(local.mode,'local');
  assert.equal(local.caspar,null,'Q-020: an injected manager has no machine file, so which Caspar runs is not known');
  assert.deepEqual(states(local),{exchangeFolder:'not-used',catalogSequence:'not-used',approvals:'not-used',prepared:'none',renderer:'not-active',ndiSender:'not-running'});
  assert.deepEqual(local.tray,{state:'ready',code:'READY',gameOn:false},'Q-124: the icon\'s state beside the six');
  await s.stop();
  // An injected service alone has no manager and, without rootState, no folder answer.
  const service={refreshCatalog:async()=>({ok:false}),catalogState:()=>({available:false,catalog:null}),catalogEventsPage:()=>({}),catalogSelectionsPage:()=>({}),
    reviewSelection:async()=>({}),confirmSelection:async()=>({}),revokeSelection:async()=>({}),status:()=>({catalog:{available:false,code:'CATALOG_NOT_READ'},approvals:{read:false,code:null,closed:false}}),close:()=>{}};
  const fake=await serve(t,{sourceService:service,appRoot:root});const fp=await fake.page();
  const injected=(await fake.request('/game-day/api/diagnostics',{headers:{Cookie:fp.cookie}})).value.diagnostics;onlySix(injected);
  assert.deepEqual(states(injected),{exchangeFolder:'unknown',catalogSequence:'unavailable',approvals:'not-read',prepared:'unknown',renderer:'unknown',ndiSender:'unknown'});
  assert.equal(injected.states.prepared.code,'SOURCE_PLAYBACK_NOT_READY');
  assert.deepEqual(injected.tray,{state:'needs-you',code:'STATE_UNKNOWN',gameOn:false},'Q-124: never ready for what cannot be read');
  await fake.stop();
  const locked=await serve(t,{manager,appRoot:root},{username:'operator',password:'synthetic'});
  assert.deepEqual((await locked.request('/game-day/api/diagnostics')).value,{ok:false,code:'AUTH_REQUIRED'});
});

test('Q-132: Diagnostics counts the Send now marks the newest pass read, by fixed code only',async()=>{
  const sendNow={code:'SEND_NOW_READ',counting:1,ignored:[{code:'SEND_NOW_PRESSED_OUTSIDE_GAME',marks:2,eventKey:'EV-PRIVATE'},{code:'not a code',marks:1}]};
  const read=await diagnose({source:{...fakeSource(),acceptanceState:()=>({code:null,sendNow})}});
  assert.deepEqual(JSON.parse(JSON.stringify(read.sendNow)),{state:'read',code:'SEND_NOW_READ',counting:1,ignored:[{code:'SEND_NOW_PRESSED_OUTSIDE_GAME',marks:2}]});
  assert.doesNotMatch(JSON.stringify(read),/EV-PRIVATE/);
  const cases=[['no pass yet',{acceptanceState:()=>({code:'ACCEPTANCE_NOT_RUN'})},{state:'not-run',code:null}],
    ['acceptance off',{acceptanceState:()=>({code:'ACCEPTANCE_OFF'})},{state:'off',code:'ACCEPTANCE_OFF'}],
    ['no acceptance at all',{},{state:'unknown',code:'STATE_UNAVAILABLE'}],
    ['a throw',{acceptanceState:()=>{throw Error('x');}},{state:'unknown',code:'STATE_UNAVAILABLE'}],
    ['a bad count',{acceptanceState:()=>({sendNow:{code:'SEND_NOW_READ',counting:-1,ignored:[]}})},{state:'unknown',code:'STATE_UNAVAILABLE'}]];
  for(const [name,extra,want] of cases)
    assert.deepEqual({...(await diagnose({source:{...fakeSource(),...extra}})).sendNow,ignored:[]},{...want,counting:null,ignored:[]},name);
  assert.deepEqual({...(await diagnose({})).sendNow},{state:'not-used',code:null,counting:null,ignored:[]});
});

test('ndiOutputs counts the active game’s outputs that send, of those with something lined up',async()=>{
  const outputs=[{number:1,empty:false,sending:true,ndiName:'Synthetic'},{number:2,empty:false,sending:false},{number:3,empty:true,sending:true}];
  const of=async(extra,cleanup='open')=>(await diagnose({manager:fakeManager({active:{cleanup,runtime:runtime({outputs,...extra})}})})).ndiOutputs;
  assert.deepEqual(await of({}),{used:2,sending:1});
  assert.equal(await of({output:'none'}),null,'no NDI output on this PC');assert.equal(await of({outputs:undefined}),null);assert.equal(await of({},'closing'),null);
  assert.equal((await diagnose({manager:fakeManager()})).ndiOutputs,null,'no game on');
});
test('this-pc: the playback systems, the NDI names and whether it starts with Windows; nothing else, never a path',async t=>{
  const f=await fixture(t);await f.publish(source());const {file}=await machineFile(f);let autostart=async()=>({state:'on',shortcut:'C:\\private\\path'});
  const s=await serve(t,{appRoot:f.parent,machineFile:file,configFile:path.join(f.parent,'config','spx.json'),startsWithWindows:options=>autostart(options)});
  const p=await s.page(),read=()=>s.request('/game-day/api/this-pc',{headers:{Cookie:p.cookie}});
  const first=await read();assert.equal(first.status,200);assert.deepEqual(first.value,{ok:true,pc:{playbackSystems:[],ndiNames:null,startsWithWindows:'on',switcherButtons:{1:{launch:1,stop:8},2:{launch:11,next:12,previous:13,auto:14,manual:16,stop:18},3:{launch:21,next:22,previous:23,auto:24,manual:26,stop:28},all:{stop:99}}}});noPaths(first.text,f);
  autostart=async()=>{throw Error('C:\\private\\path');};assert.equal((await read()).value.pc.startsWithWindows,'unknown');
  assert.equal((await s.post(p,'/game-day/api/this-pc',{})).status,404);
});

test('issue #311: the switcher\'s table is read, checked, saved in the machine file alone and counts at once',async t=>{
  const f=await fixture(t);await f.publish(source());const {file,raw}=await machineFile(f);await fs.writeFile(file,JSON.stringify(raw,null,4).replaceAll('\n','\r\n'));
  const s=await serve(t,{appRoot:f.parent,machineFile:file,configFile:path.join(f.parent,'config','spx.json'),startsWithWindows:async()=>({state:'on'})}),p=await s.page();if(process.platform!=='win32')await fs.chmod(file,0o640);
  const read=async()=>(await s.request('/game-day/api/switcher',{headers:{Cookie:p.cookie}})).value.switcher,save=table=>s.post(p,'/game-day/api/switcher',{table}),before=await read();
  assert.deepEqual({...before,table:before.table.map(row=>row.gpi)},{table:[1,8,11,12,13,14,16,18,21,22,23,24,26,28,99],port:7788,addresses:['127.0.0.1'],thisPcOnly:true,here:true,senders:[]});
  const own={gpi:12,output:2,action:'next'},bytes=await fs.readFile(file);
  for(const [table,status,code] of [[null,400,'INVALID_REQUEST'],[[],422,'SWITCHER_EMPTY'],[[own,own],422,'SWITCHER_TWICE'],[[{...own,gpi:65536}],422,'SWITCHER_NUMBER'],[[{...own,gpi:'12'}],422,'SWITCHER_NUMBER'],[[{...own,output:4}],400,'INVALID_REQUEST'],[[{...own,output:'2'}],400,'INVALID_REQUEST'],[[{...own,output:[2]}],400,'INVALID_REQUEST'],[[{...own,output:'all'}],400,'INVALID_REQUEST'],
    [[{...own,action:'quit'}],400,'INVALID_REQUEST'],[[{...own,extra:1}],400,'INVALID_REQUEST'],[Array.from({length:65},(_,gpi)=>({...own,gpi})),422,'SWITCHER_FULL']]){const value=await save(table);assert.deepEqual([value.status,value.value],[status,{ok:false,code}]);}
  assert.equal((await s.request('/game-day/api/switcher',{method:'POST',json:{table:[own]},headers:{Origin:'http://127.0.0.1',Cookie:p.cookie}})).status,403);assert.deepEqual(await fs.readFile(file),bytes,'nothing was written');
  const full=Array.from({length:64},(_,n)=>({gpi:65000+n,output:3,action:'toggle-auto'}));assert.equal((await save(full)).status,200,'a full table fits the request');
  const saved=await save([{gpi:99,output:'all',action:'stop'},own]);assert.equal(saved.status,200);assert.deepEqual(saved.value.switcher.table,[own,{gpi:99,output:'all',action:'stop'}]);noPaths(saved.text,f);assert.deepEqual(await read(),saved.value.switcher);
  const text=await fs.readFile(file,'utf8');assert.deepEqual(JSON.parse(text),{...raw,rossTalk:{...raw.rossTalk,commandMap:{12:'2:next',99:'all:stop'}}});assert.equal(/[^\r]\n/.test(text),false,'its line ends are kept');if(process.platform!=='win32')assert.equal((await fs.stat(file)).mode&0o777,0o640);
  const one={gpi:31,output:'item',action:'launch',item:'Halftime'};assert.deepEqual((await save([own,{...one,item:' '}])).value,{ok:false,code:'SWITCHER_ITEM'});
  const items=Array.from({length:64},(_,n)=>({...one,gpi:n,item:String(n).padStart(2,'0')+'\u20ac'.repeat(198)}));assert.equal((await save(items)).status,200,'a full table of long names fits the request');
  assert.deepEqual((await save([one,own])).value.switcher.table,[own,one]);assert.deepEqual(JSON.parse(await fs.readFile(file,'utf8')).rossTalk.commandMap,{12:'2:next',31:'item:Halftime'});assert.deepEqual((await s.request('/game-day/api/this-pc',{headers:{Cookie:p.cookie}})).value.pc.switcherButtons,{1:{},2:{next:12},3:{},all:{}});
  const attempt=async raw=>(await s.post(p,'/game-day/api/switcher-try',{...raw,expectedEventId:null,expectedSelection:0})).value.code;assert.deepEqual([await attempt(one),await attempt({...one,item:''}),await attempt({...own,item:'Halftime'}),await attempt({gpi:31,output:'item',action:'launch'})],['NOT_READY','INVALID_REQUEST','INVALID_REQUEST','INVALID_REQUEST']);assert.equal((await save([{gpi:99,output:'all',action:'stop'},own])).status,200);
  // A second save while one is being written, then buttons changed by hand: neither is lost.
  let letGo,at;const gate=new Promise(resolve=>{letGo=resolve;}),there=new Promise(resolve=>{at=resolve;}),rename=fs.rename;t.mock.method(fs,'rename',async(...args)=>{at();await gate;return rename.apply(fs,args);});
  const first=save(saved.value.switcher.table);await there;assert.deepEqual((await save([own])).value,{ok:false,code:'BUSY'});letGo();assert.equal((await first).status,200);t.mock.restoreAll();
  const mine=text.replace('"2:next"','"3:next"').replace('7788','7799');await fs.writeFile(file,mine);assert.deepEqual([(await save([own])).status,(await save([own])).value.code],[409,'SWITCHER_FILE_CHANGED']);assert.equal(await fs.readFile(file,'utf8'),mine);
  await fs.writeFile(file,text.replace('7788','7799'));assert.equal((await save(saved.value.switcher.table)).status,200);assert.equal(JSON.parse(await fs.readFile(file,'utf8')).rossTalk.port,7799,'another setting changed by hand stays');
  const {loadGameDayMachineConfig}=require('../scripts/lib/game-day-catalog.cjs'),again=await loadGameDayMachineConfig(file,{appRoot:f.parent,nodeExecutable:process.execPath});assert.deepEqual(switcherTable(again.rossTalk.commandMap),saved.value.switcher.table,'a saved table gets no defaults added');
  assert.equal((await s.post(p,'/game-day/api/switcher-try',{...own,expectedEventId:null,expectedSelection:0})).value.code,'NOT_READY','no game is on');assert.equal((await s.post(p,'/game-day/api/switcher-try',{...own,gpi:-1,expectedEventId:null,expectedSelection:0})).status,400);assert.equal((await s.post(p,'/game-day/api/switcher-try',{...own,output:'2',expectedEventId:null,expectedSelection:0})).status,400);
  await fs.writeFile(file,'{');const broken=await save([own]);assert.deepEqual([broken.status,broken.value.code],[503,'SWITCHER_NOT_SAVED']);assert.equal(await fs.readFile(file,'utf8'),'{');assert.equal((await fs.readdir(path.dirname(file))).some(name=>name.endsWith('.tmp')),false);assert.deepEqual((await read()).table.length,2);
});

test('the switcher\'s address is typed on the page: checked, and saved in the machine file with an address to listen on',async t=>{
  const f=await fixture(t);await f.publish(source());const {file,raw}=await machineFile(f);await fs.writeFile(file,JSON.stringify(raw));
  const networkInterfaces=()=>({one:[{address:'192.0.2.10',family:'IPv4',internal:false}]}),s=await serve(t,{appRoot:f.parent,machineFile:file,configFile:path.join(f.parent,'config','spx.json'),networkInterfaces}),p=await s.page();
  const save=senders=>s.post(p,'/game-day/api/switcher-senders',{senders}),ross=async()=>JSON.parse(await fs.readFile(file,'utf8')).rossTalk,bytes=await fs.readFile(file);
  for(const senders of [['switcher'],['192.0.2'],['192.0.2.0/24'],['0.0.0.0'],['127.0.0.1'],['::1'],['::ffff:127.0.0.1'],['224.0.0.1'],['255.255.255.255'],['::'],['ff02::1'],[7],'192.0.2.20',Array.from({length:17},(_,n)=>'192.0.2.'+(n+20))]){const value=await save(senders);assert.deepEqual([value.status,value.value.code],[422,'SWITCHER_ADDRESS'],JSON.stringify(senders));}
  assert.equal((await s.post(p,'/game-day/api/switcher-senders',{})).status,400);assert.equal((await s.request('/game-day/api/switcher-senders',{method:'POST',json:{senders:['192.0.2.20']},headers:{Origin:'http://127.0.0.1',Cookie:p.cookie}})).status,403);assert.deepEqual(await fs.readFile(file),bytes,'nothing was written');
  const saved=await save(['192.0.2.20','192.0.2.20']);assert.equal(saved.status,200);assert.deepEqual([saved.value.switcher.senders,saved.value.switcher.addresses,saved.value.switcher.thisPcOnly],[['192.0.2.20'],['192.0.2.10'],false]);noPaths(saved.text,f);
  assert.deepEqual(await ross(),{...raw.rossTalk,host:'0.0.0.0',allowedSenders:['127.0.0.1','192.0.2.20']});assert.equal((await s.post(p,'/game-day/api/switcher',{table:[{gpi:5,output:1,action:'launch'}]})).status,200,'and the table can still be saved');
  assert.equal((await save([])).status,200);assert.deepEqual([(await ross()).host,(await ross()).allowedSenders],['127.0.0.1',['127.0.0.1']],'without one, only this PC again');
  // Changed by hand since: kept, and nothing is saved.
  const mine=JSON.stringify({...raw,rossTalk:{...await ross(),host:'192.0.2.10',allowedSenders:['192.0.2.30']}});await fs.writeFile(file,mine);assert.deepEqual([(await save(['192.0.2.20'])).status,(await save(['192.0.2.20'])).value.code],[409,'SWITCHER_FILE_CHANGED']);assert.equal(await fs.readFile(file,'utf8'),mine);
  await fs.writeFile(file,'{');const broken=await save(['192.0.2.20']);assert.deepEqual([broken.status,broken.value.code],[503,'SWITCHER_ADDRESS_NOT_SAVED']);
  // An address of this PC that the file names on purpose stays; one this PC no longer has does not.
  const host=(own,at,sender='192.0.2.20')=>sendersChange([sender],{host:at,allowedSenders:['127.0.0.1']},own).host;assert.deepEqual([host(['192.0.2.10'],'192.0.2.10'),host(['192.0.2.11'],'192.0.2.10'),host(['127.0.0.1'],'127.0.0.1'),host([],'::'),host([],'0.0.0.0','2001:db8::20'),host(['192.0.2.10'],'192.0.2.10','2001:db8::20'),host(['2001:db8::10'],'2001:db8::10'),host(['2001:db8::10'],'2001:db8::10','2001:db8::20')],['192.0.2.10','0.0.0.0','0.0.0.0','::','::','::','0.0.0.0','2001:db8::10']);
});

test('issue #311: a PC that listens on every address names its own network addresses, never its inner ones',async t=>{
  const f=await fixture(t);await f.publish(source());const {file,raw}=await machineFile(f);await fs.writeFile(file,JSON.stringify({...raw,rossTalk:{...raw.rossTalk,host:'0.0.0.0'}}));
  const networkInterfaces=()=>({lo:[{address:'127.0.0.1',family:'IPv4',internal:true}],one:[{address:'192.0.2.10',family:'IPv4',internal:false},{address:'2001:db8::1',family:'IPv6',internal:false}]});
  const s=await serve(t,{appRoot:f.parent,machineFile:file,configFile:path.join(f.parent,'config','spx.json'),networkInterfaces}),p=await s.page(),{addresses,thisPcOnly}=(await s.request('/game-day/api/switcher',{headers:{Cookie:p.cookie}})).value.switcher;
  assert.deepEqual([addresses,thisPcOnly],[['192.0.2.10'],false]);
});
