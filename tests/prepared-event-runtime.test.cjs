'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs/promises');
const os=require('node:os');
const path=require('node:path');
const {EventEmitter}=require('node:events');
const {spawn}=require('node:child_process');
const {PNG}=require('pngjs');
const {createPreparedEventRuntime}=require('../scripts/lib/prepared-event-runtime.cjs');
const {stageSnapshot}=require('../scripts/lib/media-snapshot.cjs');
const {graphicPart}=require('../scripts/lib/graphics-media.cjs');
const {preparedCasparConfig}=require('../scripts/lib/prepared-caspar-config.cjs');
const wait=ms=>new Promise(r=>setTimeout(r,ms));
async function until(fn){for(let n=0;n<500;n++){if(fn())return;await wait(10);}throw Error('test timeout');}
async function fixture(t){
  const root=await fs.mkdtemp(path.join(os.tmpdir(),'PiRaiders prepared event '));let runtime;
  const players=[];
  t.after(async()=>{for(const end of players)await end();await runtime?.close();await fs.rm(root,{recursive:true,force:true,maxRetries:10,retryDelay:100});});
  const source=path.join(root,'source'),cache=path.join(root,'cache'),component=path.join(root,'component'),run=path.join(root,'runtime');await fs.mkdir(source);await fs.mkdir(component);
  const exe=path.join(component,'casparcg.exe');await fs.writeFile(exe,'synthetic OS boundary only');
  const pixels=Buffer.alloc(16*9*4,255);await fs.writeFile(path.join(source,'01.png'),PNG.sync.write({width:16,height:9,data:pixels}));
  const profile={schemaVersion:1,provider:'local-manual',eventId:'test-event',productionWindow:{start:new Date(Date.now()-1000).toISOString(),end:new Date(Date.now()+3600000).toISOString(),prewarmMinutes:0},spx:{executable:process.execPath,args:[],cwd:root},caspar:{executable:exe,cwd:component,runtimeDir:run},media:{provider:'local-lexical-v1',sourceDir:source,cacheDir:cache,startup:{mode:'source'}},rossTalk:{host:'127.0.0.1',port:7788,allowedSenders:['127.0.0.1'],commandMap:{1:'launch',8:'stop'}}};
  const state={spawned:[],sessions:[],closed:0,played:[],clients:[]};
  const options={supervisorOptions:{platform:'linux',maxRestarts:0},spawnProcess:(command,args,opts,privateInput)=>{
    const child=new EventEmitter();child.pid=100+state.spawned.length;child.stdin={end(){setImmediate(()=>child.emit('exit',1));}};child.kill=()=>{setImmediate(()=>child.emit('exit',0));};state.spawned.push({child,command,args,opts,privateInput});setImmediate(()=>child.emit('spawn'));return child;
  },consoleFactory:child=>{const client=new EventEmitter();client.close=()=>child.stdin.end();client.request=async value=>{state.played.push(value);return{status:value==='VERSION'?201:202};};state.clients.push(client);return client;},sessionFactory:async raw=>{
    const item={raw,closed:false,started:false};state.sessions.push(item);
    const api={start:async()=>{item.started=true;},close:async()=>{if(!item.closed){state.closed++;item.closed=true;}},getProgramURL:()=> 'http://127.0.0.1/synthetic#private='+state.sessions.length,snapshot:()=>({presentation:{controller:{deckId:path.basename([raw.presentation.snapshotDir].flat().join('+')),mode:raw.presentation.controllerOptions.mode,index:null},renderer:{ready:!item.closed}}})};item.api=api;return api;
  }};
  return{profile,state,options,root,players,async create(extra={}){runtime=await createPreparedEventRuntime(profile,{...options,...extra});return runtime;}};
}
test('invalid profiles or initial media failures bind/spawn nothing and use fixed errors',async t=>{
  const f=await fixture(t);f.profile.provider='sheet';await assert.rejects(f.create(),e=>e.code==='PROFILE_INVALID');f.profile.provider='local-manual';await fs.writeFile(path.join(f.profile.media.sourceDir,'01.png'),'bad bytes');await assert.rejects(f.create(),e=>e.code==='EVENT_PREPARE_FAILED');assert.equal(f.state.spawned.length,0);assert.equal(f.state.sessions.length,0);
});
test('explicit cached startup works after source deletion and never consults the source',async t=>{
  const f=await fixture(t),snapshot=await stageSnapshot({sourceDir:f.profile.media.sourceDir,cacheDir:f.profile.media.cacheDir,quietMs:0});await fs.rm(f.profile.media.sourceDir,{recursive:true});f.profile.media.startup={mode:'cached',snapshotDir:snapshot.snapshotDir};const realpath=fs.realpath;let sourceReads=0;fs.realpath=async value=>{if(value===f.profile.media.sourceDir){sourceReads++;throw Error('disconnected Drive provider');}return realpath(value);};let runtime;try{runtime=await f.create({stage:()=>{throw Error('must not read unavailable source');}});}finally{fs.realpath=realpath;}assert.equal(sourceReads,0);assert.equal(runtime.snapshot().deckId,snapshot.deck.id);assert.equal(f.state.spawned.length,0);await runtime.start();await until(()=>runtime.snapshot().ready);assert.ok(f.state.sessions[0].raw.canControl(),'initial session belongs to the actual first generation');assert.equal(f.state.spawned.length,2);assert.equal(f.state.spawned[1].privateInput,true);assert.equal(f.state.spawned[0].privateInput,false);assert.ok(f.state.played.some(v=>v.startsWith('PLAY ')));assert.ok(!JSON.stringify(runtime.snapshot()).includes(f.root));
});
test('listener startup failure closes its owned session before any service spawn',async t=>{
  const f=await fixture(t);let closed=0;const runtime=await f.create({sessionFactory:async()=>({start:async()=>{throw Error('foreign listener');},close:async()=>{closed++;}})});await assert.rejects(runtime.start(),e=>e.code==='EVENT_START_FAILED');assert.equal(closed,1);assert.equal(f.state.spawned.length,0);
});
test('close during delayed session construction waits cleanup but starts no service',async t=>{
  const f=await fixture(t);let release,entered=false,closed=0;const pending=new Promise(r=>release=r);const runtime=await f.create({sessionFactory:async()=>{entered=true;await pending;return{start:async()=>{throw Error('must not bind after close');},close:async()=>{closed++;}};}});const starting=runtime.start();const rejected=assert.rejects(starting,/EVENT_START_FAILED/);await until(()=>entered);let done=false;const closing=runtime.close().then(()=>done=true);await wait(30);assert.equal(done,false);release();await closing;await rejected;assert.equal(closed,1);assert.equal(f.state.spawned.length,0);
});
test('console fault immediately revokes current session/control before native exit arrives',async t=>{
  const f=await fixture(t),runtime=await f.create();await runtime.start();await until(()=>runtime.snapshot().ready);f.state.clients[0].emit('fault',{code:'CONSOLE_OUTPUT'});assert.equal(runtime.snapshot().ready,false);assert.equal(f.state.sessions[0].closed,true);assert.equal(f.state.sessions[0].raw.canControl(),false);
});
test('generated config escapes printable identity and never enables a TCP controller',()=>{
  const cfg=preparedCasparConfig({output:{type:'ndi',name:'PiRaiders "&<>'}},path.resolve(os.tmpdir(),'private & config'));assert.match(cfg,/<controllers\/>/);assert.match(cfg,/<log-level>error<\/log-level>/,'log lines would cut into the answers of the console (issue #315)');assert.doesNotMatch(cfg,/<tcp>/);assert.match(cfg,/PiRaiders &quot;&amp;&lt;&gt;/);assert.match(cfg,/<log-path disabled="true">/);assert.match(cfg,/<cache-path\/>/);assert.throws(()=>preparedCasparConfig({output:{type:'ndi',name:'bad\nname'}},path.resolve(os.tmpdir())),/CONFIG_OUTPUT/);
});

test('Caspar’s browser gets 3D only for an output with graphics that the graphics card draws',async t=>{
  const part=graphicPart({item:'item-0',graphic:{sha256:'a'.repeat(64),id:'synthetic',version:'1.0.0',main:'graphic.mjs',folder:path.join(os.tmpdir(),'none'),files:{}},data:{}});
  for(const [graphics,rendererProfile,on] of [[[],undefined,false],[[part],undefined,true],[[part],'mesa-llvmpipe-compat',false]]){
    const f=await fixture(t);if(rendererProfile){f.profile.caspar.rendererProfile=rendererProfile;await fs.writeFile(path.join(path.dirname(f.profile.caspar.executable),'opengl32.dll'),'synthetic DLL boundary only');}
    await f.create({graphics});const [folder]=await fs.readdir(f.profile.caspar.runtimeDir),config=await fs.readFile(path.join(f.profile.caspar.runtimeDir,folder,'caspar.config'),'utf8');
    assert.match(config,new RegExp('<enable-gpu>'+on+'</enable-gpu>'));
  }
  for(const options of [{html3d:'true'},{other:true}])assert.throws(()=>preparedCasparConfig({output:{type:'none'}},os.tmpdir(),options),/CONFIG_PATH_POLICY/);
});
test('an output whose page was lost gets a new one by itself, and a new Caspar when that keeps happening',async t=>{
  const f=await fixture(t),runtime=await f.create({manageSpx:false});await runtime.start();await until(()=>runtime.snapshot().ready);
  const {raw}=f.state.sessions[0],plays=()=>f.state.played.filter(value=>value.startsWith('PLAY 1-10 [HTML]')).length;assert.equal(plays(),1);
  for(let n=2;n<=4;n++){raw.presentation.onLost();assert.equal(runtime.snapshot().ready,false);await until(()=>runtime.snapshot().ready);assert.equal(plays(),n);assert.equal(f.state.sessions[0].closed,false);}
  raw.presentation.onLost();assert.equal(runtime.snapshot().ready,false);assert.equal(f.state.sessions[0].closed,true);await until(()=>runtime.snapshot().restartsExhausted);assert.equal(plays(),4);
  raw.presentation.onLost();assert.equal(plays(),4,'a page of a renderer that is gone changes nothing');
});
test('pages lost now and then in a long game never cost the output its renderer',async t=>{
  const f=await fixture(t),runtime=await f.create({manageSpx:false});await runtime.start();await until(()=>runtime.snapshot().ready);const {raw}=f.state.sessions[0],real=performance.now;let later=0;
  performance.now=()=>real.call(performance)+later;t.after(()=>{performance.now=real;});
  for(let n=0;n<6;n++){later+=6*60000;raw.presentation.onLost();await until(()=>runtime.snapshot().ready);}
  assert.equal(f.state.sessions[0].closed,false);assert.equal(runtime.snapshot().restartsExhausted,false);
  for(let n=0;n<3;n++){later+=4*60000;raw.presentation.onLost();if(n<2)await until(()=>runtime.snapshot().ready);}
  assert.equal(f.state.sessions[0].closed,true,'the fourth within minutes of the one before');
});
test('a weather delay pressed while the page comes back waits for it, unless a Stop comes',async t=>{
  const f=await fixture(t),sent=[],onPage=()=>{};let page=true,fail=false;const make=f.options.sessionFactory;
  const runtime=await f.create({manageSpx:false,onPage,sessionFactory:async raw=>{const api=await make(raw);return{...api,dispatch:async action=>{sent.push(action);if(fail){await wait(20);return{ok:false,code:'HANDLER_FAILED'};}return{ok:true};},snapshot:()=>{const value=api.snapshot();value.presentation.renderer.ready&&=page;return value;}};}});
  await runtime.start();await until(()=>runtime.snapshot().ready);const {raw}=f.state.sessions[0];assert.equal(raw.presentation.onPage,onPage);assert.equal(runtime.snapshot().returning,undefined);
  const lose=()=>{page=false;raw.presentation.onLost();assert.equal(runtime.snapshot().returning,true);};
  lose();const delay=runtime.dispatch('delay');await wait(60);assert.deepEqual(sent,[]);page=true;assert.deepEqual(await delay,{ok:true});assert.deepEqual(sent,['delay']);assert.equal(runtime.snapshot().returning,undefined);
  lose();const late=runtime.dispatch('delay');assert.equal((await runtime.dispatch('stop')).ok,true);page=true;assert.equal((await late).code,'CANCELLED');assert.deepEqual(sent,['delay','stop']);
  await until(()=>runtime.snapshot().ready);sent.length=0;fail=true;const behind=runtime.dispatch('delay');lose();fail=false;await wait(40);page=true;assert.deepEqual(await behind,{ok:true},'lost while it was on its way');assert.deepEqual(sent,['delay','delay']);
});
test('a press while the output starts, or its page comes back, is refused as too early: nothing is kept for later and no error stays',async t=>{
  const f=await fixture(t),sent=[];let page=false,broken=false,open;const make=f.options.sessionFactory,opened=new Promise(resolve=>{open=resolve;});
  const runtime=await f.create({manageSpx:false,sessionFactory:async raw=>{const api=await make(raw);return{...api,start:()=>opened,dispatch:async action=>{if(broken)return{ok:false,code:'CLOSED'};sent.push(action);return{ok:true};},snapshot:()=>{const value={...api.snapshot(),state:broken?'faulted':'listening'};value.presentation.renderer.ready&&=page;return value;}};}});
  assert.equal((await runtime.dispatch('launch')).code,'CONTROL_INHIBITED','not started');
  const begun=runtime.start();await until(()=>f.state.sessions.length===1);assert.equal((await runtime.dispatch('launch')).code,'OUTPUT_STARTING','its page is not even made yet');
  open();await begun;await until(()=>f.state.played.some(value=>value.startsWith('PLAY 1-10')));
  assert.deepEqual(await runtime.dispatch('launch'),{ok:false,code:'OUTPUT_STARTING'});assert.deepEqual(await runtime.dispatch('next'),{ok:false,code:'OUTPUT_STARTING'});
  assert.deepEqual(await runtime.dispatch('stop'),{ok:true},'Stop never waits for a start');
  page=true;await until(()=>runtime.snapshot().ready);assert.deepEqual(sent,['stop'],'no early press plays later');assert.equal(runtime.snapshot().lastError,null);
  assert.deepEqual(await runtime.dispatch('launch'),{ok:true});assert.deepEqual(sent,['stop','launch']);
  page=false;f.state.sessions[0].raw.presentation.onLost();assert.equal((await runtime.dispatch('launch')).code,'OUTPUT_STARTING');page=true;await until(()=>runtime.snapshot().ready);assert.deepEqual(sent,['stop','launch']);
  broken=true;page=false;assert.equal((await runtime.dispatch('launch')).code,'CLOSED','a session that broke does not come back');broken=false;
  f.state.clients[0].emit('fault',{});await until(()=>runtime.snapshot().restartsExhausted);assert.notEqual((await runtime.dispatch('launch')).code,'OUTPUT_STARTING','it does not come back by itself');
});
test('canonical cached preflight rejects a valid snapshot outside the declared cache before loading or binding',async t=>{
  const f=await fixture(t);await stageSnapshot({sourceDir:f.profile.media.sourceDir,cacheDir:f.profile.media.cacheDir,quietMs:0});
  const external=await stageSnapshot({sourceDir:f.profile.media.sourceDir,cacheDir:path.join(f.root,'other-cache'),quietMs:0});
  f.profile.media.startup={mode:'cached',snapshotDir:external.snapshotDir};let loads=0;
  await assert.rejects(f.create({load:async()=>{loads++;throw Error('must not read external snapshot');}}),error=>error.code==='PROFILE_PATHS');assert.equal(loads,0);assert.equal(f.state.sessions.length,0);assert.equal(f.state.spawned.length,0);
});


test('native expiry synchronously fences the prepared event and cannot restart after clock rollback',async t=>{
  const f=await fixture(t);let now=Date.now();const runtime=await f.create({manageSpx:false,clock:()=>now,supervisorOptions:{platform:'linux',maxRestarts:3,restartDelayMs:10}});
  await runtime.start();await until(()=>runtime.snapshot().ready);assert.equal(f.state.spawned.length,1);
  const current=f.state.spawned[0],old=f.state.sessions[0];current.child.emit('exit',251,null);
  assert.equal(runtime.snapshot().ready,false);assert.equal(runtime.snapshot().windowAllowed,false);assert.equal(old.raw.canControl(),false);assert.equal(old.closed,true);
  assert.equal(runtime.snapshot().lastError,'PRODUCTION_WINDOW_EXPIRED');assert.equal(runtime.snapshot().state,'expired');
  now=Date.parse(f.profile.productionWindow.start)+500;assert.ok(now<Date.parse(f.profile.productionWindow.end),'rolled-back wall clock still appears within the configured interval');
  await wait(80);assert.equal(f.state.spawned.length,1);assert.equal(runtime.snapshot().windowAllowed,false);assert.equal(runtime.snapshot().lastError,'PRODUCTION_WINDOW_EXPIRED');
  assert.deepEqual(await runtime.dispatch('launch'),{ok:false,code:'CONTROL_INHIBITED'});await runtime.start();await wait(30);assert.equal(f.state.spawned.length,1);
});


test('delayed native expiry cannot overwrite closing or closed lifecycle',async t=>{
 for(const phase of ['closing','closed']){
  const f=await fixture(t),runtime=await f.create({manageSpx:false});
  await runtime.start();await until(()=>runtime.snapshot().ready);
  const child=f.state.spawned[0].child;
  // Confirmed stop may precede the JS exit callback; hold that callback here.
  child.kill=()=>true;
  const closing=runtime.close();
  if(phase==='closed')await closing;
  assert.equal(runtime.snapshot().state,phase);
  child.emit('exit',251,null);
  assert.equal(runtime.snapshot().state,phase);
  assert.notEqual(runtime.snapshot().lastError,'PRODUCTION_WINDOW_EXPIRED');
  await closing;assert.equal(runtime.snapshot().state,'closed');
 }
});


test('explicit renderer affects the private Caspar spawn while SPX retains inherited environment',async t=>{
 const f=await fixture(t);f.profile.caspar.rendererProfile='mesa-llvmpipe-compat';await fs.writeFile(path.join(path.dirname(f.profile.caspar.executable),'opengl32.dll'),'synthetic DLL boundary only');
 const keys=['GALLIUM_DRIVER','LIBGL_ALWAYS_SOFTWARE','MESA_GL_VERSION_OVERRIDE','gallium_driver','LiBgL_AlWaYs_SoFtWaRe','mesa_gl_version_override'];const original=new Map(keys.map(key=>[key,process.env[key]]));
 const names=new Set(keys.map(key=>key.toLowerCase())),selected=env=>Object.fromEntries(Object.entries(env).filter(([key])=>names.has(key.toLowerCase())));
 for(const key of keys)process.env[key]='inherited-SPX-value';const inherited=selected(process.env);let runtime;
 try{runtime=await f.create();await runtime.start();await until(()=>runtime.snapshot().ready);
  const spx=f.state.spawned.find(value=>!value.privateInput),caspar=f.state.spawned.find(value=>value.privateInput);
  assert.deepEqual(selected(spx.opts.env),inherited);
  assert.equal(caspar.opts.env.GALLIUM_DRIVER,'llvmpipe');assert.equal(caspar.opts.env.LIBGL_ALWAYS_SOFTWARE,'1');assert.equal(caspar.opts.env.MESA_GL_VERSION_OVERRIDE,'4.5COMPAT');
  for(const key of keys)assert.equal(process.env[key],'inherited-SPX-value');
 }finally{await runtime?.close();for(const [key,value]of original){if(value===undefined)delete process.env[key];else process.env[key]=value;}}
});

test('missing explicit renderer fails before media staging, listener creation or spawning',async t=>{
 const f=await fixture(t);f.profile.caspar.rendererProfile='mesa-llvmpipe-compat';let stages=0;
 await assert.rejects(f.create({stage:async()=>{stages++;throw Error('must not stage');}}),error=>error.code==='MESA_RUNTIME_MISSING'&&error.message==='MESA_RUNTIME_MISSING');
 assert.equal(stages,0);assert.equal(f.state.sessions.length,0);assert.equal(f.state.spawned.length,0);
 await assert.rejects(fs.stat(f.profile.caspar.runtimeDir),error=>error.code==='ENOENT');
 await fs.writeFile(path.join(path.dirname(f.profile.caspar.executable),'opengl32.dll'),'synthetic DLL boundary only');
 const recovered=await f.create();assert.equal(recovered.snapshot().state,'prepared');assert.equal(f.state.spawned.length,0);assert.equal(f.state.sessions.length,0);
});


test('managed relative config is ASCII and directory-independent while other config callers retain absolute paths',()=>{
 const profile={output:{type:'ndi',name:'PiRaiders "&<>'}},ascii=path.resolve(os.tmpdir(),'owned-ascii'),unicode=path.resolve(os.tmpdir(),'owned-鷹 ! & runtime');
 const managed=preparedCasparConfig(profile,unicode,{relativePaths:true});
 assert.equal(managed,preparedCasparConfig(profile,ascii,{relativePaths:true}));assert.equal(/[^\x00-\x7f]/.test(managed),false);assert.equal(managed.includes(unicode),false);
 for(const folder of ['media','log','data','template'])assert.ok(managed.includes('>'+folder+'/</'),'only fixed relative paths enter managed XML');
 assert.match(managed,/<controllers\/>/);assert.match(managed,/<log-path disabled="true">/);assert.match(managed,/<cache-path\/>/);assert.match(managed,/PiRaiders &quot;&amp;&lt;&gt;/);
 const absolute=preparedCasparConfig(profile,unicode);assert.ok(absolute.includes('owned-鷹 ! &amp; runtime'));assert.notEqual(absolute,managed);assert.equal(preparedCasparConfig(profile,unicode,{}),absolute);
 for(const options of [null,[],{relativePaths:'true'},{relativePaths:true,cwd:'foreign'},{relativePaths:true,argv:['foreign']}])assert.throws(()=>preparedCasparConfig(profile,unicode,options),/CONFIG_PATH_POLICY/);
 assert.throws(()=>preparedCasparConfig(profile,'relative',{relativePaths:true}),/CONFIG_DIRECTORY/);
});

test('Q-021: the NDI DLL is copied into Caspar\'s start folder, which Caspar 2.5.1 reads before its narrow-text NDI_RUNTIME_DIR_V6',async t=>{
 const f=await fixture(t);f.profile.caspar.runtimeDir=path.join(f.root,'owned runtime 鷹');
 const ndiDirectory=path.join(f.root,'ndi 鷹');await fs.mkdir(ndiDirectory);await fs.writeFile(path.join(ndiDirectory,'Processing.NDI.Lib.x64.dll'),'synthetic NDI DLL bytes');f.profile.output={type:'ndi',name:'PiRaiders test',runtimeDirectory:ndiDirectory};
 const runtime=await f.create();await runtime.start();await until(()=>runtime.snapshot().ready);
 const caspar=f.state.spawned.find(value=>value.privateInput);
 assert.equal(await fs.readFile(path.join(caspar.opts.cwd,'Processing.NDI.Lib.x64.dll'),'utf8'),'synthetic NDI DLL bytes');
 assert.equal(caspar.opts.env.NDI_RUNTIME_DIR_V6,ndiDirectory);
});
test('Q-021: an event without NDI output gets no NDI DLL in Caspar\'s start folder',async t=>{
 const f=await fixture(t);const runtime=await f.create();await runtime.start();await until(()=>runtime.snapshot().ready);
 const caspar=f.state.spawned.find(value=>value.privateInput);
 await assert.rejects(fs.stat(path.join(caspar.opts.cwd,'Processing.NDI.Lib.x64.dll')),{code:'ENOENT'});
});
test('managed Caspar launches its ASCII config in the newly owned Unicode directory without changing SPX, exe or NDI environment',async t=>{
 const f=await fixture(t);f.profile.caspar.runtimeDir=path.join(f.root,'owned runtime 鷹 ! &');
 // A foreign configuration in the configured component cwd must not be read or
 // overwritten; only the newly created private runtime directory is admitted.
 const foreign=path.join(f.profile.caspar.cwd,'caspar.config');await fs.writeFile(foreign,'foreign component config must remain unchanged');
 f.profile.caspar.rendererProfile='mesa-llvmpipe-compat';await fs.writeFile(path.join(path.dirname(f.profile.caspar.executable),'opengl32.dll'),'synthetic DLL boundary only');
 const ndiDirectory=path.join(f.root,'ndi-runtime');await fs.mkdir(ndiDirectory);await fs.writeFile(path.join(ndiDirectory,'Processing.NDI.Lib.x64.dll'),'synthetic SDK boundary only');f.profile.output={type:'ndi',name:'PiRaiders test',runtimeDirectory:ndiDirectory};
 const runtime=await f.create();await runtime.start();await until(()=>runtime.snapshot().ready);
 const caspar=f.state.spawned.find(value=>value.privateInput),spx=f.state.spawned.find(value=>!value.privateInput);
 assert.equal(caspar.command,f.profile.caspar.executable);assert.deepEqual(caspar.args,['caspar.config','--log-severity=disable','--disable-logging','--user-data-dir=browser-'+path.basename(caspar.opts.cwd)]);assert.equal(caspar.privateInput,true);
 assert.equal(path.dirname(caspar.opts.cwd),f.profile.caspar.runtimeDir);assert.match(path.basename(caspar.opts.cwd),/^event-/);assert.notEqual(caspar.opts.cwd,f.profile.caspar.cwd);
 assert.equal(caspar.opts.env.NDI_RUNTIME_DIR_V6,ndiDirectory);assert.equal(caspar.opts.env.GALLIUM_DRIVER,'llvmpipe');assert.equal(caspar.opts.env.MESA_GL_VERSION_OVERRIDE,'4.5COMPAT');assert.equal(caspar.opts.env.LIBGL_ALWAYS_SOFTWARE,'1');
 assert.equal(spx.command,f.profile.spx.executable);assert.deepEqual(spx.args,f.profile.spx.args);assert.equal(spx.opts.cwd,f.profile.spx.cwd);assert.equal(spx.privateInput,false);
 const config=await fs.readFile(path.join(caspar.opts.cwd,caspar.args[0]),'utf8');assert.equal(/[^\x00-\x7f]/.test(config),false);assert.equal(config.includes(f.root),false);assert.equal(await fs.readFile(foreign,'utf8'),'foreign component config must remain unchanged');
 for(const name of ['media','log','data','template'])assert.equal((await fs.stat(path.join(caspar.opts.cwd,name))).isDirectory(),true);
 // The same expiry fence still retires this managed generation immediately;
 // no cwd/argv change may rearm it after the native boundary reports expiry.
 const before=f.state.spawned.length;caspar.child.emit('exit',251,null);assert.equal(runtime.snapshot().windowAllowed,false);assert.equal(runtime.snapshot().ready,false);assert.equal(runtime.snapshot().state,'expired');await runtime.start();await wait(50);assert.equal(f.state.spawned.length,before);
});
test('Q-166: closing a playing event waits out the lock Windows keeps on the ended renderer\'s folder',async t=>{
  const f=await fixture(t),runtime=await f.create({manageSpx:false});await runtime.start();await until(()=>runtime.snapshot().ready);
  const original=fs.rm;let refused=0;
  t.mock.method(fs,'rm',(target,options)=>{
    if(!path.basename(target).startsWith('event-')||refused===5)return original(target,options);
    assert.equal(options.maxRetries,undefined,'Node repeats its own retries at every level of the folder');refused++;return Promise.reject(Object.assign(Error('held'),{code:'EBUSY'}));
  });
  await runtime.close();assert.equal(refused,5);assert.equal(runtime.snapshot().state,'closed');
});
async function playingNdi(t,extra={}){
  const f=await fixture(t),ndi=path.join(f.root,'ndi');await fs.mkdir(ndi);await fs.writeFile(path.join(ndi,'Processing.NDI.Lib.x64.dll'),'synthetic NDI DLL bytes',{mode:0o444});
  f.profile.output={type:'ndi',name:'PiRaiders test',runtimeDirectory:ndi};
  const runtime=await f.create({manageSpx:false,...extra});await runtime.start();await until(()=>runtime.snapshot().ready);
  const folder=f.state.spawned[0].opts.cwd;return{f,runtime,folder,players:f.players,library:path.join(folder,'Processing.NDI.Lib.x64.dll')};
}
// A real program run from the folder's library: the system itself refuses to write to it until that program is gone.
async function lingeringPlayer(players,library){
  await fs.copyFile(process.execPath,library);await fs.chmod(library,0o755);
  // What names the running file is the library; Windows starts it by path whatever its extension is.
  const child=spawn(library,['-e','console.log(1);setInterval(()=>{},1000)'],{stdio:['ignore','pipe','inherit'],windowsHide:true}),exited=new Promise(resolve=>{child.once('exit',resolve);child.once('error',resolve);});
  const end=()=>{child.kill('SIGKILL');return exited;};players.push(end);
  await new Promise((resolve,reject)=>{child.once('error',reject);child.stdout.once('data',resolve);});
  return end;
}
test('closing waits for an ended player that Windows still holds, and is no fault once it is gone',async t=>{
  const {runtime,folder,library,players}=await playingNdi(t),end=await lingeringPlayer(players,library);let closed=false;
  const closing=runtime.close().then(()=>{closed=true;});await wait(500);assert.equal(closed,false);assert.equal(runtime.snapshot().state,'closing');
  await end();await closing;assert.equal(runtime.snapshot().state,'closed');assert.equal(runtime.snapshot().lastError,null);await assert.rejects(fs.stat(folder),{code:'ENOENT'});
});
test('a player that is still running stays a fault, and a second close ends it once the player is gone',async t=>{
  const {runtime,folder,library,players}=await playingNdi(t,{playerGoneMs:300}),end=await lingeringPlayer(players,library);
  await assert.rejects(runtime.close(),{code:'EVENT_CLOSE_FAILED'});assert.equal(runtime.snapshot().lastError,'EVENT_CLOSE_FAILED');assert.notEqual(runtime.snapshot().state,'closed');
  assert.ok(await fs.stat(library),'nothing is taken from a player that still runs');
  await end();await runtime.close();assert.equal(runtime.snapshot().state,'closed');await assert.rejects(fs.stat(folder),{code:'ENOENT'});
});
test('End while the output is still starting leaves the stop to one hand: its console is not closed under it',async t=>{
  const f=await fixture(t),{sessionFactory,spawnProcess}=f.options;let child,left=false,ended=0;const asked=[];
  const runtime=await f.create({manageSpx:false,
    sessionFactory:async raw=>{const api=await sessionFactory(raw);return{...api,snapshot:()=>{const value=api.snapshot();value.presentation.renderer.ready=false;return value;}};},
    // As the containment host does: when its input ends it takes the player down and leaves with its fault code.
    spawnProcess:(...all)=>{child=spawnProcess(...all);child.once('exit',()=>{left=true;});child.stdin.end=()=>{ended++;setTimeout(()=>child.emit('exit',252),10);};return child;},
    supervisorOptions:{platform:'win32',maxRestarts:0,exitGraceMs:50,execFileProcess:(file,args,options,done)=>{asked.push(file);setTimeout(()=>{if(left)return done(Error('not found'));child.emit('exit',1);done(null);},150);}}});
  await runtime.start();await until(()=>f.state.played.length===2);assert.equal(runtime.snapshot().state,'starting');
  await runtime.close();assert.equal(runtime.snapshot().state,'closed');assert.equal(ended,0);assert.deepEqual(asked,['taskkill.exe']);
});
// Windows only confirms a stop within a few seconds: here the first one is not confirmed at all.
const unconfirmedStops=n=>{let left=n;return{platform:'win32',maxRestarts:0,exitGraceMs:20,execFileProcess:(file,args,options,done)=>setImmediate(()=>done(left-->0?Error('unconfirmed'):null))};};
test('a stop that was not confirmed in time is asked for again once the player is gone, so End works at the first press',async t=>{
  const {runtime,folder,library,players}=await playingNdi(t,{supervisorOptions:unconfirmedStops(1)}),end=await lingeringPlayer(players,library);let closed=false;
  const closing=runtime.close().then(()=>{closed=true;});await wait(300);assert.equal(closed,false);
  await end();await closing;assert.equal(runtime.snapshot().state,'closed');await assert.rejects(fs.stat(folder),{code:'ENOENT'});
});
test('a stop that is never confirmed stays a fault, also with a free library',async t=>{
  const {runtime,folder}=await playingNdi(t,{supervisorOptions:unconfirmedStops(2)});
  await assert.rejects(runtime.close(),{code:'EVENT_CLOSE_FAILED'});assert.notEqual(runtime.snapshot().state,'closed');assert.ok(await fs.stat(folder));
  await runtime.close();assert.equal(runtime.snapshot().state,'closed');
});
test('a folder that something else holds is no fault once the player is gone: it is removed later',async t=>{
  const {runtime,folder}=await playingNdi(t,{folderMs:0,laterMs:[20,20,20]}),original=fs.rm;let refused=0;
  t.mock.method(fs,'rm',(target,options)=>target===folder&&refused<3?(refused++,Promise.reject(Object.assign(Error('held'),{code:'EBUSY'}))):original(target,options));
  await runtime.close();assert.equal(runtime.snapshot().state,'closed');assert.equal(runtime.snapshot().lastError,null);assert.equal(refused,1);
  for(let n=0;n<200;n++){if(!await fs.stat(folder).catch(()=>null))break;await wait(10);}
  assert.equal(refused,3);await assert.rejects(fs.stat(folder),{code:'ENOENT'});
});
test('without NDI nothing tells that the player is gone, so a folder that stays is still a fault',async t=>{
  const f=await fixture(t),runtime=await f.create({manageSpx:false,folderMs:50});await runtime.start();await until(()=>runtime.snapshot().ready);
  const held=t.mock.method(fs,'rm',()=>Promise.reject(Object.assign(Error('held'),{code:'EBUSY'})));
  await assert.rejects(runtime.close(),{code:'EVENT_CLOSE_FAILED'});held.mock.restore();await runtime.close();assert.equal(runtime.snapshot().state,'closed');
});
test('Q-166: every event\'s renderer names its own browser data folder: two that share a name cannot both run',async t=>{
  const names=[];
  for(let n=0;n<2;n++){const f=await fixture(t),runtime=await f.create({manageSpx:false});await runtime.start();await until(()=>runtime.snapshot().ready);
    const own=f.state.spawned[0].args.filter(value=>value.startsWith('--user-data-dir='));assert.equal(own.length,1);assert.match(own[0],/^--user-data-dir=browser-[\x21-\x7e]+$/);assert.doesNotMatch(own[0],/[\\/]/);names.push(own[0]);await runtime.close();}
  assert.notEqual(names[0],names[1]);
});
test('a lineup of this PC’s own folders: each its own place, read anew together, and none from outside the allowed folder',async t=>{
  const f=await fixture(t),media=path.join(f.root,'media'),own=async(name,shade)=>{const sourceDir=path.join(media,name);await fs.mkdir(sourceDir,{recursive:true});await fs.writeFile(path.join(sourceDir,'1.png'),PNG.sync.write({width:16,height:9,data:Buffer.alloc(16*9*4,shade)}));return{...f.profile,media:{...f.profile.media,sourceDir}};};
  const lineup=[await own('loop',10),await own('set/halftime',20)];Object.assign(f.profile,lineup[0]);
  const runtime=await f.create({lineup,sourceRoot:media});assert.deepEqual(runtime.snapshot().counts,[1,1]);assert.deepEqual([0,1].map(index=>runtime.slide(index).index),[0,0]);assert.notEqual(runtime.slide(0).prepared.deck.id,runtime.slide(1).prepared.deck.id);assert.equal(runtime.slide(2),null);
  const outside=await own('../elsewhere',30);await assert.rejects(f.create({lineup:[lineup[0],outside],sourceRoot:media}),error=>error.code==='PROFILE_PATHS');
  await assert.rejects(f.create({lineup:[lineup[0],{...lineup[1],eventId:'another-event'}],sourceRoot:media}),error=>error.code==='EVENT_OPTIONS_INVALID');
  // On a reload too: a folder above the second one now leads out of the allowed folder.
  await runtime.start();await until(()=>f.state.sessions[0]?.started);const again=()=>f.state.sessions[0].raw.resolvePreparedSnapshot({signal:new AbortController().signal});assert.equal((await again()).length,2);
  const set=path.join(media,'set'),away=path.join(f.root,'away');await fs.rename(set,away);await fs.symlink(away,set,'junction');await assert.rejects(again(),error=>error.code==='PROFILE_PATHS');
  await runtime.close();
});
