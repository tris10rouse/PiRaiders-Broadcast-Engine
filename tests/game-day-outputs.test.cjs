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

// Three real output runtimes and their supervisors; only the OS, the console and the page are stand-ins.
async function realOutputs(t){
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
    spawnProcess:(command,args,opts)=>{const child=new EventEmitter();child.pid=300+spawned.length;child.stdin={end(){setImmediate(()=>child.emit('exit',1));}};child.kill=()=>setImmediate(()=>child.emit('exit',0));spawned.push({command,opts,child});setImmediate(()=>child.emit('spawn'));return child;},
    consoleFactory:child=>{const client=new EventEmitter();client.close=()=>child.stdin.end();client.request=async value=>({status:value==='VERSION'?201:202});return client;},
    sessionFactory:async raw=>{let index=null;return{start:async()=>{},close:async()=>{},getProgramURL:()=>'http://127.0.0.1/synthetic',dispatch:async action=>{index=action==='launch'?0:action==='stop'?null:index;return{ok:true};},
      snapshot:()=>({presentation:{controller:{deckId:path.basename(raw.presentation.snapshotDir),mode:'auto',index},renderer:{ready:true}}})};}};
  outputs=await createGameOutputs({entries,ndiNames:names,build:(n,lineup)=>{factory.push(n);return createPreparedEventRuntime(normalizePreparedEventProfile(outputProfile(lineup[0].profile,n,names[n-1])),options);}});
  await outputs.start();
  return{outputs,spawned,factory};
}
async function until(check){const end=Date.now()+5000;while(!check()){if(Date.now()>end)throw Error('Outputs fixture timeout');await new Promise(resolve=>setTimeout(resolve,10));}}
test('three outputs run on one SPX: three Caspar processes, no SPX started by any output',async t=>{
  const{spawned,factory}=await realOutputs(t);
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

test('issue #331: an output past its restart limit starts again with a new Caspar while the others keep their slide and their process',async t=>{
  const{outputs,spawned,factory}=await realOutputs(t),row=n=>outputs.snapshot().outputs[n-1];
  await until(()=>[1,2,3].every(n=>row(n).ready));
  for(const n of [2,3])assert.equal((await outputs.dispatchOutput(n,'launch')).ok,true);
  assert.equal((await outputs.restart(1,async()=>true)).code,'OUTPUT_NOT_STOPPED','one that runs is left alone');
  spawned[0].child.emit('exit',1);await until(()=>row(1).gaveUp);
  assert.equal(row(1).state,'faulted');assert.equal(outputs.snapshot().restartsExhausted,false);
  assert.deepEqual(await outputs.restart(1,async runtime=>typeof runtime.snapshot==='function'),{ok:true});
  await until(()=>row(1).ready);
  assert.deepEqual([row(1).state,row(1).gaveUp,row(1).lastError],['black',false,null],'it comes back black');
  assert.deepEqual([row(2),row(3)].map(value=>[value.state,value.item]),[['showing',1],['showing',1]]);
  assert.deepEqual(factory,[1,2,3,1]);assert.equal(spawned.length,4);
  assert.notEqual(spawned[3].opts.cwd,spawned[0].opts.cwd);
  assert.equal((await outputs.dispatchOutput(1,'launch')).ok,true);assert.equal(row(1).state,'showing');
});

// One output that gave up beside one that plays; `next` is what the next build of Output 1 is.
async function stoppedOne(more=[]){
  const log=[],f={log,next:null,builds:0};
  f.outputs=await createGameOutputs({entries:[{id:'a',output:1},...more,{id:'b',output:2}],ndiNames:names,build:async n=>{
    const runtime=fakeRuntime(n,log),read=runtime.snapshot;
    if(n===1&&f.builds++===0){f.first=runtime;runtime.snapshot=()=>({...read(),ready:false,restartsExhausted:true});}
    return n===1&&f.builds>1&&f.next?f.next(runtime):runtime;
  }});
  await f.outputs.start();await f.outputs.dispatchOutput(2,'launch');log.length=0;
  f.row=n=>f.outputs.snapshot().outputs[n-1];return f;
}
test('an Update for an output that did not start again is kept for its next start, not refused',async()=>{
  const f=await stoppedOne([{id:'g',output:1,graphic:{}}]);f.next=runtime=>{runtime.start=async()=>{throw Error('synthetic');};runtime.updateGraphic=async()=>({ok:false,code:'CLOSED'});return runtime;};
  assert.equal((await f.outputs.restart(1,async()=>true)).code,'START_FAILED');assert.deepEqual(await f.outputs.updateGraphic('g',{title:'NEXT'}),{ok:true});await f.outputs.close();
});
test('issue #331: a restart that is refused changes nothing, and one that does not start can be tried again',async()=>{
  const f=await stoppedOne(),yes=async()=>true;
  assert.equal((await f.outputs.restart(3,yes)).code,'OUTPUT_EMPTY');assert.equal((await f.outputs.restart(2,yes)).code,'OUTPUT_NOT_STOPPED');
  f.next=()=>{throw Error('synthetic');};assert.equal((await f.outputs.restart(1,yes)).code,'PREPARE_FAILED');
  f.next=()=>({close:async()=>{f.log.push(['close','misshapen']);}});assert.equal((await f.outputs.restart(1,yes)).code,'RUNTIME_INVALID');
  f.next=null;for(const no of [async()=>false,async()=>{throw Error('synthetic');}])assert.equal((await f.outputs.restart(1,no)).code,'ADMISSION_DENIED');
  assert.deepEqual(f.log,[['close','misshapen'],['close',1],['close',1]],'only what was built for it is closed');assert.equal(f.row(1).gaveUp,true);
  // The old one will not close: the new one gets no place and is closed itself.
  const close=f.first.close;f.first.close=async()=>{throw Error('synthetic');};f.log.length=0;
  assert.equal((await f.outputs.restart(1,yes)).code,'CLOSE_FAILED');assert.deepEqual(f.log,[['close',1]]);assert.equal(f.row(1).gaveUp,true);f.first.close=close;
  f.next=runtime=>{runtime.start=async()=>{throw Error('synthetic');};return runtime;};
  assert.equal((await f.outputs.restart(1,yes)).code,'START_FAILED');assert.deepEqual([f.row(1).state,f.row(1).gaveUp],['faulted',true]);
  assert.deepEqual([f.outputs.snapshot().state,f.outputs.snapshot().restartsExhausted],['ready',false],'the game is as its other output, not closed');
  f.next=null;assert.deepEqual(await f.outputs.restart(1,yes),{ok:true});assert.deepEqual([f.row(1).state,f.row(1).gaveUp],['black',false]);
  assert.deepEqual([f.row(2).state,f.row(2).item],['showing',1]);assert.equal(f.log.some(([,n])=>n===2),false,'the other output was never touched');
  await f.outputs.close();assert.equal((await f.outputs.restart(1,yes)).code,'CLOSED');
});

test('issue #331: the other output plays and stops while one starts again; closing the game meanwhile leaves nothing running',async()=>{
  const f=await stoppedOne();let release,asked;const gate=new Promise(resolve=>{release=resolve;}),entered=new Promise(resolve=>{asked=resolve;});
  const starting=f.outputs.restart(1,async()=>{asked();await gate;return true;});await entered;
  assert.equal((await f.outputs.restart(1,async()=>true)).code,'BUSY');
  assert.equal((await f.outputs.dispatchOutput(2,'next')).ok,true);assert.equal(f.row(2).item,2);assert.equal((await f.outputs.dispatchOutput(2,'stop')).ok,true);
  const closing=f.outputs.close();let closed=false;void closing.then(()=>{closed=true;});await new Promise(resolve=>setImmediate(resolve));assert.equal(closed,false,'it waits for the one being built');
  release();assert.equal((await starting).code,'CLOSED');await closing;
  assert.equal(f.log.filter(([what])=>what==='start').length,0);assert.equal(f.log.filter(([what,n])=>what==='close'&&n===1).length,2);
});
