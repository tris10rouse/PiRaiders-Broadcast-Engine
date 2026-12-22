'use strict';
// Q-171: a whole game, every button on its own output, from the exchange
// folder to the running presentations. Synthetic exchange data, clock and
// renderers; the runtime, presentation host and provider are the real ones.
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs/promises'),os=require('node:os'),path=require('node:path'),crypto=require('node:crypto'),http=require('node:http');
const {EventEmitter}=require('node:events');
const {WebSocket}=require('ws');
const {createGameLineups,sharedWindow,wholeWindow}=require('../scripts/lib/game-lineups.cjs');
const {loadGameDayMachineConfig}=require('../scripts/lib/game-day-catalog.cjs');
const {createExchangeApprovalStore}=require('../scripts/lib/exchange-approval-store.cjs');
const {createExchangeSourceService}=require('../scripts/lib/exchange-source-service.cjs');
const {createGameDayManager}=require('../scripts/lib/game-day-manager.cjs');
const {createOutputMoves}=require('../scripts/lib/output-moves.cjs');
const {createPreparedEventRuntime}=require('../scripts/lib/prepared-event-runtime.cjs');
const net=require('node:net');
const {switcherTable}=require('../scripts/lib/switcher-table.cjs');
const {SwitcherListener}=require('../scripts/lib/switcher-listener.cjs');
const {createRossTalkSession}=require('../scripts/lib/rosstalk-session.cjs');
const {SlideshowController}=require('../scripts/lib/slideshow-controller.cjs');
const {fixture,source,image,seal,copy,until}=require('./exchange-provider-fixtures.cjs');

const START='2026-10-23T18:00:00-05:00',END='2026-10-23T23:45:00-05:00';
const BEFORE=Date.parse('2026-10-20T12:00:00Z'),DURING=Date.parse('2026-10-24T01:00:00Z');
const item=(id,output=1,waiting=false)=>({id,output,waiting});

async function scratch(t){const dir=await fs.mkdtemp(path.join(os.tmpdir(),'piraiders-lineups-'));t.after(()=>fs.rm(dir,{recursive:true,force:true}));return path.join(dir,'runtime','game-lineups.json');}

test('a game\'s order and outputs survive a restart; a change waits while its game is on; games gone from the catalog are forgotten unless kept',async t=>{
  const file=await scratch(t),lineups=createGameLineups({file});
  assert.equal(await lineups.load(),true,'no file yet');assert.equal(lineups.lineupFor('game-a'),null);
  assert.equal(await lineups.record([{game:'game-a',held:false,items:[item('sel-1',2),item('sel-2')]},{game:'game-b',held:false,items:[item('sel-9',3)]}]),true);
  const again=createGameLineups({file});await again.load();
  assert.deepEqual(again.lineupFor('game-a'),[item('sel-1',2),item('sel-2')]);
  await again.record([{game:'game-a',held:true,items:[item('sel-3',3),item('sel-1',1,true)]}],new Set(['game-b']));
  assert.deepEqual(again.lineupFor('game-a'),[item('sel-1',2,true),item('sel-2',1,true),item('sel-3',3)],'its place and output stay; the new one goes last; one not listed waits');
  assert.deepEqual(again.lineupFor('game-b'),[item('sel-9',3)]);
  await again.record([{game:'game-a',held:false,items:[item('sel-3',3),item('sel-1')]}]);
  assert.deepEqual(again.lineupFor('game-a'),[item('sel-3',3),item('sel-1')]);assert.equal(again.lineupFor('game-b'),null);
});

test('a malformed lineup file is ignored and rewritten; one that cannot be read is never overwritten',async t=>{
  const file=await scratch(t);await fs.mkdir(path.dirname(file),{recursive:true});
  for(const text of ['{','{"schemaVersion":1,"games":[{"game":"game-a","items":[{"id":"sel-1","output":4,"waiting":false}]}]}']){
    await fs.writeFile(file,text);const lineups=createGameLineups({file});
    assert.equal(await lineups.load(),true);assert.equal(lineups.lineupFor('game-a'),null);
    assert.equal(await lineups.record([{game:'game-a',held:false,items:[item('sel-1',2)]}]),true);
    assert.deepEqual(JSON.parse(await fs.readFile(file,'utf8')).games[0].items,[item('sel-1',2)]);
  }
  const folder=path.join(path.dirname(file),'locked.json');await fs.mkdir(folder);
  const locked=createGameLineups({file:folder});assert.equal(await locked.load(),false);
  assert.equal(await locked.record([{game:'game-a',held:false,items:[item('sel-1',2)]}]),false);
  assert.deepEqual(locked.lineupFor('game-a'),[item('sel-1',2)]);assert.equal((await fs.stat(folder)).isDirectory(),true);
});

test('an output sends only while every one of its buttons may; the game lasts while any may',()=>{
  const a={start:'2026-10-23T23:00:00Z',end:'2026-10-24T03:00:00Z',prewarmMinutes:15},b={start:'2026-10-24T00:00:00Z',end:'2026-10-24T04:00:00Z',prewarmMinutes:5};
  assert.deepEqual(sharedWindow([a,b]),{start:'2026-10-24T00:00:00.000Z',end:'2026-10-24T03:00:00.000Z',prewarmMinutes:5});
  assert.deepEqual(wholeWindow([a,b]),{start:'2026-10-23T23:00:00.000Z',end:'2026-10-24T04:00:00.000Z',prewarmMinutes:15});
  assert.throws(()=>sharedWindow([a,{start:'2026-10-24T03:00:00Z',end:'2026-10-24T04:00:00Z'}]));
});

test('a reload whose slide is gone stays on its own button',async()=>{
  const slides=ids=>ids.map(([id,part])=>({id,src:'/m/'+id+'.png',part}));
  const controller=new SlideshowController({deck:{id:'one',slides:slides([['0:a',0],['1:a',1],['1:b',1]])},mode:'manual',renderer:{show:async()=>{},black:async()=>{}}});
  for(const action of ['launch','next','next'])assert.equal((await controller.dispatch(action)).ok,true);
  assert.equal(controller.snapshot().index,2);
  assert.equal((await controller.replaceDeck({id:'two',slides:slides([['0:a',0],['0:b',0],['1:a',1]])})).ok,true);
  assert.equal(controller.snapshot().slide.id,'1:a');await controller.close();
});

// --- The whole game ---
function button(label,red,{sequence=1,order=[0]}={}){
  const m=source([image('png',red),image('png',red+1)].slice(0,Math.max(...order)+1),order);
  m.identityTuple[4]=label;m.button.displayLabel=label;m.button.normalizedLabel=label;m.generationSequence=sequence;
  m.event.timing={timeZone:'America/Chicago',eventStartsAt:null,startSource:'missing',eventEndsAt:null,endSource:'missing',
    broadcastWindow:{startsAt:START,endsAt:END,startSource:'override',endSource:'override'},operatingWindow:null,unavailableReasons:[]};
  return seal(m);
}
// One version 3 catalog of one game: [button, output] in the order sent.
async function publish(f,list,sequence){
  const published=[];
  for(const [m] of list){
    published.push(await f.publish(m,{assets:false}));
    for(let red=0;red<60;red++){const bytes=image('png',red),name='assets/'+crypto.createHash('sha256').update(bytes).digest('hex')+'.png';if(m.assets.some(asset=>asset.deliveryPath===name))await f.write(name,bytes);}
  }
  const {catalog}=published[0],event=copy(catalog.events[0]),keys=new Set();
  event.selections=published.map((p,index)=>{const entry=copy(p.catalog.events[0].selections[0]);keys.add(entry.targetBoardKey);return{...entry,output:list[index][1]};});
  event.playbackSystems=[...keys].map(boardKey=>({boardKey,displayName:'Synthetic system'}));
  await f.write('catalog.json',{...catalog,contractVersion:'piraiders-event-catalog/3',catalogSequence:sequence,
    systems:[...keys].map(systemKey=>({systemKey,displayName:'Synthetic system',installationIds:[]})),events:[event]});
}
async function renderer(t,session){
  const token=new URL(session.getProgramURL()).hash.slice('#piraiders='.length),url=new URL(session.origin),shown=[];
  const cookie=await new Promise((resolve,reject)=>{
    const req=http.request({hostname:url.hostname,port:url.port,path:'/piraiders/session',method:'POST',agent:false,headers:{Origin:session.origin,Authorization:'Bearer '+token}},
      res=>{res.resume();res.on('end',()=>res.statusCode===204?resolve(res.headers['set-cookie'][0].split(';')[0]):reject(Error('BOOTSTRAP_FAILED')));});
    req.on('error',reject);req.end();
  });
  const ws=new WebSocket('ws://'+url.host+'/piraiders/socket.io/?EIO=4&transport=websocket',{headers:{Origin:session.origin,Cookie:cookie}});
  ws.on('error',()=>{});t.after(()=>ws.terminate());
  ws.on('message',bytes=>{
    const value=bytes.toString();
    if(value[0]==='0')ws.send('40'+JSON.stringify({token}));else if(value==='2')ws.send('3');
    else if(value.startsWith('42')){
      const [name,data]=JSON.parse(value.slice(2));
      if(name==='init')ws.send('42'+JSON.stringify(['ready',{epoch:data.epoch}]));
      if(name==='command'){if(data.type==='show')shown.push(data.src);ws.send('42'+JSON.stringify(['ack',{epoch:data.epoch,id:data.id,ok:true}]));}
    }
  });
  await until(()=>session.snapshot().presentation.renderer.ready);
  const get=src=>new Promise((resolve,reject)=>http.get(session.origin+src,{headers:{Cookie:cookie}},res=>{const parts=[];res.on('data',part=>parts.push(part));res.on('end',()=>resolve({status:res.statusCode,bytes:Buffer.concat(parts)}));}).on('error',reject));
  return{shown,get};
}
async function setUp(t,list,{switcher}={}){
  const f=await fixture(t),clock={now:BEFORE},sessions=[],built=[],children=[];
  await publish(f,list,1);
  const raw={schemaVersion:1,spxConfigFile:'config/spx.json',catalogDirectory:path.join(f.parent,'catalog'),mediaRoot:f.config.sourceRoot,cacheRoot:f.config.cacheDir,
    runtimeRoot:path.join(f.parent,'runtime'),caspar:{executable:process.execPath,cwd:f.parent},output:{type:'none'},
    rossTalk:{host:'127.0.0.1',port:7788,allowedSenders:['127.0.0.1'],commandMap:{1:'launch',8:'stop'}},
    source:{providerId:'approved-feed',journalDirectory:f.config.journalDir,journalStoreId:f.config.storeId,approvalDirectory:path.join(f.parent,'private','approvals'),
      approvalStoreId:crypto.randomUUID(),expectedCanonicalRoot:f.config.sourceRoot,binding:copy(f.config.binding)}};
  const file=path.join(f.parent,'machine.json');await fs.writeFile(file,JSON.stringify(raw));
  const machine=await loadGameDayMachineConfig(file,{appRoot:f.parent,nodeExecutable:process.execPath});
  await fs.mkdir(path.dirname(machine.source.approvalDirectory),{recursive:true});
  assert.equal((await createExchangeApprovalStore().initialize(machine.source.approvalDirectory,machine.source.approvalStoreId)).ok,true);
  const open=()=>{const value=createExchangeSourceService(machine,{acceptance:{nowMs:()=>clock.now,setTimeout:()=>({unref(){}}),clearTimeout:()=>{}}});t.after(()=>value.close());return value;};
  const service=open();
  const base=async(profile,options)=>{
    const runtime=await createPreparedEventRuntime(profile,{...options,playback:undefined,supervisorOptions:{platform:'linux',maxRestarts:0},
      spawnProcess:(command,args,options)=>{const child=new EventEmitter();child.pid=100;child.cwd=options.cwd;children.push(child);child.stdin={end(){setImmediate(()=>child.emit('exit',1));}};child.kill=()=>setImmediate(()=>child.emit('exit',0));setImmediate(()=>child.emit('spawn'));return child;},
      consoleFactory:child=>{const client=new EventEmitter();client.close=()=>child.stdin.end();client.request=async value=>({status:value==='VERSION'?201:202});return client;},
      sessionFactory:async (value,sessionOptions)=>{const session=await createRossTalkSession({...value,presentation:{...value.presentation,controllerOptions:{...value.presentation.controllerOptions,mode:'manual'}},rossTalk:{...value.rossTalk,port:0}},{...sessionOptions,allowEphemeral:true});sessions.push(session);return session;}});
    built.push({buttons:(options.lineup||[profile]).map(own=>own.media.identityTuple[4]),runtimeDir:profile.caspar.runtimeDir});return runtime;
  };
  const moves=createOutputMoves({file:path.join(machine.runtimeRoot,'output-moves.json')}),admission={...service.admission};
  const manager=createGameDayManager({catalog:service.playbackCatalog,runtimeFactory:service.preparedRuntimeFactory(base),clock:()=>clock.now,sourceRoot:machine.mediaRoot,
    privateRoots:[machine.runtimeRoot,machine.catalogDirectory,machine.source.approvalDirectory],admitCandidate:value=>admission.admitCandidate(value),refreshAdmission:value=>admission.refreshAdmission(value),threeOutputs:true,outputMoves:moves,...(switcher?{switcher}:{})});
  t.after(()=>manager.close());
  const refresh=async()=>{assert.equal((await service.refreshCatalog()).ok,true);await until(()=>!service.loadingState().loading);};
  await refresh();assert.deepEqual(service.acceptanceState().counts.accepted,list.length,JSON.stringify(service.acceptanceState()));
  const request=extra=>{const s=manager.snapshot();return{expectedEventId:s.expectedEventId,expectedSelection:s.expectedSelection,...extra};};
  const start=async id=>{const prepared=await manager.prepare(id,request());if(!prepared.ok)return prepared;return manager.activate(request({candidateId:prepared.candidateId}));};
  const outputs=()=>manager.snapshot().active.runtime.outputs.map(value=>[value.number,value.empty,value.state,value.item]);
  return{f,clock,machine,service,manager,admission,built,sessions,children,open,refresh,request,start,outputs,
    send:(output,action)=>manager.dispatch(action,request(),output),
    // The outputs start together, so the one with several buttons is put first.
    onScreens:async()=>{const all=[];sessions.sort((a,b)=>Number(b.snapshot().presentation.controller.deckId.startsWith('lineup-'))-Number(a.snapshot().presentation.controller.deckId.startsWith('lineup-')));for(const session of sessions)all.push(await renderer(t,session));await until(()=>manager.snapshot().active.runtime.ready);return all;}};
}
const labels=lineup=>lineup.map(value=>[value.profile.media.identityTuple[4],value.output]);

test('the playback catalog hands over every button of the game in the catalog\'s order with its output, also after a restart with no catalog read',async t=>{
  const g=await setUp(t,[[button('Zeta',10),2],[button('Alpha',20),1],[button('Mid',30),2]]);
  const listed=await g.service.playbackCatalog.list();
  assert.equal(listed.length,1);assert.equal(listed[0].displayName,'Synthetic event');
  const entry=await g.service.playbackCatalog.read(listed[0].eventId);
  assert.deepEqual(labels(entry.lineup),[['Zeta',2],['Alpha',1],['Mid',2]]);assert.equal(Object.isFrozen(entry.lineup),true);
  assert.deepEqual([...new Set(g.service.loadingState().selections.map(value=>value.gameId))],[listed[0].eventId]);
  assert.deepEqual(g.service.loadingState().selections.map(value=>value.mediaId),entry.lineup.map(value=>value.id));
  // On: the Scheduler's new outputs wait for the end of the game.
  g.clock.now=DURING;await publish(g.f,[[button('Alpha',20),3],[button('Zeta',10),3],[button('Mid',30),3]],2);await g.refresh();
  assert.deepEqual(labels((await g.service.playbackCatalog.read(listed[0].eventId)).lineup),[['Zeta',2],['Alpha',1],['Mid',2]]);
  g.clock.now=BEFORE;await g.refresh();
  assert.deepEqual(labels((await g.service.playbackCatalog.read(listed[0].eventId)).lineup),[['Alpha',3],['Zeta',3],['Mid',3]]);
  await g.manager.close();g.service.close();
  let later;await until(()=>{try{later=g.open();return true;}catch{return false;}});
  assert.deepEqual(labels((await later.playbackCatalog.read(listed[0].eventId)).lineup),[['Alpha',3],['Zeta',3],['Mid',3]]);
});

test('buttons on two outputs run at once; each output plays its whole lineup, button after button, and a reload changes only the button that changed',async t=>{
  const first=button('First',10,{order:[0,1]}),second=button('Second',20),other=button('Other',30);
  const g=await setUp(t,[[first,1],[other,2],[second,1]]),[{eventId}]=await g.service.playbackCatalog.list();
  g.clock.now=DURING;const started=await g.start(eventId);assert.equal(started.ok,true,started.code);
  assert.deepEqual(g.built.map(value=>value.buttons),[['First','Second'],['Other']]);
  const [one,two]=await g.onScreens();
  assert.deepEqual(g.outputs(),[[1,false,'black',null],[2,false,'black',null],[3,true,'off',null]]);
  assert.equal((await g.send(1,'launch')).ok,true);assert.equal((await g.send(2,'launch')).ok,true);
  assert.deepEqual(g.outputs().slice(0,2),[[1,false,'showing',1],[2,false,'showing',1]],'both at once');
  const ids=(await g.service.playbackCatalog.read(eventId)).lineup.map(value=>value.id),move=(itemId,output)=>g.manager.moveItem({eventId,itemId,output});
  assert.equal((await move(ids[0],3)).code,'ON_AIR');assert.equal((await move(ids[1],3)).code,'ON_AIR');
  assert.equal((await move(ids[2],1)).ok,true,'on a showing output, but not what it shows');
  await g.send(1,'next');await g.send(1,'next');
  assert.equal(g.outputs()[0][3],3,'the second button follows the first');assert.equal(new Set(one.shown).size,3);
  assert.equal((await move(ids[2],1)).code,'ON_AIR');assert.equal((await move(ids[0],1)).ok,true);
  for(const src of [...one.shown])assert.equal((await one.get(src)).status,200);
  assert.equal((await one.get(one.shown[0].replace('/0/','/1/'))).status,404);
  // The first button changes: the output stays on the second one.
  await publish(g.f,[[button('First',40,{sequence:2}),1],[other,2],[second,1]],2);
  const reloaded=await g.send(1,'reload');assert.equal(reloaded.ok,true,reloaded.code);
  assert.equal(g.outputs()[0][3],2,'one slide fewer before it');assert.equal(g.outputs()[1][3],1);
  const now=one.shown.at(-1);assert.deepEqual((await one.get(now)).bytes,image('png',20));
  assert.equal((await g.send(1,'reload')).ok,true,'nothing changed');assert.equal(one.shown.at(-1),now);
  assert.equal((await g.send(1,'next')).ok,true);assert.equal(g.outputs()[0][3],1,'after the last button the first again');
  assert.equal((await g.send(1,'stop')).ok,true);assert.deepEqual(g.outputs().slice(0,2),[[1,false,'black',null],[2,false,'showing',1]]);
  assert.equal(two.shown.length,1);
});

test('a game all on Output 1 with one button plays as before: one runtime, no lineup',async t=>{
  const g=await setUp(t,[[button('Only',10,{order:[0,1]}),1]]),[{eventId}]=await g.service.playbackCatalog.list();
  g.clock.now=DURING;assert.equal((await g.start(eventId)).ok,true);
  assert.equal(g.built.length,1);assert.match(g.built[0].runtimeDir,/output-1$/);
  const [one]=await g.onScreens();await g.manager.dispatch('launch',g.request());await g.manager.dispatch('next',g.request());
  assert.deepEqual(g.outputs(),[[1,false,'showing',2],[2,true,'off',null],[3,true,'off',null]]);
  assert.doesNotMatch(one.shown[0],/lineup-/);
});

test('one button losing its approval stops the whole game, at preparation and at activation',async t=>{
  const g=await setUp(t,[[button('First',10),1],[button('Second',20),1],[button('Third',30),3]]),[{eventId}]=await g.service.playbackCatalog.list();
  const real=g.service.admission;let refused=null;
  const only=ask=>value=>value.profile.media.identityTuple[4]===refused?false:ask(value);
  for(const key of ['admitCandidate','refreshAdmission'])for(const label of ['First','Second','Third']){
    Object.assign(g.admission,real);g.admission[key]=only(real[key]);
    refused=label;assert.equal((await g.manager.prepare(eventId,g.request())).code,'ADMISSION_DENIED',key+' '+label);
    assert.equal(g.manager.snapshot().candidate,null);
    refused=null;const prepared=await g.manager.prepare(eventId,g.request());assert.equal(prepared.ok,true,prepared.code);
    refused=label;assert.equal((await g.manager.activate(g.request({candidateId:prepared.candidateId}))).code,'ADMISSION_DENIED');
    assert.equal(g.manager.snapshot().active,null);assert.equal(g.sessions.length,0,'nothing started');
  }
  // The real approval list, taken away after the preparation read it.
  Object.assign(g.admission,real);refused=null;let taken=false;
  g.admission.refreshAdmission=async value=>{if(!taken){taken=true;assert.equal((await g.service.revokeSelection({identityTuple:button('Third',30).identityTuple})).ok,true);}return real.refreshAdmission(value);};
  assert.equal((await g.manager.prepare(eventId,g.request())).code,'ADMISSION_DENIED');
});

test('his move at this PC wins for one button; a button still waiting for the Scheduler never holds back the rest',async t=>{
  const first=button('First',10),second=button('Second',20),g=await setUp(t,[[first,1],[second,1]]),[{eventId}]=await g.service.playbackCatalog.list();
  const {lineup}=await g.service.playbackCatalog.read(eventId);
  assert.equal((await g.manager.moveItem({eventId,itemId:lineup[1].id,output:3})).ok,true);
  assert.equal((await g.manager.prepare(eventId,g.request())).ok,true);
  assert.deepEqual(g.built.map(value=>[value.buttons,path.basename(value.runtimeDir)]),[[['First'],'output-1'],[['Second'],'output-3']]);
  const held=copy(second);held.generationSequence=2;held.manifestState='incomplete';held.occurrences=[];held.assets=[];
  let sealed=null;try{sealed=seal(held);}catch{}
  assert.ok(sealed);await publish(g.f,[[first,1],[sealed,1]],2);await g.refresh();
  assert.deepEqual(labels((await g.service.playbackCatalog.read(eventId)).lineup),[['First',1]]);
});

function incomplete(m){const held=copy(m);held.generationSequence=2;held.manifestState='incomplete';held.occurrences=[];held.assets=[];return seal(held);}

test('a game moved to another day while one button waits still lists and starts the others, also offline',async t=>{
  const first=button('First',10),second=button('Second',20),g=await setUp(t,[[first,1],[second,1]]);
  assert.equal((await g.service.pinOfflineSelections()).offline.pinned,2);
  const later=m=>{const next=copy(m),window=next.event.timing.broadcastWindow;next.generationSequence=2;for(const key of ['startsAt','endsAt'])window[key]=window[key].replace('10-23','10-26');return seal(next);};
  await publish(g.f,[[later(first),1],[incomplete(later(second)),1]],2);await g.refresh();
  const listed=await g.service.playbackCatalog.list();assert.equal(listed.length,1);
  const entry=await g.service.playbackCatalog.read(listed[0].eventId);
  assert.deepEqual(labels(entry.lineup),[['First',1]]);assert.match(entry.profile.productionWindow.start,/^2026-10-26T/);
  await fs.rename(g.machine.mediaRoot,g.machine.mediaRoot+'-gone');
  const offline=await g.service.playbackCatalog.read(listed[0].eventId);
  assert.deepEqual(offline.lineup.map(value=>[value.profile.media.identityTuple[4],value.profile.media.startup.mode]),[['First','cached']]);
});

test('outputs are never guessed: nothing saved yet reads the catalog first, and a new button is left out until its output is known',async t=>{
  const first=button('First',10),g=await setUp(t,[[first,3],[button('Second',20),2]]),[{eventId}]=await g.service.playbackCatalog.list();
  await publish(g.f,[[first,3],[button('Second',20),2],[button('New',30),3]],2);
  const seen=new Set();let done=false;const pass=g.refresh().then(()=>{done=true;});
  while(!done){for(const [label,output] of labels((await g.service.playbackCatalog.read(eventId)).lineup))seen.add(label+output);await new Promise(resolve=>setTimeout(resolve,2));}
  await pass;assert.deepEqual([...seen].filter(value=>!['First3','Second2','New3'].includes(value)),[]);
  // A PC just updated: approvals but no saved outputs.
  await g.manager.close();g.service.close();await fs.rm(path.join(g.machine.runtimeRoot,'game-lineups.json'));
  let later;await until(()=>{try{later=g.open();return true;}catch{return false;}});
  assert.equal((await later.playbackCatalog.list()).length,1);
  // Its first refresh fails; the next read after the folder is back still asks again.
  const gone=g.machine.mediaRoot+'-gone';await fs.rename(g.machine.mediaRoot,gone);assert.equal((await later.refreshCatalog()).ok,false);await fs.rename(gone,g.machine.mediaRoot);
  await assert.rejects(later.playbackCatalog.read(eventId),error=>error.code==='CATALOG_INVALID');
  await until(()=>later.acceptanceState().catalogSequence===2&&!later.loadingState().loading);
  assert.deepEqual(labels((await later.playbackCatalog.read(eventId)).lineup),[['First',3],['Second',2],['New',3]]);
});

test('an output that gave up never lets the game end while another plays; with all of them gone it does',async t=>{
  const g=await setUp(t,[[button('First',10),1],[button('Other',30),2]]),[{eventId}]=await g.service.playbackCatalog.list();
  g.clock.now=DURING;await g.start(eventId);await g.onScreens();await g.send(1,'launch');await g.send(2,'launch');
  g.children[0].emit('exit',1);const states=()=>g.outputs().slice(0,2).map(value=>value[2]).sort();
  await until(()=>states()[0]==='faulted');assert.deepEqual(states(),['faulted','showing']);
  assert.equal((await g.manager.endDeadEvent(g.request())).code,'EVENT_NOT_DEAD');assert.deepEqual(states(),['faulted','showing']);
  g.children[1].emit('exit',1);await until(()=>g.manager.snapshot().active.runtime.restartsExhausted);
  assert.equal((await g.manager.endDeadEvent(g.request())).ok,true);assert.equal(g.manager.snapshot().active,null);
});

test('a button that cannot be reloaded keeps its pictures and never holds back the others',async t=>{
  const first=button('First',10),second=button('Second',20),g=await setUp(t,[[first,1],[second,1]]),[{eventId}]=await g.service.playbackCatalog.list();
  g.clock.now=DURING;await g.start(eventId);const [one]=await g.onScreens();await g.send(1,'launch');
  await publish(g.f,[[first,1],[incomplete(second),1]],2);
  assert.equal((await g.send(1,'reload')).ok,false,'nothing else changed: refused');
  await publish(g.f,[[button('First',40,{sequence:2}),1],[incomplete(second),1]],3);
  const reloaded=await g.send(1,'reload');assert.equal(reloaded.ok,true,reloaded.code);
  assert.deepEqual((await one.get(one.shown.at(-1))).bytes,image('png',40));
  await g.send(1,'next');assert.deepEqual((await one.get(one.shown.at(-1))).bytes,image('png',20));
});

test('Play may start at one item of its output; the preview answers only for what the output holds',async t=>{
  const g=await setUp(t,[[button('First',10,{order:[0,1]}),1],[button('Other',30),2],[button('Second',20),1]]),[{eventId}]=await g.service.playbackCatalog.list();
  g.clock.now=DURING;assert.equal((await g.start(eventId)).ok,true);const [one]=await g.onScreens();
  const [first,other,second]=(await g.service.playbackCatalog.read(eventId)).lineup.map(value=>value.id);
  assert.deepEqual(g.manager.snapshot().active.runtime.lineup.map(({id,output,count})=>[id,output,count]),[[first,1,2],[second,1,1],[other,2,1]]);
  const play=(output,item)=>g.manager.dispatch('launch',g.request(),output,item);
  assert.equal((await play(1,other)).ok,false,'an item of another output');assert.deepEqual(one.shown,[]);
  assert.equal((await play(1,second)).ok,true);assert.equal(g.outputs()[0][3],3);assert.deepEqual((await one.get(one.shown.at(-1))).bytes,image('png',20));
  assert.equal((await play(1,first)).ok,true);assert.equal(g.outputs()[0][3],1);
  const {deck}=g.manager.snapshot().active.runtime.outputs[0];assert.match(deck,/^[a-f0-9]{16}$/);
  assert.ok(g.manager.slide(1,2,deck));for(const [output,index,tag] of [[1,3,deck],[1,2,'0'.repeat(16)],[3,0,deck],[4,0,deck],[1,-1,deck]])assert.equal(g.manager.slide(output,index,tag),null);
});

test('his moves reach the game on now only while every output is black, and a failed new preparation leaves it running',async t=>{
  const g=await setUp(t,[[button('First',10),1],[button('Second',20),1],[button('Other',30),2]]),[{eventId}]=await g.service.playbackCatalog.list();
  g.clock.now=DURING;assert.equal((await g.start(eventId)).ok,true);await g.onScreens();
  const [first,second,other]=(await g.service.playbackCatalog.read(eventId)).lineup.map(value=>value.id),move=(itemId,output)=>g.manager.moveItem({eventId,itemId,output}),use=()=>g.manager.rebuildActive(g.request());
  assert.equal((await g.send(1,'launch')).ok,true);assert.equal((await move(second,3)).ok,true);assert.equal((await move(other,null)).ok,true);
  assert.equal((await use()).code,'ON_AIR');assert.equal(g.built.length,2,'nothing built');assert.equal(g.outputs()[0][2],'showing');
  assert.equal((await g.send(1,'stop')).ok,true);
  // The new preparation is refused: the game on now is untouched and still plays.
  const real=g.admission.admitCandidate;g.admission.admitCandidate=()=>false;
  assert.equal((await use()).code,'ADMISSION_DENIED');g.admission.admitCandidate=real;
  assert.equal(g.manager.snapshot().candidate,null);assert.equal((await g.send(2,'launch')).ok,true);assert.equal((await g.send(2,'stop')).ok,true);
  assert.equal((await g.manager.rebuildActive({...g.request(),expectedSelection:0})).ok,false,'a stale page');
  const used=await use();assert.equal(used.ok,true,used.code);
  assert.deepEqual(g.outputs().map(value=>value[1]),[false,true,false]);assert.deepEqual(g.manager.snapshot().active.runtime.lineup.map(({id,output})=>[id,output]),[[first,1],[second,3]]);
  for(const id of [first,second])assert.equal((await move(id,null)).ok,true);
  assert.equal((await use()).code,'LINEUP_EMPTY');assert.equal(g.manager.snapshot().active.runtime.lineup.length,2,'still on');
});

test('issue #331: an output of several buttons that gave up starts again with new admissions; the other keeps its slide',async t=>{
  const g=await setUp(t,[[button('First',10),1],[button('Second',20),1],[button('Other',30),2]]),[{eventId}]=await g.service.playbackCatalog.list();
  g.clock.now=DURING;assert.equal((await g.start(eventId)).ok,true);const [,other]=await g.onScreens();assert.equal((await g.send(1,'launch')).ok,true);assert.equal((await g.send(2,'launch')).ok,true);
  const shown=other.shown.length;g.children.find(child=>child.cwd.startsWith(g.built[0].runtimeDir)).emit('exit',1);await until(()=>g.manager.snapshot().active.runtime.outputs[0].gaveUp);
  // It is prepared anew, so like Get its newest pictures it has what the Scheduler sent last.
  await publish(g.f,[[button('First',40,{sequence:2}),1],[button('Second',20),1],[button('Other',30),2]],2);await g.refresh();
  const again=await g.manager.restartOutput(g.request(),1);assert.equal(again.ok,true,again.code);
  await until(()=>g.sessions.length===3);const one=await renderer(t,g.sessions[2]);await until(()=>g.manager.snapshot().active.runtime.ready);
  assert.equal((await g.send(1,'launch')).ok,true);assert.deepEqual((await one.get(one.shown.at(-1))).bytes,image('png',40));
  assert.equal((await g.send(1,'next')).ok,true);assert.deepEqual((await one.get(one.shown.at(-1))).bytes,image('png',20));
  assert.deepEqual(g.outputs().slice(0,2).map(value=>[value[2],value[3]]),[['showing',2],['showing',1]]);assert.equal(other.shown.length,shown,'nothing new was drawn on the other');
});

test('issue #331: a restart reads the folder as it is now, not as it was when the game started',async t=>{
  const start=async()=>{const g=await setUp(t,[[button('First',10),1],[button('Other',30),2]]),[{eventId}]=await g.service.playbackCatalog.list();assert.equal((await g.service.pinOfflineSelections()).offline.pinned,2);g.clock.now=DURING;return{g,eventId,gone:g.machine.mediaRoot+'-gone'};};
  const crash=async g=>{g.children.find(child=>child.cwd.startsWith(g.built[0].runtimeDir)).emit('exit',1);await until(()=>g.manager.snapshot().active.runtime.outputs[0].gaveUp);};
  const plays=async(g,fill)=>{const again=await g.manager.restartOutput(g.request(),1);assert.equal(again.ok,true,again.code);await until(()=>g.sessions.length===3);const one=await renderer(t,g.sessions[2]);await until(()=>g.manager.snapshot().active.runtime.ready);
    assert.equal((await g.send(1,'launch')).ok,true);assert.deepEqual((await one.get(one.shown.at(-1))).bytes,image('png',fill));};
  // Started from the folder, which is gone now: the copy kept on this PC plays.
  const a=await start();assert.equal((await a.g.start(a.eventId)).ok,true);await a.g.onScreens();await crash(a.g);await fs.rename(a.g.machine.mediaRoot,a.gone);await plays(a.g,10);
  // Started from the kept copy, and the folder is back with newer pictures.
  const b=await start();await fs.rename(b.g.machine.mediaRoot,b.gone);assert.equal((await b.g.start(b.eventId)).ok,true);await b.g.onScreens();
  await fs.rename(b.gone,b.g.machine.mediaRoot);await publish(b.g.f,[[button('First',40,{sequence:2}),1],[button('Other',30),2]],2);await b.g.refresh();await crash(b.g);await plays(b.g,40);
});

// Issue #311: a switcher that sends to the one address, as the Daktronics machine does.
function talk(t,port){
  const socket=net.connect(port,'127.0.0.1');let text='';socket.setEncoding('ascii');socket.on('data',part=>{text+=part;});socket.on('error',()=>{});t.after(()=>socket.destroy());
  return{send:async(...gpis)=>{const before=text.split('\r\n').length;socket.write(gpis.map(gpi=>'GPI '+gpi+'\r\n').join(''));await until(()=>text.split('\r\n').length>=before+gpis.length);return text.split('\r\n').slice(before-1,-1).map(line=>line.replace(/^(OK|ERR) \d+ /,'$1 '));},closed:()=>socket.destroyed};
}
test('issue #311: one address hears every output\'s buttons, each goes to its own output, and a change counts at once',async t=>{
  let table=switcherTable({1:'launch',2:'next',8:'stop'}),listener;
  const switcher={table:()=>table,listenerFor:({press,heard})=>listener=new SwitcherListener({host:'127.0.0.1',port:0,allowedSenders:['127.0.0.1'],commandMap:{1:'launch'},acknowledgements:true},{table:()=>table,press,heard,allowEphemeral:true})};
  const g=await setUp(t,[[button('First',10),2],[button('Second',20),2],[button('Other',30),3]],{switcher}),[{eventId}]=await g.service.playbackCatalog.list();
  g.clock.now=DURING;assert.deepEqual(g.manager.snapshot().switcher,{listening:false,refusedAt:null});assert.equal((await g.start(eventId)).ok,true);await g.onScreens();
  assert.equal(g.manager.snapshot().switcher.listening,true);assert.deepEqual(g.sessions.map(session=>session.address()),[null,null],'no output has an address of its own');
  const line=talk(t,listener.address().port),shows=()=>g.outputs().map(value=>value[3]);
  assert.deepEqual(await line.send(11,12),['OK launch','OK next']);assert.deepEqual(shows(),[null,2,null]);assert.deepEqual(await line.send(21),['OK launch']);assert.deepEqual(shows(),[null,2,1]);
  assert.equal(g.manager.snapshot().lastButton.gpi,21);assert.equal(g.manager.snapshot().lastButton.worked,true);
  assert.deepEqual(await line.send(1),['ERR OUTPUT_EMPTY'],'Output 1 has nothing in this game');assert.equal(g.manager.snapshot().lastButton.worked,false);
  assert.deepEqual(await line.send(18),['OK stop']);assert.deepEqual(shows(),[null,null,1],'only its own output');
  table=switcherTable({40:'2:launch',99:'all:stop'});assert.deepEqual(await line.send(40),['OK launch']);
  const forty={gpi:40,output:2,action:'launch'};for(const other of [{...forty,gpi:12},{...forty,output:3},{...forty,action:'next'}])assert.deepEqual(await g.manager.tryButton(g.request(),other),{ok:false,code:'SWITCHER_NOT_LISTED'});assert.equal((await g.manager.tryButton({...g.request(),expectedSelection:0},forty)).code,'STALE_SELECTION');
  assert.deepEqual(await line.send(99),['OK stop']);assert.deepEqual(shows(),[null,null,null]);assert.deepEqual(await g.manager.tryButton(g.request(),forty),{ok:true,gpi:40});assert.equal(g.manager.snapshot().lastButton.gpi,99,'a try is not something heard');assert.deepEqual(shows(),[null,1,null]);
  // Sent in one piece: Stop everything ends the Play before it.
  assert.deepEqual((await line.send(99,40,99)).at(-1),'OK stop');await until(()=>!g.manager.snapshot().active.runtime.outputs.some(value=>value.state==='showing'));assert.deepEqual(shows(),[null,null,null]);assert.deepEqual(await line.send(40),['OK launch']);
  assert.deepEqual(await line.send(21),['ERR UNMAPPED_GPI']);const {gpi,worked,listed}=g.manager.snapshot().lastButton;assert.deepEqual([gpi,worked,listed],[21,false,false]);
  // It breaks: it is made once more, and nothing on an output changes.
  const first=listener;first.terminalFault('LISTENER_FAILED');await until(()=>listener!==first&&g.manager.snapshot().switcher.listening);assert.deepEqual(shows(),[null,1,null]);assert.deepEqual(await talk(t,listener.address().port).send(99),['OK stop']);
  assert.equal((await g.manager.close()).ok,true);assert.equal(listener.snapshot().state,'closed');assert.equal(g.manager.snapshot().switcher.listening,false);
});

test('issue #311: the port closes when the game\'s window ends, also while the game is still there',async t=>{
  const table=switcherTable({1:'launch'});let listener;const switcher={table:()=>table,listenerFor:({press,heard})=>listener=new SwitcherListener({host:'127.0.0.1',port:0,allowedSenders:['127.0.0.1'],commandMap:{1:'launch'}},{table:()=>table,press,heard,allowEphemeral:true})};
  const g=await setUp(t,[[button('First',10),1]],{switcher}),[{eventId}]=await g.service.playbackCatalog.list();g.clock.now=DURING;assert.equal((await g.start(eventId)).ok,true);assert.equal(g.manager.snapshot().switcher.listening,true);
  const again=await setUp(t,[[button('First',10),1]],{switcher}),[game]=await again.service.playbackCatalog.list();again.clock.now=Date.parse(END)-150;assert.equal((await again.start(game.eventId)).ok,true);const own=listener;again.clock.now=Date.parse(END);
  await until(()=>own.snapshot().state==='closed');assert.equal(again.manager.snapshot().active.eventId,game.eventId);assert.equal(again.manager.snapshot().switcher.listening,false);assert.equal(g.manager.snapshot().switcher.listening,true,'a game in its window is still heard');
});

test('issue #311: a port that is taken refuses the start by its own name and leaves nothing on',async t=>{
  const taken=net.createServer();await new Promise(resolve=>taken.listen(0,'127.0.0.1',resolve));t.after(()=>taken.close());const table=switcherTable({1:'launch'});
  const switcher={table:()=>table,listenerFor:({press,heard})=>new SwitcherListener({host:'127.0.0.1',port:taken.address().port,allowedSenders:['127.0.0.1'],commandMap:{1:'launch'}},{table:()=>table,press,heard})};
  const g=await setUp(t,[[button('First',10),1]],{switcher}),[{eventId}]=await g.service.playbackCatalog.list();g.clock.now=DURING;
  assert.equal((await g.start(eventId)).code,'SWITCHER_LISTEN_FAILED');assert.equal(g.manager.snapshot().active,null);assert.equal(g.sessions.length,0);
});
