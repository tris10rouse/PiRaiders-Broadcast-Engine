'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const path=require('node:path');
const {OUTPUT_NUMBERS,outputLabel,outputNdiNames,outputProfile,createOutputSet}=require('../scripts/lib/output-set.cjs');
const {normalizePreparedEventProfile}=require('../scripts/lib/prepared-event-profile.cjs');
const {preparedCasparConfig}=require('../scripts/lib/prepared-caspar-config.cjs');
const root=path.resolve('/synthetic-output-set');
function rawProfile(output={type:'ndi',name:'Synthetic Engine',runtimeDirectory:path.join(root,'ndi')},extra={}){
  return {schemaVersion:1,provider:'local-manual',eventId:'synthetic-event',
    productionWindow:{start:'2026-12-18T23:00:00.000Z',end:'2026-12-19T03:00:00.000Z'},
    spx:{executable:path.join(root,'spx.exe'),args:[],cwd:root},
    caspar:{executable:path.join(root,'caspar','casparcg.exe'),cwd:path.join(root,'caspar'),runtimeDir:path.join(root,'runtime')},
    media:{provider:'local-lexical-v1',sourceDir:path.join(root,'source'),cacheDir:path.join(root,'cache'),startup:{mode:'source'}},
    rossTalk:{allowedSenders:['127.0.0.1'],commandMap:{1:'next'}},output,...extra};
}
function fakeRuntime(number,log){
  let index=null,ready=false,closed=false,state='prepared';
  const runtime={number,
    async start(){log.push(['start',number]);ready=true;state='ready';},
    snapshot(){return Object.freeze({state,ready,index,windowAllowed:true,slideCount:3,deckId:'deck-'+number,lastError:null,closed,restartsExhausted:state==='faulted'});},
    async dispatch(action){log.push([action,number]);if(action==='launch')index=0;else if(action==='next')index=index===null?0:(index+1)%3;else if(action==='stop')index=null;return Object.freeze({ok:true});},
    async close(){log.push(['close',number]);closed=true;ready=false;state='closed';},
    crash(){ready=false;index=null;state='faulted';}};
  return runtime;
}
function fakeSet(){
  const log=[],made=[];
  const set=createOutputSet({ndiNames:outputNdiNames('Synthetic Engine'),runtimeFor:async number=>{const value=fakeRuntime(number,log);made.push(value);return value;}});
  return {set,log,made,live:n=>made.filter(value=>value.number===n).at(-1)};
}
function shown(set){return set.snapshot().outputs.map(value=>[value.number,value.state,value.item]);}

test('three outputs, named Output 1, Output 2 and Output 3',()=>{
  assert.deepEqual([...OUTPUT_NUMBERS],[1,2,3]);
  assert.deepEqual(OUTPUT_NUMBERS.map(outputLabel),['Output 1','Output 2','Output 3']);
  for(const bad of [0,4,'1',1.5,null])assert.throws(()=>outputLabel(bad),{code:'OUTPUT_INVALID'});
});

test('each output has its own NDI name; Output 1 keeps the name the PC sends today',()=>{
  assert.deepEqual([...outputNdiNames('Synthetic Engine')],['Synthetic Engine','Synthetic Engine Output 2','Synthetic Engine Output 3']);
  const long='E'.repeat(64),names=outputNdiNames(long);
  assert.equal(names[0],long);for(const name of names)assert.ok(name.length<=64);
  assert.equal(new Set(names).size,3);
  assert.throws(()=>outputNdiNames('E'.repeat(55)+' Output 2'),{code:'NDI_NAME_INVALID'});
  for(const bad of ['',' padded','x'.repeat(65),'Ünicode',null])assert.throws(()=>outputNdiNames(bad),{code:'NDI_NAME_INVALID'});
});

test('each output prepares its own renderer: its own NDI source, presentation port and RossTalk port',()=>{
  const names=outputNdiNames('Synthetic Engine');
  const profiles=OUTPUT_NUMBERS.map(n=>normalizePreparedEventProfile(outputProfile(rawProfile(),n,names[n-1])));
  assert.deepEqual(profiles.map(p=>p.output.name),[...names]);
  assert.deepEqual(profiles.map(p=>p.rossTalk.port),[7788,7789,7790]);
  assert.deepEqual(profiles.map(p=>p.presentation.port),[0,0,0]);
  const fixed=OUTPUT_NUMBERS.map(n=>normalizePreparedEventProfile(outputProfile(rawProfile(undefined,{presentation:{port:9000},rossTalk:{port:8000,allowedSenders:['127.0.0.1'],commandMap:{1:'next'}}}),n,names[n-1])));
  assert.deepEqual(fixed.map(p=>[p.presentation.port,p.rossTalk.port]),[[9000,8000],[9001,8001],[9002,8002]]);
  const configs=profiles.map(p=>preparedCasparConfig(p,path.join(root,'event')));
  configs.forEach((xml,i)=>{assert.equal((xml.match(/<ndi><name>/g)||[]).length,1);assert.ok(xml.includes('<name>'+names[i]+'</name>'));});
  const none=outputProfile(rawProfile({type:'none'}),2,names[1]);
  assert.deepEqual(none.output,{type:'none'});
  assert.throws(()=>outputProfile(rawProfile(undefined,{rossTalk:{port:65535,allowedSenders:['127.0.0.1'],commandMap:{1:'next'}}}),2,names[1]),{code:'OUTPUT_PORT_INVALID'});
  assert.throws(()=>outputProfile(rawProfile(),4,names[0]),{code:'OUTPUT_INVALID'});
});

test('each output has its own Caspar runtime folder and media cache; a cached start shares the read-only cache',()=>{
  const names=outputNdiNames('Synthetic Engine');
  const profiles=OUTPUT_NUMBERS.map(n=>normalizePreparedEventProfile(outputProfile(rawProfile(),n,names[n-1])));
  assert.deepEqual(profiles.map(p=>p.caspar.runtimeDir),OUTPUT_NUMBERS.map(n=>path.join(root,'runtime','output-'+n)));
  assert.deepEqual(profiles.map(p=>p.media.cacheDir),OUTPUT_NUMBERS.map(n=>path.join(root,'cache','output-'+n)));
  const cached=rawProfile(undefined,{media:{provider:'local-lexical-v1',sourceDir:path.join(root,'source'),cacheDir:path.join(root,'cache'),startup:{mode:'cached',snapshotDir:path.join(root,'cache','snap')}}});
  const fromCache=OUTPUT_NUMBERS.map(n=>normalizePreparedEventProfile(outputProfile(cached,n,names[n-1])));
  assert.deepEqual(fromCache.map(p=>p.media.cacheDir),[1,2,3].map(()=>path.join(root,'cache')));
  assert.equal(new Set(fromCache.map(p=>p.caspar.runtimeDir)).size,3);
  const exchange=rawProfile(undefined,{provider:'exchange-v1',media:{provider:'exchange-ordered-v1',cacheDir:path.join(root,'exchange-cache'),startup:{mode:'source'}}});
  assert.deepEqual(OUTPUT_NUMBERS.map(n=>outputProfile(exchange,n,names[n-1]).media.cacheDir),[1,2,3].map(()=>path.join(root,'exchange-cache')));
});

test('each output has its own state: off, black, or the item on it, with distinct sending, network and board states',async()=>{
  const {set}=fakeSet();
  assert.deepEqual(shown(set),[[1,'off',null],[2,'off',null],[3,'off',null]]);
  await set.start();
  assert.deepEqual(shown(set),[[1,'black',null],[2,'black',null],[3,'black',null]]);
  await set.dispatch(2,'launch');await set.dispatch(2,'next');
  const outputs=set.snapshot().outputs;
  assert.deepEqual(shown(set),[[1,'black',null],[2,'showing',2],[3,'black',null]]);
  assert.deepEqual(outputs.map(value=>value.label),['Output 1','Output 2','Output 3']);
  assert.deepEqual(outputs.map(value=>value.ndiName),['Synthetic Engine','Synthetic Engine Output 2','Synthetic Engine Output 3']);
  for(const value of outputs){assert.equal(value.sending,true);assert.equal(value.seenOnNetwork,'not-checked');assert.equal(value.board,'not-confirmed');}
});

test('one output stopping, crashing or reloading leaves the other two as they were',async()=>{
  const {set,log,live}=fakeSet();
  await set.start();
  for(const n of OUTPUT_NUMBERS)await set.dispatch(n,'launch');
  await set.dispatch(3,'next');
  log.length=0;
  assert.deepEqual(await set.dispatch(1,'stop'),{ok:true});
  assert.deepEqual(log,[['stop',1]]);
  assert.deepEqual(shown(set),[[1,'black',null],[2,'showing',1],[3,'showing',2]]);
  live(2).crash();
  assert.deepEqual(shown(set),[[1,'black',null],[2,'faulted',null],[3,'showing',2]]);
  assert.equal(set.snapshot().outputs[1].sending,false);
  log.length=0;
  await set.restart(2);
  assert.deepEqual(log,[['close',2],['start',2]]);
  assert.deepEqual(shown(set),[[1,'black',null],[2,'black',null],[3,'showing',2]]);
  log.length=0;
  await set.restart(3);
  assert.deepEqual(log,[['close',3],['start',3]]);
  assert.deepEqual(shown(set),[[1,'black',null],[2,'black',null],[3,'black',null]]);
});

test('an output whose renderer fails to start or close does not hold back the others',async()=>{
  const log=[];
  const set=createOutputSet({ndiNames:outputNdiNames('Synthetic Engine'),runtimeFor:async number=>{
    if(number===2)throw Object.assign(Error('EVENT_PREPARE_FAILED'),{code:'EVENT_PREPARE_FAILED'});
    const value=fakeRuntime(number,log);if(number===3)value.close=async()=>{log.push(['close',3]);throw Error('CLOSE_FAILED');};return value;}});
  const started=await set.start();
  assert.deepEqual(started.map(value=>[value.number,value.ok,value.code]),[[1,true,null],[2,false,'EVENT_PREPARE_FAILED'],[3,true,null]]);
  assert.deepEqual(shown(set),[[1,'black',null],[2,'faulted',null],[3,'black',null]]);
  assert.equal(set.snapshot().outputs[1].lastError,'EVENT_PREPARE_FAILED');
  assert.deepEqual(await set.dispatch(2,'launch'),{ok:false,code:'OUTPUT_OFF'});
  await set.dispatch(1,'launch');
  assert.deepEqual(shown(set)[0],[1,'showing',1]);
  const closed=await set.close();
  assert.deepEqual(closed.map(value=>[value.number,value.ok]),[[1,true],[2,true],[3,false]]);
  assert.ok(log.some(value=>value[0]==='close'&&value[1]===1));
});

function gate(){let open;const wait=new Promise(r=>{open=r;});return {wait,open};}
const tick=()=>new Promise(r=>setImmediate(r));

test('a close that fails keeps its renderer and is retried before any new one starts',async()=>{
  const log=[],made=[];let failClose=1;
  const set=createOutputSet({ndiNames:outputNdiNames('Synthetic Engine'),runtimeFor:async n=>{const value=fakeRuntime(n,log);
    if(n===2){const close=value.close;value.close=async()=>{if(failClose-->0){log.push(['close-failed',2]);throw Error('x');}return close();};}
    made.push(value);return value;}});
  await set.start();log.length=0;
  assert.deepEqual(await set.restart(2),{number:2,ok:false,code:'CLOSE_FAILED'});
  assert.deepEqual(log,[['close-failed',2]]);
  assert.equal(made.filter(value=>value.number===2).length,1);
  assert.deepEqual(shown(set)[1],[2,'faulted',null]);
  assert.deepEqual(await set.dispatch(2,'launch'),{ok:false,code:'OUTPUT_OFF'});
  assert.deepEqual(log,[['close-failed',2]]);
  log.length=0;
  assert.deepEqual(await set.restart(2),{number:2,ok:true,code:null});
  assert.deepEqual(log,[['close',2],['start',2]]);
  assert.equal(made.filter(value=>value.number===2).length,2);
  assert.deepEqual(shown(set)[1],[2,'black',null]);
  failClose=2;log.length=0;
  assert.deepEqual((await set.restart(2)).code,'CLOSE_FAILED');
  assert.deepEqual((await set.start())[1],{number:2,ok:false,code:'CLOSE_FAILED'});
  assert.equal(made.filter(value=>value.number===2).length,2);
});

test('a renderer that fails to start is closed, never dispatched to, and the next start opens a new one',async()=>{
  const log=[],made=[];let failStart=1;
  const set=createOutputSet({ndiNames:outputNdiNames('Synthetic Engine'),runtimeFor:async n=>{const value=fakeRuntime(n,log);
    if(n===2&&failStart-->0)value.start=async()=>{log.push(['start-failed',2]);throw Object.assign(Error('x'),{code:'CASPAR_START_FAILED'});};
    made.push(value);return value;}});
  const started=await set.start();
  assert.deepEqual(started[1],{number:2,ok:false,code:'CASPAR_START_FAILED'});
  assert.ok(log.some(value=>value[0]==='close'&&value[1]===2));
  assert.deepEqual(shown(set)[1],[2,'faulted',null]);
  log.length=0;
  assert.deepEqual(await set.dispatch(2,'launch'),{ok:false,code:'OUTPUT_OFF'});
  assert.deepEqual(log,[]);
  assert.deepEqual((await set.start())[1],{number:2,ok:true,code:null});
  assert.deepEqual(log,[['start',2]]);
  assert.equal(made.filter(value=>value.number===2).length,2);
  assert.deepEqual(await set.dispatch(2,'launch'),{ok:true});
  assert.deepEqual(shown(set)[1],[2,'showing',1]);
});

test('commands wait for a start, restart or close on their output and never reach a renderer mid-change',async()=>{
  const log=[],made=[],gates=new Map();
  const set=createOutputSet({ndiNames:outputNdiNames('Synthetic Engine'),runtimeFor:async n=>{const value=fakeRuntime(n,log);value.id=made.length;
    const start=value.start,close=value.close,dispatch=value.dispatch;
    value.start=async()=>{const g=gates.get('start'+n);if(g)await g.wait;await start();log.push(['started',n,value.id]);};
    value.close=async()=>{log.push(['closing',n,value.id]);const g=gates.get('close'+n);if(g)await g.wait;await close();};
    value.dispatch=async action=>{log.push(['dispatch',n,value.id,value.snapshot().state]);return dispatch(action);};
    made.push(value);return value;}});
  const startGate=gate();gates.set('start2',startGate);
  const starting=set.start();
  for(let i=0;i<20;i++)await tick();
  const early=set.dispatch(2,'launch');
  for(let i=0;i<20;i++)await tick();
  assert.ok(!log.some(value=>value[0]==='dispatch'));
  startGate.open();
  await starting;
  assert.deepEqual(await early,{ok:true});
  const first=made.find(value=>value.number===2);
  assert.ok(log.findIndex(value=>value[0]==='started'&&value[1]===2)<log.findIndex(value=>value[0]==='dispatch'&&value[1]===2));
  gates.delete('start2');
  const closeGate=gate();gates.set('close2',closeGate);log.length=0;
  const restarting=set.restart(2);
  const during=set.dispatch(2,'next');
  for(let i=0;i<20;i++)await tick();
  assert.ok(!log.some(value=>value[0]==='dispatch'));
  closeGate.open();
  assert.equal((await restarting).ok,true);
  assert.deepEqual(await during,{ok:true});
  const second=made.filter(value=>value.number===2).at(-1);
  assert.notEqual(second,first);
  assert.deepEqual(log.filter(value=>value[0]==='dispatch'),[['dispatch',2,second.id,'ready']]);
  gates.delete('close2');
  const late=gate();gates.set('start3',late);
  const third=set.restart(3);
  for(let i=0;i<20;i++)await tick();
  const closing=set.close();
  assert.deepEqual(await set.dispatch(3,'launch'),{ok:false,code:'CLOSED'});
  late.open();
  await third;await closing;
  for(const value of made)assert.equal(value.snapshot().closed,true);
  assert.deepEqual(shown(set),[[1,'off',null],[2,'off',null],[3,'off',null]]);
});

test('commands name exactly one output; nothing else is accepted',async()=>{
  const {set,log}=fakeSet();await set.start();log.length=0;
  for(const bad of [0,4,'1',null])assert.deepEqual(await set.dispatch(bad,'launch'),{ok:false,code:'OUTPUT_INVALID'});
  assert.deepEqual(log,[]);
  assert.throws(()=>createOutputSet({ndiNames:['a','a','b'],runtimeFor:async()=>null}),{code:'OUTPUT_SET_INVALID'});
  assert.throws(()=>createOutputSet({ndiNames:outputNdiNames('Synthetic Engine')}),{code:'OUTPUT_SET_INVALID'});
  await set.close();
  assert.deepEqual(await set.dispatch(1,'launch'),{ok:false,code:'CLOSED'});
  await assert.rejects(set.restart(1),{code:'CLOSED'});
});

async function settle(done){for(let i=0;i<2000;i++){if(done())return true;await tick();}return done();}

test('three prepared runtimes: each its own Caspar process and NDI source; one crash leaves the other two ready',async t=>{
  const fs=require('node:fs/promises'),os=require('node:os'),{EventEmitter}=require('node:events'),{PNG}=require('pngjs');
  const {createPreparedEventRuntime}=require('../scripts/lib/prepared-event-runtime.cjs');
  const dir=await fs.mkdtemp(path.join(os.tmpdir(),'PiRaiders output set '));let set;
  t.after(async()=>{await set?.close();await fs.rm(dir,{recursive:true,force:true,maxRetries:10,retryDelay:100});});
  const source=path.join(dir,'source'),component=path.join(dir,'component'),ndi=path.join(dir,'ndi');
  for(const d of [source,component,ndi])await fs.mkdir(d);
  await fs.writeFile(path.join(component,'casparcg.exe'),'synthetic OS boundary only');
  await fs.writeFile(path.join(ndi,'Processing.NDI.Lib.x64.dll'),'synthetic OS boundary only');
  await fs.writeFile(path.join(source,'01.png'),PNG.sync.write({width:16,height:9,data:Buffer.alloc(16*9*4,255)}));
  const base={...rawProfile({type:'ndi',name:'Synthetic Engine',runtimeDirectory:ndi}),
    productionWindow:{start:new Date(Date.now()-1000).toISOString(),end:new Date(Date.now()+3600000).toISOString(),prewarmMinutes:0},
    spx:{executable:process.execPath,args:[],cwd:dir},caspar:{executable:path.join(component,'casparcg.exe'),cwd:component,runtimeDir:path.join(dir,'runtime')},
    media:{provider:'local-lexical-v1',sourceDir:source,cacheDir:path.join(dir,'cache'),startup:{mode:'source'}}};
  const spawned=[],sessions=[];
  const options={manageSpx:false,supervisorOptions:{platform:'linux',maxRestarts:0},
    spawnProcess:(command,args,opts)=>{const child=new EventEmitter();child.pid=200+spawned.length;child.stdin={end(){setImmediate(()=>child.emit('exit',1));}};child.kill=()=>setImmediate(()=>child.emit('exit',0));spawned.push({child,opts});setImmediate(()=>child.emit('spawn'));return child;},
    consoleFactory:child=>{const client=new EventEmitter();client.close=()=>child.stdin.end();client.request=async value=>({status:value==='VERSION'?201:202});return client;},
    sessionFactory:async raw=>{const item={raw,closed:false};sessions.push(item);return{start:async()=>{},close:async()=>{item.closed=true;},getProgramURL:()=>'http://127.0.0.1/synthetic',dispatch:async()=>({ok:true}),
      snapshot:()=>({presentation:{controller:{deckId:path.basename(raw.presentation.snapshotDir),mode:'auto',index:null},renderer:{ready:!item.closed}}})};}};
  const names=outputNdiNames('Synthetic Engine');
  set=createOutputSet({ndiNames:names,runtimeFor:n=>createPreparedEventRuntime(outputProfile(base,n,names[n-1]),options)});
  assert.ok((await set.start()).every(value=>value.ok));
  assert.equal(await settle(()=>set.snapshot().outputs.every(value=>value.sending)),true);
  assert.deepEqual(shown(set),[[1,'black',null],[2,'black',null],[3,'black',null]]);
  assert.equal(spawned.length,3);
  const configs=await Promise.all(spawned.map(value=>fs.readFile(path.join(value.opts.cwd,'caspar.config'),'utf8')));
  const sources=configs.map(xml=>xml.match(/<ndi><name>([^<]*)<\/name>/)[1]);
  assert.deepEqual([...sources].sort(),[...names].sort());
  assert.equal(new Set(spawned.map(value=>value.opts.cwd)).size,3);
  assert.deepEqual(sessions.map(value=>value.raw.rossTalk.port).sort(),[7788,7789,7790]);
  spawned[sources.indexOf(names[1])].child.emit('exit',1,null);
  assert.deepEqual(set.snapshot().outputs.map(value=>value.sending),[true,false,true]);
  assert.deepEqual(sessions.filter(value=>value.closed).map(value=>value.raw.rossTalk.port),[7789]);
  assert.equal(await settle(()=>shown(set)[1][1]==='faulted'),true);
  assert.deepEqual(shown(set),[[1,'black',null],[2,'faulted',null],[3,'black',null]]);
});
