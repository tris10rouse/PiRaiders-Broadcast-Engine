'use strict';
// Q-166: the outputs turn on by themselves in a game's window, go off at its
// end on all three outputs, and stay off when he chose manual.
const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs/promises');
const os=require('node:os');
const path=require('node:path');
const {EventEmitter}=require('node:events');
const {createOutputOpener,OUTPUT_END_GRACE_MS}=require('../scripts/lib/output-opener.cjs');
const {createOutputMode}=require('../scripts/lib/output-mode.cjs');
const {createGameDayManager}=require('../scripts/lib/game-day-manager.cjs');
const {normalizeWindow,senderAllowed}=require('../scripts/lib/production-window.cjs');
const BASE=Date.parse('2026-11-15T12:00:00Z'),MIN=60000;
const at=minutes=>new Date(BASE+minutes*MIN).toISOString();
const turn=()=>new Promise(resolve=>setImmediate(resolve));

function profile(eventId,start,end){const root=path.join(path.parse(process.cwd()).root,'synthetic-fixture');return{schemaVersion:1,provider:'local-manual',eventId,
  productionWindow:{start:at(start),end:at(end),prewarmMinutes:15},
  spx:{executable:path.join(root,'node.exe'),args:[],cwd:path.join(root,'app')},
  caspar:{executable:path.join(root,'caspar.exe'),cwd:path.join(root,'component'),runtimeDir:path.join(root,'runtime',eventId)},
  media:{provider:'local-lexical-v1',sourceDir:path.join(root,'media',eventId),cacheDir:path.join(root,'cache',eventId),startup:{mode:'source'}},
  rossTalk:{host:'127.0.0.1',port:7788,allowedSenders:['127.0.0.1'],commandMap:{1:'launch'}}};}
function fixture(t,games,{mode='automatic',threeOutputs=false}={}){
  const f={now:BASE,mode,runtimes:[],reads:0,tries:0,failBuild:null,revision:1};
  f.games=new Map(games.map(([id,start,end])=>[id,[start,end]]));
  const catalog={list:async()=>{if(f.noList)throw Object.assign(Error('locked'),{code:'CATALOG_INVALID'});return Object.freeze([...f.games.keys()].map(eventId=>Object.freeze({eventId,displayName:'Game '+eventId,status:'available'})));},
    read:async id=>{f.reads++;if(f.unreadable?.has(id))throw Error('locked');if(!f.games.has(id))throw Object.assign(Error('x'),{code:'CATALOG_INVALID'});return Object.freeze({profile:profile(id,...f.games.get(id)),descriptor:Object.freeze({eventId:id,displayName:'Game '+id}),revision:'a'.repeat(64)});}};
  f.manager=createGameDayManager({catalog,clock:()=>f.now,threeOutputs,runtimeFactory:async (p,options)=>{f.tries++;
    if(f.failBuild)throw Error('synthetic');
    const r={id:p.eventId,starts:0,closes:0,actions:[],ready:false,dead:false,window:normalizeWindow(options.senderWindow||p.productionWindow)};f.runtimes.push(r);
    if(f.onBuild)await f.onBuild(r);
    return{start:async()=>{r.starts++;if(f.failStart)throw Error('synthetic');r.ready=true;},close:async()=>{r.closes++;if(f.failClose>0&&r===f.runtimes[0]){f.failClose--;throw Error('synthetic');}r.ready=false;},dispatch:async action=>{r.actions.push(action);return{ok:true};},
      snapshot:()=>({state:'ready',ready:r.ready&&!r.dead,preparing:false,mode:'manual',index:null,windowAllowed:senderAllowed(r.window,f.now),slideCount:1,lastError:null,restartsExhausted:r.dead})};
  }});
  const timers=[];f.timers=timers;
  f.opener=createOutputOpener({manager:f.manager,catalog,mode:{load:async()=>{await f.held;return f.mode;},current:()=>f.mode},revision:()=>f.revision,clock:()=>f.now,
    setTimer:(work,ms)=>{const timer={work,ms};timers.push(timer);return timer;},clearTimer:timer=>{timer.cleared=true;}});
  t.after(async()=>{f.opener.close();await f.manager.close();});
  f.at=async minutes=>{f.now=BASE+minutes*MIN;return f.opener.check();};
  f.active=()=>f.manager.snapshot().active?.eventId??null;
  f.request=()=>{const s=f.manager.snapshot();return{expectedEventId:s.expectedEventId,expectedSelection:s.expectedSelection};};
  return f;
}

test('a game turns on by itself when its warm-up begins, black until Launch, and ends after its window',async t=>{
  const f=fixture(t,[['alpha',60,120]]);
  assert.equal(await f.at(0),'WAITING');assert.equal(await f.at(44.9),'WAITING');
  assert.equal(f.runtimes.length,0,'nothing is even prepared before the window');
  assert.equal(await f.at(45),'ON');assert.equal(f.active(),'alpha');
  assert.equal(f.runtimes[0].starts,1);assert.deepEqual(f.runtimes[0].actions,[],'nothing is launched by itself');
  assert.equal(await f.at(119),'ON');assert.equal(f.runtimes.length,1);
  assert.equal(await f.at(120),'WAITING');assert.equal(f.active(),'alpha','kept a moment after the end');
  await f.at(120+OUTPUT_END_GRACE_MS/MIN);
  assert.equal(f.active(),null);assert.equal(f.runtimes[0].closes,1);
  assert.equal(await f.at(130),'WAITING');assert.equal(f.runtimes.length,1);
});

test('a rehearsal sends for half an hour outside every window, black, then closes; the game itself still turns on',async t=>{
  const f=fixture(t,[['alpha',600,700],['beta',900,960]]);await f.at(0);
  assert.equal((await f.opener.rehearse('alpha',f.request())).ok,true);const on=()=>f.manager.snapshot().active;
  assert.equal(on().rehearsal,true);assert.deepEqual(on().productionWindow,{start:at(0),end:at(30),prewarmMinutes:0});assert.equal(on().runtime.windowAllowed,true);assert.deepEqual(f.runtimes[0].actions,[]);
  assert.equal(await f.at(29.9),'REHEARSAL');assert.equal(f.runtimes[0].closes,0);
  assert.equal(await f.at(30),'WAITING');assert.equal(on(),null);assert.equal(f.runtimes[0].closes,1);
  assert.equal(await f.at(585),'ON');assert.equal(on().eventId,'alpha');assert.equal(on().rehearsal,undefined);assert.equal(f.runtimes[1].window.endMs,BASE+700*MIN);
  assert.deepEqual(await f.opener.rehearse('beta',f.request()),{ok:false,code:'REHEARSAL_GAME_NEAR'});assert.equal((await f.manager.endRehearsal(f.request())).code,'NOT_READY','a game is never ended this way');assert.equal(f.active(),'alpha');
});
test('a rehearsal ends before the next warm-up, is refused right before one, and gives way when a game comes meanwhile, in manual too',async t=>{
  const f=fixture(t,[['alpha',60,120],['beta',900,960]]);
  await f.at(25);assert.equal((await f.opener.rehearse('beta',f.request())).ok,true);assert.equal(f.manager.snapshot().active.productionWindow.end,at(45),'the warm-up of the other game');
  assert.equal(await f.at(45),'WAITING');assert.equal(f.active(),null);assert.equal(await f.at(45.1),'ON');assert.equal(f.active(),'alpha');
  const late=fixture(t,[['alpha',60,120]]);await late.at(41);assert.deepEqual(await late.opener.rehearse('alpha',late.request()),{ok:false,code:'REHEARSAL_GAME_NEAR'});assert.equal(late.runtimes.length,0);
  const g=fixture(t,[['alpha',900,960]],{mode:'manual'});await g.at(0);assert.equal((await g.opener.rehearse('alpha',g.request())).ok,true);assert.equal(await g.at(5),'REHEARSAL');
  g.games.set('beta',[15,60]);g.revision++;assert.equal(await g.at(6),'MANUAL');assert.equal(g.active(),null);assert.equal(g.runtimes[0].closes,1);
});
test('a rehearsal ends at once for a game whose time has come, also while another one cannot be read',async t=>{
  for(const mode of ['automatic','manual']){
    const f=fixture(t,[['alpha',600,700],['beta',300,360],['gamma',800,900]],{mode});await f.at(0);assert.equal((await f.opener.rehearse('alpha',f.request())).ok,true);
    f.games.set('beta',[20,80]);f.unreadable=new Set(['gamma']);f.revision++;await f.at(6);assert.equal(f.active(),null,mode);
  }
});
test('games that can’t be listed don’t hold a rehearsal back, and one whose time has come ends it once they can',async t=>{
  const f=fixture(t,[['alpha',600,700],['beta',30,90]]);f.noList=true;await f.at(0);assert.equal((await f.opener.rehearse('alpha',f.request())).ok,true);
  await f.at(1);assert.equal(f.manager.snapshot().active.rehearsal,true);await f.at(16);assert.equal(f.manager.snapshot().active.rehearsal,true);
  f.noList=false;await f.at(17);assert.equal(f.active(),null);assert.equal(await f.at(18),'ON');assert.equal(f.active(),'beta');
});
test('a rehearsal that cannot start leaves nothing behind, and he can end one himself',async t=>{
  const f=fixture(t,[['alpha',600,700]]);await f.at(0);f.failStart=true;assert.equal((await f.opener.rehearse('alpha',f.request())).ok,false);assert.equal(f.manager.snapshot().active,null);assert.equal(f.manager.snapshot().candidate,null);
  f.failStart=false;assert.equal((await f.opener.rehearse('alpha',f.request())).ok,true);assert.equal((await f.manager.endRehearsal(f.request())).ok,true);assert.equal(f.active(),null);assert.equal(await f.at(1),'WAITING');
  for(const during of [{start:at(1),end:at(62)},{start:at(1),end:at(1)},{},'soon'])assert.equal((await f.manager.prepare('alpha',f.request(),during)).code,'INVALID_REQUEST');
});

test('manual turns nothing on and cuts nothing, but still closes a finished game; a mode that cannot be read turns nothing on',async t=>{
  const f=fixture(t,[['alpha',60,120]],{mode:'manual'});
  assert.equal(await f.at(60),'MANUAL');f.mode=null;assert.equal(await f.at(60),'OUTPUT_MODE_UNREADABLE');
  assert.equal(f.runtimes.length,0);
  f.mode='automatic';assert.equal(await f.at(61),'ON');
  f.mode='manual';assert.equal(await f.at(119),'MANUAL');assert.equal(f.active(),'alpha');assert.equal(f.runtimes[0].closes,0);
  assert.equal(await f.at(124),'MANUAL');assert.equal(f.active(),'alpha');
  assert.equal(await f.at(125),'MANUAL');assert.equal(f.active(),null);assert.equal(f.runtimes[0].closes,1);
});

test('switched to manual while the game is being prepared: it is put away, never started',async t=>{
  const f=fixture(t,[['alpha',60,120]]);f.onBuild=()=>{f.mode='manual';};
  await f.at(60);
  assert.equal(f.runtimes[0].starts,0);assert.equal(f.runtimes[0].closes,1);assert.equal(f.manager.snapshot().candidate,null);
});

test('the window ends while the game is being prepared: it never starts',async t=>{
  const f=fixture(t,[['alpha',60,120]]);f.onBuild=()=>{f.now=BASE+120*MIN;};
  await f.at(119);
  assert.equal(f.runtimes[0].starts,0);assert.equal(f.runtimes[0].closes,1);assert.equal(f.active(),null);
});

test('several media in their window are left to him; the one he starts stays',async t=>{
  const f=fixture(t,[['alpha',60,120],['beta',60,120]]);
  assert.equal(await f.at(60),'SEVERAL_TO_CHOOSE');assert.equal(f.runtimes.length,0);
  const prepared=await f.manager.prepare('beta',f.request());
  assert.equal((await f.manager.activate({...f.request(),candidateId:prepared.candidateId})).ok,true);
  assert.equal(await f.at(61),'ON');assert.equal(f.active(),'beta');
});

test('a game that came on while the one he ended was on is his to choose, not dark without a word',async t=>{
  const f=fixture(t,[['alpha',60,120],['beta',130,200]]);assert.equal(await f.at(60),'ON');
  f.runtimes[0].dead=true;assert.equal((await f.manager.endDeadEvent(f.request())).ok,true);assert.equal(await f.at(61),'LEFT_TO_OPERATOR');
  assert.equal(await f.at(116),'SEVERAL_TO_CHOOSE');assert.deepEqual(f.opener.state().left,['alpha','beta']);assert.equal(f.active(),null);
});
test('the games to choose from stay listed while the next look runs',async t=>{
  const f=fixture(t,[['alpha',60,120],['beta',60,120]]);assert.equal(await f.at(60),'SEVERAL_TO_CHOOSE');
  let go;f.held=new Promise(resolve=>{go=resolve;});const look=f.at(61);await turn();
  assert.deepEqual(f.opener.state(),{mode:'automatic',code:'SEVERAL_TO_CHOOSE',left:['alpha','beta']});go();await look;
});
test('a game that could not turn on is named, until it is on',async t=>{
  const f=fixture(t,[['alpha',60,120]]);f.failBuild=true;const why=await f.at(60);
  assert.notEqual(why,'ON');assert.deepEqual(f.opener.state().left,['alpha']);
  f.failBuild=null;assert.equal(await f.at(62),'ON');assert.deepEqual(f.opener.state().left,[]);
});

// Issue #310: using a new lineup swaps the game on now for itself. Whatever fails on the way, it comes back or can be ended.
for(const [what,fail,cleanups] of [['its new lineup fails to start',f=>{f.failStart=true;},1],['its old runtime fails to close once',f=>{f.failClose=1;},2]])
test('a game that goes off because '+what+' is turned on again by itself',async t=>{
  const f=fixture(t,[['alpha',60,120],['beta',60,120]],{threeOutputs:true});f.games.delete('beta');
  assert.equal(await f.at(60),'ON');f.games.set('beta',[60,120]);f.revision++;fail(f);
  assert.equal((await f.manager.rebuildActive(f.request())).code,'LINEUP_START_FAILED');assert.equal(f.active(),null);assert.equal(f.runtimes[0].closes,cleanups);
  f.failStart=false;assert.equal(await f.at(61),'ON');assert.equal(f.active(),'alpha','it, not a choice between two games');assert.equal(f.manager.snapshot().lost,null);
  f.runtimes.at(-1).dead=true;assert.equal((await f.manager.endDeadEvent(f.request())).ok,true);assert.equal(await f.at(62),'SEVERAL_TO_CHOOSE','one he ends himself still stays off; the other was never on, so he is asked');assert.equal(f.active(),null);
});
test('a game that will not close while its new lineup is set up can be ended inside its window',async t=>{
  const f=fixture(t,[['alpha',60,120]],{threeOutputs:true});assert.equal(await f.at(60),'ON');f.failClose=2;
  assert.equal((await f.manager.rebuildActive(f.request())).code,'CLOSE_FAILED');assert.equal(f.manager.snapshot().active.cleanup,'failed');
  assert.equal((await f.manager.endDeadEvent(f.request())).ok,true);assert.equal(f.active(),null);assert.equal((await f.manager.prepare('alpha',f.request())).ok,true);
});

test('a game he ended in its window is not turned on again; the next game is',async t=>{
  const f=fixture(t,[['alpha',60,120],['beta',150,200]]);
  await f.at(60);f.runtimes[0].dead=true;
  assert.equal((await f.manager.endDeadEvent(f.request())).ok,true);
  assert.equal(await f.at(61),'LEFT_TO_OPERATOR');assert.equal(f.runtimes.length,1);assert.deepEqual(f.opener.state(),{mode:'automatic',code:'LEFT_TO_OPERATOR',left:['alpha']},'only it: beta still turns on');
  assert.equal(await f.at(135),'ON');assert.equal(f.active(),'beta');assert.deepEqual(f.opener.state().left,[]);
});

test('the next game replaces a finished one at once, and one he prepared early is used',async t=>{
  const f=fixture(t,[['alpha',60,120],['beta',136,200]]);
  await f.at(60);f.now=BASE+120*MIN;
  const prepared=await f.manager.prepare('beta',f.request());assert.equal(prepared.ok,true);
  assert.equal(await f.at(121),'ON');assert.equal(f.active(),'beta');
  assert.equal(f.runtimes.length,2,'his own preparation, not a second one');assert.equal(f.runtimes[0].closes,1);
});

test('a start that fails is tried again, further apart each time, and never past the window',async t=>{
  const f=fixture(t,[['alpha',60,120]]);f.failBuild=true;
  assert.equal(await f.at(60),'PREPARE_FAILED');
  assert.equal(await f.at(60.05),'PREPARE_FAILED');assert.equal(f.tries,1,'3 seconds later: not yet');
  await f.at(60.1);assert.equal(f.tries,2,'after 6 seconds');await f.at(60.2);assert.equal(f.tries,2,'then twice as long');
  for(let minute=60.3;minute<119;minute+=0.1)await f.at(minute);
  assert.ok(f.tries>45&&f.tries<65,'about once a minute: '+f.tries);
  f.failBuild=null;assert.equal(await f.at(119.9),'ON');
  const g=fixture(t,[['alpha',60,120]]);g.failBuild=true;await g.at(119.9);g.failBuild=null;
  assert.equal(await g.at(120),'WAITING');assert.equal(g.runtimes.length,0);
});

test('a moved window is seen when the catalog changed; unchanged windows are not read again',async t=>{
  const f=fixture(t,[['alpha',60,120]]);
  await f.at(0);assert.equal(f.reads,1);await f.at(1);assert.equal(f.reads,1);
  f.games.set('alpha',[18,80]);assert.equal(await f.at(3.5),'WAITING');f.revision=2;
  assert.equal(await f.at(4),'ON');assert.deepEqual(f.manager.snapshot().active.productionWindow.start,at(18));
});

test('a stale window never starts a game early: the one it was prepared with decides',async t=>{
  const f=fixture(t,[['alpha',60,120]]);await f.at(44);
  f.games.set('alpha',[90,150]);
  assert.equal(await f.at(46),'WAITING');assert.equal(f.runtimes[0].starts,0);assert.equal(f.manager.snapshot().candidate,null);
  assert.equal(await f.at(75),'ON');
});

test('a game he started in manual and ended himself is left to him when he goes back to automatic',async t=>{
  const f=fixture(t,[['alpha',60,120]],{mode:'manual'});f.now=BASE+60*MIN;
  const prepared=await f.manager.prepare('alpha',f.request());await f.manager.activate({...f.request(),candidateId:prepared.candidateId});
  assert.equal(await f.at(61),'MANUAL');f.runtimes[0].dead=true;assert.equal((await f.manager.endDeadEvent(f.request())).ok,true);
  f.mode='automatic';assert.equal(await f.at(62),'LEFT_TO_OPERATOR');assert.equal(f.runtimes.length,1);
});

test('one event that cannot be read: nothing is guessed for a minute, then the readable game turns on',async t=>{
  const f=fixture(t,[['alpha',60,120],['beta',60,120]]);f.unreadable=new Set(['beta']);
  assert.equal(await f.at(60),'CATALOG_UNREADABLE');assert.equal(f.runtimes.length,0);
  f.unreadable.clear();assert.equal(await f.at(60.1),'SEVERAL_TO_CHOOSE','both are his to choose from');assert.equal(f.runtimes.length,0);
  const g=fixture(t,[['alpha',60,120],['beta',60,120]]);g.unreadable=new Set(['beta']);
  assert.equal(await g.at(60),'CATALOG_UNREADABLE');assert.equal(await g.at(60.9),'CATALOG_UNREADABLE');
  assert.equal(await g.at(61),'ON');assert.equal(g.active(),'alpha');
});

test('each unreadable event has its own minute, and an old failure does not use it up',async t=>{
  const f=fixture(t,[['old',500,600],['alpha',60,120],['beta',60,120]]);f.unreadable=new Set(['old']);
  for(let m=50;m<60;m++)await f.at(m);
  f.unreadable.add('beta');assert.equal(await f.at(60),'CATALOG_UNREADABLE');
  f.unreadable.delete('beta');assert.equal(await f.at(60.1),'SEVERAL_TO_CHOOSE');assert.equal(f.runtimes.length,0);
  const g=fixture(t,[['alpha',60,120],['beta',60,120]]);g.unreadable=new Set(['beta']);
  assert.equal(await g.at(14),'CATALOG_UNREADABLE');g.mode='manual';assert.equal(await g.at(15),'MANUAL');
  g.mode='automatic';assert.equal(await g.at(60),'CATALOG_UNREADABLE');assert.equal(g.runtimes.length,0);
});

test('while it waits to try again it keeps saying why the start failed',async t=>{
  const f=fixture(t,[['alpha',60,120]]);f.onBuild=()=>{throw Object.assign(Error('x'),{code:'MEDIA_BROKEN'});};
  const why=await f.at(60);assert.notEqual(why,'WAITING');
  f.mode='manual';assert.equal(await f.at(60.01),'MANUAL');f.mode='automatic';
  assert.equal(await f.at(60.02),why);assert.equal(f.tries,1);
});

test('his own preparation that is refused is made again; one that was only overtaken is kept',async t=>{
  const f=fixture(t,[['alpha',60,120]]);let refusal='ADMISSION_DENIED';const made=[];
  const opener=createOutputOpener({mode:{load:async()=>'automatic',current:()=>'automatic'},clock:()=>f.now,setTimer:()=>1,clearTimer:()=>{},
    catalog:{list:async()=>[{eventId:'alpha',status:'available'}],read:async()=>({profile:profile('alpha',60,120)})},
    manager:{...f.manager,activate:async raw=>{made.push(raw.candidateId);return refusal?{ok:false,code:refusal}:f.manager.activate(raw);}}});
  f.now=BASE+50*MIN;const his=await f.manager.prepare('alpha',f.request());
  refusal='BUSY';assert.equal(await opener.check(),'BUSY');assert.equal(f.manager.snapshot().candidate.candidateId,his.candidateId);
  f.now+=MIN;refusal='ADMISSION_DENIED';assert.equal(await opener.check(),'ADMISSION_DENIED');assert.equal(f.manager.snapshot().candidate,null);
  f.now+=MIN;refusal=null;assert.equal(await opener.check(),'ON');assert.equal(f.runtimes.length,2);assert.notEqual(made[2],his.candidateId);
  opener.close();
});

test('a start that takes long to fail is given its wait from the failure on',async t=>{
  const f=fixture(t,[['alpha',60,120]]);f.onBuild=()=>{f.now+=70000;throw Error('slow');};
  await f.at(60);assert.equal(f.tries,1);
  f.now+=3000;await f.opener.check();assert.equal(f.tries,1);f.now+=2000;await f.opener.check();assert.equal(f.tries,2);
});

test('it looks again every 5 seconds, each time after the last look is done',async t=>{
  const f=fixture(t,[['alpha',60,120]]);
  for(let n=0;n<4;n++){assert.equal(f.timers.length,n+1);assert.equal(f.timers[n].ms,5000);if(n===2)f.now=BASE+50*MIN;f.timers[n].work();for(let i=0;i<50;i++)await turn();}
  assert.equal(f.active(),'alpha');
});

test('closing stops the timer and starts nothing more',async t=>{
  const f=fixture(t,[['alpha',60,120]]);assert.equal(f.timers.length,1);
  f.opener.close();assert.equal(f.timers[0].cleared,true);
  await f.at(60);assert.equal(f.runtimes.length,0);
  assert.throws(()=>createOutputOpener({}),{code:'OUTPUT_OPENER_OPTIONS_INVALID'});
});

test('the manager ends only a game whose own window is over',async t=>{
  const f=fixture(t,[['alpha',60,120]]);
  assert.equal((await f.manager.endFinishedEvent(f.request())).code,'NOT_READY');
  await f.at(60);
  assert.equal((await f.manager.endFinishedEvent(f.request())).code,'WINDOW_ACTIVE');
  f.now=NaN;assert.equal((await f.manager.endFinishedEvent(f.request())).code,'WINDOW_ACTIVE');
  f.now=BASE+120*MIN;assert.equal((await f.manager.endFinishedEvent({expectedEventId:null,expectedSelection:0})).code,'STALE_SELECTION');
  assert.equal((await f.manager.endFinishedEvent(f.request())).ok,true);assert.equal(f.runtimes[0].closes,1);
});

test('the choice is kept in one file: automatic until he chooses, manual when it cannot be understood',async t=>{
  const dir=await fs.mkdtemp(path.join(os.tmpdir(),'PiRaiders output mode '));t.after(()=>fs.rm(dir,{recursive:true,force:true}));
  const file=path.join(dir,'runtime','output-mode.json');
  const first=createOutputMode({file});assert.equal(first.current(),null);assert.equal(await first.load(),'automatic');
  assert.equal((await first.set('sometimes')).code,'INVALID_REQUEST');
  assert.deepEqual(await first.set('manual'),{ok:true,mode:'manual'});assert.equal(first.current(),'manual');
  assert.equal(await createOutputMode({file}).load(),'manual','survives a restart');
  assert.deepEqual(await fs.readdir(path.dirname(file)),['output-mode.json']);
  for(const text of ['','{}','{"schemaVersion":1,"mode":"on"}','{"schemaVersion":2,"mode":"automatic"}']){await fs.writeFile(file,text);assert.equal(await createOutputMode({file}).load(),'manual',text);}
  await fs.rm(file);await fs.mkdir(file);
  const locked=createOutputMode({file});assert.equal(await locked.load(),null);assert.equal((await locked.set('manual')).code,'OUTPUT_MODE_NOT_SAVED');
  await fs.rmdir(file);assert.equal(await locked.load(),'automatic','read again once it can be');
  const late=createOutputMode({file:path.join(dir,'away','output-mode.json')});assert.equal(await late.load(),'automatic');
  await fs.mkdir(path.join(dir,'away'));await fs.writeFile(path.join(dir,'away','output-mode.json'),'{"schemaVersion":1,"mode":"manual"}');
  assert.equal(await late.load(),'manual','his choice counts once its folder is back');
  assert.throws(()=>createOutputMode({file:'relative.json'}),{code:'OUTPUT_MODE_OPTIONS_INVALID'});
});

test('nothing sends outside the window on any of the three outputs',async t=>{
  const {PNG}=require('pngjs');
  const {createGameOutputs}=require('../scripts/lib/game-day-outputs.cjs');
  const {outputNdiNames,outputProfile}=require('../scripts/lib/output-set.cjs');
  const {createPreparedEventRuntime}=require('../scripts/lib/prepared-event-runtime.cjs');
  const {normalizePreparedEventProfile}=require('../scripts/lib/prepared-event-profile.cjs');
  const dir=await fs.mkdtemp(path.join(os.tmpdir(),'PiRaiders window '));let outputs;
  t.after(async()=>{await outputs?.close();await fs.rm(dir,{recursive:true,force:true,maxRetries:10,retryDelay:100});});
  const component=path.join(dir,'component'),ndi=path.join(dir,'ndi'),spx=path.join(dir,'spx');
  for(const d of [component,ndi,spx])await fs.mkdir(d);
  await fs.writeFile(path.join(component,'casparcg.exe'),'x');await fs.writeFile(path.join(spx,'spx.exe'),'x');await fs.writeFile(path.join(ndi,'Processing.NDI.Lib.x64.dll'),'x');
  const names=outputNdiNames('Synthetic Engine'),entries=[];
  for(const n of [1,2,3]){
    const sourceDir=path.join(dir,'media-'+n);await fs.mkdir(sourceDir);await fs.writeFile(path.join(sourceDir,'01.png'),PNG.sync.write({width:2,height:2,data:Buffer.alloc(16,255)}));
    entries.push({id:'item-'+n,output:n,profile:{schemaVersion:1,provider:'local-manual',eventId:'alpha',productionWindow:{start:at(60),end:at(120),prewarmMinutes:15},
      spx:{executable:path.join(spx,'spx.exe'),args:[],cwd:spx},caspar:{executable:path.join(component,'casparcg.exe'),cwd:component,runtimeDir:path.join(dir,'runtime')},
      media:{provider:'local-lexical-v1',sourceDir,cacheDir:path.join(dir,'cache-'+n),startup:{mode:'source'}},
      rossTalk:{allowedSenders:['127.0.0.1'],commandMap:{1:'next'}},output:{type:'ndi',name:'Synthetic Engine',runtimeDirectory:ndi}}});
  }
  let now=BASE;const alive=new Set(),spawned=[],timers=new Set();
  const options={manageSpx:false,clock:()=>now,schedule:work=>{const timer={work};timers.add(timer);return timer;},cancel:timer=>timers.delete(timer),
    supervisorOptions:{platform:'linux',maxRestarts:1,restartDelayMs:10},
    spawnProcess:(command,args,opts)=>{const child=new EventEmitter();child.pid=500+spawned.length;const end=()=>{if(alive.delete(child))setImmediate(()=>child.emit('exit',0));};
      child.stdin={end};child.kill=()=>{end();return true;};alive.add(child);spawned.push(opts.cwd);setImmediate(()=>child.emit('spawn'));return child;},
    consoleFactory:child=>{const client=new EventEmitter();client.close=()=>child.stdin.end();client.request=async value=>({status:value==='VERSION'?201:202});return client;},
    sessionFactory:async raw=>({start:async()=>{},close:async()=>{},getProgramURL:()=>'http://127.0.0.1/synthetic',dispatch:async()=>({ok:true}),
      snapshot:()=>({presentation:{controller:{deckId:path.basename(raw.presentation.snapshotDir),mode:'auto',index:0},renderer:{ready:true}}})})};
  outputs=await createGameOutputs({entries,ndiNames:names,build:(n,lineup)=>createPreparedEventRuntime(normalizePreparedEventProfile(outputProfile(lineup[0].profile,n,names[n-1])),options)});
  const poll=async minutes=>{now=BASE+minutes*MIN;for(const timer of [...timers]){timers.delete(timer);timer.work();}for(let i=0;i<20;i++)await turn();await new Promise(r=>setTimeout(r,30));};
  const sending=()=>outputs.snapshot().outputs.map(value=>value.sending);
  await outputs.start();
  await poll(44.99);assert.equal(spawned.length,0);assert.deepEqual(sending(),[false,false,false]);
  await poll(45);assert.equal(spawned.length,3);assert.equal(new Set(spawned).size,3);assert.deepEqual(sending(),[true,true,true]);
  await poll(119.99);assert.equal(alive.size,3);
  await poll(120);assert.equal(alive.size,0);assert.deepEqual(sending(),[false,false,false]);
  await poll(121);await poll(600);assert.equal(spawned.length,3,'nothing starts again after the end');
  // The Windows PC's own guard holds a rehearsal to its short time, and a game to the game's.
  const seen=[],windowPolicy=async window=>{seen.push([window.start,window.end,window.prewarmMinutes]);throw Error('synthetic');},one=normalizePreparedEventProfile(outputProfile(entries[0].profile,1,names[0]));
  for(const senderWindow of [undefined,{start:at(0),end:at(30),prewarmMinutes:0}])await assert.rejects(createPreparedEventRuntime(one,{...options,windowPolicy,senderWindow}));
  assert.deepEqual(seen,[[at(60),at(120),15],[at(0),at(30),0]]);
});
