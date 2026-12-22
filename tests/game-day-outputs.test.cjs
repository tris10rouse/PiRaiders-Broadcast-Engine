'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const path=require('node:path');
const {outputLineups,outputNdiNames,outputProfile}=require('../scripts/lib/output-set.cjs');
const {createGameOutputs}=require('../scripts/lib/game-day-outputs.cjs');
const names=outputNdiNames('Synthetic Engine');
function fakeRuntime(number,log){
  let index=null,ready=false,state='prepared';
  return {number,
    async start(){log.push(['start',number]);ready=true;state='ready';},
    snapshot(){return Object.freeze({state,ready,preparing:false,index,mode:'manual',windowAllowed:true,slideCount:3,lastError:null,restartsExhausted:false});},
    async dispatch(action){log.push([action,number]);if(action==='launch')index=0;else if(action==='next')index=index===null?0:(index+1)%3;else if(action==='previous')index=index===null?0:(index+2)%3;else if(action==='stop')index=null;return Object.freeze({ok:true});},
    async close(){log.push(['close',number]);ready=false;state='closed';}};
}
async function game(entries){
  const log=[],built=[];
  const outputs=await createGameOutputs({entries,ndiNames:names,build:async(number,lineup)=>{built.push([number,lineup.map(value=>value.id)]);return fakeRuntime(number,log);}});
  return {outputs,log,built,shown:()=>outputs.snapshot().outputs.map(value=>[value.number,value.state,value.item])};
}

test('each output has its own lineup, in the order the catalog sent; no output number means Output 1',()=>{
  const lineups=outputLineups([{id:'a',output:2},{id:'b'},{id:'c',output:3},{id:'d',output:2},{id:'e',output:1},{id:'f',output:null}]);
  assert.deepEqual([1,2,3].map(n=>lineups[n].map(value=>value.id)),[['b','e','f'],['a','d'],['c']]);
  assert.deepEqual(outputLineups([]),{1:[],2:[],3:[]});
  for(const output of [0,4,'1',1.5])assert.throws(()=>outputLineups([{id:'x',output}]),{code:'OUTPUT_INVALID'});
  for(const bad of [null,'x',[null]])assert.throws(()=>outputLineups(bad),{code:'LINEUP_INVALID'});
});

test('a game builds one runtime per output with entries, each given that output\'s lineup; an empty output stays black',async()=>{
  const g=await game([{id:'a',output:3},{id:'b'}]);
  assert.deepEqual(g.built,[[1,['b']],[3,['a']]]);
  await g.outputs.start();
  assert.deepEqual(g.shown(),[[1,'black',null],[2,'off',null],[3,'black',null]]);
  assert.deepEqual(g.outputs.snapshot().outputs.map(value=>value.empty),[false,true,false]);
  assert.equal((await g.outputs.dispatchOutput(2,'next')).code,'OUTPUT_EMPTY');
  assert.equal((await g.outputs.dispatchOutput(4,'next')).code,'OUTPUT_INVALID');
  await g.outputs.close();
});

test('Play, Next, Previous and Stop act on one output only; each Stop is independent',async()=>{
  const g=await game([{id:'a',output:1},{id:'b',output:2},{id:'c',output:3}]);
  await g.outputs.start();
  for(const n of [1,2,3])assert.equal((await g.outputs.dispatchOutput(n,'launch')).ok,true);
  assert.equal((await g.outputs.dispatchOutput(2,'next')).ok,true);
  assert.equal((await g.outputs.dispatchOutput(3,'previous')).ok,true);
  assert.deepEqual(g.shown(),[[1,'showing',1],[2,'showing',2],[3,'showing',3]]);
  assert.equal((await g.outputs.dispatchOutput(2,'stop')).ok,true);
  assert.deepEqual(g.shown(),[[1,'showing',1],[2,'black',null],[3,'showing',3]]);
  assert.equal((await g.outputs.dispatchOutput(1,'stop')).ok,true);
  assert.deepEqual(g.shown(),[[1,'black',null],[2,'black',null],[3,'showing',3]]);
  await g.outputs.close();
});

test('Stop everything blacks all three at once, also when one output has nothing on it',async()=>{
  const g=await game([{id:'a',output:1},{id:'b',output:3}]);
  await g.outputs.start();
  await g.outputs.dispatchOutput(1,'launch');await g.outputs.dispatchOutput(3,'launch');
  const all=await g.outputs.stopAll();
  assert.equal(all.ok,true);
  assert.deepEqual(all.outputs.map(value=>[value.number,value.ok]),[[1,true],[2,true],[3,true]]);
  assert.deepEqual(g.shown(),[[1,'black',null],[2,'off',null],[3,'black',null]]);
  await g.outputs.close();
});

test('Stop reaches an output while its start is still running; a failed start or build closes every runtime',async()=>{
  let release;const gate=new Promise(resolve=>{release=resolve;});
  const log=[];
  const slow=await createGameOutputs({entries:[{id:'a'}],ndiNames:names,build:async n=>{const r=fakeRuntime(n,log);const start=r.start;r.start=async()=>{await gate;return start();};return r;}});
  const starting=slow.start();
  assert.equal((await slow.dispatchOutput(1,'stop')).ok,true);
  assert.deepEqual(log,[['stop',1]]);
  release();await starting;await slow.close();
  const closed=[];
  await assert.rejects(createGameOutputs({entries:[{id:'a',output:1},{id:'b',output:2}],ndiNames:names,build:async n=>{if(n===2)throw Object.assign(Error('x'),{code:'PREPARE_FAILED'});return {...fakeRuntime(n,[]),close:async()=>{closed.push(n);}};}}),{code:'PREPARE_FAILED'});
  assert.deepEqual(closed,[1]);
  const failing=await createGameOutputs({entries:[{id:'a',output:1},{id:'b',output:2}],ndiNames:names,build:async n=>{const r=fakeRuntime(n,[]);if(n===2)r.start=async()=>{throw Object.assign(Error('x'),{code:'EVENT_START_FAILED'});};return r;}});
  await assert.rejects(failing.start(),{code:'EVENT_START_FAILED'});
  await failing.close();
  await assert.rejects(createGameOutputs({entries:[],ndiNames:names,build:async()=>null}),{code:'LINEUP_EMPTY'});
});

test('three outputs run on one SPX: three Caspar processes, no SPX started by any output',async t=>{
  const fs=require('node:fs/promises'),os=require('node:os'),{EventEmitter}=require('node:events'),{PNG}=require('pngjs');
  const {createPreparedEventRuntime}=require('../scripts/lib/prepared-event-runtime.cjs');
  const {normalizePreparedEventProfile}=require('../scripts/lib/prepared-event-profile.cjs');
  const dir=await fs.mkdtemp(path.join(os.tmpdir(),'PiRaiders game outputs '));let outputs;
  t.after(async()=>{await outputs?.close();await fs.rm(dir,{recursive:true,force:true,maxRetries:10,retryDelay:100});});
  const component=path.join(dir,'component'),ndi=path.join(dir,'ndi'),spx=path.join(dir,'spx');
  for(const d of [component,ndi,spx])await fs.mkdir(d);
  await fs.writeFile(path.join(component,'casparcg.exe'),'synthetic OS boundary only');
  await fs.writeFile(path.join(spx,'spx.exe'),'synthetic OS boundary only');
  await fs.writeFile(path.join(ndi,'Processing.NDI.Lib.x64.dll'),'synthetic OS boundary only');
  const entries=[];
  for(const [id,output] of [['a',1],['b',2],['c',3]]){
    const source=path.join(dir,'source-'+id);await fs.mkdir(source);
    await fs.writeFile(path.join(source,'01.png'),PNG.sync.write({width:16,height:9,data:Buffer.alloc(16*9*4,255)}));
    entries.push({id,output,profile:{schemaVersion:1,provider:'local-manual',eventId:'synthetic-event',
      productionWindow:{start:new Date(Date.now()-1000).toISOString(),end:new Date(Date.now()+3600000).toISOString(),prewarmMinutes:0},
      spx:{executable:path.join(spx,'spx.exe'),args:[],cwd:spx},caspar:{executable:path.join(component,'casparcg.exe'),cwd:component,runtimeDir:path.join(dir,'runtime')},
      media:{provider:'local-lexical-v1',sourceDir:source,cacheDir:path.join(dir,'cache-'+id),startup:{mode:'source'}},
      rossTalk:{allowedSenders:['127.0.0.1'],commandMap:{1:'next'}},output:{type:'ndi',name:'Synthetic Engine',runtimeDirectory:ndi}}});
  }
  const spawned=[],factory=[];
  const options={manageSpx:false,supervisorOptions:{platform:'linux',maxRestarts:0},
    spawnProcess:(command,args,opts)=>{const child=new EventEmitter();child.pid=300+spawned.length;child.stdin={end(){setImmediate(()=>child.emit('exit',1));}};child.kill=()=>setImmediate(()=>child.emit('exit',0));spawned.push({command,opts});setImmediate(()=>child.emit('spawn'));return child;},
    consoleFactory:child=>{const client=new EventEmitter();client.close=()=>child.stdin.end();client.request=async value=>({status:value==='VERSION'?201:202});return client;},
    sessionFactory:async raw=>({start:async()=>{},close:async()=>{},getProgramURL:()=>'http://127.0.0.1/synthetic',dispatch:async()=>({ok:true}),
      snapshot:()=>({presentation:{controller:{deckId:path.basename(raw.presentation.snapshotDir),mode:'auto',index:null},renderer:{ready:true}}})})};
  outputs=await createGameOutputs({entries,ndiNames:names,build:(n,lineup)=>{factory.push(n);return createPreparedEventRuntime(normalizePreparedEventProfile(outputProfile(lineup[0].profile,n,names[n-1])),options);}});
  await outputs.start();
  assert.deepEqual(factory,[1,2,3]);
  assert.equal(spawned.length,3);
  assert.ok(spawned.every(value=>path.basename(value.command)==='casparcg.exe'));
  assert.equal(spawned.filter(value=>path.basename(value.command)==='spx.exe').length,0);
  assert.equal(new Set(spawned.map(value=>value.opts.cwd)).size,3);
});

test('Stop everything reports a failed or throwing output and still stops the others',async()=>{
  const log=[];let mode='refuse';
  const outputs=await createGameOutputs({entries:[{id:'a',output:1},{id:'b',output:2},{id:'c',output:3}],ndiNames:names,build:async n=>{const r=fakeRuntime(n,log);if(n===2){const dispatch=r.dispatch;r.dispatch=async action=>{if(action!=='stop')return dispatch(action);if(mode==='throw')throw Error('/private/stop');return Object.freeze({ok:false,code:'STOP_REFUSED'});};}return r;}});
  await outputs.start();
  for(const n of [1,2,3])await outputs.dispatchOutput(n,'launch');
  let all=await outputs.stopAll();
  assert.equal(all.ok,false);
  assert.deepEqual(all.outputs,[{number:1,ok:true},{number:2,ok:false,code:'STOP_REFUSED'},{number:3,ok:true}]);
  assert.deepEqual(outputs.snapshot().outputs.map(value=>[value.number,value.state,value.item]),[[1,'black',null],[2,'showing',1],[3,'black',null]]);
  mode='throw';
  all=await outputs.stopAll();
  assert.equal(all.ok,false);
  assert.deepEqual(all.outputs,[{number:1,ok:true},{number:2,ok:false,code:'DISPATCH_FAILED'},{number:3,ok:true}]);
  assert.ok(!JSON.stringify(all).includes('private'));
  await outputs.close();
});

test('Q-165: an entry on a showing output is on air; one on a black or empty output is not',async()=>{
  const g=await game([{id:'a',output:2},{id:'b'},{id:'c',output:2}]);
  await g.outputs.start();
  assert.deepEqual(g.outputs.onAir(),[]);
  await g.outputs.dispatchOutput(2,'launch');
  assert.deepEqual([...g.outputs.onAir()],['a','c']);
  await g.outputs.dispatchOutput(2,'stop');
  assert.deepEqual(g.outputs.onAir(),[]);
  await g.outputs.close();
});

test('Q-165: an entry whose output is still fading in is on air before the output counts as showing',async t=>{
  const {SlideshowController}=require('../scripts/lib/slideshow-controller.cjs');
  let drawn;const controller=new SlideshowController({mode:'manual',transition:{type:'fade',durationMs:1000},deck:{id:'d',slides:[{id:'s',src:'/piraiders/media/x/0'}]},
    renderer:{show:()=>new Promise(resolve=>{drawn=resolve;}),black:async()=>{}}});
  t.after(()=>controller.close());
  const outputs=await createGameOutputs({entries:[{id:'a'}],ndiNames:names,build:async()=>({start:async()=>{},close:async()=>{},dispatch:action=>controller.dispatch(action),
    snapshot:()=>{const value=controller.snapshot();return{state:'ready',ready:true,preparing:false,windowAllowed:true,index:value.index,rendering:value.busy};}})});
  await outputs.start();assert.deepEqual(outputs.onAir(),[]);
  const launch=outputs.dispatchOutput(1,'launch');while(!drawn)await new Promise(setImmediate);
  assert.equal(outputs.snapshot().outputs[0].state,'black');assert.deepEqual([...outputs.onAir()],['a']);
  drawn();assert.equal((await launch).ok,true);assert.deepEqual([...outputs.onAir()],['a']);
  await outputs.dispatchOutput(1,'stop');assert.deepEqual(outputs.onAir(),[]);await outputs.close();
});
