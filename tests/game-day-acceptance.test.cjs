'use strict';
// Q-095 (Q-085 part 2): accepted by itself, never in its game. The pure rules,
// then the source service on a synthetic exchange folder with an injected
// clock and timers. All identities, labels and windows are synthetic.
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs/promises'),path=require('node:path'),crypto=require('node:crypto');
const {planAcceptance,catalogWindow,inGame,GAME_DAY_ACCEPTANCE_CODES}=require('../scripts/lib/game-day-acceptance.cjs');
const {loadGameDayMachineConfig}=require('../scripts/lib/game-day-catalog.cjs');
const {createExchangeApprovalStore}=require('../scripts/lib/exchange-approval-store.cjs');
const {createExchangeSourceService}=require('../scripts/lib/exchange-source-service.cjs');
const {fixture,source,seal,copy}=require('./exchange-provider-fixtures.cjs');

const POLICY='a'.repeat(64);
const START='2026-10-23T18:00:00-05:00',END='2026-10-23T23:45:00-05:00';
const WINDOW={start:'2026-10-23T23:00:00.000Z',end:'2026-10-24T04:45:00.000Z',prewarmMinutes:15};
const BEFORE=Date.parse('2026-10-20T12:00:00Z'),WARMUP=Date.parse('2026-10-23T22:50:00Z'),DURING=Date.parse('2026-10-24T01:00:00Z'),AFTER=Date.parse('2026-10-24T05:00:00Z');
const timing=(startsAt=START,endsAt=END)=>({timeZone:'America/Chicago',eventStartsAt:null,startSource:'missing',eventEndsAt:null,endSource:'missing',
  broadcastWindow:{startsAt,endsAt,startSource:startsAt?'override':'missing',endSource:endsAt?'override':'missing'},operatingWindow:null,
  unavailableReasons:[...(startsAt?[]:['START_NOT_DEFINED']),...(endsAt?[]:['END_NOT_DEFINED'])]});
const tuple=(event,label)=>['2026-2027',event,'BOARD-SYNTHETIC','event',label];
const sel=(event,label,manifestState='complete')=>({selectionId:'s-'+event+'-'+label,identityTuple:tuple(event,label),manifestState});
const ev=(eventKey,selections,{eligible=true,timingProposal=timing()}={})=>({eventKey,eligibility:{eligible,reasonCodes:eligible?[]:['CANCELLED']},timingProposal,selections});
const rec=(event,label,productionWindow=WINDOW,machinePolicyFingerprint=POLICY)=>({identityTuple:tuple(event,label),productionWindow,machinePolicyFingerprint,offline:null});
const plan=(events,records=[],nowMs=BEFORE,setAside=[])=>planAcceptance({events,records,policyFingerprint:POLICY,nowMs,setAside});
// EV-A with something saved already: not the first time this PC sees it.
const KNOWN=[rec('EV-A','here')];
const codes=p=>Object.fromEntries(p.selections.map(s=>[s.selectionId,s.code]));

test('the catalog window is the confirmation window, with the 15-minute warm-up; anything less is not defined',()=>{
  assert.deepEqual(catalogWindow(timing()),WINDOW);
  assert.equal(catalogWindow(timing(null,END)),null);assert.equal(catalogWindow(timing(START,null)),null);
  assert.equal(catalogWindow(timing(END,START)),null,'not positive');
  assert.equal(catalogWindow(timing(START,'2026-10-25T18:00:00-05:00')),null,'over 24 hours');
  assert.equal(catalogWindow(null),null);assert.equal(catalogWindow({broadcastWindow:null}),null);
  assert.equal(inGame(WINDOW,WARMUP),true,'the warm-up counts');assert.equal(inGame(WINDOW,DURING),true);
  assert.equal(inGame(WINDOW,BEFORE),false);assert.equal(inGame(WINDOW,AFTER),false);assert.equal(inGame(null,DURING),false);
});

test('every selection of a listed, eligible event with a window is confirmed; one already confirmed is left alone',()=>{
  const p=plan([ev('EV-A',[sel('EV-A','one'),sel('EV-A','two')])],[rec('EV-A','two')]);
  assert.deepEqual(p.confirm,[{selectionId:'s-EV-A-one',eventKey:'EV-A',identityTuple:tuple('EV-A','one'),productionWindow:WINDOW,offline:null}]);
  assert.deepEqual(p.revoke,[]);assert.deepEqual(codes(p),{'s-EV-A-one':'ACCEPTED','s-EV-A-two':'ACCEPTED'});
  const moved=plan([ev('EV-A',[sel('EV-A','two')])],[rec('EV-A','two',{...WINDOW,prewarmMinutes:30})]);
  assert.equal(moved.confirm.length,1,'a window that differs is written again');
  const policy=plan([ev('EV-A',[sel('EV-A','two')])],[rec('EV-A','two',WINDOW,'b'.repeat(64))]);
  assert.equal(policy.confirm.length,1,'a confirmation under another machine policy is written again');
});

test('removed, cancelled, finished or no longer listed is revoked; set aside waits; nothing confirmed is never revoked',()=>{
  const records=[rec('EV-A','gone'),rec('EV-B','one'),rec('EV-C','one'),rec('EV-D','one'),rec('EV-X','one'),rec('EV-S','one')];
  const p=plan([ev('EV-A',[sel('EV-A','gone','removed'),sel('EV-A','new','removed')]),ev('EV-B',[sel('EV-B','one')],{eligible:false}),
    ev('EV-C',[sel('EV-C','one')],{timingProposal:timing('2026-10-01T18:00:00-05:00','2026-10-01T21:00:00-05:00')})],records,BEFORE,['EV-S']);
  assert.deepEqual(p.revoke.map(r=>r.identityTuple[1]+'/'+r.identityTuple[4]).sort(),['EV-A/gone','EV-B/one','EV-C/one','EV-D/one','EV-X/one']);
  assert.deepEqual(p.confirm,[]);
  assert.deepEqual(codes(p),{'s-EV-A-gone':'MEDIA_REMOVED','s-EV-A-new':'MEDIA_REMOVED','s-EV-B-one':'EVENT_INELIGIBLE','s-EV-C-one':'EVENT_FINISHED'});
});

test('media still coming and a window not defined wait without revoking anything',()=>{
  const p=plan([ev('EV-A',[sel('EV-A','part','incomplete'),sel('EV-A','none','empty')]),ev('EV-N',[sel('EV-N','one')],{timingProposal:timing(null,null)})],
    [rec('EV-A','part'),rec('EV-N','one')]);
  assert.deepEqual(p.confirm,[]);assert.deepEqual(p.revoke,[]);
  assert.deepEqual(codes(p),{'s-EV-A-part':'MEDIA_INCOMPLETE','s-EV-A-none':'MEDIA_EMPTY','s-EV-N-one':'WINDOW_NOT_DEFINED'});
  assert.equal(GAME_DAY_ACCEPTANCE_CODES.windowNotDefined,'WINDOW_NOT_DEFINED');
});

test('never in its game: from the warm-up to the end nothing of that game is written or revoked; after the end it is',()=>{
  const events=[ev('EV-A',[sel('EV-A','new'),sel('EV-A','gone','removed')]),ev('EV-B',[sel('EV-B','one')])];
  const records=[rec('EV-A','gone'),rec('EV-A','dropped'),rec('EV-B','dropped')];
  for(const now of [WARMUP,DURING]){
    const p=plan(events,records,now);
    assert.deepEqual(p.confirm.map(c=>c.eventKey),[],'EV-B shares the window, so it is held too');
    assert.deepEqual(p.revoke,[]);assert.equal(p.heldRevocations,2);
    assert.deepEqual(codes(p),{'s-EV-A-new':'HELD_IN_GAME','s-EV-A-gone':'HELD_IN_GAME','s-EV-B-one':'HELD_IN_GAME'});
  }
  const after=plan(events,records,AFTER);
  assert.deepEqual(after.confirm,[],'finished: nothing new is accepted');
  assert.deepEqual(after.revoke.map(r=>r.identityTuple[4]).sort(),['dropped','dropped','gone']);
  // A saved window holds its event even when the catalog moved the game.
  const moved=plan([ev('EV-A',[sel('EV-A','gone')],{timingProposal:timing('2026-10-30T18:00:00-05:00','2026-10-30T23:45:00-05:00')})],[rec('EV-A','gone')],DURING);
  assert.deepEqual(moved.confirm,[]);assert.deepEqual(codes(moved),{'s-EV-A-gone':'HELD_IN_GAME'});
  // An unchanged confirmation in its game is simply accepted.
  assert.deepEqual(codes(plan([ev('EV-A',[sel('EV-A','gone')])],[rec('EV-A','gone')],DURING)),{'s-EV-A-gone':'ACCEPTED'});
  assert.throws(()=>planAcceptance({events:null,records:[],policyFingerprint:POLICY,nowMs:1}),{code:'ACCEPTANCE_INPUT_INVALID'});
});

// The source service.
async function machineFor(f){
  const raw={schemaVersion:1,spxConfigFile:'config/spx.json',catalogDirectory:path.join(f.parent,'catalog'),
    mediaRoot:f.config.sourceRoot,cacheRoot:f.config.cacheDir,runtimeRoot:path.join(f.parent,'runtime'),
    caspar:{executable:path.join(f.parent,'components','casparcg.exe'),cwd:path.join(f.parent,'components')},output:{type:'none'},
    rossTalk:{host:'127.0.0.1',port:7788,allowedSenders:['127.0.0.1'],commandMap:{1:'launch',8:'stop'}},
    source:{providerId:'approved-feed',journalDirectory:f.config.journalDir,journalStoreId:f.config.storeId,
      approvalDirectory:path.join(f.parent,'private','approvals'),approvalStoreId:crypto.randomUUID(),
      expectedCanonicalRoot:f.config.sourceRoot,binding:copy(f.config.binding)}};
  const file=path.join(f.parent,'machine-'+crypto.randomUUID()+'.json');
  await fs.writeFile(file,JSON.stringify(raw));
  const machine=await loadGameDayMachineConfig(file,{appRoot:f.parent,nodeExecutable:process.execPath});
  await fs.mkdir(path.dirname(machine.source.approvalDirectory),{recursive:true});
  const head=await createExchangeApprovalStore().initialize(machine.source.approvalDirectory,machine.source.approvalStoreId);assert.equal(head.ok,true,head.code);
  return machine;
}
function timers(){
  const pending=new Map();let next=0,unrefs=0;
  return{pending,unrefs:()=>unrefs,setTimeout:(fn,ms)=>{const id={id:++next,unref(){unrefs++;}};pending.set(id,{fn,ms});return id;},clearTimeout:id=>{pending.delete(id);},
    async fire(){const [[id,{fn}]]=[...pending];pending.delete(id);fn();}};
}
// Q-117: a running load asks the clock on a timer of its own; once it has
// finished, only the refresh timer is left.
async function loaded(service){
  for(let i=0;i<2000&&service.loadingState().loading;i++)await new Promise(r=>setTimeout(r,5));
  assert.equal(service.loadingState().loading,false,'the background load finished');
}
function harness(t,machine,clock,clocks=timers(),extra={}){
  const {limits,...trusted}=extra;
  const service=createExchangeSourceService(machine,{...trusted,acceptance:{nowMs:()=>clock.now,setTimeout:clocks.setTimeout,clearTimeout:clocks.clearTimeout,...(limits?{limits}:{})}});
  t.after(()=>service.close());return{service,clocks};
}
async function saved(machine){
  const head=await createExchangeApprovalStore().open(machine.source.approvalDirectory,machine.source.approvalStoreId);assert.equal(head.ok,true,head.code);return head;
}
function timed(m,startsAt=START,endsAt=END){m.event.timing=timing(startsAt,endsAt);return seal(m);}

test('a refresh accepts every listed selection with its catalog window by itself, once, and lists it for playback',async t=>{
  const f=await fixture(t),m=timed(source());await f.publish(m);
  const machine=await machineFor(f),clock={now:BEFORE},{service}=harness(t,machine,clock);
  assert.equal(service.acceptanceState().code,'ACCEPTANCE_NOT_RUN');
  const refreshed=await service.refreshCatalog();assert.equal(refreshed.ok,true,refreshed.code);
  const head=await saved(machine);
  assert.equal(head.approvals.length,1);
  assert.deepEqual(head.approvals[0].identityTuple,m.identityTuple);assert.deepEqual(head.approvals[0].productionWindow,WINDOW);
  assert.equal(head.approvals[0].machinePolicyFingerprint,service.policyFingerprint);assert.equal(head.approvals[0].offline,null);
  const state=service.acceptanceState();
  assert.equal(state.code,null);assert.equal(state.at,new Date(BEFORE).toISOString());
  assert.deepEqual(JSON.parse(JSON.stringify(state.selections)),[{selectionId:m.selectionId,eventKey:m.event.eventKey,code:'ACCEPTED'}]);
  assert.equal(state.counts.confirmed,1);assert.equal(state.counts.accepted,1);
  assert.equal((await service.playbackCatalog.list()).length,1,'Game Day plays it with no Approve press');
  assert.equal((await service.refreshCatalog()).ok,true);
  assert.equal((await saved(machine)).revision,head.revision,'the same catalog writes nothing again');
  assert.equal(service.acceptanceState().counts.confirmed,0);
  for(const p of [f.parent,f.config.sourceRoot])assert.equal(JSON.stringify(service.acceptanceState()).includes(p),false,'no paths');
});

test('a selection with no window is not accepted and waits with WINDOW_NOT_DEFINED',async t=>{
  const f=await fixture(t),m=source();await f.publish(m);
  const machine=await machineFor(f),{service}=harness(t,machine,{now:BEFORE});
  assert.equal((await service.refreshCatalog()).ok,true);
  assert.equal((await saved(machine)).approvals.length,0);
  assert.deepEqual(service.acceptanceState().selections.map(s=>s.code),['WINDOW_NOT_DEFINED']);
  assert.equal(service.acceptanceState().counts.windowNotDefined,1);
});

test('a selection the Scheduler removes, or whose event is cancelled, is revoked the same way',async t=>{
  const f=await fixture(t),m=timed(source());await f.publish(m);
  const machine=await machineFor(f),{service}=harness(t,machine,{now:BEFORE});
  await service.refreshCatalog();assert.equal((await saved(machine)).approvals.length,1);
  const cancelled=copy(m);cancelled.generationSequence++;cancelled.event.eligibility={eligible:false,reasonCodes:['CANCELLED']};seal(cancelled);await f.publish(cancelled);
  await service.refreshCatalog();
  assert.equal((await saved(machine)).approvals.length,0,'cancelled: revoked');
  assert.deepEqual(service.acceptanceState().selections.map(s=>s.code),['EVENT_INELIGIBLE']);
  const again=copy(m);again.generationSequence+=2;seal(again);await f.publish(again);
  await service.refreshCatalog();assert.equal((await saved(machine)).approvals.length,1,'eligible again: accepted again');
  const other=copy(m);other.identityTuple[4]='another';other.button.displayLabel='another';other.button.normalizedLabel='another';other.generationSequence+=3;seal(other);await f.publish(other);
  await service.refreshCatalog();
  const head=await saved(machine);
  assert.deepEqual(head.approvals.map(a=>a.identityTuple[4]),['another'],'the removed one is revoked, the new one accepted');
});

test('from a game\'s warm-up until it ends a change is held, then written after it ends',async t=>{
  const f=await fixture(t),m=timed(source());await f.publish(m);
  const machine=await machineFor(f),clock={now:BEFORE},{service}=harness(t,machine,clock);
  await service.refreshCatalog();const before=await saved(machine);
  clock.now=DURING;
  const moved=copy(m);moved.generationSequence++;timed(moved,'2026-10-23T18:30:00-05:00',END);await f.publish(moved);
  await service.refreshCatalog();
  assert.equal((await saved(machine)).revision,before.revision,'nothing on air changes');
  assert.deepEqual(service.acceptanceState().selections.map(s=>s.code),['HELD_IN_GAME']);
  const gone=copy(m);gone.identityTuple[4]='another';gone.button.displayLabel='another';gone.button.normalizedLabel='another';gone.generationSequence+=2;timed(gone);await f.publish(gone);
  await service.refreshCatalog();
  assert.deepEqual((await saved(machine)).approvals.map(a=>a.identityTuple[4]),['synthetic'],'neither revoked nor added in its game');
  assert.equal(service.acceptanceState().counts.held,2);
  clock.now=AFTER;
  await service.refreshCatalog();
  assert.deepEqual((await saved(machine)).approvals,[],'after the end the finished game is revoked');
  assert.deepEqual(service.acceptanceState().selections.map(s=>s.code),['EVENT_FINISHED']);
});

test('the service refreshes and accepts by itself on its timer, with no page open; it stops with the service',async t=>{
  const f=await fixture(t),m=timed(source());await f.publish(m);
  const machine=await machineFor(f),clock={now:BEFORE},{service,clocks}=harness(t,machine,clock);
  assert.equal(clocks.pending.size,1);assert.equal([...clocks.pending.values()][0].ms,1000);
  clock.now+=1000;await clocks.fire();
  const until=async()=>{for(let i=0;i<400&&service.acceptanceState().code==='ACCEPTANCE_NOT_RUN';i++)await new Promise(r=>setTimeout(r,5));};
  await until();
  assert.equal(service.acceptanceState().code,null);assert.equal((await saved(machine)).approvals.length,1);
  await loaded(service);
  for(let i=0;i<400&&clocks.pending.size===0;i++)await new Promise(r=>setTimeout(r,5));
  assert.equal(clocks.pending.size,1,'the next refresh is scheduled');
  // A page refresh within the interval: the timer does not refresh again.
  clock.now+=60*1000;await service.refreshCatalog();const at=service.acceptanceState().at;await loaded(service);
  clock.now+=60*1000;await clocks.fire();
  for(let i=0;i<400&&clocks.pending.size===0;i++)await new Promise(r=>setTimeout(r,5));
  assert.equal(service.acceptanceState().at,at,'skipped: refreshed a minute ago');
  service.close();assert.equal(clocks.pending.size,0,'closing stops the timer');
  assert.throws(()=>createExchangeSourceService(machine,{acceptance:{intervalMs:10}}),{code:'SOURCE_SERVICE_OPTIONS_INVALID'});
  const off=createExchangeSourceService(machine,{acceptance:false});t.after(()=>off.close());
  assert.equal(off.acceptanceState().code,'ACCEPTANCE_OFF');
  assert.equal((await off.refreshCatalog()).ok,true);assert.equal(off.acceptanceState().code,'ACCEPTANCE_OFF');
});

// Review round (#217): the edges, the limits and the hardening.
const {selectionId}=require('../scripts/lib/exchange-fingerprints.cjs');
const {pinOfflineApprovals}=require('../scripts/lib/exchange-setup.cjs');
const WARMUP_START=Date.parse('2026-10-23T22:45:00Z'),GAME_END=Date.parse('2026-10-24T04:45:00Z');
function labelled(base,label,eventKey){
  const m=copy(base);m.identityTuple[4]=label;m.button.displayLabel=label;m.button.normalizedLabel=label;
  if(eventKey){m.identityTuple[1]=eventKey;m.event.eventKey=eventKey;}
  return seal(m);
}
// Publishes each selection's manifest, then one catalog: `events` groups the published entries by event.
async function catalogOf(f,list,sequence,{split=true}={}){
  const published=[];for(const m of list)published.push(await f.publish(m));
  const events=[];
  for(const p of published){
    const event=p.catalog.events[0],same=!split&&events.find(e=>e.eventKey===event.eventKey);
    if(same)same.selections.push(...event.selections);else events.push(copy(event));
  }
  const catalog={...published[0].catalog,catalogSequence:sequence,events};
  await f.write('catalog.json',catalog);return catalog;
}
const record=(service,machine,tuple,extra={})=>({type:'confirm',providerId:'approved-feed',binding:copy(machine.source.binding),identityTuple:[...tuple],
  confirmation:true,machinePolicyFingerprint:service.policyFingerprint,productionWindow:{...WINDOW},offline:null,...extra});
async function append(machine,approval){
  const store=createExchangeApprovalStore(),h=await store.open(machine.source.approvalDirectory,machine.source.approvalStoreId);
  const next=await store.append(machine.source.approvalDirectory,{expectedStoreId:machine.source.approvalStoreId,expectedRevision:h.revision,expectedHeadSha256:h.headSha256,approval});
  assert.equal(next.ok,true,next.code);
}
// A store that runs `hook` once, after its first append.
function hooked(hook,options){
  const real=createExchangeApprovalStore(options);let first=true;
  return{open:(...a)=>real.open(...a),append:async(...a)=>{const r=await real.append(...a);if(first){first=false;await hook();}return r;}};
}

test('a game first seen while it is on: what is listed for it then is confirmed, also over a pass cut short; what comes later waits',()=>{
  const at=(events,records,first,saved=[])=>planAcceptance({events,records,policyFingerprint:POLICY,nowMs:DURING,saved,...(first?{first}:{})});
  const one=sel('EV-A','one'),two=sel('EV-A','two'),later=sel('EV-A','later');
  const p=at([ev('EV-A',[one,two])],[]);
  assert.deepEqual(codes(p),{'s-EV-A-one':'ACCEPTED','s-EV-A-two':'ACCEPTED'});
  assert.deepEqual(p.confirm.map(c=>[c.first,heldFor(c,[WINDOW],DURING)]),[[true,false],[true,false]],'the writer\'s own check lets them through');
  const next=at([ev('EV-A',[one,two,later])],[rec('EV-A','one')],p.first);
  assert.deepEqual(codes(next),{'s-EV-A-one':'ACCEPTED','s-EV-A-two':'ACCEPTED','s-EV-A-later':'HELD_IN_GAME'});
  assert.deepEqual(codes(at([ev('EV-A',[one,two])],[rec('EV-A','one')])),{'s-EV-A-one':'ACCEPTED','s-EV-A-two':'HELD_IN_GAME'},'a PC that has the game already');
  assert.deepEqual(codes(at([ev('EV-A',[one])],[],undefined,[{eventKey:'EV-A',window:WINDOW}])),{'s-EV-A-one':'HELD_IN_GAME'},'also when all it has is graphics');
  assert.deepEqual(codes(at([ev('EV-A',[one])],[rec('EV-A','one',{...WINDOW,prewarmMinutes:30})],p.first)),{'s-EV-A-one':'HELD_IN_GAME'},'what is confirmed does not change in its game');
  assert.equal(plan([ev('EV-A',[one])],[],BEFORE).first.size,0,'before the warm-up nothing is held, so nothing is special');
});
test('the hold\'s edges: from the first warm-up minute to one millisecond before the end; finished exactly at the end',()=>{
  const events=[ev('EV-A',[sel('EV-A','new')])];
  assert.equal(inGame(WINDOW,WARMUP_START),true);assert.equal(inGame(WINDOW,WARMUP_START-1),false);
  assert.equal(inGame(WINDOW,GAME_END-1),true);assert.equal(inGame(WINDOW,GAME_END),false);
  assert.deepEqual(codes(plan(events,KNOWN,WARMUP_START)),{'s-EV-A-new':'HELD_IN_GAME'});
  assert.deepEqual(codes(plan(events,KNOWN,WARMUP_START-1)),{'s-EV-A-new':'ACCEPTED'});
  assert.deepEqual(codes(plan(events,[rec('EV-A','new',{...WINDOW,prewarmMinutes:30})],GAME_END-1)),{'s-EV-A-new':'HELD_IN_GAME'});
  const atEnd=plan(events,[rec('EV-A','new')],GAME_END);
  assert.deepEqual(codes(atEnd),{'s-EV-A-new':'EVENT_FINISHED'},'finished at the end itself');
  assert.equal(atEnd.revoke.length,1);
});

test('a window change keeps the saved offline pin; another machine policy starts without one',()=>{
  const offline={snapshotId:crypto.randomUUID(),playbackFingerprint:'c'.repeat(64)};
  const moved=plan([ev('EV-A',[sel('EV-A','one')])],[{...rec('EV-A','one',{...WINDOW,prewarmMinutes:30}),offline}]);
  assert.deepEqual(moved.confirm[0].offline,offline);
  const policy=plan([ev('EV-A',[sel('EV-A','one')])],[{...rec('EV-A','one',WINDOW,'b'.repeat(64)),offline}]);
  assert.equal(policy.confirm[0].offline,null);
});

test('the setup command builds its service with no acceptance pass and no timer',async t=>{
  const f=await fixture(t),m=timed(source());await f.publish(m);
  const machine=await machineFor(f),real=globalThis.setTimeout,delays=[];
  globalThis.setTimeout=(fn,ms,...rest)=>{delays.push(ms);return real(fn,ms,...rest);};
  let answer;try{answer=await pinOfflineApprovals(machine);}finally{globalThis.setTimeout=real;}
  assert.equal(answer.ok,true,answer.code);
  assert.equal(delays.includes(5*60*1000),false,'no 5-minute refresh timer');
});

test('the timer refreshes at exactly 5:00 since the last refresh, not one millisecond before; its delay is bounded',async t=>{
  const f=await fixture(t),m=timed(source());await f.publish(m);
  const machine=await machineFor(f),clock={now:BEFORE},{service,clocks}=harness(t,machine,clock);
  assert.ok(clocks.unrefs()>=1,'the timer keeps no process alive');
  await service.refreshCatalog();const first=service.acceptanceState().at;await loaded(service);
  const settle=async()=>{for(let i=0;i<400&&clocks.pending.size===0;i++)await new Promise(r=>setTimeout(r,5));};
  clock.now=BEFORE+5*60*1000-1;await clocks.fire();await settle();
  assert.equal(service.acceptanceState().at,first,'4:59.999: skipped');
  clock.now=BEFORE+5*60*1000;await clocks.fire();
  for(let i=0;i<400&&service.acceptanceState().at===first;i++)await new Promise(r=>setTimeout(r,5));
  assert.equal(service.acceptanceState().at,new Date(BEFORE+5*60*1000).toISOString(),'5:00: refreshed');
  await settle();assert.equal([...clocks.pending.values()].at(-1).ms,5*60*1000,'a PC with games: every five minutes');
  for(const intervalMs of [999,3600001,1.5])assert.throws(()=>createExchangeSourceService(machine,{acceptance:{intervalMs}}),{code:'SOURCE_SERVICE_OPTIONS_INVALID'});
  for(const limits of [{events:0,selections:1},{events:1025,selections:1},{events:1,selections:2049}])
    assert.throws(()=>createExchangeSourceService(machine,{acceptance:{limits}}),{code:'SOURCE_SERVICE_OPTIONS_INVALID'});
  // Q-096: each refresh loads its media in the background; a provider on the
  // same folders opens again only once that load has let them go.
  await loaded(service);
  service.close();
  for(const intervalMs of [1000,3600000]){const s=createExchangeSourceService(machine,{acceptance:{intervalMs,setTimeout:clocks.setTimeout,clearTimeout:clocks.clearTimeout}});
    assert.equal([...clocks.pending.values()].at(-1).ms,1000);await clocks.fire();
    for(let i=0;i<400&&clocks.pending.size===0;i++)await new Promise(r=>setTimeout(r,5));
    assert.equal([...clocks.pending.values()].at(-1).ms,Math.min(intervalMs,60000),'none of these games is on this PC now: a look each minute at least');await loaded(s);s.close();}
});
// At sign-in Google Drive often starts after PiRaiders.
test('an exchange folder that is not there yet is looked for again every 15 seconds, after 15 minutes every minute, and its games come with it',async t=>{
  const f=await fixture(t),m=timed(source());await f.publish(m);
  const machine=await machineFor(f),clock={now:BEFORE},away=f.config.sourceRoot+' away';await fs.rename(f.config.sourceRoot,away);
  const {service,clocks}=harness(t,machine,clock),last=()=>[...clocks.pending.values()].at(-1).ms;
  const fire=async()=>{await clocks.fire();for(let i=0;i<400&&clocks.pending.size===0;i++)await new Promise(r=>setTimeout(r,5));};
  await fire();assert.deepEqual([service.status().catalog.code,last()],['SOURCE_UNAVAILABLE',15000]);
  clock.now+=15*60*1000;await fire();assert.equal(last(),60000);
  await fs.rename(away,f.config.sourceRoot);clock.now+=60000;await fire();
  assert.equal(service.catalogState().available,true);assert.equal(service.acceptanceState().selections.length,1);
  await loaded(service);assert.equal(last(),5*60*1000);
});
test('the first read of the games comes by itself a second after a start, with no page open',async t=>{
  const f=await fixture(t),m=timed(source());await f.publish(m);
  const machine=await machineFor(f),{service,clocks}=harness(t,machine,{now:BEFORE});
  assert.deepEqual([service.status().catalog.code,[...clocks.pending.values()].map(timer=>timer.ms)],['CATALOG_NOT_READ',[1000]]);
  await clocks.fire();
  for(let i=0;i<400&&!service.catalogState().available;i++)await new Promise(r=>setTimeout(r,5));
  assert.equal(service.catalogState().available,true);await loaded(service);
});

test('after a restart in a game\'s window the first read waits a minute, so it never holds up the outputs',async t=>{
  const f=await fixture(t),m=timed(source());await f.publish(m);
  const machine=await machineFor(f),first=harness(t,machine,{now:BEFORE}).service;
  assert.equal((await first.refreshCatalog()).ok,true);await loaded(first);first.close();
  const {service,clocks}=harness(t,machine,{now:Date.parse(START)});await clocks.fire();
  for(let i=0;i<400&&clocks.pending.size===0;i++)await new Promise(r=>setTimeout(r,5));
  assert.deepEqual([service.status().catalog.code,[...clocks.pending.values()].map(timer=>timer.ms)],['CATALOG_NOT_READ',[60000]]);
  await clocks.fire();
  for(let i=0;i<400&&!service.catalogState().available;i++)await new Promise(r=>setTimeout(r,5));
  assert.equal(service.catalogState().available,true);await loaded(service);
});

test('a catalog over the pass\'s limits, events or selections, refuses with ACCEPTANCE_CAPACITY and writes nothing',async t=>{
  for(const [limits,split] of [[{events:1,selections:64},true],[{events:64,selections:1},false]]){
    const f=await fixture(t),a=timed(source()),b=labelled(a,'second',split?'EV-SECOND':undefined);
    await catalogOf(f,[a,b],5,{split});
    const machine=await machineFor(f),{service}=harness(t,machine,{now:BEFORE},timers(),{limits});
    assert.equal((await service.refreshCatalog()).ok,true);
    assert.equal(service.acceptanceState().code,'ACCEPTANCE_CAPACITY');
    assert.equal((await saved(machine)).revision,0,'nothing written');
    service.close();
  }
});

test('a set-aside event keeps its confirmation until the catalog is good again',async t=>{
  const f=await fixture(t),m=timed(source());const {catalog,entry}=await f.publish(m);
  const machine=await machineFor(f),{service}=harness(t,machine,{now:BEFORE});
  await service.refreshCatalog();assert.equal((await saved(machine)).approvals.length,1);
  const tuple=['2026-2027',m.event.eventKey,'','event','old'],id=selectionId(tuple);
  const bad=copy(catalog);bad.catalogSequence=7;
  bad.events[0].selections.push({...entry,selectionId:id,identityTuple:tuple,targetBoardKey:null,manifestState:'removed',occurrenceCount:0,
    manifestPath:'selections/'+id+'/generations/'+entry.generation+'/manifest.json'});
  await f.write('catalog.json',bad);
  const refreshed=await service.refreshCatalog();assert.equal(refreshed.ok,true,refreshed.code);
  assert.deepEqual(service.catalogState().catalog.setAside.map(s=>s.eventKey),[m.event.eventKey]);
  assert.equal((await saved(machine)).approvals.length,1,'not revoked');
  assert.equal(service.acceptanceState().counts.revoked,0);
});

test('only this provider\'s and this binding\'s confirmations are revoked or counted',async t=>{
  const f=await fixture(t),m=timed(source());await f.publish(m);
  const machine=await machineFor(f),{service}=harness(t,machine,{now:BEFORE});
  const other=labelled(m,'gone','EV-GONE').identityTuple;
  await append(machine,record(service,machine,other,{providerId:'other-feed'}));
  await append(machine,record(service,machine,other,{binding:{...copy(machine.source.binding),epoch:machine.source.binding.epoch+1}}));
  await service.refreshCatalog();
  const head=await saved(machine);
  assert.equal(head.approvals.length,3,'both others stay beside the new confirmation');
  assert.equal(service.acceptanceState().counts.revoked,0);assert.equal(service.acceptanceState().counts.held,0);
});

test('a pass overtaken by a newer refresh stops writing',async t=>{
  const f=await fixture(t),a=timed(source()),b=labelled(a,'second','EV-SECOND');
  const both=await catalogOf(f,[a,b],5);
  const machine=await machineFor(f);let service,next;
  const store=hooked(async()=>{const only={...both,catalogSequence:6,events:[both.events[0]]};await f.write('catalog.json',only);next=service.refreshCatalog();});
  ({service}=harness(t,machine,{now:BEFORE},timers(),{approvalStore:store}));
  await service.refreshCatalog();await next;
  const head=await saved(machine);
  assert.deepEqual(head.approvals.map(x=>x.identityTuple[1]),[a.event.eventKey]);
  assert.equal(head.revision,1,'the overtaken pass wrote nothing more, so nothing had to be revoked');
});

test('an item no longer admission-eligible when it is checked again writes nothing',async t=>{
  const f=await fixture(t),a=timed(source()),published=await f.publish(a);
  const b=copy(a);b.generationSequence++;b.event.eligibility={eligible:false,reasonCodes:['CANCELLED']};seal(b);
  await f.publish(b);await f.write('catalog.json',published.catalog);
  const machine=await machineFor(f),{service}=harness(t,machine,{now:BEFORE});
  await service.refreshCatalog();
  assert.equal((await saved(machine)).revision,0);
  assert.deepEqual(service.acceptanceState().selections.map(s=>s.code),['APPROVAL_SELECTION_INELIGIBLE']);
});

test('the hold is checked again before each write: a pass running into a warm-up writes nothing of that game after it began',async t=>{
  const f=await fixture(t),a=timed(source()),b=labelled(a,'second','EV-SECOND');
  await catalogOf(f,[a,b],5);
  const machine=await machineFor(f),clock={now:BEFORE};
  const store=hooked(async()=>{clock.now=WARMUP;});
  const {service}=harness(t,machine,clock,timers(),{approvalStore:store});
  await service.refreshCatalog();
  assert.equal((await saved(machine)).approvals.length,1);
  assert.deepEqual(service.acceptanceState().selections.map(s=>s.code),['ACCEPTED','HELD_IN_GAME']);
});

test('a window change keeps the offline pin on the new confirmation',async t=>{
  const f=await fixture(t),m=timed(source());await f.publish(m);
  const machine=await machineFor(f),{service}=harness(t,machine,{now:BEFORE});
  const offline={snapshotId:crypto.randomUUID(),playbackFingerprint:'c'.repeat(64)};
  await append(machine,record(service,machine,m.identityTuple,{productionWindow:{...WINDOW,prewarmMinutes:30},offline}));
  await service.refreshCatalog();
  const [approval]=(await saved(machine)).approvals;
  assert.deepEqual(approval.productionWindow,WINDOW);assert.deepEqual(approval.offline,offline);
});

test('a full approval store is loud: revocations go first, a confirmation that does not fit is counted with its code',async t=>{
  const f=await fixture(t),a=timed(source()),b=labelled(a,'second','EV-SECOND');
  const machine=await machineFor(f);
  const store=createExchangeApprovalStore({limits:{...require('../scripts/lib/exchange-approval-store.cjs').EXCHANGE_APPROVAL_STORE_LIMITS,records:3}});
  const {service}=harness(t,machine,{now:BEFORE},timers(),{approvalStore:store});
  await append(machine,record(service,machine,a.identityTuple));
  await catalogOf(f,[b],5);
  await service.refreshCatalog();
  assert.deepEqual((await saved(machine)).approvals,[],'the removed media is taken away');
  const state=service.acceptanceState();
  assert.equal(state.code,'APPROVAL_CAPACITY_EXCEEDED');assert.equal(state.counts.capacityExceeded,1);assert.equal(state.counts.revoked,1);
  assert.deepEqual(state.selections.map(s=>s.code),['APPROVAL_CAPACITY_EXCEEDED']);
});

test('a refresh that fails, or a timer refresh that throws, is recorded with a fixed code and its time',async t=>{
  const f=await fixture(t),m=timed(source());await f.publish(m);
  const machine=await machineFor(f),clock={now:BEFORE},{service,clocks}=harness(t,machine,clock);
  await service.refreshCatalog();
  await fs.rm(path.join(f.config.sourceRoot,'catalog.json'));
  clock.now+=60*1000;const answer=await service.refreshCatalog();assert.equal(answer.ok,false);
  const state=service.acceptanceState();
  assert.equal(state.code,answer.code);assert.equal(state.at,new Date(clock.now).toISOString());
  assert.equal(state.selections.length,1,'the last pass\'s decisions stay beside the code');
  // The timer's refresh throwing (here: the clock, once) is recorded too, never swallowed.
  const g=await fixture(t),n=timed(source());await g.publish(n);
  const other=await machineFor(g),c={now:BEFORE,boom:false},ticks=timers();
  const s2=createExchangeSourceService(other,{acceptance:{nowMs:()=>{if(c.boom){c.boom=false;throw Error('CLOCK');}return c.now;},setTimeout:ticks.setTimeout,clearTimeout:ticks.clearTimeout}});
  t.after(()=>s2.close());
  c.boom=true;await ticks.fire();
  for(let i=0;i<400&&s2.acceptanceState().code==='ACCEPTANCE_NOT_RUN';i++)await new Promise(r=>setTimeout(r,5));
  assert.equal(s2.acceptanceState().code,'ACCEPTANCE_REFRESH_FAILED');assert.equal(s2.acceptanceState().at,new Date(BEFORE).toISOString());
  for(let i=0;i<400&&ticks.pending.size===0;i++)await new Promise(r=>setTimeout(r,5));
  assert.equal(ticks.pending.size,1,'and the timer goes on');
});

test('the hold is checked again before each revocation too',async t=>{
  const f=await fixture(t),a=timed(source()),b=labelled(a,'second','EV-SECOND'),c=labelled(source(),'third','EV-THIRD');
  await catalogOf(f,[c],5);
  const machine=await machineFor(f),clock={now:BEFORE};
  const store=hooked(async()=>{clock.now=WARMUP;});
  const {service}=harness(t,machine,clock,timers(),{approvalStore:store});
  await append(machine,record(service,machine,a.identityTuple));await append(machine,record(service,machine,b.identityTuple));
  await service.refreshCatalog();
  assert.equal((await saved(machine)).approvals.length,1,'the second game had begun: its media stays');
  assert.equal(service.acceptanceState().counts.revoked,1);assert.equal(service.acceptanceState().counts.held,1);
});

// Q-106: the approval store compacts itself at the start of a pass, never in a game.
const {EXCHANGE_APPROVAL_STORE_LIMITS:STORE_LIMITS}=require('../scripts/lib/exchange-approval-store.cjs');
// A store of 16 records (it compacts from 2 superseded) that logs its writes in order.
function logged(machine,phase){
  const real=createExchangeApprovalStore({limits:{...STORE_LIMITS,records:16},...(phase?{phase}:{})}),log=[];
  return{log,store:{open:(...a)=>real.open(...a),
    append:async(...a)=>{log.push(a[1].approval.type);return real.append(...a);},
    compact:async(...a)=>{
      const before=await real.open(machine.source.approvalDirectory,machine.source.approvalStoreId),r=await real.compact(...a);
      log.push(r.ok?(r.compacted?'compacted':'not due'):r.code);
      if(r.ok)assert.deepEqual(r.approvals,before.approvals,'compaction changes nothing confirmed or revoked');
      return r;}}};
}
// A saved confirmation of `m` with two older windows before it (superseded history), and one of `gone`, which the catalog no longer lists.
async function history(service,machine,m,gone){
  for(const prewarmMinutes of [30,20,25])await append(machine,record(service,machine,m.identityTuple,{productionWindow:{...WINDOW,prewarmMinutes}}));
  if(gone)await append(machine,record(service,machine,gone.identityTuple));
}

test('a pass compacts the store first, before its revocations and confirmations, and admission reads it as before',async t=>{
  const f=await fixture(t),m=timed(source()),gone=labelled(m,'second','EV-SECOND');await f.publish(m);
  const machine=await machineFor(f),clock={now:BEFORE},{log,store}=logged(machine);
  const {service}=harness(t,machine,clock,timers(),{approvalStore:store});
  await history(service,machine,m,gone);
  await service.refreshCatalog();
  assert.deepEqual(log,['compacted','revoke','confirm'],'compaction never runs between the revocations and the confirmations');
  assert.equal(service.acceptanceState().compaction,'COMPACTED');
  const head=await saved(machine);assert.deepEqual(head.approvals.map(a=>a.identityTuple[4]),['synthetic']);
  assert.deepEqual(head.approvals[0].productionWindow,WINDOW);
  assert.equal((await fs.readdir(machine.source.approvalDirectory)).filter(n=>n.endsWith('.json')).length,(1+2)+2,'the block (its checkpoint and two approvals), then the two writes');
  assert.equal(service.status().approvals.rolledBack,false);assert.equal((await service.playbackCatalog.list()).length,1);
  // The pass's own writes left 3 superseded records (the old block): the next pass compacts them, the one after has nothing to do.
  await service.refreshCatalog();assert.deepEqual(log.slice(3),['compacted']);
  assert.equal((await fs.readdir(machine.source.approvalDirectory)).filter(n=>n.endsWith('.json')).length,2);
  await service.refreshCatalog();assert.deepEqual(log.slice(4),['not due']);
  assert.equal(service.acceptanceState().compaction,null);
});

test('never in a game: no compaction from a game\'s warm-up until it ends; the first pass after it compacts',async t=>{
  const f=await fixture(t),m=timed(source());await f.publish(m);
  const machine=await machineFor(f),clock={now:WARMUP},{log,store}=logged(machine);
  const {service}=harness(t,machine,clock,timers(),{approvalStore:store});
  await history(service,machine,m);const before=await saved(machine);
  for(const now of [WARMUP_START,WARMUP,DURING,GAME_END-1]){clock.now=now;await service.refreshCatalog();}
  assert.deepEqual(log,[],'nothing written in the game');assert.equal((await saved(machine)).revision,before.revision);
  clock.now=GAME_END;await service.refreshCatalog();
  assert.deepEqual(log,['compacted','revoke']);
});

test('a saved window of another feed or epoch in its game holds compaction too',async t=>{
  const f=await fixture(t),m=timed(source());await f.publish(m);
  const machine=await machineFor(f),clock={now:BEFORE},{log,store}=logged(machine);
  const {service}=harness(t,machine,clock,timers(),{approvalStore:store});
  await history(service,machine,m);
  const foreign={start:'2026-10-21T18:00:00.000Z',end:'2026-10-21T20:00:00.000Z',prewarmMinutes:15};
  await append(machine,record(service,machine,m.identityTuple,{binding:{...copy(machine.source.binding),epoch:machine.source.binding.epoch+1},productionWindow:foreign}));
  clock.now=Date.parse('2026-10-21T19:00:00Z');await service.refreshCatalog();
  assert.deepEqual(log,['confirm'],'that game is on: no compaction (this feed\'s own change is written)');
  clock.now=Date.parse('2026-10-21T20:00:00Z');await service.refreshCatalog();
  assert.deepEqual(log,['confirm','compacted'],'it has ended');
});

test('the hold is asked again before every compaction step: a warm-up reached midway stops it, nothing changes',async t=>{
  const f=await fixture(t),m=timed(source());await f.publish(m);
  const machine=await machineFor(f),clock={now:BEFORE};let armed=false;
  const {log,store}=logged(machine,async p=>{if(armed&&p==='published'){armed=false;clock.now=WARMUP;}});
  const {service}=harness(t,machine,clock,timers(),{approvalStore:store});
  await history(service,machine,m);const before=await saved(machine);
  armed=true;await service.refreshCatalog();
  assert.deepEqual(log,['APPROVAL_COMPACTION_HELD'],'stopped after its first record; the window change waits for the game too');
  assert.equal(service.acceptanceState().compaction,'APPROVAL_COMPACTION_HELD');
  const head=await saved(machine);assert.deepEqual(head.approvals,before.approvals);
  assert.equal(service.status().approvals.rolledBack,false);
});

test('a newer refresh stops a running compaction at its next step',async t=>{
  const f=await fixture(t),m=timed(source());await f.publish(m);
  const machine=await machineFor(f),clock={now:BEFORE};let armed=false,newer=null,service=null;
  const {log,store}=logged(machine,async p=>{if(armed&&p==='published'){armed=false;newer=service.refreshCatalog();}});
  ({service}=harness(t,machine,clock,timers(),{approvalStore:store}));
  await history(service,machine,m);const before=await saved(machine);
  armed=true;const first=await service.refreshCatalog();await newer;
  assert.equal(first.ok,true);assert.equal(log[0],'APPROVAL_COMPACTION_HELD','the overtaken pass stopped its compaction');
  assert.deepEqual((await saved(machine)).approvals.map(a=>a.identityTuple[4]),before.approvals.map(a=>a.identityTuple[4]));
});

// Q-132 (Q-111 part 2): a Send now mark lets acceptance confirm media in its game.
const {heldFor}=require('../scripts/lib/game-day-acceptance.cjs');
const PRESS_BEFORE=Date.parse('2026-10-23T22:00:00Z'),PRESS_WARMUP=Date.parse('2026-10-23T22:46:00Z'),PRESS_DURING=Date.parse('2026-10-24T00:30:00Z');
const markOf=(event,label,sendNowMs,{generationSequence=1,untilMs=GAME_END}={})=>({eventKey:event,selectionId:'s-'+event+'-'+label,generationSequence,sendNowMs,untilMs});
const gen=(s,generationSequence=1)=>({...s,generationSequence});
const planMarked=(events,records,nowMs,marks)=>planAcceptance({events,records,policyFingerprint:POLICY,nowMs,setAside:[],marks});
const ignoredOf=p=>Object.fromEntries(p.sendNow.ignored);

test('Send now: a press in the warm-up or during the game confirms that one selection in its game; a press before the warm-up changes nothing',()=>{
  const events=[ev('EV-A',[gen(sel('EV-A','new')),gen(sel('EV-A','other'))])];
  for(const [name,press,now] of [['in the warm-up',PRESS_WARMUP,WARMUP],['during the game',PRESS_DURING,DURING]]){
    const mark=markOf('EV-A','new',press),p=planMarked(events,KNOWN,now,[mark]);
    assert.deepEqual(codes(p),{'s-EV-A-new':'ACCEPTED','s-EV-A-other':'HELD_IN_GAME'},name+': only the marked selection');
    assert.deepEqual(p.confirm,[{selectionId:'s-EV-A-new',eventKey:'EV-A',identityTuple:tuple('EV-A','new'),productionWindow:WINDOW,offline:null,mark}],name);
    assert.equal(p.sendNow.counting,1);assert.deepEqual(ignoredOf(p),{});
  }
  const early=planMarked(events,KNOWN,DURING,[markOf('EV-A','new',PRESS_BEFORE)]);
  assert.deepEqual(codes(early),{'s-EV-A-new':'HELD_IN_GAME','s-EV-A-other':'HELD_IN_GAME'},'pressed before the warm-up: held');
  assert.deepEqual(early.confirm,[]);assert.deepEqual(ignoredOf(early),{SEND_NOW_PRESSED_OUTSIDE_GAME:1});
  // Before the warm-up nothing is held: the mark changes nothing and is counted as not in its game.
  const before=planMarked(events,[],PRESS_BEFORE,[markOf('EV-A','new',PRESS_BEFORE)]);
  assert.deepEqual(before.confirm.map(c=>Object.keys(c).includes('mark')),[false,false]);assert.deepEqual(ignoredOf(before),{SEND_NOW_NOT_IN_GAME:1});
  assert.deepEqual(planMarked(events,KNOWN,DURING,[]).confirm,[],'no marks: today\'s behaviour');
});

test('Send now never speeds up a revocation: a removed selection, a cancelled or a removed game waits for the end',()=>{
  const records=[rec('EV-A','gone'),rec('EV-B','one'),rec('EV-C','one')];
  const marks=[markOf('EV-A','gone',PRESS_DURING),markOf('EV-B','one',PRESS_DURING),markOf('EV-C','one',PRESS_DURING)];
  const p=planMarked([ev('EV-A',[gen(sel('EV-A','gone','removed'))]),ev('EV-B',[gen(sel('EV-B','one'))],{eligible:false})],records,DURING,marks);
  assert.deepEqual(p.revoke,[]);assert.deepEqual(p.confirm,[]);
  assert.deepEqual(codes(p),{'s-EV-A-gone':'HELD_IN_GAME','s-EV-B-one':'HELD_IN_GAME'});
  assert.equal(p.heldRevocations,1,'EV-C, no longer listed, waits too');
  assert.equal(p.sendNow.counting,3,'each mark counts in its game, and still no revocation is written');
});

test('Send now: a mark from an earlier game, for another game or for an older generation is ignored with its code',()=>{
  const events=[ev('EV-A',[gen(sel('EV-A','new'),2)]),ev('EV-B',[gen(sel('EV-B','one'))],{timingProposal:timing('2026-10-30T18:00:00-05:00','2026-10-30T23:45:00-05:00')})];
  const earlier=markOf('EV-A','new',Date.parse('2026-10-16T23:30:00Z'),{generationSequence:2});
  const older=markOf('EV-A','new',PRESS_DURING,{generationSequence:1});
  const other=markOf('EV-B','one',PRESS_DURING);
  for(const [name,mark,code] of [['an earlier game',earlier,'SEND_NOW_PRESSED_OUTSIDE_GAME'],['an older generation',older,'SEND_NOW_GENERATION_OTHER'],['another game, not on now',other,'SEND_NOW_NOT_IN_GAME']]){
    const p=planMarked(events,KNOWN,DURING,[mark]);
    assert.equal(codes(p)['s-EV-A-new'],'HELD_IN_GAME',name);assert.deepEqual(p.confirm.filter(c=>c.eventKey==='EV-A'),[],name);
    assert.deepEqual(ignoredOf(p),{[code]:1},name);assert.equal(p.sendNow.counting,0,name);
  }
});

test('Send now: the writer\'s check before each write asks the mark again',()=>{
  const mark=markOf('EV-A','new',PRESS_DURING,{untilMs:DURING+60000}),item={eventKey:'EV-A',mark};
  assert.equal(heldFor(item,[WINDOW],DURING),false,'counts now');
  assert.equal(heldFor(item,[WINDOW],DURING+60000),true,'at until it no longer counts');
  assert.equal(heldFor({eventKey:'EV-A'},[WINDOW],DURING),true,'no mark: held');
  assert.equal(heldFor({eventKey:'EV-A'},[WINDOW],AFTER),false,'not in its game: not held');
});

// The service reads `send-now.json` beside the catalog on each pass.
async function sendNowFile(f,catalogSequence,marks){
  await f.write('send-now.json',{contractVersion:'piraiders-send-now/1',feedId:f.config.binding.feedId,epoch:f.config.binding.epoch,catalogSequence,
    generatedAt:new Date(PRESS_DURING).toISOString(),marks});
}
const fileMark=(m,sendNowMs,untilMs=GAME_END)=>({eventKey:m.event.eventKey,selectionId:m.selectionId,generationSequence:m.generationSequence,
  sendNow:new Date(sendNowMs).toISOString(),until:new Date(untilMs).toISOString()});

test('Send now in the service: media added during the game with a press in that game is accepted; the file is counted, never named',async t=>{
  const f=await fixture(t),m=timed(source()),catalog=await catalogOf(f,[m],5);
  await sendNowFile(f,catalog.catalogSequence,[fileMark(m,PRESS_DURING)]);
  const machine=await machineFor(f),{service}=harness(t,machine,{now:DURING});
  assert.equal((await service.refreshCatalog()).ok,true);
  assert.deepEqual((await saved(machine)).approvals.map(a=>a.identityTuple[4]),['synthetic'],'confirmed in its game');
  const state=service.acceptanceState();
  assert.deepEqual(state.selections.map(s=>s.code),['ACCEPTED']);assert.equal(state.counts.confirmed,1);
  assert.deepEqual(JSON.parse(JSON.stringify(state.sendNow)),{code:'SEND_NOW_READ',counting:1,ignored:[]});
  for(const p of [f.parent,f.config.sourceRoot])assert.equal(JSON.stringify(state).includes(p),false,'no paths');
});

test('Send now in the service: no file, a mark from an earlier game, an oversized file or a revocation all wait as before',async t=>{
  const f=await fixture(t),m=timed(source()),here=labelled(m,'here');await catalogOf(f,[here],4);
  const machine=await machineFor(f),clock={now:BEFORE},{service}=harness(t,machine,clock);
  await service.refreshCatalog();const catalog=await catalogOf(f,[here,m],5);clock.now=DURING;
  await service.refreshCatalog();
  assert.equal((await saved(machine)).approvals.length,1,'no file: held as before');
  assert.deepEqual(JSON.parse(JSON.stringify(service.acceptanceState().sendNow)),{code:'SEND_NOW_ABSENT',counting:0,ignored:[]});
  await sendNowFile(f,catalog.catalogSequence,[fileMark(m,Date.parse('2026-10-16T23:30:00Z'))]);
  await service.refreshCatalog();
  assert.equal((await saved(machine)).approvals.length,1,'a mark from an earlier game: held');
  assert.deepEqual(JSON.parse(JSON.stringify(service.acceptanceState().sendNow)),{code:'SEND_NOW_READ',counting:0,ignored:[{code:'SEND_NOW_PRESSED_OUTSIDE_GAME',marks:1}]});
  await f.write('send-now.json',Buffer.alloc(262145,0x20));
  await service.refreshCatalog();
  assert.equal((await saved(machine)).approvals.length,1);assert.equal(service.acceptanceState().sendNow.code,'SEND_NOW_TOO_LARGE');
  assert.equal(service.acceptanceState().code,null,'the catalog pass itself is fine');
  // Confirmed after the game, then a removal during the next game's window waits even with a press.
  clock.now=BEFORE;await fs.rm(path.join(f.config.sourceRoot,'send-now.json'));await service.refreshCatalog();assert.equal((await saved(machine)).approvals.length,2);
  const removed=copy(m);removed.generationSequence++;removed.manifestState='removed';seal(removed);const next=await catalogOf(f,[here,removed],6);
  await sendNowFile(f,next.catalogSequence,[fileMark(removed,PRESS_DURING)]);
  clock.now=DURING;await service.refreshCatalog();
  assert.equal((await saved(machine)).approvals.length,2,'the removal waits for the end of the game');
  assert.equal(service.acceptanceState().counts.held,1,'its revocation is held');
  assert.deepEqual(JSON.parse(JSON.stringify(service.acceptanceState().sendNow.ignored)),[]);
});

test('Send now in the service: the hold is asked again before each write, mark included',async t=>{
  const f=await fixture(t),a=timed(source()),b=labelled(a,'second'),here=labelled(a,'here');await catalogOf(f,[here],4);
  const machine=await machineFor(f),clock={now:BEFORE};
  // The first write of the game itself, not the one before it.
  const real=hooked(async()=>{}),store={...real,append:async(...x)=>{const r=await real.append(...x);if(clock.now>=DURING)clock.now=DURING+60000;return r;}};
  const {service}=harness(t,machine,clock,timers(),{approvalStore:store});
  await service.refreshCatalog();clock.now=DURING;
  const catalog=await catalogOf(f,[here,a,b],5,{split:false});
  await sendNowFile(f,catalog.catalogSequence,[fileMark(a,PRESS_DURING),fileMark(b,PRESS_DURING,DURING+60000)]);
  await service.refreshCatalog();
  assert.deepEqual((await saved(machine)).approvals.map(x=>x.identityTuple[4]).sort(),['here','synthetic'],'the second mark ran out before its write');
  assert.deepEqual(service.acceptanceState().selections.map(s=>s.code),['ACCEPTED','ACCEPTED','HELD_IN_GAME']);
});

// Q-107: confirmations nothing on this machine can use again (this feed, an
// older epoch) are revoked by the pass, outside any game, so they never fill
// the store for the current binding.
const {deadApprovals}=require('../scripts/lib/game-day-acceptance.cjs');
test('dead approvals: only this provider\'s, this feed\'s, under a lower epoch',()=>{
  const feedId=crypto.randomUUID(),other=crypto.randomUUID(),t=tuple('EV-A','one');
  const c=(providerId,binding,type='confirm')=>({type,providerId,binding,identityTuple:[...t]});
  const saved=[c('approved-feed',{feedId,epoch:1}),c('approved-feed',{feedId,epoch:2}),c('approved-feed',{feedId,epoch:3}),
    c('approved-feed',{feedId:other,epoch:1}),c('other-feed',{feedId,epoch:1}),c('approved-feed',{feedId,epoch:1},'revoke'),null];
  assert.deepEqual(deadApprovals(saved,'approved-feed',{feedId,epoch:2}),[{providerId:'approved-feed',binding:{feedId,epoch:1},identityTuple:t}]);
  assert.deepEqual(deadApprovals(saved,'approved-feed',{feedId,epoch:1}),[],'nothing is lower than the first epoch');
  assert.deepEqual(deadApprovals(null,'approved-feed',{feedId,epoch:2}),[]);
});

// A synthetic exchange whose feed was re-paired at epoch 2: the journal
// follows (it refuses a lower epoch for this feed from now on) and every
// published document carries the new epoch.
async function epochTwo(t,m){
  const f=await fixture(t),h=await f.head();
  const moved=await f.journal.append(f.config.journalDir,{expectedStoreId:f.config.storeId,expectedRevision:h.revision,expectedHeadSha256:h.headSha256,
    event:{type:'confirm-binding',expectedRevision:h.revision,expectedBinding:copy(f.config.binding),binding:{...f.config.binding,epoch:2},confirm:true}});
  assert.equal(moved.ok,true,moved.code);f.config.binding.epoch=2;
  m.epoch=2;seal(m);await f.publish(m);
  for(const name of ['feed.json','catalog.json','selections/'+m.selectionId+'/current.json']){
    const file=path.join(f.config.sourceRoot,...name.split('/')),doc=JSON.parse(await fs.readFile(file,'utf8'));doc.epoch=2;await f.write(name,doc);
  }
  return f;
}
const SMALL={...STORE_LIMITS,records:16,approvals:4};
test('the row\'s repro: four confirmations of epoch 1 fill a store of four; the pass revokes them and the epoch-2 confirmation goes in',async t=>{
  const m=timed(source()),f=await epochTwo(t,m),machine=await machineFor(f);
  assert.equal(machine.source.binding.epoch,2);
  const store=createExchangeApprovalStore({limits:SMALL});
  const {service}=harness(t,machine,{now:BEFORE},timers(),{approvalStore:store});
  const old={...copy(machine.source.binding),epoch:1};
  for(const label of ['a','b','c','d'])await append(machine,record(service,machine,labelled(m,label).identityTuple,{binding:old}));
  const refreshed=await service.refreshCatalog();assert.equal(refreshed.ok,true,refreshed.code);
  const state=service.acceptanceState();
  assert.equal(state.code,null,'no APPROVAL_CAPACITY_EXCEEDED');assert.equal(state.counts.retired,4);assert.equal(state.counts.confirmed,1);
  assert.deepEqual(state.selections.map(s=>s.code),['ACCEPTED']);
  const head=await createExchangeApprovalStore({limits:SMALL}).open(machine.source.approvalDirectory,machine.source.approvalStoreId);
  assert.deepEqual(head.approvals.map(a=>[a.binding.epoch,a.identityTuple[4]]),[[2,'synthetic']]);
  assert.equal((await service.playbackCatalog.list()).length,1,'the current binding plays it');
  await service.refreshCatalog();assert.equal(service.acceptanceState().counts.retired,0,'once');
});

test('dead approvals wait while any game is in its warm-up or on; another feed, provider or a higher epoch stay; the current binding is untouched',async t=>{
  const m=timed(source()),f=await epochTwo(t,m),machine=await machineFor(f),clock={now:BEFORE};
  const {service}=harness(t,machine,clock);
  const binding=copy(machine.source.binding),label=l=>labelled(m,l).identityTuple;
  const offline={snapshotId:crypto.randomUUID(),playbackFingerprint:'c'.repeat(64)};
  // Another feed's game, saved on this machine, two days before this feed's.
  const foreign={start:'2026-10-21T18:00:00.000Z',end:'2026-10-21T20:00:00.000Z',prewarmMinutes:15};
  await append(machine,record(service,machine,m.identityTuple,{offline}));
  await append(machine,record(service,machine,label('old'),{binding:{...binding,epoch:1}}));
  await append(machine,record(service,machine,label('newer'),{binding:{...binding,epoch:3}}));
  await append(machine,record(service,machine,label('feed'),{binding:{feedId:crypto.randomUUID(),epoch:1},productionWindow:foreign}));
  await append(machine,record(service,machine,label('provider'),{providerId:'other-feed',binding:{...binding,epoch:1}}));
  const before=await saved(machine);
  for(const at of ['2026-10-21T17:45:00Z','2026-10-21T19:59:59.999Z']){clock.now=Date.parse(at);await service.refreshCatalog();}
  assert.equal((await saved(machine)).revision,before.revision,'nothing written from that game\'s warm-up to its end');
  assert.equal(service.acceptanceState().counts.retired,0);
  clock.now=Date.parse('2026-10-21T20:00:00Z');await service.refreshCatalog();
  const after=await saved(machine);
  assert.deepEqual(after.approvals.map(a=>a.identityTuple[4]).sort(),['feed','newer','provider','synthetic']);
  assert.equal(service.acceptanceState().counts.retired,1);assert.equal(service.acceptanceState().counts.revoked,0);
  assert.equal(after.revision,before.revision+1,'one revocation, nothing else');
  const mine=after.approvals.find(a=>a.identityTuple[4]==='synthetic');
  assert.deepEqual(mine,before.approvals.find(a=>a.identityTuple[4]==='synthetic'),'the current binding\'s confirmation and its offline pin are unchanged');
  assert.equal((await service.playbackCatalog.list()).length,1);
});

test('dead approvals wait for a listed game in its warm-up even with no saved approval of its own',async t=>{
  const m=timed(source()),f=await epochTwo(t,m),machine=await machineFor(f),clock={now:WARMUP};
  const {service}=harness(t,machine,clock);
  // The only saved approval: this feed's epoch 1, its own window two days earlier.
  const foreign={start:'2026-10-21T18:00:00.000Z',end:'2026-10-21T20:00:00.000Z',prewarmMinutes:15};
  await append(machine,record(service,machine,labelled(m,'old').identityTuple,{binding:{...copy(machine.source.binding),epoch:1},productionWindow:foreign}));
  await service.refreshCatalog();
  assert.equal(service.acceptanceState().counts.retired,0,'the catalog\'s window holds it');
  assert.equal((await saved(machine)).approvals.filter(a=>a.binding.epoch===1).length,1,'it stays in the listed game\'s warm-up');
  clock.now=AFTER;await service.refreshCatalog();
  assert.equal(service.acceptanceState().counts.retired,1);
  assert.deepEqual((await saved(machine)).approvals.filter(a=>a.binding.epoch===1),[]);
});
