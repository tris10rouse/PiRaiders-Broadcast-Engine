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
  assert.deepEqual(p.confirm,[{selectionId:'s-EV-A-one',eventKey:'EV-A',identityTuple:tuple('EV-A','one'),productionWindow:WINDOW}]);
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
  const records=[rec('EV-A','gone'),rec('EV-A','dropped')];
  for(const now of [WARMUP,DURING]){
    const p=plan(events,records,now);
    assert.deepEqual(p.confirm.map(c=>c.eventKey),[],'EV-B shares the window, so it is held too');
    assert.deepEqual(p.revoke,[]);assert.equal(p.heldRevocations,1);
    assert.deepEqual(codes(p),{'s-EV-A-new':'HELD_IN_GAME','s-EV-A-gone':'HELD_IN_GAME','s-EV-B-one':'HELD_IN_GAME'});
  }
  const after=plan(events,records,AFTER);
  assert.deepEqual(after.confirm,[],'finished: nothing new is accepted');
  assert.deepEqual(after.revoke.map(r=>r.identityTuple[4]).sort(),['dropped','gone']);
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
  const pending=new Map();let next=0;
  return{pending,setTimeout:(fn,ms)=>{const id={id:++next,unref(){}};pending.set(id,{fn,ms});return id;},clearTimeout:id=>{pending.delete(id);},
    async fire(){const [[id,{fn}]]=[...pending];pending.delete(id);fn();}};
}
function harness(t,machine,clock,clocks=timers()){
  const service=createExchangeSourceService(machine,{acceptance:{nowMs:()=>clock.now,setTimeout:clocks.setTimeout,clearTimeout:clocks.clearTimeout}});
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
  assert.equal(clocks.pending.size,1);assert.equal([...clocks.pending.values()][0].ms,5*60*1000);
  clock.now+=5*60*1000;await clocks.fire();
  const until=async()=>{for(let i=0;i<400&&service.acceptanceState().code==='ACCEPTANCE_NOT_RUN';i++)await new Promise(r=>setTimeout(r,5));};
  await until();
  assert.equal(service.acceptanceState().code,null);assert.equal((await saved(machine)).approvals.length,1);
  for(let i=0;i<400&&clocks.pending.size===0;i++)await new Promise(r=>setTimeout(r,5));
  assert.equal(clocks.pending.size,1,'the next refresh is scheduled');
  // A page refresh within the interval: the timer does not refresh again.
  clock.now+=60*1000;await service.refreshCatalog();const at=service.acceptanceState().at;
  clock.now+=60*1000;await clocks.fire();
  for(let i=0;i<400&&clocks.pending.size===0;i++)await new Promise(r=>setTimeout(r,5));
  assert.equal(service.acceptanceState().at,at,'skipped: refreshed a minute ago');
  service.close();assert.equal(clocks.pending.size,0,'closing stops the timer');
  assert.throws(()=>createExchangeSourceService(machine,{acceptance:{intervalMs:10}}),{code:'SOURCE_SERVICE_OPTIONS_INVALID'});
  const off=createExchangeSourceService(machine,{acceptance:false});t.after(()=>off.close());
  assert.equal(off.acceptanceState().code,'ACCEPTANCE_OFF');
  assert.equal((await off.refreshCatalog()).ok,true);assert.equal(off.acceptanceState().code,'ACCEPTANCE_OFF');
});
