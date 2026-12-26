'use strict';
// Q-171: a whole game, every button on its own output, from the exchange
// folder to the running presentations. Synthetic exchange data, clock and
// renderers; the runtime, presentation host and provider are the real ones.
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs/promises'),os=require('node:os'),path=require('node:path');
const {createGameLineups,sharedWindow,wholeWindow}=require('../scripts/lib/game-lineups.cjs');
const net=require('node:net');
const {switcherTable}=require('../scripts/lib/switcher-table.cjs');
const {SwitcherListener}=require('../scripts/lib/switcher-listener.cjs');
const {SlideshowController}=require('../scripts/lib/slideshow-controller.cjs');
const {source,image,seal,copy,until}=require('./exchange-provider-fixtures.cjs');
const{BEFORE,DURING,button,publish,renderer,setUp,END}=require('./fixtures/whole-game.cjs');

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

test('Auto repeats only the item that is on; a press goes on through the lineup and Auto then repeats that item',async()=>{
  const timers=[],scheduler={now:()=>0,setTimeout:(work,ms)=>{const timer={work,ms};timers.push(timer);return timer;},clearTimeout:timer=>{const at=timers.indexOf(timer);if(at>=0)timers.splice(at,1);}};
  const slides=[['0:a',0],['0:b',0],['1:a',1],['2:a',2],['2:b',2]].map(([id,part])=>({id,src:'/m/'+id+'.png',part}));
  const controller=new SlideshowController({deck:{id:'one',slides},mode:'auto',intervalMs:10000,scheduler,renderer:{show:async()=>{},black:async()=>{}}});
  const now=()=>controller.snapshot().slide.id,settle=async()=>{for(let i=0;i<10;i++)await new Promise(resolve=>setImmediate(resolve));};
  const auto=async()=>{const due=timers.filter(timer=>timer.ms===10000);assert.equal(due.length,1);timers.splice(timers.indexOf(due[0]),1);due[0].work();await settle();return now();};
  await controller.dispatch('launch');assert.deepEqual([now(),await auto(),await auto(),await auto()],['0:a','0:b','0:a','0:b'],'never the next item');
  await controller.dispatch('next');assert.equal(now(),'1:a');assert.equal(await auto(),'1:a','an item of one picture stays');
  await controller.dispatch({action:'launch',part:2});assert.deepEqual([await auto(),await auto()],['2:b','2:a'],'the last item does not go on to the first');
  await controller.dispatch('previous');assert.equal(now(),'1:a');await controller.close();
});

// --- The whole game ---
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
test('what plays is known by its name on each output while it is really sent, and a rehearsal is not a game',async t=>{
  const g=await setUp(t,[[button('First',10),1],[button('Second',20),1],[button('Other',30),2]]),[{eventId,displayName}]=await g.service.playbackCatalog.list();assert.equal(g.manager.playing(),null);
  g.clock.now=DURING;assert.equal((await g.start(eventId)).ok,true);await g.onScreens();const seen=()=>g.manager.playing().showing.map(row=>[row.output,row.name]);assert.deepEqual(seen(),[]);assert.equal(g.manager.playing().name,displayName);
  await g.send(1,'launch');await g.send(1,'next');assert.deepEqual(seen(),[[1,'Second']]);await g.send(2,'launch');assert.deepEqual(seen(),[[1,'Second'],[2,'Other']]);await g.manager.testPattern(g.request(),1);assert.equal(seen().length,2);
  await g.send(1,'stop');assert.equal((await g.manager.testPattern(g.request(),1)).ok,true);assert.deepEqual(seen(),[[2,'Other']]);
  g.clock.now=Date.parse(END);assert.deepEqual(seen(),[],'nothing is sent after the window');assert.equal((await g.manager.endFinishedEvent(g.request())).ok,true);assert.equal(g.manager.playing(),null);
  g.clock.now=BEFORE;const during={start:new Date(BEFORE).toISOString(),end:new Date(BEFORE+600000).toISOString()},prepared=await g.manager.prepare(eventId,g.request(),during);assert.equal((await g.manager.activate(g.request({candidateId:prepared.candidateId}))).ok,true);assert.equal(g.manager.playing(),null);
});
test('a rehearsal days before the game plays its media for the rehearsal\'s time only, and the outputs go off by themselves',async t=>{
  const g=await setUp(t,[[button('First',10),1],[button('Other',30),2]]),[{eventId}]=await g.service.playbackCatalog.list(),during={start:new Date(BEFORE).toISOString(),end:new Date(BEFORE+1800000).toISOString()};
  const prepared=await g.manager.prepare(eventId,g.request(),during);assert.equal(prepared.ok,true,prepared.code);assert.equal((await g.manager.activate(g.request({candidateId:prepared.candidateId}))).ok,true);
  await g.onScreens();assert.equal(g.manager.snapshot().active.rehearsal,true);assert.deepEqual(g.outputs().map(value=>value[2]).slice(0,2),['black','black']);assert.equal((await g.send(1,'launch')).ok,true);assert.equal(g.outputs()[0][2],'showing');
  // A new lineup during it is built for the same short time, never for the game's own window.
  assert.equal((await g.send(1,'stop')).ok,true);assert.equal((await g.manager.rebuildActive(g.request())).ok,true);assert.deepEqual(g.manager.snapshot().active.productionWindow,{...during,prewarmMinutes:0});assert.equal(g.manager.snapshot().active.runtime.windowAllowed,true);
  g.clock.now=BEFORE+1800000;assert.equal(g.manager.snapshot().active.runtime.windowAllowed,false);assert.equal(g.manager.snapshot().active.runtime.outputs.some(value=>value.sending),false);
  // Started the usual way at that time it sends nothing: only the rehearsal may.
  assert.equal((await g.manager.endRehearsal(g.request())).ok,true);assert.equal((await g.start(eventId)).ok,true);assert.equal(g.manager.snapshot().active.runtime.windowAllowed,false);
});
test('a switcher button for one item plays it by its name, on whatever output it is on, and says when the game has no such item',async t=>{
  let table=switcherTable({31:'item:other',32:'item:SECOND',33:'item:Halftime',34:'item:Twice',2:'2:next',99:'all:stop'}),listener;
  const switcher={table:()=>table,listenerFor:({press,heard})=>listener=new SwitcherListener({host:'127.0.0.1',port:0,allowedSenders:['127.0.0.1'],commandMap:{1:'launch'},acknowledgements:true},{table:()=>table,press,heard,allowEphemeral:true})};
  const g=await setUp(t,[[button('First',10),2],[button('Second',20),2],[button('Other',30),3],[button('Twice',40,{boardKey:'BOARD-SYN-C'}),3],[button('twice ',50,{boardKey:'BOARD-SYN-D'}),2]],{switcher}),[{eventId}]=await g.service.playbackCatalog.list();
  g.clock.now=DURING;assert.equal((await g.start(eventId)).ok,true);await g.onScreens();const line=talk(t,listener.address().port),shows=()=>g.outputs().map(value=>value[3]);
  assert.deepEqual(await line.send(32),['OK launch']);assert.deepEqual(shows(),[null,2,null],'straight to the second item');
  assert.deepEqual(await line.send(31),['OK launch']);assert.deepEqual(shows(),[null,2,1],'and to another output, which leaves the first one alone');
  assert.deepEqual(await line.send(33),['ERR ITEM_NOT_IN_GAME']);assert.deepEqual(shows(),[null,2,1]);const {gpi,worked,listed,missing}=g.manager.snapshot().lastButton;assert.deepEqual([gpi,worked,listed,missing],[33,false,true,true]);
  assert.deepEqual(await line.send(34),['OK launch']);assert.deepEqual(shows(),[null,3,1],'the same name twice: the one on the lowest output');
  // Sent in one piece: the Stop is not overtaken.
  assert.deepEqual((await line.send(32,99)).at(-1),'OK stop');await until(()=>shows().every(value=>value===null));
  const second={gpi:32,output:'item',action:'launch',item:'SECOND'};assert.deepEqual(await g.manager.tryButton(g.request(),{...second,item:'other'}),{ok:false,code:'SWITCHER_NOT_LISTED'});assert.deepEqual(await g.manager.tryButton(g.request(),second),{ok:true,gpi:32});assert.deepEqual(shows(),[null,2,null]);
  assert.deepEqual(await g.manager.tryButton(g.request(),{gpi:33,output:'item',action:'launch',item:'Halftime'}),{ok:false,code:'ITEM_NOT_IN_GAME'});
});
test('a button for one item goes by the name Game Day shows now, also when it changed after the outputs were turned on',async t=>{
  const table=switcherTable({31:'item:Halftime',32:'item:Halftime Show'}),switcher={table:()=>table,listenerFor:({press,heard})=>new SwitcherListener({host:'127.0.0.1',port:0,allowedSenders:['127.0.0.1'],commandMap:{1:'launch'}},{table:()=>table,press,heard,allowEphemeral:true})};
  const g=await setUp(t,[[button('Halftime',10),1],[button('Other',30),2]],{switcher}),[{eventId}]=await g.service.playbackCatalog.list();assert.equal((await g.start(eventId)).ok,true);
  const renamed=button('Halftime',10,{sequence:2});renamed.button.displayLabel=renamed.button.normalizedLabel='Halftime Show';seal(renamed);
  await publish(g.f,[[renamed,1],[button('Other',30),2]],2);await g.refresh();g.clock.now=DURING;await g.onScreens();assert.equal((await g.service.gameLineup(eventId)).items[0].name,'Halftime Show');
  const go=(gpi,item)=>g.manager.tryButton(g.request(),{gpi,output:'item',action:'launch',item});assert.deepEqual(await go(32,'Halftime Show'),{ok:true,gpi:32});assert.equal((await go(31,'Halftime')).code,'ITEM_NOT_IN_GAME');
});
test('issue #311: one address hears every output\'s buttons, each goes to its own output, and a change counts at once',async t=>{
  let table=switcherTable({1:'launch',2:'next',8:'stop'}),listener;
  const switcher={table:()=>table,listenerFor:({press,heard})=>listener=new SwitcherListener({host:'127.0.0.1',port:0,allowedSenders:['127.0.0.1'],commandMap:{1:'launch'},acknowledgements:true},{table:()=>table,press,heard,allowEphemeral:true})};
  const g=await setUp(t,[[button('First',10),2],[button('Second',20),2],[button('Other',30),3]],{switcher}),[{eventId}]=await g.service.playbackCatalog.list();
  g.clock.now=DURING;assert.deepEqual(g.manager.snapshot().switcher,{listening:false,refusedAt:null});assert.equal((await g.start(eventId)).ok,true);
  const early=talk(t,listener.address().port);assert.deepEqual(await early.send(21),['ERR OUTPUT_STARTING']);assert.equal(g.manager.snapshot().lastButton.why,'OUTPUT_STARTING');
  assert.equal((await g.manager.dispatch('launch',g.request(),2)).code,'OUTPUT_STARTING');await g.onScreens();
  assert.deepEqual(g.manager.snapshot().active.runtime.outputs.map(row=>[row.state==='showing',row.lastError]),[[false,null],[false,null],[false,null]],'an early press never plays later and leaves no error');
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
