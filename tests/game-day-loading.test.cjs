'use strict';
// Q-096 (Q-085 part 3): media loaded by itself, Ready or Loading. The pure
// rules, then the source service on a synthetic exchange folder with an
// injected clock and timers, then the one route. All identities, labels and
// windows are synthetic.
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs/promises'),path=require('node:path'),crypto=require('node:crypto');
const {selectionLoadState,gameLoadState,loadable}=require('../scripts/lib/game-day-loading.cjs');
const {loadGameDayMachineConfig}=require('../scripts/lib/game-day-catalog.cjs');
const {createExchangeApprovalStore}=require('../scripts/lib/exchange-approval-store.cjs');
const {createExchangeSourceService}=require('../scripts/lib/exchange-source-service.cjs');
const {fixture,source,seal,copy,image,latch}=require('./exchange-provider-fixtures.cjs');
const {createExchangeSourceCoordinator}=require('../scripts/lib/exchange-source-coordinator.cjs');

const START='2026-10-23T18:00:00-05:00',END='2026-10-23T23:45:00-05:00';
const LATER_START='2026-10-30T18:00:00-05:00',LATER_END='2026-10-30T23:45:00-05:00';
const BEFORE=Date.parse('2026-10-20T12:00:00Z'),WARMUP=Date.parse('2026-10-23T22:50:00Z'),DURING=Date.parse('2026-10-24T01:00:00Z'),AFTER=Date.parse('2026-10-24T05:00:00Z');
const timing=(startsAt=START,endsAt=END)=>({timeZone:'America/Chicago',eventStartsAt:null,startSource:'missing',eventEndsAt:null,endSource:'missing',
  broadcastWindow:{startsAt,endsAt,startSource:startsAt?'override':'missing',endSource:endsAt?'override':'missing'},operatingWindow:null,
  unavailableReasons:[...(startsAt?[]:['START_NOT_DEFINED']),...(endsAt?[]:['END_NOT_DEFINED'])]});
const plain=v=>JSON.parse(JSON.stringify(v));

test('a selection\'s state: waiting, ended, loaded by what the cache holds, or failed with its code',()=>{
  for(const code of ['MEDIA_INCOMPLETE','MEDIA_EMPTY','MEDIA_REMOVED','WINDOW_NOT_DEFINED','EVENT_INELIGIBLE'])
    assert.deepEqual(plain(selectionLoadState(code,true,{state:'ready'})),{state:'waiting',code},'never a failed load: '+code);
  assert.deepEqual(plain(selectionLoadState('EVENT_FINISHED',true,null)),{state:'ended',code:'EVENT_FINISHED'});
  assert.deepEqual(plain(selectionLoadState('ACCEPTED',false,null)),{state:'loading',code:null},'not tried yet');
  assert.deepEqual(plain(selectionLoadState('ACCEPTED',false,{state:'ready',code:'X'})),{state:'ready',code:null});
  assert.deepEqual(plain(selectionLoadState('ACCEPTED',false,{state:'failed',code:'CACHE_CHANGED'})),{state:'failed',code:'CACHE_CHANGED'});
  assert.deepEqual(plain(selectionLoadState('HELD_IN_GAME',true,{state:'ready'})),{state:'ready',code:null},'confirmed earlier, its change held: still plays');
  assert.deepEqual(plain(selectionLoadState('HELD_IN_GAME',false,null)),{state:'held',code:'HELD_IN_GAME'},'arrived in its game: held, never a failure');
  assert.deepEqual(plain(selectionLoadState('ACCEPTED',false,{state:'held',code:'HELD_IN_GAME'})),{state:'held',code:'HELD_IN_GAME'});
  assert.deepEqual(plain(selectionLoadState('ACCEPTED',false,{state:'ready',code:'UPDATE_HELD_IN_GAME'})),{state:'ready',code:'UPDATE_HELD_IN_GAME'},'new media held: still Ready');
  assert.deepEqual(plain(selectionLoadState('APPROVAL_CAPACITY_EXCEEDED',false,null)),{state:'failed',code:'APPROVAL_CAPACITY_EXCEEDED'});
  assert.equal(loadable('ACCEPTED',false),true);assert.equal(loadable('HELD_IN_GAME',true),true);assert.equal(loadable('HELD_IN_GAME',false),false);assert.equal(loadable('MEDIA_INCOMPLETE',true),false);
});

test('a game\'s state: no media, loading, could not load, ready beside what waits, ended, waiting',()=>{
  const s=(state,code=null)=>({state,code});
  assert.deepEqual(plain(gameLoadState([])),{state:'none',code:null,counts:{ready:0,loading:0,held:0,waiting:0,failed:0,ended:0}});
  assert.equal(gameLoadState([s('ready'),s('loading'),s('failed','X')]).state,'loading');
  assert.deepEqual(plain(gameLoadState([s('ready'),s('failed','CACHE_CHANGED'),s('failed','OTHER')])),{state:'failed',code:'CACHE_CHANGED',counts:{ready:1,loading:0,held:0,waiting:0,failed:2,ended:0}});
  assert.deepEqual(plain(gameLoadState([s('ready'),s('waiting','MEDIA_INCOMPLETE')])),{state:'ready',code:null,counts:{ready:1,loading:0,held:0,waiting:1,failed:0,ended:0}},'media still coming never hides what is ready');
  assert.equal(gameLoadState([s('ended','EVENT_FINISHED'),s('ended','EVENT_FINISHED')]).state,'ended');
  assert.deepEqual(plain(gameLoadState([s('ready'),s('held','HELD_IN_GAME')])),{state:'held',code:'HELD_IN_GAME',counts:{ready:1,loading:0,held:1,waiting:0,failed:0,ended:0}},'a hold is never Could not load');
  assert.equal(gameLoadState([s('held','HELD_IN_GAME'),s('failed','X')]).state,'failed');
  assert.deepEqual(plain(gameLoadState([s('waiting','WINDOW_NOT_DEFINED'),s('ended','EVENT_FINISHED')])),{state:'waiting',code:'WINDOW_NOT_DEFINED',counts:{ready:0,loading:0,held:0,waiting:1,failed:0,ended:1}});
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
function timers({refuse}={}){
  const pending=new Map();let next=0;
  return{pending,setTimeout:(fn,ms)=>{if(refuse&&refuse(ms))throw Error('TIMER_REFUSED');const id={id:++next,unref(){}};pending.set(id,{fn,ms});return id;},clearTimeout:id=>{pending.delete(id);},
    // Runs the pending timer set for `ms`.
    fire(ms){const found=[...pending].find(([,v])=>v.ms===ms);assert.ok(found,'a timer of '+ms+' ms is pending');pending.delete(found[0]);found[1].fn();}};
}
function harness(t,machine,clock,trusted={},clocks=timers()){
  const service=createExchangeSourceService(machine,{...trusted,acceptance:{nowMs:()=>clock.now,setTimeout:clocks.setTimeout,clearTimeout:clocks.clearTimeout}});
  t.after(()=>service.close());return service;
}
// The real coordinator, recording each preparation ('prepare:<label>') and
// catalog read ('catalog'); `holdPrepare` holds the first preparation and
// `holdCatalog` the nth catalog read until the test releases them.
function recorded({holdPrepare=false,holdCatalog=0}={}){
  const order=[],prepareStarted=latch(),prepareGate=latch(),catalogStarted=latch(),catalogGate=latch();let prepares=0,catalogs=0;
  const createCoordinator=(...args)=>{
    const real=createExchangeSourceCoordinator(...args);
    return Object.freeze({...real,
      refreshCatalog:async options=>{
        order.push('catalog');
        if(++catalogs===holdCatalog){catalogStarted.release();await catalogGate.promise;}
        return real.refreshCatalog(options);
      },
      prepareSelection:async(identity,options)=>{
        order.push('prepare:'+identity[4]);
        if(holdPrepare&&++prepares===1){prepareStarted.release();await prepareGate.promise;}
        return real.prepareSelection(identity,options);
      }});
  };
  return{createCoordinator,order,prepareStarted,prepareGate,catalogStarted,catalogGate,prepares:()=>order.filter(x=>x.startsWith('prepare:')).length};
}
function timed(m,startsAt=START,endsAt=END){m.event.timing=timing(startsAt,endsAt);return seal(m);}
function labelled(base,label,eventKey,window){
  const m=copy(base);m.identityTuple[4]=label;m.button.displayLabel=label;m.button.normalizedLabel=label;
  if(eventKey){m.identityTuple[1]=eventKey;m.event.eventKey=eventKey;}
  if(window)m.event.timing=timing(...window);
  return seal(m);
}
async function catalogOf(f,list,sequence,{split=true}={}){
  const published=[];for(const m of list)published.push(await f.publish(m));
  const events=[];
  for(const p of published){
    const event=p.catalog.events[0],same=!split&&events.find(e=>e.eventKey===event.eventKey);
    if(same)same.selections.push(...event.selections);else events.push(copy(event));
  }
  await f.write('catalog.json',{...published[0].catalog,catalogSequence:sequence,events});
}
const snapshots=async f=>{try{return (await fs.readdir(f.config.cacheDir)).filter(n=>/^[0-9a-f-]{36}$/.test(n)).sort();}catch{return[];}};
async function refreshed(service){const r=await service.refreshCatalog();assert.equal(r.ok,true,r.code);await service.whenLoaded();return service.loadingState();}
const game=(state,eventKey)=>plain(state.games.find(g=>g.eventKey===eventKey));

test('an accepted selection\'s media is loaded into the cache by itself and the game is Ready; nothing is staged twice',async t=>{
  const f=await fixture(t),m=timed(source());await f.publish(m);
  const machine=await machineFor(f),service=harness(t,machine,{now:BEFORE});
  assert.equal(service.loadingState().code,'LOADING_NOT_RUN');
  const state=await refreshed(service);
  assert.equal(state.code,null);assert.equal(state.at,new Date(BEFORE).toISOString());
  assert.deepEqual(game(state,m.event.eventKey),{eventKey:m.event.eventKey,state:'ready',code:null,counts:{ready:1,loading:0,held:0,waiting:0,failed:0,ended:0}});
  assert.deepEqual(plain(state.selections),[{selectionId:m.selectionId,eventKey:m.event.eventKey,state:'ready',code:null}]);
  const first=await snapshots(f);assert.equal(first.length,1,'one verified snapshot in the cache');
  const manifest=JSON.parse(await fs.readFile(path.join(f.config.cacheDir,first[0],'manifest.json'),'utf8'));
  assert.equal(manifest.source.playbackFingerprint,m.playbackFingerprint);
  // Again (a new service too, so nothing is remembered in memory): the cache
  // already holds it, so nothing is staged again.
  assert.equal((await refreshed(service)).games[0].state,'ready');
  service.close();
  const again=harness(t,machine,{now:BEFORE});
  assert.equal((await refreshed(again)).games[0].state,'ready');
  assert.deepEqual(await snapshots(f),first,'never twice for the same media');
  for(const p of [f.parent,f.config.sourceRoot,f.config.cacheDir])assert.equal(JSON.stringify(again.loadingState()).includes(p),false,'no paths');
  assert.equal(JSON.stringify(again.loadingState()).includes(m.button.displayLabel),false,'no labels');
});

test('changed bytes in the cache are not Ready: the media is loaded again',async t=>{
  const f=await fixture(t),m=timed(source());await f.publish(m);
  const machine=await machineFor(f);
  const service=harness(t,machine,{now:BEFORE});await refreshed(service);service.close();
  const [name]=await snapshots(f),media=path.join(f.config.cacheDir,name,'media');
  const [file]=await fs.readdir(media);await fs.writeFile(path.join(media,file),image('png',7));
  const again=harness(t,machine,{now:BEFORE});
  assert.equal((await refreshed(again)).games[0].state,'ready');
  const now=await snapshots(f);assert.equal(now.length,2,'a fresh snapshot was staged');assert.equal(now.includes(name),true);
});

test('media still coming never blocks the rest: the game shows what is ready',async t=>{
  const f=await fixture(t),a=timed(source()),b=labelled(a,'second');b.manifestState='incomplete';seal(b);
  await catalogOf(f,[a,b],7,{split:false});
  const machine=await machineFor(f),service=harness(t,machine,{now:BEFORE});
  const state=await refreshed(service);
  assert.deepEqual(game(state,a.event.eventKey),{eventKey:a.event.eventKey,state:'ready',code:null,counts:{ready:1,loading:0,held:0,waiting:1,failed:0,ended:0}});
  assert.deepEqual(plain(state.selections).map(s=>s.state+'/'+s.code).sort(),['ready/null','waiting/MEDIA_INCOMPLETE']);
  assert.equal((await snapshots(f)).length,1);
});

test('a selection with no window waits for the Scheduler and loads nothing',async t=>{
  const f=await fixture(t),m=source();await f.publish(m);
  const machine=await machineFor(f),service=harness(t,machine,{now:BEFORE});
  const state=await refreshed(service);
  assert.deepEqual(game(state,m.event.eventKey),{eventKey:m.event.eventKey,state:'waiting',code:'WINDOW_NOT_DEFINED',counts:{ready:0,loading:0,held:0,waiting:1,failed:0,ended:0}});
  assert.deepEqual(await snapshots(f),[]);
});

test('a load that fails says so with a fixed code and never blocks another game',async t=>{
  // One game's picture is not in the exchange folder (the fixture writes only its two standard pictures); the
  // other game's pictures are there. Its metadata reads fine, so it is accepted; only the load fails.
  const f=await fixture(t),a=timed(source([image('png',10)],[0])),b=labelled(timed(source()),'other','EV-OTHER');
  await catalogOf(f,[a,b],7);
  const machine=await machineFor(f),service=harness(t,machine,{now:BEFORE});
  const state=await refreshed(service);
  assert.deepEqual(plain(service.acceptanceState().selections).map(s=>s.code),['ACCEPTED','ACCEPTED']);
  const bad=game(state,a.event.eventKey);
  assert.equal(bad.state,'failed');assert.match(bad.code,/^[A-Z][A-Z0-9_]+$/);assert.equal(bad.counts.failed,1);
  assert.equal(game(state,'EV-OTHER').state,'ready','the other game still loads');
  assert.equal((await snapshots(f)).length,1);
});

test('never in a game: from a warm-up to its end nothing is read or staged; after the end the rest loads',async t=>{
  const f=await fixture(t),now={now:DURING};
  const a=timed(source()),later=labelled(a,'later','EV-LATER',[LATER_START,LATER_END]);
  await catalogOf(f,[a,later],7);
  const machine=await machineFor(f),service=harness(t,machine,now);
  for(const at of [WARMUP,DURING]){
    now.now=at;
    const state=await refreshed(service);
    assert.equal(state.code,'LOAD_HELD_IN_GAME');
    assert.deepEqual(game(state,a.event.eventKey),{eventKey:a.event.eventKey,state:'held',code:'HELD_IN_GAME',counts:{ready:0,loading:0,held:1,waiting:0,failed:0,ended:0}},
      'arrived in its own game: held until it ends, never a failure');
    assert.deepEqual(game(state,'EV-LATER'),{eventKey:'EV-LATER',state:'held',code:'HELD_IN_GAME',counts:{ready:0,loading:0,held:1,waiting:0,failed:0,ended:0}},
      'a later game waits for the game in progress to end');
    assert.deepEqual(await snapshots(f),[],'nothing staged in a game');
  }
  now.now=AFTER;
  const after=await refreshed(service);
  assert.equal(after.code,null);
  assert.equal(game(after,'EV-LATER').state,'ready');
  assert.equal(game(after,a.event.eventKey).state,'ended');
  assert.equal((await snapshots(f)).length,1);
});

test('what was Ready stays Ready through a game, and nothing is verified again meanwhile',async t=>{
  const f=await fixture(t),now={now:BEFORE},m=timed(source());await f.publish(m);
  const machine=await machineFor(f),service=harness(t,machine,now);
  assert.equal((await refreshed(service)).games[0].state,'ready');
  // A changed byte in the cache would be caught by a verification; in the game there is none.
  const [name]=await snapshots(f),media=path.join(f.config.cacheDir,name,'media'),[file]=await fs.readdir(media);
  await fs.writeFile(path.join(media,file),image('png',9));
  now.now=DURING;
  const during=await refreshed(service);
  assert.equal(during.code,'LOAD_HELD_IN_GAME');assert.equal(during.games[0].state,'ready');
  assert.deepEqual(await snapshots(f),[name]);
});

test('a refresh waits for the load already running rather than answer BUSY, the pass stops for it and runs again after it',async t=>{
  const f=await fixture(t),a=timed(source()),b=labelled(a,'second','EV-SECOND');
  await catalogOf(f,[a,b],7);
  // The first preparation held; the second refresh's catalog read held too, so the refresh is still running
  // when the held preparation ends.
  const rec=recorded({holdPrepare:true,holdCatalog:2});
  const machine=await machineFor(f),service=harness(t,machine,{now:BEFORE},{provider:{createCoordinator:rec.createCoordinator}});
  const r=await service.refreshCatalog();assert.equal(r.ok,true,r.code);
  await rec.prepareStarted.promise;
  let settled=false;
  const again=service.refreshCatalog().then(value=>{settled=true;rec.order.push('refreshed');return value;});
  await new Promise(resolve=>setTimeout(resolve,100));
  assert.equal(settled,false,'the refresh waits for the one load already running');
  assert.deepEqual(rec.order,['catalog','prepare:'+a.identityTuple[4]],'it has not read the catalog yet');
  rec.prepareGate.release();
  await Promise.all([rec.catalogStarted.promise,service.whenLoaded()]);
  // The refresh is running now (its catalog read held): the pass started nothing and met no BUSY.
  assert.deepEqual(rec.order,['catalog','prepare:'+a.identityTuple[4],'catalog'],'the pass stopped for the refresh');
  assert.equal(service.loadingState().selections.some(x=>x.code==='BUSY'),false,'the pass tried nothing while the refresh ran');
  rec.catalogGate.release();
  const value=await again;assert.equal(value.ok,true,value.code);
  await service.whenLoaded();
  assert.deepEqual(rec.order,['catalog','prepare:'+a.identityTuple[4],'catalog','refreshed','prepare:second'],'it ran again after the refresh');
  assert.deepEqual(service.loadingState().games.map(g=>g.state),['ready','ready']);
  assert.equal((await snapshots(f)).length,2);
});

test('a refresh that begins while the pass reads the cache: no preparation until the refresh ends',async t=>{
  const f=await fixture(t),a=timed(source()),b=labelled(a,'second','EV-SECOND');
  await catalogOf(f,[a,b],7);
  const rec=recorded({holdCatalog:2});
  const machine=await machineFor(f),service=harness(t,machine,{now:BEFORE},{provider:{createCoordinator:rec.createCoordinator}});
  const r=await service.refreshCatalog();assert.equal(r.ok,true,r.code);
  // The pass has begun (it is reading the cache index) when the next refresh starts, at once.
  const again=service.refreshCatalog();
  await Promise.all([rec.catalogStarted.promise,service.whenLoaded()]);
  assert.equal(rec.prepares(),0,'no preparation while the refresh runs');
  assert.equal(service.loadingState().selections.some(x=>x.code==='BUSY'),false);
  rec.catalogGate.release();
  assert.equal((await again).ok,true);
  await service.whenLoaded();
  assert.equal(rec.prepares(),2);
  assert.deepEqual(service.loadingState().games.map(g=>g.state),['ready','ready']);
});

test('a load still running when a warm-up begins is stopped at once and leaves nothing in the cache; held, not failed',async t=>{
  const f=await fixture(t),m=timed(source());await f.publish(m);
  const WARMUP_START=Date.parse('2026-10-23T22:45:00Z'),clock={now:WARMUP_START-1000},clocks=timers();
  const rec=recorded({holdPrepare:true});
  const machine=await machineFor(f),service=harness(t,machine,clock,{provider:{createCoordinator:rec.createCoordinator}},clocks);
  assert.equal((await service.refreshCatalog()).ok,true);
  await rec.prepareStarted.promise;
  // The warm-up begins one second later: the timer the pass set for it fires.
  clock.now=WARMUP_START;clocks.fire(1000);
  rec.prepareGate.release();
  await service.whenLoaded();
  assert.deepEqual(await snapshots(f),[],'the stopped load left no snapshot');
  const state=service.loadingState();
  assert.equal(state.code,'LOAD_HELD_IN_GAME');
  assert.deepEqual(plain(state.selections),[{selectionId:m.selectionId,eventKey:m.event.eventKey,state:'held',code:'HELD_IN_GAME'}]);
  assert.equal(state.games[0].state,'held');
});

test('new media for a Ready selection during a game stays Ready on the snapshot it has, and loads after the game',async t=>{
  const f=await fixture(t),now={now:BEFORE};
  const a=timed(source()),later=labelled(a,'later','EV-LATER',[LATER_START,LATER_END]);
  await catalogOf(f,[a,later],7);
  const machine=await machineFor(f),service=harness(t,machine,now);
  assert.deepEqual((await refreshed(service)).games.map(g=>g.state),['ready','ready']);
  const first=await snapshots(f);assert.equal(first.length,2,'one snapshot per selection');
  // During the first game the Scheduler sends new pictures for the later game.
  const blob=image('png',30),changed=labelled(timed(source([blob],[0])),'later','EV-LATER',[LATER_START,LATER_END]);
  changed.generationSequence=later.generationSequence+1;seal(changed);
  await catalogOf(f,[a,changed],8);await f.write(changed.assets[0].deliveryPath,blob);
  now.now=DURING;
  const during=await refreshed(service);
  assert.deepEqual(game(during,'EV-LATER'),{eventKey:'EV-LATER',state:'ready',code:null,counts:{ready:1,loading:0,held:0,waiting:0,failed:0,ended:0}});
  assert.deepEqual(plain(during.selections.find(x=>x.eventKey==='EV-LATER')),{selectionId:changed.selectionId,eventKey:'EV-LATER',state:'ready',code:'UPDATE_HELD_IN_GAME'},
    'Ready on the snapshot it has, the update held');
  assert.deepEqual(await snapshots(f),first,'nothing staged in the game');
  now.now=AFTER;
  const after=await refreshed(service);
  assert.deepEqual(plain(after.selections.find(x=>x.eventKey==='EV-LATER')),{selectionId:changed.selectionId,eventKey:'EV-LATER',state:'ready',code:null});
  assert.equal((await snapshots(f)).length,first.length+1,'the new media loaded after the game');
});

test('a selection that keeps failing backs off 5, 15, then 60 minutes; a new catalog tries at once',async t=>{
  const f=await fixture(t),a=timed(source([image('png',10)],[0]));
  await catalogOf(f,[a],7);
  const clock={now:BEFORE},rec=recorded();
  const machine=await machineFor(f),service=harness(t,machine,clock,{provider:{createCoordinator:rec.createCoordinator}});
  const MIN=60*1000,tries=[];
  const at=async minutes=>{clock.now=BEFORE+minutes*MIN;const state=await refreshed(service);tries.push(rec.prepares());return state.selections[0];};
  const first=await at(0);assert.equal(first.state,'failed');
  for(const minutes of [1,4.99,5,9,19.99,20,79.99,80,139])await at(minutes);
  assert.deepEqual(tries,[1,1,1,2,2,2,3,3,4,4],'5 minutes, then 15, then 60, then 60 again');
  assert.equal((await at(139.5)).state,'failed');assert.equal(tries.at(-1),4);
  await catalogOf(f,[a],8);
  await at(140);
  assert.equal(tries.at(-1),5,'a new catalog tries at once');
});

test('a pass that breaks leaves nothing Loading: each selection in flight says LOAD_FAILED',async t=>{
  const f=await fixture(t),m=timed(source());await f.publish(m);
  // A clock whose timers refuse anything but the 5-minute refresh breaks the pass when it arms its warm-up stop.
  const clocks=timers({refuse:ms=>ms!==5*60*1000});
  const machine=await machineFor(f),service=harness(t,machine,{now:BEFORE},{},clocks);
  const state=await refreshed(service);
  assert.equal(state.code,'LOAD_FAILED');
  assert.deepEqual(plain(state.selections),[{selectionId:m.selectionId,eventKey:m.event.eventKey,state:'failed',code:'LOAD_FAILED'}]);
  assert.equal(state.games[0].state,'failed');
});

test('the setup command\'s service loads nothing and says loading is off',async t=>{
  const f=await fixture(t),m=timed(source());await f.publish(m);
  const machine=await machineFor(f),service=createExchangeSourceService(machine,{acceptance:false});t.after(()=>service.close());
  assert.equal((await service.refreshCatalog()).ok,true);await service.whenLoaded();
  assert.deepEqual(plain(service.loadingState()),{code:'LOADING_OFF',at:null,catalogSequence:null,games:[],selections:[]});
  assert.deepEqual(await snapshots(f),[]);
});
