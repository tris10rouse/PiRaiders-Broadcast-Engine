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
  assert.deepEqual(plain(selectionLoadState('HELD_IN_GAME',false,null)),{state:'failed',code:'HELD_IN_GAME'},'arrived in its game: not loaded');
  assert.deepEqual(plain(selectionLoadState('APPROVAL_CAPACITY_EXCEEDED',false,null)),{state:'failed',code:'APPROVAL_CAPACITY_EXCEEDED'});
  assert.equal(loadable('ACCEPTED',false),true);assert.equal(loadable('HELD_IN_GAME',true),true);assert.equal(loadable('HELD_IN_GAME',false),false);assert.equal(loadable('MEDIA_INCOMPLETE',true),false);
});

test('a game\'s state: no media, loading, could not load, ready beside what waits, ended, waiting',()=>{
  const s=(state,code=null)=>({state,code});
  assert.deepEqual(plain(gameLoadState([])),{state:'none',code:null,counts:{ready:0,loading:0,waiting:0,failed:0,ended:0}});
  assert.equal(gameLoadState([s('ready'),s('loading'),s('failed','X')]).state,'loading');
  assert.deepEqual(plain(gameLoadState([s('ready'),s('failed','CACHE_CHANGED'),s('failed','OTHER')])),{state:'failed',code:'CACHE_CHANGED',counts:{ready:1,loading:0,waiting:0,failed:2,ended:0}});
  assert.deepEqual(plain(gameLoadState([s('ready'),s('waiting','MEDIA_INCOMPLETE')])),{state:'ready',code:null,counts:{ready:1,loading:0,waiting:1,failed:0,ended:0}},'media still coming never hides what is ready');
  assert.equal(gameLoadState([s('ended','EVENT_FINISHED'),s('ended','EVENT_FINISHED')]).state,'ended');
  assert.deepEqual(plain(gameLoadState([s('waiting','WINDOW_NOT_DEFINED'),s('ended','EVENT_FINISHED')])),{state:'waiting',code:'WINDOW_NOT_DEFINED',counts:{ready:0,loading:0,waiting:1,failed:0,ended:1}});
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
  return{pending,setTimeout:(fn,ms)=>{const id={id:++next,unref(){}};pending.set(id,{fn,ms});return id;},clearTimeout:id=>{pending.delete(id);}};
}
function harness(t,machine,clock,trusted={}){
  const clocks=timers();
  const service=createExchangeSourceService(machine,{...trusted,acceptance:{nowMs:()=>clock.now,setTimeout:clocks.setTimeout,clearTimeout:clocks.clearTimeout}});
  t.after(()=>service.close());return service;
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
  assert.deepEqual(game(state,m.event.eventKey),{eventKey:m.event.eventKey,state:'ready',code:null,counts:{ready:1,loading:0,waiting:0,failed:0,ended:0}});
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
  assert.deepEqual(game(state,a.event.eventKey),{eventKey:a.event.eventKey,state:'ready',code:null,counts:{ready:1,loading:0,waiting:1,failed:0,ended:0}});
  assert.deepEqual(plain(state.selections).map(s=>s.state+'/'+s.code).sort(),['ready/null','waiting/MEDIA_INCOMPLETE']);
  assert.equal((await snapshots(f)).length,1);
});

test('a selection with no window waits for the Scheduler and loads nothing',async t=>{
  const f=await fixture(t),m=source();await f.publish(m);
  const machine=await machineFor(f),service=harness(t,machine,{now:BEFORE});
  const state=await refreshed(service);
  assert.deepEqual(game(state,m.event.eventKey),{eventKey:m.event.eventKey,state:'waiting',code:'WINDOW_NOT_DEFINED',counts:{ready:0,loading:0,waiting:1,failed:0,ended:0}});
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
    assert.deepEqual(game(state,a.event.eventKey),{eventKey:a.event.eventKey,state:'failed',code:'HELD_IN_GAME',counts:{ready:0,loading:0,waiting:0,failed:1,ended:0}},
      'arrived in its own game: not loaded until it ends');
    assert.deepEqual(game(state,'EV-LATER'),{eventKey:'EV-LATER',state:'loading',code:null,counts:{ready:0,loading:1,waiting:0,failed:0,ended:0}},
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
  const order=[],started=latch(),gate=latch();let first=true;
  // The real coordinator, with the first preparation held until the test lets it go.
  const createCoordinator=(...args)=>{
    const real=createExchangeSourceCoordinator(...args);
    return Object.freeze({...real,prepareSelection:async(identity,options)=>{
      order.push('prepare:'+identity[4]);
      if(first){first=false;started.release();await gate.promise;}
      return real.prepareSelection(identity,options);
    }});
  };
  const machine=await machineFor(f),service=harness(t,machine,{now:BEFORE},{provider:{createCoordinator}});
  const r=await service.refreshCatalog();assert.equal(r.ok,true,r.code);
  await started.promise;
  let settled=false;
  const again=service.refreshCatalog().then(value=>{settled=true;order.push('refreshed');return value;});
  await new Promise(resolve=>setTimeout(resolve,100));
  assert.equal(settled,false,'the refresh waits for the one load already running');
  gate.release();
  const value=await again;assert.equal(value.ok,true,value.code);
  await service.whenLoaded();
  assert.deepEqual(order,['prepare:'+a.identityTuple[4],'refreshed','prepare:second'],'the pass started nothing more while the refresh ran');
  assert.deepEqual(service.loadingState().games.map(g=>g.state),['ready','ready']);
  assert.equal((await snapshots(f)).length,2);
});

test('the setup command\'s service loads nothing and says loading is off',async t=>{
  const f=await fixture(t),m=timed(source());await f.publish(m);
  const machine=await machineFor(f),service=createExchangeSourceService(machine,{acceptance:false});t.after(()=>service.close());
  assert.equal((await service.refreshCatalog()).ok,true);await service.whenLoaded();
  assert.deepEqual(plain(service.loadingState()),{code:'LOADING_OFF',at:null,catalogSequence:null,games:[],selections:[]});
  assert.deepEqual(await snapshots(f),[]);
});
