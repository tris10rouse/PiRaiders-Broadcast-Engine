'use strict';
// Q-096 (Q-085 part 3): media loaded by itself, Ready or Loading. The pure
// rules, the provider's background preparation, then the source service on a
// synthetic exchange folder with an injected clock and timers. All
// identities, labels and windows are synthetic.
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs/promises'),fsSync=require('node:fs'),path=require('node:path'),crypto=require('node:crypto');
const {selectionLoadState,gameLoadState,loadQueue,loadReason,GAME_DAY_LOAD_REASONS}=require('../scripts/lib/game-day-loading.cjs');
const {loadGameDayMachineConfig}=require('../scripts/lib/game-day-catalog.cjs');
const {createExchangeApprovalStore}=require('../scripts/lib/exchange-approval-store.cjs');
const {createExchangeSourceService,warmWindows}=require('../scripts/lib/exchange-source-service.cjs');
const {normalizePreparedEventProfile}=require('../scripts/lib/prepared-event-profile.cjs');
const {fixture,source,image,seal,copy,profileFor,providerFor}=require('./exchange-provider-fixtures.cjs');
const {admitExchangeCandidate}=require('../scripts/lib/exchange-source-provider.cjs');

const START='2026-10-23T18:00:00-05:00',END='2026-10-23T23:45:00-05:00';
const LATER_START='2026-10-30T18:00:00-05:00',LATER_END='2026-10-30T23:45:00-05:00';
const BEFORE=Date.parse('2026-10-20T12:00:00Z'),DURING=Date.parse('2026-10-24T01:00:00Z'),BETWEEN=Date.parse('2026-10-26T12:00:00Z');
const UUID=/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const timing=(startsAt=START,endsAt=END)=>({timeZone:'America/Chicago',eventStartsAt:null,startSource:'missing',eventEndsAt:null,endSource:'missing',
  broadcastWindow:{startsAt,endsAt,startSource:'override',endSource:'override'},operatingWindow:null,unavailableReasons:[]});
function timed(m,startsAt=START,endsAt=END){m.event.timing=timing(startsAt,endsAt);return seal(m);}
function labelled(base,label,eventKey){
  const m=copy(base);m.identityTuple[4]=label;m.button.displayLabel=label;m.button.normalizedLabel=label;
  if(eventKey){m.identityTuple[1]=eventKey;m.event.eventKey=eventKey;}
  return seal(m);
}
// Publishes each selection's manifest, then one catalog grouping them by event.
async function catalogOf(f,list,sequence){
  const published=[];for(const m of list)published.push(await f.publish(m));
  const events=[];
  for(const p of published){
    const event=p.catalog.events[0],same=events.find(e=>e.eventKey===event.eventKey);
    if(same)same.selections.push(...event.selections);else events.push(copy(event));
  }
  await f.write('catalog.json',{...published[0].catalog,catalogSequence:sequence,events});
}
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
  assert.equal((await createExchangeApprovalStore().initialize(machine.source.approvalDirectory,machine.source.approvalStoreId)).ok,true);
  return machine;
}
function harness(t,machine,clock){
  const service=createExchangeSourceService(machine,{acceptance:{nowMs:()=>clock.now,setTimeout:()=>({unref(){}}),clearTimeout:()=>{}}});
  t.after(()=>service.close());return service;
}
async function settled(service){
  const until=Date.now()+60000;
  while(Date.now()<until&&(service.loadingState().loading||service.loadingState().code==='LOADING_NOT_RUN'))await new Promise(r=>setTimeout(r,5));
  assert.equal(service.loadingState().loading,false,'the background load finished');
  return service.loadingState();
}
// Loads one more item of tonight's game before it, so the PC does not see that game for the first time while it is on.
async function seenBefore(f,service,clock){
  const here=timed(labelled(source(),'here')),now=clock.now;await catalogOf(f,[here],6);clock.now=BEFORE;
  assert.equal((await service.refreshCatalog()).ok,true);await settled(service);clock.now=now;return here;
}
async function snapshots(f){try{return(await fs.readdir(f.config.cacheDir)).filter(n=>UUID.test(n)).sort();}catch{return[];}}
const games=state=>Object.fromEntries(state.games.map(g=>[g.eventKey,[g.state,g.code]]));
function noPaths(value,f){const text=JSON.stringify(value);for(const p of [f.parent,f.config.sourceRoot,f.config.cacheDir])assert.equal(text.includes(p),false,'no private path');}

test('a selection\'s load state: ready, loading (held or paused), failed, waiting, finished; removed is not counted',()=>{
  const s=args=>selectionLoadState(args);
  assert.deepEqual(s({acceptance:'ACCEPTED',ready:true}),{state:'READY',code:null});
  assert.deepEqual(s({acceptance:'ACCEPTED',ready:true,held:true}),{state:'READY',code:null},'in its game, already loaded');
  assert.deepEqual(s({acceptance:'ACCEPTED'}),{state:'LOADING',code:null});
  assert.deepEqual(s({acceptance:'ACCEPTED',held:true}),{state:'LOADING',code:'HELD_IN_GAME'});
  assert.deepEqual(s({acceptance:'ACCEPTED',paused:'LOAD_PAUSED'}),{state:'LOADING',code:'LOAD_PAUSED'});
  assert.deepEqual(s({acceptance:'ACCEPTED',failure:'ASSET_MISSING'}),{state:'FAILED',code:'ASSET_MISSING'});
  assert.deepEqual(s({acceptance:'HELD_IN_GAME'}),{state:'LOADING',code:'HELD_IN_GAME'});
  for(const code of ['MEDIA_INCOMPLETE','MEDIA_EMPTY','WINDOW_NOT_DEFINED','EVENT_INELIGIBLE'])
    assert.deepEqual(s({acceptance:code,failure:'ASSET_MISSING'}),{state:'WAITING',code},'waiting for the Scheduler is never a failed load');
  assert.deepEqual(s({acceptance:'EVENT_FINISHED'}),{state:'FINISHED',code:'EVENT_FINISHED'});
  assert.equal(s({acceptance:'MEDIA_REMOVED'}),null);
  assert.deepEqual(s({acceptance:'APPROVAL_IO_FAILED'}),{state:'FAILED',code:'APPROVAL_IO_FAILED'});
  assert.deepEqual(s({acceptance:null}),{state:'FAILED',code:'LOAD_FAILED'});
});

test('a game\'s one state: what waits or fails never hides what is ready',()=>{
  const r={state:'READY',code:null},l={state:'LOADING',code:'HELD_IN_GAME'},w={state:'WAITING',code:'MEDIA_INCOMPLETE'},
    x={state:'FAILED',code:'ASSET_MISSING'},e={state:'FINISHED',code:'EVENT_FINISHED'};
  assert.deepEqual(gameLoadState([]),{state:'NO_MEDIA',code:null,counts:{ready:0,loading:0,waiting:0,failed:0,finished:0}});
  assert.deepEqual(gameLoadState([null]),gameLoadState([]),'removed entries only: nothing assigned');
  assert.deepEqual(gameLoadState([r,r]),{state:'READY',code:null,counts:{ready:2,loading:0,waiting:0,failed:0,finished:0}});
  assert.deepEqual(gameLoadState([r,w]),{state:'READY',code:null,counts:{ready:1,loading:0,waiting:1,failed:0,finished:0}},'ready, one still coming from the Scheduler');
  assert.equal(gameLoadState([r,l,x]).state,'LOADING');assert.equal(gameLoadState([r,l,x]).code,'HELD_IN_GAME');
  assert.deepEqual(gameLoadState([r,x,w]),{state:'COULD_NOT_LOAD',code:'ASSET_MISSING',counts:{ready:1,loading:0,waiting:1,failed:1,finished:0}});
  assert.deepEqual(gameLoadState([w,null]),{state:'WAITING',code:'MEDIA_INCOMPLETE',counts:{ready:0,loading:0,waiting:1,failed:0,finished:0}});
  assert.equal(gameLoadState([e,e]).state,'FINISHED');assert.equal(gameLoadState([e,w]).state,'WAITING');
  const q=loadQueue([{selectionId:'a',acceptance:'ACCEPTED',failure:'ASSET_MISSING'},{selectionId:'b',acceptance:'ACCEPTED'},{selectionId:'c',acceptance:'ACCEPTED',ready:true},
    {selectionId:'d',acceptance:'ACCEPTED',held:true},{selectionId:'e',acceptance:'MEDIA_INCOMPLETE'},{selectionId:'f',acceptance:'HELD_IN_GAME'}]);
  assert.deepEqual(q.map(i=>i.selectionId),['b','a'],'only accepted, not loaded, not held; a failed one goes last');
});

test('the provider prepares a selection into the cache with no playback driver, and never while one is open',async t=>{
  const f=await fixture(t),m=source();await f.publish(m);
  const provider=providerFor(t,f);
  assert.equal((await provider.refreshCatalog()).ok,true);
  const driver=provider.createPreparedMedia(normalizePreparedEventProfile(profileFor(f,m)));
  await assert.rejects(provider.prepareSelection(m.identityTuple),{code:'PLAYBACK_OPEN'});
  assert.deepEqual(await snapshots(f),[],'nothing loaded while a playback is prepared');
  driver.close();
  const answer=await provider.prepareSelection(m.identityTuple);
  assert.equal(answer.ok,true);assert.equal(answer.selectionId,m.selectionId);assert.equal(answer.playbackFingerprint,m.playbackFingerprint);
  assert.deepEqual(await snapshots(f),[answer.snapshotId]);noPaths(answer,f);
  assert.equal(provider.snapshot().busy,false);
  const missing=labelled(source([image('png',10)],[0]),'missing');await f.publish(missing);
  await assert.rejects(provider.prepareSelection(missing.identityTuple),error=>/^[A-Z][A-Z0-9_]+$/.test(error.code)&&error.code!=='PROVIDER_FAILED');
  assert.deepEqual(await snapshots(f),[answer.snapshotId],'a failed load leaves nothing');
});

test('an accepted selection\'s media loads into the cache by itself, once; Ready with no Prepare press, nothing activated',async t=>{
  const f=await fixture(t),m=timed(source());await f.publish(m);
  const machine=await machineFor(f),service=harness(t,machine,{now:BEFORE});
  assert.equal(service.loadingState().code,'LOADING_NOT_RUN');
  assert.equal((await service.refreshCatalog()).ok,true);
  const state=await settled(service);
  assert.equal(state.code,null);
  assert.deepEqual(games(state),{[m.event.eventKey]:['READY',null]});
  // Q-126: gameId is the playback id the media list and the start route use, mediaId the selection's own.
  const listed=await service.playbackCatalog.list();
  assert.deepEqual(JSON.parse(JSON.stringify(state.selections)),[{selectionId:m.selectionId,eventKey:m.event.eventKey,mediaId:state.selections[0].mediaId,gameId:listed[0].eventId,state:'READY',code:null,loadingNow:false}]);
  assert.match(listed[0].eventId,/^game-[a-f0-9]{40}$/);assert.match(state.selections[0].mediaId,/^sel-[a-f0-9]{40}$/);
  const cache=await snapshots(f);assert.equal(cache.length,1,'loaded once');
  noPaths(state,f);
  assert.equal(service.status().provider.busy,false,'nothing holds the source after loading');
  // Activating playback stays a press: the loaded media is listed, nothing plays.
  assert.equal((await service.playbackCatalog.list()).length,1);
  assert.equal((await service.refreshCatalog()).ok,true);
  assert.deepEqual(games(await settled(service)),{[m.event.eventKey]:['READY',null]});
  assert.deepEqual(await snapshots(f),cache,'media already in the cache is not loaded again');
  // A restarted service finds it in the cache, verified, and loads nothing.
  service.close();
  for(let i=0;i<400;i++){try{const again=createExchangeSourceService(machine,{acceptance:{nowMs:()=>BEFORE,setTimeout:()=>({unref(){}}),clearTimeout:()=>{}}});t.after(()=>again.close());
    assert.equal((await again.refreshCatalog()).ok,true);assert.deepEqual(games(await settled(again)),{[m.event.eventKey]:['READY',null]});break;}
  catch(error){if(error.code!=='PROVIDER_ALREADY_OPEN')throw error;await new Promise(r=>setTimeout(r,5));}}
  assert.deepEqual(await snapshots(f),cache,'not loaded again after a restart');
});

test('nothing loads while a game is in its window; another game waits too; after it ends the next game loads',async t=>{
  const f=await fixture(t),tonight=timed(source()),later=timed(labelled(source(),'later','EV-LATER'),LATER_START,LATER_END);
  const machine=await machineFor(f),clock={now:DURING},service=harness(t,machine,clock),here=await seenBefore(f,service,clock);
  await catalogOf(f,[here,tonight,later],7);
  assert.equal((await service.refreshCatalog()).ok,true);
  const held=await settled(service);
  assert.deepEqual(games(held),{[tonight.event.eventKey]:['LOADING','HELD_IN_GAME'],'EV-LATER':['LOADING','LOAD_PAUSED']});
  assert.equal(held.code,'LOAD_PAUSED');
  assert.equal(service.gameOn(),true,'Q-122: a game in its window is a game on');
  const byStart=(a,b)=>a.start.localeCompare(b.start);
  const TONIGHT={start:'2026-10-23T22:45:00.000Z',end:'2026-10-24T04:45:00.000Z'};
  assert.deepEqual([...service.gameWindows()].map(w=>({...w})).sort(byStart),[TONIGHT,{start:'2026-10-23T22:45:00.000Z',end:'2026-10-24T04:45:00.000Z'},
    {start:'2026-10-30T22:45:00.000Z',end:'2026-10-31T04:45:00.000Z'}],'Q-156: each game from its warm-up to its end, for the update');
  assert.equal((await snapshots(f)).length,1,'nothing is loaded during a game');
  clock.now=BETWEEN;
  assert.equal(service.gameOn(),false,'Q-122: no game on between games');
  assert.equal((await service.refreshCatalog()).ok,true);
  const after=await settled(service);
  assert.deepEqual(games(after),{[tonight.event.eventKey]:['FINISHED','EVENT_FINISHED'],'EV-LATER':['READY',null]});
  assert.equal((await snapshots(f)).length,2);
  service.close();assert.equal(service.gameOn(),false,'a closed service knows no game');
});

test('Q-122: no game is on before the first acceptance pass or with acceptance off',async t=>{
  const f=await fixture(t),m=timed(source());await f.publish(m);
  const machine=await machineFor(f),service=harness(t,machine,{now:DURING});
  assert.equal(service.gameOn(),false,'before the first pass');
  assert.equal(service.gameWindows(),null,'Q-156: the games not read yet hold an update');
  service.close();
  const off=createExchangeSourceService(machine,{});t.after(()=>off.close());
  assert.equal(off.gameOn(),false,'acceptance off');
  off.close();
  const none=createExchangeSourceService(machine,{acceptance:false});t.after(()=>none.close());
  assert.deepEqual(none.gameWindows(),[],'Q-156: acceptance off lists no game of its own');
});

test('Q-156: a game window that cannot be read is listed with no times, so the update holds',()=>{
  assert.deepEqual(warmWindows([{start:START,end:END,prewarmMinutes:15},{start:'not a time',end:END,prewarmMinutes:15}]).map(w=>({...w})),
    [{start:'2026-10-23T22:45:00.000Z',end:'2026-10-24T04:45:00.000Z'},{start:null,end:null}]);
  const timing=require('../scripts/lib/engine-update-timing.cjs');
  const decided=timing.decideInstall({engineGames:warmWindows([{start:'x',end:END,prewarmMinutes:15}]),courierGames:[],onOutput:false,loading:false,copying:false,courierPass:false,
    nowMs:BEFORE,utcOffsetMinutes:-300,mode:'fast'});
  assert.notEqual(decided.action,'install','an unreadable game is never read as no game');
});

test('media that fails to load or waits for the Scheduler never blocks the game\'s other media',async t=>{
  const f=await fixture(t),good=timed(source()),bad=timed(labelled(source([image('png',10)],[0]),'missing'));
  await catalogOf(f,[good,bad],9);
  const machine=await machineFor(f),service=harness(t,machine,{now:BEFORE});
  assert.equal((await service.refreshCatalog()).ok,true);
  const state=await settled(service);
  const game=state.games.find(g=>g.eventKey===good.event.eventKey);
  // Q-098: a picture not in the exchange folder says so (not the staging step's SNAPSHOT_IO), with its reason.
  assert.equal(game.state,'COULD_NOT_LOAD');assert.equal(game.code,'MEDIA_FILE_MISSING');assert.equal(game.reason,'file-missing');
  assert.deepEqual({...game.counts},{ready:1,loading:0,waiting:0,failed:1,finished:0});
  const by=Object.fromEntries(state.selections.map(s=>[s.selectionId,s.state]));
  assert.deepEqual(by,{[good.selectionId]:'READY',[bad.selectionId]:'FAILED'});
  assert.equal((await snapshots(f)).length,1);noPaths(state,f);
});

// Q-098 (Q-085 part 5): every failed load has one fixed reason the page words
// and Diagnose prints; a code nothing words is 'other', never a guess.
test('a failed load\'s code gives one fixed reason',()=>{
  assert.deepEqual([...GAME_DAY_LOAD_REASONS],['file-missing','storage-full','file-changed','picture-unreadable','video-unplayable','too-large','too-slow','checks-failed','other']);
  const cases={MEDIA_FILE_MISSING:'file-missing',STORAGE_FULL:'storage-full',SOURCE_CHANGED:'file-changed',HASH_MISMATCH:'file-changed',LENGTH_MISMATCH:'file-changed',
    IMAGE_DECODE_FAILED:'picture-unreadable',UNSUPPORTED_IMAGE:'picture-unreadable',TOTAL_LIMIT:'too-large',IMAGE_DIMENSION_LIMIT:'too-large',
    COORDINATOR_TIMEOUT:'too-slow',IMAGE_TIMEOUT:'too-slow',METADATA_SCHEMA_INVALID:'checks-failed',TIMING_WINDOW_INVALID:'checks-failed',PROBLEM_SLOT_UNKNOWN:'checks-failed',
    SNAPSHOT_IO:'other',APPROVAL_WRITE_FAILED:'other',LOAD_FAILED:'other'};
  for(const [code,reason] of Object.entries(cases))assert.equal(loadReason(code),reason,code);
  for(const bad of [null,undefined,'','lower_case',42])assert.equal(loadReason(bad),'other');
});

test('a load the staging step could not read or write says which: a missing picture, a full disk (Q-098)',async t=>{
  // The coordinator's code stays SNAPSHOT_IO (the Scheduler's reports read it with the fault); the load answers the plain kind.
  for(const [fault,code] of [[{storageFull:true},'STORAGE_FULL'],[{assetMissing:true},'MEDIA_FILE_MISSING'],[{},'SNAPSHOT_IO']]){
    const f=await fixture(t,{stage:async()=>{throw Object.assign(Error('SNAPSHOT_IO'),{code:'SNAPSHOT_IO'},fault);}}),m=source();await f.publish(m);
    const status=await f.coordinator.prepareSelection(m.identityTuple);
    assert.equal(status.code,'SNAPSHOT_IO');
    assert.equal(status.faultKind,fault.storageFull?'storage-full':fault.assetMissing?'asset-missing':undefined);
    const provider=providerFor(t,f);assert.equal((await provider.refreshCatalog()).ok,true);
    await assert.rejects(provider.prepareSelection(m.identityTuple),{code},code);
  }
});

test('a game whose picture is missing says which, and loads once it arrives (Q-098)',async t=>{
  const f=await fixture(t),m=timed(source());await f.publish(m);
  for(const a of m.assets)await fs.rm(path.join(f.config.sourceRoot,...a.deliveryPath.split('/')));
  const machine=await machineFor(f),service=harness(t,machine,{now:BEFORE});
  assert.equal((await service.refreshCatalog()).ok,true);
  const state=await settled(service);
  assert.deepEqual(state.games.map(g=>[g.state,g.code,g.reason]),[['COULD_NOT_LOAD','MEDIA_FILE_MISSING','file-missing']]);
  noPaths(state,f);
  // The pictures arrive (Drive finished copying): the next pass loads them, no reason left.
  await f.publish(m);
  assert.equal((await service.refreshCatalog()).ok,true);
  assert.deepEqual((await settled(service)).games.map(g=>[g.state,g.code,g.reason]),[['READY',null,null]]);
});

test('loads wait while a playback is prepared on this PC, and go on once it is closed',async t=>{
  const f=await fixture(t),m=timed(source());await f.publish(m);
  const machine=await machineFor(f),service=harness(t,machine,{now:BEFORE});
  const profile=normalizePreparedEventProfile({schemaVersion:1,provider:'exchange-v1',eventId:'approved-engine-selection',
    productionWindow:{start:'2026-10-23T23:00:00.000Z',end:'2026-10-24T04:45:00.000Z',prewarmMinutes:15},spx:machine.spx,
    caspar:{...machine.caspar,runtimeDir:path.join(machine.runtimeRoot,'approved-engine-selection')},
    media:{provider:'exchange-ordered-v1',providerId:'approved-feed',binding:copy(machine.source.binding),identityTuple:[...m.identityTuple],cacheDir:machine.cacheRoot,startup:{mode:'source'}},
    presentation:machine.presentation,rossTalk:machine.rossTalk,output:machine.output});
  const driver=await service.preparedMedia(profile);
  assert.equal((await service.refreshCatalog()).ok,true);
  const state=await settled(service);
  assert.deepEqual(games(state),{[m.event.eventKey]:['LOADING','PLAYBACK_OPEN']},'no load while a playback is prepared');
  assert.deepEqual(await snapshots(f),[]);
  driver.close();
  assert.equal((await service.refreshCatalog()).ok,true);
  assert.deepEqual(games(await settled(service)),{[m.event.eventKey]:['READY',null]},'loaded once it closed');
  assert.equal((await snapshots(f)).length,1);
});

// Q-133 (Q-111 part 3, docs/design/SEND_NOW.md): media sent now loads during
// its game, beside an open playback, never over what is on output or cued.
async function tree(dir){
  const out={};
  for(const entry of await fs.readdir(dir,{withFileTypes:true,recursive:true})){
    if(!entry.isFile())continue;
    const file=path.join(entry.parentPath||entry.path,entry.name);
    out[path.relative(dir,file)]=crypto.createHash('sha256').update(await fs.readFile(file)).digest('hex');
  }
  return out;
}
async function sendNowFile(f,catalogSequence,marks){
  await f.write('send-now.json',{contractVersion:'piraiders-send-now/1',feedId:f.config.binding.feedId,epoch:f.config.binding.epoch,catalogSequence,
    generatedAt:new Date(PRESS).toISOString(),marks});
}
const PRESS=DURING-10*60000,WARM_UP=Date.parse(START)-15*60000;
const fileMark=(m,sendNowMs=PRESS,untilMs=Date.parse(END))=>({eventKey:m.event.eventKey,selectionId:m.selectionId,generationSequence:m.generationSequence,
  sendNow:new Date(sendNowMs).toISOString(),until:new Date(untilMs).toISOString()});
// A playback of the media through the source service's own provider.
const playbackProfile=(machine,m)=>normalizePreparedEventProfile({schemaVersion:1,provider:'exchange-v1',eventId:'approved-engine-selection',
  productionWindow:{start:'2026-10-23T23:00:00.000Z',end:'2026-10-24T04:45:00.000Z',prewarmMinutes:15},spx:machine.spx,
  caspar:{...machine.caspar,runtimeDir:path.join(machine.runtimeRoot,'approved-engine-selection')},
  media:{provider:'exchange-ordered-v1',providerId:'approved-feed',binding:copy(machine.source.binding),identityTuple:[...m.identityTuple],cacheDir:machine.cacheRoot,startup:{mode:'source'}},
  presentation:machine.presentation,rossTalk:machine.rossTalk,output:machine.output});
// A service whose source-root check (the step just before each load starts) runs `hook` once armed.
function hooked(t,machine,clock,hook){
  const service=createExchangeSourceService(machine,{acceptance:{nowMs:()=>clock.now,setTimeout:()=>({unref(){}}),clearTimeout:()=>{}},
    realpath:async p=>{if(hook.armed&&/\bloadPass\b/.test(Error().stack)){hook.armed=false;hook.run();}return fs.realpath(p);}});
  t.after(()=>service.close());return service;
}
// The same media, new pictures: a new generation with another playback fingerprint.
function newVersion(m){const next=source([image('png',125),image('jpeg',125)]);next.generationSequence=m.generationSequence+1;return timed(next);}

test('the provider loads Send now media beside an open playback, never the media it plays, and the playing snapshot stays byte-for-byte the same',async t=>{
  const f=await fixture(t),a=source(),b=labelled(source(),'second');
  await catalogOf(f,[a,b],3);
  const provider=providerFor(t,f);
  assert.equal((await provider.refreshCatalog()).ok,true);
  const profile=normalizePreparedEventProfile(profileFor(f,a)),driver=provider.createPreparedMedia(profile),playing=await driver.initial();
  const before=await tree(playing.snapshotDir);
  assert.ok(Object.keys(before).length>1);
  await assert.rejects(provider.prepareSelection(b.identityTuple),{code:'PLAYBACK_OPEN'},'without Send now: waits as before');
  await assert.rejects(provider.prepareSelection(a.identityTuple,{beside:true}),{code:'MEDIA_ON_OUTPUT'},'the media on output is never loaded over');
  const answer=await provider.prepareSelection(b.identityTuple,{beside:true});
  assert.equal(answer.ok,true);assert.equal(answer.selectionId,b.selectionId);noPaths(answer,f);
  assert.notEqual(path.join(f.config.cacheDir,answer.snapshotId),playing.snapshotDir,'a new snapshot, beside');
  assert.deepEqual(await tree(playing.snapshotDir),before,'the open playback\'s files are untouched');
  assert.equal(admitExchangeCandidate(driver.admissionToken(),profile),true,'the open playback is still admitted');
  assert.deepEqual(await driver.resolveReload({acceptedSnapshot:playing}).then(r=>r.snapshotDir),playing.snapshotDir,'Reload keeps what plays');
  assert.throws(()=>provider.prepareSelection(b.identityTuple,{beside:'yes'}),{code:'PROVIDER_OPTIONS_INVALID'});
  driver.close();
  assert.equal((await provider.prepareSelection(a.identityTuple)).ok,true,'once closed, it loads as before');
});

test('a playback\'s own work goes before a Send now load: admission holds, Reload is not refused BUSY, the load answers LOAD_PREEMPTED',async t=>{
  const f=await fixture(t),a=source(),b=labelled(source(),'second');
  await catalogOf(f,[a,b],3);
  const provider=providerFor(t,f);
  assert.equal((await provider.refreshCatalog()).ok,true);
  const profile=normalizePreparedEventProfile(profileFor(f,a)),driver=provider.createPreparedMedia(profile),playing=await driver.initial();
  const load=provider.prepareSelection(b.identityTuple,{beside:true});
  assert.equal(provider.snapshot().loading,true,'the load holds the slot');
  assert.equal(admitExchangeCandidate(driver.admissionToken(),profile),true,'admission is not held up by a background load');
  const reload=driver.resolveReload({acceptedSnapshot:playing});
  await assert.rejects(load,{code:'LOAD_PREEMPTED'});
  assert.equal((await reload).snapshotDir,playing.snapshotDir);
  assert.equal(provider.snapshot().busy,false);
  assert.equal((await provider.prepareSelection(b.identityTuple,{beside:true})).ok,true,'the next load goes on');
});

// A game this PC first sees when it is on: set up, or paired, on the day of the game.
const listed=async service=>(await service.playbackCatalog.list()).map(e=>e.eventId);
function firstSight(t,machine,clock,playing){
  const service=createExchangeSourceService(machine,{playing:()=>playing.on,acceptance:{nowMs:()=>clock.now,setTimeout:()=>({unref(){}}),clearTimeout:()=>{}}});
  t.after(()=>service.close());return service;
}
test('a game first seen in its warm-up or while it is on loads at once, and is listed for playback once its media is here; later changes wait',async t=>{
  for(const now of [WARM_UP,DURING]){
    const f=await fixture(t),one=timed(source()),two=timed(labelled(source(),'two'));await catalogOf(f,[one,two],7);
    const machine=await machineFor(f),clock={now},service=firstSight(t,machine,clock,{on:false});
    const pass=service.refreshCatalog();
    // Asked all the time, as the outputs' opener does: never listed with a part of its media.
    let over=false;const early=[];const ask=(async()=>{while(!over){const [names,have]=[await listed(service),(await snapshots(f)).length];if(names.length)early.push(have);await new Promise(r=>setTimeout(r,2));}})();
    assert.equal((await pass).ok,true);const state=await settled(service);over=true;await ask;
    assert.deepEqual(games(state),{[one.event.eventKey]:['READY',null]});
    assert.deepEqual(early.filter(n=>n<2),[]);
    assert.equal((await listed(service)).length,1);assert.equal((await snapshots(f)).length,2);
    const more=timed(labelled(source(),'more'));await catalogOf(f,[one,two,more],8);
    assert.equal((await service.refreshCatalog()).ok,true);
    assert.deepEqual((await settled(service)).selections.map(s=>s.code),[null,null,'HELD_IN_GAME'],'what is added later waits, or for Send now');
    assert.equal((await snapshots(f)).length,2);assert.equal((await listed(service)).length,1);
    service.close();
  }
});
test('a game first seen while another one plays loads beside it, is not listed until that one is over, and other games wait',async t=>{
  const f=await fixture(t),on=timed(source()),next=timed(labelled(source(),'next','EV-NEXT'),'2026-10-23T19:00:00-05:00','2026-10-24T02:00:00-05:00'),later=timed(labelled(source(),'later','EV-LATER'),LATER_START,LATER_END);
  await catalogOf(f,[on],6);
  const machine=await machineFor(f),clock={now:BEFORE},playing={on:false},service=firstSight(t,machine,clock,playing);
  assert.equal((await service.refreshCatalog()).ok,true);await settled(service);
  const [first]=await listed(service);assert.ok(first);
  clock.now=Date.parse('2026-10-23T19:30:00-05:00');playing.on=true;
  await catalogOf(f,[on,next,later],7);assert.equal((await service.refreshCatalog()).ok,true);
  assert.deepEqual(games(await settled(service)),{[on.event.eventKey]:['READY',null],'EV-NEXT':['READY',null],'EV-LATER':['LOADING','LOAD_PAUSED']});
  clock.now+=10*60000;assert.deepEqual(await listed(service).then(ids=>ids.includes(first)&&ids.length===2),true,'only the game on now and the one after it');
  clock.now=Date.parse(END)+60000;playing.on=false;
  assert.equal((await listed(service)).length,3);
});
test('a first game that still arrives is looked at every minute, and its media changed after it came waits for the end',async t=>{
  const f=await fixture(t),m=timed(source());await catalogOf(f,[m],7);const picture=path.join(f.config.sourceRoot,m.assets[0].deliveryPath);await fs.rename(picture,picture+'.later');
  const machine=await machineFor(f),clock={now:DURING},timers=[];
  const service=createExchangeSourceService(machine,{playing:()=>false,acceptance:{nowMs:()=>clock.now,setTimeout:(run,ms)=>{timers.push({run,ms});return{unref(){}};},clearTimeout:()=>{}}});t.after(()=>service.close());
  const tick=async(after=6*60000)=>{const at=timers.length;clock.now+=after;timers.at(-1).run();for(let n=0;n<500&&timers.length===at;n++)await new Promise(r=>setTimeout(r,10));await settled(service);return timers.at(-1).ms;};
  await service.refreshCatalog();await settled(service);await tick(0);
  assert.equal(await tick(60000),60000,'one game, not all here');
  await fs.rename(picture+'.later',picture);await tick(60000);assert.deepEqual(games(service.loadingState()),{[m.event.eventKey]:['READY',null]});
  assert.equal((await listed(service)).length,1);assert.equal(await tick(),5*60000);
  const next=timed(source([image('png',90),image('png',91)]));next.generationSequence=m.generationSequence+1;seal(next);await catalogOf(f,[next],8);
  await tick();assert.deepEqual(service.loadingState().selections.map(s=>s.code),['HELD_IN_GAME']);assert.equal((await snapshots(f)).length,1);
});
test('a game first seen while it is on whose picture never comes is listed for playback after three minutes',async t=>{
  const f=await fixture(t),m=timed(source());await catalogOf(f,[m],7);await fs.rm(path.join(f.config.sourceRoot,m.assets[0].deliveryPath));
  const machine=await machineFor(f),clock={now:DURING},service=firstSight(t,machine,clock,{on:false});
  assert.equal((await service.refreshCatalog()).ok,true);
  assert.deepEqual(games(await settled(service)),{[m.event.eventKey]:['COULD_NOT_LOAD','MEDIA_FILE_MISSING']});
  assert.deepEqual(await listed(service),[]);const before=service.playbackRevision();
  clock.now+=3*60000-1;assert.deepEqual(await listed(service),[]);
  clock.now+=1;assert.notEqual(service.playbackRevision(),before,'the opener reads the list again');
  assert.equal((await listed(service)).length,1);
});

test('Send now during a game: the marked media loads (Loading, then Ready); unmarked media and other games still wait',async t=>{
  const f=await fixture(t),sent=timed(source()),kept=timed(labelled(source(),'kept')),later=timed(labelled(source(),'later','EV-LATER'),LATER_START,LATER_END);
  const machine=await machineFor(f),clock={now:DURING},service=harness(t,machine,clock),here=await seenBefore(f,service,clock);
  await catalogOf(f,[here,sent,kept,later],7);
  await sendNowFile(f,7,[fileMark(sent)]);
  assert.equal((await service.refreshCatalog()).ok,true);
  const state=await settled(service);
  const by=Object.fromEntries(state.selections.map(s=>[s.selectionId,[s.state,s.code]]));
  assert.deepEqual(by,{[here.selectionId]:['READY',null],[sent.selectionId]:['READY',null],[kept.selectionId]:['LOADING','HELD_IN_GAME'],[later.selectionId]:['LOADING','LOAD_PAUSED']});
  assert.equal(state.code,'LOAD_PAUSED','the other game still waits');
  assert.equal((await snapshots(f)).length,2,'only the marked media is loaded');
  noPaths(state,f);
  // The mark runs out (its until): nothing more loads during the game.
  const more=timed(labelled(source(),'more'));
  await catalogOf(f,[here,sent,kept,later,more],8);
  await sendNowFile(f,8,[fileMark(more,PRESS,DURING+1000)]);
  clock.now=DURING+1000;
  assert.equal((await service.refreshCatalog()).ok,true);
  assert.deepEqual((await settled(service)).selections.find(s=>s.selectionId===more.selectionId).code,'HELD_IN_GAME');
  assert.equal((await snapshots(f)).length,2);
});

test('Send now load: the hold is asked again before every cache write',async t=>{
  const f=await fixture(t),first=timed(source()),second=timed(labelled(source(),'second'));
  const machine=await machineFor(f);
  // The clock moves past the second mark's until once the first load is in the cache, mid-pass.
  let at=null;
  const clock={set now(value){at=value===BEFORE?value:null;},get now(){if(at)return at;let n=0;try{n=fsSync.readdirSync(f.config.cacheDir).filter(x=>UUID.test(x)).length;}catch{}return n>1?DURING+1000:DURING;}};
  const service=harness(t,machine,clock),here=await seenBefore(f,service,clock);
  await catalogOf(f,[here,first,second],7);
  await sendNowFile(f,7,[fileMark(first),fileMark(second,PRESS,DURING+1000)]);
  assert.equal((await service.refreshCatalog()).ok,true);
  assert.equal(service.acceptanceState().counts.confirmed,2,'both accepted in the game');
  const by=Object.fromEntries((await settled(service)).selections.map(s=>[s.selectionId,[s.state,s.code]]));
  assert.deepEqual(by,{[here.selectionId]:['READY',null],[first.selectionId]:['READY',null],[second.selectionId]:['LOADING','HELD_IN_GAME']},'the second mark ran out before its load');
  assert.equal((await snapshots(f)).length,2);
});

test('Send now with media on output: a new version waits (MEDIA_ON_OUTPUT), other media loads beside it, the playing snapshot is unchanged',async t=>{
  const f=await fixture(t),a=timed(source());
  await catalogOf(f,[a],5);
  const machine=await machineFor(f),clock={now:BEFORE},service=harness(t,machine,clock);
  assert.equal((await service.refreshCatalog()).ok,true);
  assert.deepEqual(games(await settled(service)),{[a.event.eventKey]:['READY',null]});
  const profile=playbackProfile(machine,a);
  const driver=await service.preparedMedia(profile),playing=await driver.initial();
  const before=await tree(playing.snapshotDir);
  // During the game: a new version of the media on output and new media, both sent now.
  const a2=newVersion(a),b=timed(labelled(source(),'second'));
  assert.notEqual(a2.playbackFingerprint,a.playbackFingerprint);
  await catalogOf(f,[a2,b],6);
  for(const [i,blob] of [image('png',125),image('jpeg',125)].entries())await f.write(a2.assets[i].deliveryPath,blob);
  await sendNowFile(f,6,[fileMark(a2),fileMark(b)]);
  clock.now=DURING;
  assert.equal((await service.refreshCatalog()).ok,true);
  const state=await settled(service);
  const by=Object.fromEntries(state.selections.map(s=>[s.selectionId,[s.state,s.code]]));
  assert.deepEqual(by,{[a.selectionId]:['LOADING','MEDIA_ON_OUTPUT'],[b.selectionId]:['READY',null]});
  assert.deepEqual(await tree(playing.snapshotDir),before,'what plays is untouched');
  // Off output (its playback closed), still in the game: the new version loads.
  driver.close();
  assert.equal((await service.refreshCatalog()).ok,true);
  const after=await settled(service);
  assert.deepEqual(after.selections.map(s=>[s.state,s.code]),[['READY',null],['READY',null]]);
  assert.deepEqual(await tree(playing.snapshotDir),before,'the old snapshot stays as it was');
});

test('the media on output is refused at once, before the provider is asked: not BUSY while a playback\'s own work holds it',async t=>{
  const f=await fixture(t),a=source();
  await catalogOf(f,[a],3);
  const provider=providerFor(t,f);
  assert.equal((await provider.refreshCatalog()).ok,true);
  const driver=provider.createPreparedMedia(normalizePreparedEventProfile(profileFor(f,a))),playing=await driver.initial();
  const reload=driver.resolveReload({acceptedSnapshot:playing});
  assert.equal(provider.snapshot().busy,true,'the playback\'s Reload holds the provider');
  await assert.rejects(provider.prepareSelection(a.identityTuple,{beside:true}),{code:'MEDIA_ON_OUTPUT'});
  assert.equal((await reload).snapshotDir,playing.snapshotDir);
});

test('a playback of the media opened after a Send now load was asked for: the load refuses it once it holds the provider',async t=>{
  const f=await fixture(t),a=source(),b=labelled(source(),'second');
  await catalogOf(f,[a,b],3);
  const provider=providerFor(t,f);
  assert.equal((await provider.refreshCatalog()).ok,true);
  const other=provider.createPreparedMedia(normalizePreparedEventProfile(profileFor(f,b)));
  await other.initial();
  const load=provider.prepareSelection(a.identityTuple,{beside:true});
  provider.createPreparedMedia(normalizePreparedEventProfile(profileFor(f,a)));
  await assert.rejects(load,{code:'MEDIA_ON_OUTPUT'});
  assert.equal((await snapshots(f)).length,1,'only the other playback\'s snapshot');
});

test('Send now load: a mark that runs out while the media folder is checked does not load',async t=>{
  const f=await fixture(t),a=timed(source());
  const machine=await machineFor(f),clock={now:DURING},hook={armed:false,run:()=>{clock.now=DURING+1000;}};
  const service=hooked(t,machine,clock,hook),here=await seenBefore(f,service,clock);
  await catalogOf(f,[here,a],7);
  await sendNowFile(f,7,[fileMark(a,PRESS,DURING+1000)]);hook.armed=true;
  assert.equal((await service.refreshCatalog()).ok,true);
  const state=await settled(service);
  assert.equal(hook.armed,false,'the clock moved during the check');
  assert.deepEqual(state.selections.map(s=>[s.state,s.code]),[['READY',null],['LOADING','HELD_IN_GAME']]);
  assert.equal((await snapshots(f)).length,1,'nothing more loaded');
});

test('Send now load that meets a playback\'s own work (BUSY) is not a failure: it loads on the next pass',async t=>{
  const f=await fixture(t),a=timed(source());
  await catalogOf(f,[a],5);
  const machine=await machineFor(f),clock={now:BEFORE},hook={armed:false,run:null};
  const service=hooked(t,machine,clock,hook);
  assert.equal((await service.refreshCatalog()).ok,true);
  assert.deepEqual(games(await settled(service)),{[a.event.eventKey]:['READY',null]});
  const driver=await service.preparedMedia(playbackProfile(machine,a)),playing=await driver.initial();
  const b=timed(labelled(source(),'second'));
  await catalogOf(f,[a,b],6);
  await sendNowFile(f,6,[fileMark(b)]);
  clock.now=DURING;
  let reload;
  hook.run=()=>{reload=driver.resolveReload({acceptedSnapshot:playing});};hook.armed=true;
  assert.equal((await service.refreshCatalog()).ok,true);
  const state=await settled(service);
  assert.equal(hook.armed,false,'the Reload started just before the load');
  assert.deepEqual(state.selections.find(s=>s.selectionId===b.selectionId).state,'LOADING','not Could not load');
  assert.equal((await reload).snapshotDir,playing.snapshotDir);
  assert.equal((await service.refreshCatalog()).ok,true);
  assert.deepEqual((await settled(service)).selections.find(s=>s.selectionId===b.selectionId).state,'READY');
});

// Q-117: a load already running when a game's warm-up begins stops.
// A service whose timers the test holds; `ring` runs the short ones (the
// 5-minute refresh is left alone).
function watched(t,machine,clock){
  const timers=new Map();let next=0;
  const service=createExchangeSourceService(machine,{acceptance:{nowMs:()=>clock.now,
    setTimeout:(run,ms)=>{const id=++next;timers.set(id,{run,ms});return id;},clearTimeout:id=>{timers.delete(id);}}});
  t.after(()=>service.close());
  const short=()=>[...timers].filter(([,timer])=>timer.ms<60000);
  return{service,short,ring(){for(const [id,timer] of short()){timers.delete(id);timer.run();}}};
}
// Waits until a load holds the provider, so what follows meets a running load.
async function running(service){
  const until=Date.now()+60000;
  while(Date.now()<until){
    if(service.loadingState().selections.some(s=>s.loadingNow)&&service.status().provider.busy)return;
    await new Promise(r=>setImmediate(r));
  }
  assert.fail('no load started');
}
// Waits until a running load has files of its own in the cache folder, not yet
// a finished snapshot, so a stop meets half-loaded media.
async function staging(f,cache){
  const until=Date.now()+60000,files=dir=>{try{return fsSync.readdirSync(dir);}catch{return[];}};
  while(Date.now()<until){
    const added=files(f.config.cacheDir).filter(n=>!cache.includes(n));
    assert.equal(added.some(n=>UUID.test(n)),false,'the load is not finished');
    if(added.some(n=>files(path.join(f.config.cacheDir,n)).length))return;
    await new Promise(r=>setImmediate(r));
  }
  assert.fail('no media was being staged');
}

test('Q-117: a load running when a game\'s warm-up begins stops: its media waits, nothing half-loaded stays, it loads after the game',async t=>{
  for(const own of [true,false]){
    // `own`: the media of the game that begins; else another game's media.
    const f=await fixture(t),tonight=timed(source()),later=timed(labelled(source(),'later','EV-LATER'),LATER_START,LATER_END);
    await catalogOf(f,[tonight],7);
    const machine=await machineFor(f),clock={now:WARM_UP-1000},{service,short,ring}=watched(t,machine,clock);
    // Another game's media: tonight's is loaded already, so only the later game's loads.
    if(!own){assert.equal((await service.refreshCatalog()).ok,true);await settled(service);await catalogOf(f,[tonight,later],8);}
    const cache=await fs.readdir(f.config.cacheDir).catch(()=>[]);
    assert.equal((await service.refreshCatalog()).ok,true);
    await running(service);
    ring();
    assert.equal(service.loadingState().selections.some(s=>s.loadingNow),true,'before the warm-up it goes on');
    await staging(f,cache);
    clock.now=WARM_UP;ring();
    const state=await settled(service),media=own?tonight:later;
    const item=state.selections.find(s=>s.selectionId===media.selectionId);
    assert.deepEqual([item.state,item.code],['LOADING',own?'HELD_IN_GAME':'LOAD_PAUSED'],'it waits, it did not fail');
    assert.equal(state.code,'LOAD_PAUSED');
    assert.equal(state.games.some(g=>g.state==='COULD_NOT_LOAD'),false);
    assert.deepEqual(await fs.readdir(f.config.cacheDir).catch(()=>[]),cache,'nothing half-loaded in the cache');
    assert.equal(service.status().provider.busy,false,'the slot is free for the game');
    assert.deepEqual(short(),[],'nothing keeps asking the clock');
    if(own)continue;
    clock.now=BETWEEN;
    assert.equal((await service.refreshCatalog()).ok,true);
    assert.deepEqual(games(await settled(service))['EV-LATER'],['READY',null],'loaded by the pass after the game');
    assert.deepEqual(short(),[]);
  }
});

test('Q-117: a new version stopped by the warm-up does not stop the pinned version from starting with the exchange folder gone',async t=>{
  const f=await fixture(t),m=timed(source());await f.publish(m);
  const machine=await machineFor(f),clock={now:BEFORE},{service,ring}=watched(t,machine,clock);
  assert.equal((await service.refreshCatalog()).ok,true);await settled(service);
  assert.equal((await service.pinOfflineSelections()).ok,true);
  const next=newVersion(m);await catalogOf(f,[next],50);
  for(const [i,blob] of [image('png',125),image('jpeg',125)].entries())await f.write(next.assets[i].deliveryPath,blob);
  const cache=await fs.readdir(f.config.cacheDir);
  clock.now=WARM_UP-1000;
  assert.equal((await service.refreshCatalog()).ok,true);
  await running(service);await staging(f,cache);
  clock.now=WARM_UP;ring();
  assert.deepEqual(games(await settled(service)),{[m.event.eventKey]:['LOADING','HELD_IN_GAME']});
  assert.deepEqual(await fs.readdir(f.config.cacheDir),cache);
  await fs.rename(f.config.sourceRoot,f.config.sourceRoot+'.gone');
  await service.refreshApprovals();
  const [entry]=await service.playbackCatalog.list(),{profile}=await service.playbackCatalog.read(entry.eventId);
  assert.equal(profile.media.startup.mode,'cached');
  const driver=await service.preparedMedia(profile);await driver.initial();
  assert.equal(admitExchangeCandidate(driver.admissionToken()),true);
  driver.close();
  await fs.rename(f.config.sourceRoot+'.gone',f.config.sourceRoot);
});

test('Q-173: a new version listed during the game, never read, does not stop the pinned version from starting with the exchange folder gone',async t=>{
  const f=await fixture(t),m=timed(source());await f.publish(m);
  const machine=await machineFor(f),clock={now:BEFORE},{service}=watched(t,machine,clock);
  assert.equal((await service.refreshCatalog()).ok,true);await settled(service);
  assert.equal((await service.pinOfflineSelections()).ok,true);
  clock.now=DURING;
  await catalogOf(f,[newVersion(m)],50);
  assert.equal((await service.refreshCatalog()).ok,true);
  assert.deepEqual(games(await settled(service)),{[m.event.eventKey]:['LOADING','HELD_IN_GAME']});
  await fs.rename(f.config.sourceRoot,f.config.sourceRoot+'.gone');
  assert.equal((await service.refreshCatalog()).ok,false,'the timer asks again with the folder gone');
  await service.refreshApprovals();
  const [entry]=await service.playbackCatalog.list(),{profile}=await service.playbackCatalog.read(entry.eventId);
  assert.equal(profile.media.startup.mode,'cached');
  const driver=await service.preparedMedia(profile),prepared=await driver.initial();
  assert.equal(prepared.manifest.source.playbackFingerprint,m.playbackFingerprint,'version 1');
  assert.equal(admitExchangeCandidate(driver.admissionToken()),true);
  driver.close();
  await fs.rename(f.config.sourceRoot+'.gone',f.config.sourceRoot);
});

test('#326: a game cancelled during its window, seen first after an Engine restart, does not start offline',async t=>{
  for(const cancelled of [true,false]){
    const f=await fixture(t),m=timed(source());await f.publish(m);
    const machine=await machineFor(f),clock={now:BEFORE},before=watched(t,machine,clock).service;
    assert.equal((await before.refreshCatalog()).ok,true);await settled(before);
    assert.equal((await before.pinOfflineSelections()).ok,true);
    before.close();
    clock.now=DURING;
    const {service}=watched(t,machine,clock);
    if(cancelled){m.generationSequence++;m.event.eligibility={eligible:false,reasonCodes:['CANCELLED']};seal(m);}
    await catalogOf(f,[m],50);
    assert.equal((await service.refreshCatalog()).ok,true);await settled(service);
    await fs.rename(f.config.sourceRoot,f.config.sourceRoot+'.gone');
    await service.refreshApprovals();
    const [entry]=await service.playbackCatalog.list(),{profile}=await service.playbackCatalog.read(entry.eventId);
    assert.equal(profile.media.startup.mode,'cached');
    const driver=await service.preparedMedia(profile);await driver.initial();
    assert.equal(admitExchangeCandidate(driver.admissionToken()),!cancelled);
    driver.close();
    await fs.rename(f.config.sourceRoot+'.gone',f.config.sourceRoot);
  }
});

test('Q-117: a stopped load that read nothing changes nothing known of its media; a failed one, or a stopped inspection, still does',async t=>{
  const f=await fixture(t),m=source();await f.publish(m);
  let stop=null;
  const during=method=>(tuple,options)=>{const run=f.coordinator[method](tuple,options);stop?.abort();return run;};
  const provider=providerFor(t,f,{createCoordinator:()=>({...f.coordinator,prepareSelection:during('prepareSelection'),inspectSelection:during('inspectSelection')})});
  assert.equal((await provider.refreshCatalog()).ok,true);
  assert.equal((await provider.prepareSelection(m.identityTuple)).ok,true);
  const known=provider.snapshot().observationRevision;
  stop=new AbortController();
  await assert.rejects(provider.prepareSelection(m.identityTuple,{signal:stop.signal}),{code:'PROVIDER_ABORTED'});
  assert.equal(provider.snapshot().observationRevision,known,'stopped: what is known stays');
  stop=new AbortController();
  await assert.rejects(provider.inspectSelection(m.identityTuple,{signal:stop.signal}),{code:'PROVIDER_ABORTED'});
  assert.equal(provider.snapshot().observationRevision,known+1,'a stopped inspection is no background load');
  stop=null;await fs.rm(path.join(f.config.sourceRoot,'catalog.json'));
  await assert.rejects(provider.prepareSelection(m.identityTuple));
  assert.equal(provider.snapshot().observationRevision,known+2,'a load that failed is recorded');
});

test('Q-117: a warm-up that begins while the media folder is checked starts no load',async t=>{
  const f=await fixture(t),m=timed(source());await f.publish(m);
  const machine=await machineFor(f),clock={now:WARM_UP-1000},hook={armed:true,run:()=>{clock.now=WARM_UP;}};
  const service=hooked(t,machine,clock,hook);
  assert.equal((await service.refreshCatalog()).ok,true);
  const state=await settled(service);
  assert.equal(hook.armed,false,'the clock moved during the check');
  assert.deepEqual(games(state),{[m.event.eventKey]:['LOADING','HELD_IN_GAME']});
  assert.deepEqual(await snapshots(f),[]);
});

test('Q-117: one pass loads at most 16 selections; the next pass loads the rest',async t=>{
  const f=await fixture(t),list=[];
  for(let i=0;i<17;i++)list.push(timed(labelled(source(),'media-'+String(i).padStart(2,'0'))));
  await catalogOf(f,list,7);
  const service=harness(t,await machineFor(f),{now:BEFORE});
  assert.equal((await service.refreshCatalog()).ok,true);
  const first=(await settled(service)).games[0];
  assert.deepEqual({...first.counts},{ready:16,loading:1,waiting:0,failed:0,finished:0});
  assert.equal((await snapshots(f)).length,16);
  assert.equal((await service.refreshCatalog()).ok,true);
  assert.equal((await settled(service)).games[0].counts.ready,17);
});

test('Q-117: a page\'s inspection stops a running load and is answered, not refused BUSY',async t=>{
  const f=await fixture(t),m=timed(source());await f.publish(m);
  const service=harness(t,await machineFor(f),{now:BEFORE});
  assert.equal((await service.refreshCatalog()).ok,true);
  await running(service);
  const answer=await service.inspectSelection([...m.identityTuple]);
  assert.equal(answer.ok,true,answer.code);
  assert.equal(service.loadingState().loading,false,'the load stopped for it');
  assert.equal(service.loadingState().games.some(g=>g.state==='COULD_NOT_LOAD'),false,'not a failure');
});

test('Q-117: a refresh stops a running load and reads the catalog, not refused BUSY; its own pass loads the media',async t=>{
  const f=await fixture(t),m=timed(source());await f.publish(m);
  const service=harness(t,await machineFor(f),{now:BEFORE});
  assert.equal((await service.refreshCatalog()).ok,true);
  await running(service);
  const answer=await service.refreshCatalog();
  assert.equal(answer.ok,true,answer.code);
  assert.deepEqual(games(await settled(service)),{[m.event.eventKey]:['READY',null]});
  assert.equal((await snapshots(f)).length,1);
});

test('Q-117: a playback preparation stops a running load before it opens',async t=>{
  const f=await fixture(t),m=timed(source());await f.publish(m);
  const machine=await machineFor(f),service=harness(t,machine,{now:BEFORE});
  assert.equal((await service.refreshCatalog()).ok,true);
  await running(service);
  const driver=await service.preparedMedia(playbackProfile(machine,m));
  assert.equal(service.loadingState().loading,false,'the load stopped before the playback opened');
  assert.equal(service.status().provider.busy,false);
  assert.deepEqual(await snapshots(f),[]);
  driver.close();
});
