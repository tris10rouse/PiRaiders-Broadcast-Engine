'use strict';
const {test,before,after}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs/promises');
const os=require('node:os');
const path=require('node:path');
const net=require('node:net');
const {EventEmitter}=require('node:events');
const {monitorEventLoopDelay,performance}=require('node:perf_hooks');
const {chromium}=require('playwright');
const {PNG}=require('pngjs');
const {createGameDayManager}=require('../../scripts/lib/game-day-manager.cjs');
const {createPreparedEventRuntime}=require('../../scripts/lib/prepared-event-runtime.cjs');
const {stageSnapshot}=require('../../scripts/lib/media-snapshot.cjs');
const wait=ms=>new Promise(resolve=>setTimeout(resolve,ms));
async function until(fn,label){const end=Date.now()+15000;while(!await fn()){if(Date.now()>=end)throw Error(label);await wait(10);}}
function deferred(){let resolve;const promise=new Promise(done=>{resolve=done;});return{promise,resolve};}
const req=(manager,extra={})=>{const s=manager.snapshot();return{expectedEventId:s.expectedEventId,expectedSelection:s.expectedSelection,...extra};};
let browser;
before(async()=>{browser=await chromium.launch({headless:true,...(process.env.PIRAIDERS_BROWSER_EXECUTABLE?{executablePath:process.env.PIRAIDERS_BROWSER_EXECUTABLE}:{}),args:['--no-sandbox']});
 // This file runs first in `npm run test:browser`, on a cold hosted VM. A renderer that stalls past the
 // presentation heartbeat (1 s ping + 1.5 s timeout) during Stop makes Stop answer HANDLER_FAILED (see the
 // stall test below), so pay Chromium's first-page cost here, outside every timed assertion, and report it.
 const began=Date.now(),context=await browser.newContext({viewport:{width:640,height:360}});
 try{const page=await context.newPage();await page.setContent('<body style="margin:0;background:#000"></body>');
  await page.evaluate(()=>new Promise(resolve=>{let frames=0;const tick=()=>{if(++frames>=10)resolve();else requestAnimationFrame(tick);};requestAnimationFrame(tick);}));await page.screenshot();}
 finally{await context.close();}
 console.log('BROWSER_WARMUP_MS '+(Date.now()-began));
});
after(()=>browser?.close());
async function port(){const server=net.createServer();await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));const value=server.address().port;await new Promise(resolve=>server.close(resolve));return value;}
// Q-030 (2026-11-27): if Stop answers not ok again, say where its time went: how long Stop took, the Node
// process's worst event-loop delay, and the program page's longest task and longest wait between frames (the
// page's black needs two frames within 1 s, its connection a heartbeat within 2.5 s). pageLongTasks lists up to four
// [start, duration] in ms from just before Stop; pageBlack is [start, duration] of the page's first black(). Diagnostics only.
// Q-030 (2026-12-01): the second recurrence's long task began after black() returned (black 0 ms), so split it:
// pageFrames lists the four longest animation frames (in time order) as [start, duration, script ms, ms before the rendering
// step, ms of animation-frame callbacks, ms of style, layout and paint], and workerMaxGapMs is the longest wait between a page
// Worker's 50 ms ticks: small while the frame gap is long means the main thread was busy, as long means the whole
// renderer process (or the machine) did not run.
async function stopWatch(page){
 const loop=monitorEventLoopDelay({resolution:10});loop.enable();
 await page.evaluate(async()=>{const w=window.piraidersStopWatch={longTask:0,frameGap:0,last:performance.now(),on:true,t0:performance.now(),tasks:[],black:null};
  w.take=entries=>{for(const entry of entries){w.longTask=Math.max(w.longTask,entry.duration);if(w.tasks.length<4)w.tasks.push([Math.round(entry.startTime-w.t0),Math.round(entry.duration)]);}};
  const r=window.piraidersRenderer,black=r?.black;if(black&&!r.piraidersStopWatchWrapped){r.piraidersStopWatchWrapped=true;r.black=function(){const at=performance.now(),value=black.apply(this,arguments),sw=window.piraidersStopWatch;if(sw&&sw.on&&!sw.black)sw.black=[Math.round(at-sw.t0),Math.round(performance.now()-at)];return value;};}try{w.observer=new PerformanceObserver(list=>w.take(list.getEntries()));w.observer.observe({type:'longtask'});}catch{}
  try{const url=URL.createObjectURL(new Blob(["let last=performance.now(),max=0;setInterval(()=>{const now=performance.now();max=Math.max(max,now-last);last=now;},50);onmessage=()=>postMessage(Math.round(Math.max(max,performance.now()-last)));postMessage('ready');"],{type:'text/javascript'}));const worker=new Worker(url);URL.revokeObjectURL(url);
   await new Promise(resolve=>{const timer=setTimeout(()=>{worker.terminate();resolve();},2000);worker.onmessage=()=>{clearTimeout(timer);w.worker=worker;resolve();};worker.onerror=()=>{clearTimeout(timer);worker.terminate();resolve();};});}catch{}
  w.t0=w.last=performance.now(); // the watch starts after the Worker is up, so its start-up counts in no field
  const tick=now=>{w.frameGap=Math.max(w.frameGap,now-w.last);w.last=now;if(w.on)requestAnimationFrame(tick);};requestAnimationFrame(tick);});
 const began=performance.now();
 return async()=>{const stopMs=Math.round(performance.now()-began);loop.disable();
  const pageSide=await page.evaluate(async()=>{const w=window.piraidersStopWatch;await new Promise(resolve=>{setTimeout(resolve,500);requestAnimationFrame(()=>requestAnimationFrame(resolve));});w.on=false;if(w.observer){w.take(w.observer.takeRecords());w.observer.disconnect();}
   // Long animation frames are read from the timeline: a PerformanceObserver missed the stall's entry in Chromium 158.
   // Chromium adds an entry some time after its frame, so wait up to 1 s for one when a long task was seen.
   const supported=PerformanceObserver.supportedEntryTypes?.includes('long-animation-frame'),long=()=>performance.getEntriesByType('long-animation-frame').filter(e=>e.startTime+e.duration>w.t0&&e.duration>=50) /* a frame can begin before the watch: it groups the tasks since the last render */;
   for(const end=performance.now()+1000;supported&&w.tasks.length&&!long().length&&performance.now()<end;)await new Promise(resolve=>setTimeout(resolve,20));
   const frames=supported?long().sort((a,b)=>b.duration-a.duration).slice(0,4).sort((a,b)=>a.startTime-b.startTime):null; // the four longest, in time order
   const pageFrames=frames&&frames.map(e=>{const end=e.startTime+e.duration,render=e.renderStart||end,layout=e.styleAndLayoutStart||end;return[e.startTime-w.t0,e.duration,(e.scripts||[]).reduce((sum,x)=>sum+x.duration,0),render-e.startTime,layout-render,end-layout].map(value=>Math.round(value));});
   const workerMaxGapMs=w.worker?await new Promise(resolve=>{const timer=setTimeout(()=>resolve(null),1000);w.worker.onmessage=event=>{clearTimeout(timer);resolve(event.data);};w.worker.postMessage(0);}):null;w.worker?.terminate();
   return{pageLongTaskMs:Math.round(w.longTask),pageLongTasks:w.tasks,pageBlack:w.black,pageFrameGapMs:Math.round(Math.max(w.frameGap,performance.now()-w.last)),pageFrames,workerMaxGapMs,rendererState:window.piraidersRenderer?.state??null};}).catch(error=>({pageUnreadable:String(error?.message||error).slice(0,80)}));
  return{stopMs,nodeLoopMaxMs:Math.round(loop.max/1e6),...pageSide};};
}
async function pixels(page,rgb){const png=PNG.sync.read(await page.screenshot()),offset=(Math.floor(png.height/2)*png.width+Math.floor(png.width/2))*4;assert.ok(rgb.every((value,index)=>Math.abs(png.data[offset+index]-value)<=6),'REAL_CHROMIUM_PIXELS');}
async function fixture(t){
 const root=await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(),'PiRaiders manager browser '))),component=path.join(root,'component');await fs.mkdir(component);const executable=path.join(component,'casparcg.exe');await fs.writeFile(executable,'synthetic OS boundary; never executed');
 const initial=Date.now(),start=initial+3600000,entries=new Map(),sharedPort=await port(),state={now:initial,scheduled:new Map(),serial:0,children:[],factory:[],stage:{alpha:0,beta:0},betaEntered:false,oldEntered:false,holdOld:false,betaGate:deferred(),oldGate:deferred(),contexts:[],wires:[]};
 for(const id of ['alpha','beta']){const sourceDir=path.join(root,'media',id);await fs.mkdir(sourceDir,{recursive:true});const data=Buffer.alloc(16*9*4);for(let i=0;i<data.length;i+=4)data.set([240,20,20,255],i);await fs.writeFile(path.join(sourceDir,'01.png'),PNG.sync.write({width:16,height:9,data}));
  entries.set(id,Object.freeze({profile:{schemaVersion:1,provider:'local-manual',eventId:id,productionWindow:{start:new Date(start).toISOString(),end:new Date(start+3600000).toISOString()},
   spx:{executable:path.join(root,'unowned-spx.exe'),args:[],cwd:path.join(root,'unowned-spx')},caspar:{executable,cwd:component,runtimeDir:path.join(root,'runtime',id)},
   media:{provider:'local-lexical-v1',sourceDir,cacheDir:path.join(root,'cache',id),startup:{mode:'source'}},playback:{mode:'manual'},presentation:{port:0},
   rossTalk:{host:'127.0.0.1',port:sharedPort,allowedSenders:['127.0.0.1'],commandMap:{1:'launch',5:'reload',8:'stop'},acknowledgements:true}},descriptor:Object.freeze({eventId:id,displayName:'Test '+id}),revision:(id==='alpha'?'a':'b').repeat(64)}));
 }
 function spawnProcess(command,args,options,privateInput){assert.equal(privateInput,true,'ONLY_OWNED_CASPAR');const child=new EventEmitter();child.pid=50000+state.children.length;child.closed=false;child.privateInput=privateInput;child.stdin={end:()=>child.kill()};
  child.finish=()=>{if(child.closed)return;child.closed=true;child.emit('exit',0);child.emit('close',0);};child.kill=()=>{setImmediate(child.finish);return true;};state.children.push(child);queueMicrotask(()=>child.emit('spawn'));return child;}
 function consoleFactory(child){const client=new EventEmitter();client.closed=false;client.request=async command=>{
  if(client.closed)throw Error('SYNTHETIC_CONSOLE_CLOSED');if(command==='VERSION')return{status:201};const match=/^PLAY 1-10 \[HTML\] "([^"\r\n]+)"$/.exec(command);assert.ok(match,'PRIVATE_PLAY');const origin=new URL(match[1]).origin;
  const context=await browser.newContext({viewport:{width:640,height:360}});state.contexts.push(context);await context.route('**/*',route=>new URL(route.request().url()).origin===origin?route.continue():route.abort());child.page=await context.newPage();await child.page.goto(match[1]);return{status:202};
 };client.close=()=>{if(client.closed)return;client.closed=true;child.stdin.end();client.emit('fault',{code:'CLOSED'});};return client;}
 const manager=createGameDayManager({sourceRoot:path.join(root,'media'),clock:()=>state.now,catalog:{list:async()=>Object.freeze([...entries.values()].map(value=>Object.freeze({...value.descriptor,status:'available'}))),read:async id=>entries.get(id)},
  runtimeFactory:(profile,options)=>{state.factory.push({id:profile.eventId,options});return createPreparedEventRuntime(profile,{...options,spawnProcess,consoleFactory,supervisorOptions:{platform:'linux'},
   schedule:(fn,ms)=>{const id=++state.serial;state.scheduled.set(id,{fn,ms,eventId:profile.eventId});return id;},cancel:id=>state.scheduled.delete(id),
   stage:async args=>{state.stage[profile.eventId]++;if(profile.eventId==='beta'){state.betaEntered=true;await state.betaGate.promise;}else if(state.holdOld&&state.stage.alpha>1){state.oldEntered=true;await state.oldGate.promise;}return stageSnapshot(args);}});}});
 t.after(async()=>{state.betaGate.resolve();state.oldGate.resolve();for(const socket of state.wires)socket.destroy();await manager.close();await until(()=>!manager.snapshot().preparing&&!manager.snapshot().physicalBarrier,'ALL_STAGE_SETTLED');for(const child of state.children)child.finish();await Promise.allSettled(state.contexts.map(context=>context.close()));await fs.rm(root,{recursive:true,force:true,maxRetries:10,retryDelay:100});});
 async function activateAlpha(){const p=await manager.prepare('alpha',req(manager));assert.equal(p.ok,true);assert.equal((await manager.activate(req(manager,{candidateId:p.candidateId}))).ok,true);}
 async function prewarm(){await until(()=>[...state.scheduled.values()].some(value=>value.eventId==='alpha'),'ALPHA_POLL_ARMED');state.now=start-15*60000;const [id,task]=[...state.scheduled].find(([,value])=>value.eventId==='alpha');state.scheduled.delete(id);task.fn();await until(()=>manager.snapshot().active.runtime.ready,'ALPHA_RENDERER_READY');return state.children.at(-1).page;}
 async function connect(){const socket=net.createConnection({host:'127.0.0.1',port:sharedPort}),lines=[];state.wires.push(socket);let pending='';socket.on('error',()=>{});socket.on('data',chunk=>{pending+=chunk;for(let at;(at=pending.indexOf('\r\n'))>=0;){lines.push(pending.slice(0,at));pending=pending.slice(at+2);}});await new Promise((resolve,reject)=>{socket.once('connect',resolve);socket.once('error',reject);});return{send:id=>socket.write('GPI '+id+'\r\n'),lines,async command(id,ok=true){const before=lines.length;socket.write('GPI '+id+'\r\n');await until(()=>lines.length>before,'DIRECT_TCP_RESULT');assert.ok(lines[before].startsWith(ok?'OK ':'ERR '));return lines[before];}};}
 return{manager,state,initial,activateAlpha,prewarm,connect};
}

test('pending initial factory excludes old direct TCP Reload when prewarm opens without blocking priority Stop',{timeout:45000},async t=>{
 const f=await fixture(t),m=f.manager;await f.activateAlpha();const pending=m.prepare('beta',req(m));await until(()=>f.state.betaEntered,'BETA_FACTORY_HELD');assert.equal(f.state.factory[0].options.canPrepare(),false);
 const page=await f.prewarm(),wire=await f.connect();await wire.command(1);await pixels(page,[240,20,20]);const count=f.state.stage.alpha;
 await wire.command(5,false);assert.equal(f.state.stage.alpha,count,'OLD_DECODER_NOT_ENTERED');assert.equal(m.snapshot().active.runtime.lastError,'BUSY');await pixels(page,[240,20,20]);
 // Diagnostics only (2026-11-20, Q-030 2026-11-27): this Stop answered not ok twice on hosted Windows; name its answer,
 // state and timings (stopWatch above) if it does again. The assertion stays strict.
 const watch=await stopWatch(page),stopped=await m.dispatch('stop',req(m)),timing=await watch();
 assert.equal(stopped.ok,true,'STOP_ANSWER '+JSON.stringify(stopped)+' RUNTIME '+JSON.stringify({state:m.snapshot().active?.runtime?.state,ready:m.snapshot().active?.runtime?.ready,lastError:m.snapshot().active?.runtime?.lastError,preparing:m.snapshot().preparing})+' TIMING '+JSON.stringify(timing));await pixels(page,[0,0,0]);assert.equal(m.snapshot().preparing,true);
 f.state.betaGate.resolve();assert.equal((await pending).code,'WINDOW_ACTIVE');assert.equal(m.snapshot().candidate,null);assert.equal(f.state.children.length,1);assert.equal(f.state.factory[0].options.canPrepare(),true);
 await wire.command(1);await wire.command(5);assert.equal(f.state.stage.alpha,count+1);await pixels(page,[240,20,20]);
});

test('actual old TCP staging flight survives rewind/close as a retained manager barrier',{timeout:45000},async t=>{
 const f=await fixture(t),m=f.manager;await f.activateAlpha();const page=await f.prewarm(),wire=await f.connect();await wire.command(1);await pixels(page,[240,20,20]);f.state.holdOld=true;wire.send(5);await until(()=>f.state.oldEntered,'OLD_RELOAD_HELD');
 f.state.now=f.initial;assert.equal((await m.prepare('beta',req(m))).code,'BUSY');assert.equal(f.state.factory.length,1);const closing=m.close();assert.equal((await closing).ok,true);assert.equal(m.snapshot().physicalBarrier,true,'CLOSED_RUNTIME_KEEPS_ACTUAL_STAGE_REFERENCE');
 f.state.oldGate.resolve();await until(()=>!m.snapshot().physicalBarrier,'OLD_STAGE_SETTLED');assert.equal(m.snapshot().closed,true);assert.equal(f.state.factory.length,1);assert.equal(f.state.children.length,1);
});

// 2026-11-20: the hosted Windows failure of the first test above. A program page that stalls longer than the
// presentation heartbeat while it paints Stop's black loses its connection; the host cancels the unverified
// black, so Stop answers HANDLER_FAILED with CANCELLED, and the page blacks itself on the disconnect.
// 31 December 2026: on a real PC 3 of 280 first Plays went black 4 seconds later and stayed so, with nothing said.
test('an output whose page is lost under a picture shows that picture again by itself',{timeout:45000},async t=>{
 const f=await fixture(t),m=f.manager;await f.activateAlpha();const page=await f.prewarm(),wire=await f.connect();await wire.command(1);await pixels(page,[240,20,20]);
 const had=f.state.contexts.length;await page.context().close();await until(()=>f.state.contexts.length>had&&m.snapshot().active.runtime.ready&&m.snapshot().active.runtime.index===0,'SHOWN_AGAIN');
 await pixels(f.state.contexts.at(-1).pages()[0],[240,20,20]);assert.equal(m.snapshot().active.runtime.lastError,null);assert.equal((await m.dispatch('stop',req(m))).ok,true);
});
test('a program page that stalls past the heartbeat during Stop answers not ok, still ends black and comes back by itself',{timeout:45000},async t=>{
 const f=await fixture(t),m=f.manager;await f.activateAlpha();const page=await f.prewarm(),wire=await f.connect();await wire.command(1);await pixels(page,[240,20,20]);
 // One-shot: the next black (Stop's) blocks the page's main thread for 4 s, longer than the 2.5 s heartbeat.
 await page.evaluate(()=>{const r=window.piraidersRenderer,black=r.black;let armed=true;r.black=function(){const value=black.apply(this,arguments);if(armed){armed=false;const end=Date.now()+4000;while(Date.now()<end);}return value;};});
 const watch=await stopWatch(page),stopped=await m.dispatch('stop',req(m)),timing=await watch();
 assert.deepEqual(stopped,{ok:false,code:'HANDLER_FAILED'},'STOP_ANSWER '+JSON.stringify(stopped));
 // The Stop diagnostics above see this stall: the page's longest wait between frames covers the 4 s block.
 assert.ok(timing.pageFrameGapMs>=3500,'STOP_WATCH_SEES_PAGE_STALL '+JSON.stringify(timing));
 // ...and split it (2026-12-01): the block is script time in one long animation frame, and the page's Worker kept
 // running (a busy main thread, not a stopped process).
 assert.ok(timing.pageFrames?.some(([,duration,script])=>duration>=3500&&script>=3500),'STOP_WATCH_SPLITS_PAGE_STALL '+JSON.stringify(timing));
 assert.ok(Number.isInteger(timing.workerMaxGapMs)&&timing.workerMaxGapMs<1500,'STOP_WATCH_WORKER_RAN '+JSON.stringify(timing));
 // Issue #353: a new page takes the lost one's place, black after a Stop, and the output takes presses again.
 await until(()=>m.snapshot().active.runtime.ready);assert.equal(m.snapshot().active.runtime.index,null);
 const now=f.state.contexts.at(-1).pages()[0];await pixels(now,[0,0,0]);
 assert.equal((await m.dispatch('launch',req(m))).ok,true);await pixels(now,[240,20,20]);assert.equal(m.snapshot().active.runtime.lastError,null);
});
