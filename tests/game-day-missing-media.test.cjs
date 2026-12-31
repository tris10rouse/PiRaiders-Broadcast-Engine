'use strict';
// One button whose pictures are missing or broken never keeps the rest of its game off the outputs.
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs/promises'),path=require('node:path');
const {button,setUp,publish,DURING}=require('./fixtures/whole-game.cjs');
const {createOutputOpener}=require('../scripts/lib/output-opener.cjs');
const graphics=require('./fixtures/graphics-packages.cjs'),{lineupId}=require('../scripts/lib/graphics-lineup.cjs');
const ME='11111111-1111-4111-8111-111111111111',systems=[{systemKey:'BD-9',displayName:'Synthetic Engine',installationIds:[ME]}];
const good=()=>button('Good',10),bad=()=>button('Bad',30);
async function game(t,list,options={}){
  const pictures=f=>list.filter(([m])=>m.button.displayLabel==='Bad').map(([m])=>path.join(f.config.sourceRoot,m.assets[0].deliveryPath));
  const g=await setUp(t,list,{installationId:ME,...options,before:async f=>{for(const file of pictures(f))await fs.rename(file,file+'.later');await options.before?.(f);}});
  const opener=createOutputOpener({manager:g.manager,catalog:g.service.playbackCatalog,revision:()=>g.service.playbackRevision(),clock:()=>g.clock.now,setTimer:()=>0,clearTimer:()=>{},mode:{load:async()=>'automatic',current:()=>'automatic'}});
  t.after(()=>opener.close());
  return{...g,opener,look:after=>{g.clock.now+=after??5000;return opener.check();},arrive:async()=>{for(const file of pictures(g.f))await fs.rename(file+'.later',file);},pictures:pictures(g.f),
    on:()=>g.manager.snapshot().active?.runtime.lineup?.map(item=>item.id)??null,names:()=>g.built.at(-1)?.buttons,rows:async()=>{const [{eventId}]=await g.service.playbackCatalog.list();return (await g.service.gameLineup(eventId)).items;}};
}
test('a game opens in its window with the button that is here, and the other one joins when the game is set up again',{timeout:60000},async t=>{
  for(const outputs of [[1,1],[1,2]]){
    const g=await game(t,[[good(),outputs[0]],[bad(),outputs[1]]]),[one,two]=await g.rows();assert.equal(two.state,'FAILED');
    g.clock.now=DURING;assert.equal(await g.look(),'ON','at the first look, not after a minute of tries');assert.deepEqual(g.on()??[one.id],[one.id]);assert.deepEqual(g.names(),['Good']);
    assert.deepEqual(g.service.loadingState().games.map(value=>[value.state,value.code]),[['COULD_NOT_LOAD','MEDIA_FILE_MISSING']],'the page and the tray icon say what is out');
    // The one that is out holds back no change to the rest.
    assert.equal((await g.manager.rebuildActive(g.request())).ok,true);assert.deepEqual(g.names(),['Good']);
    await g.arrive();assert.equal((await g.manager.rebuildActive(g.request())).ok,true);assert.deepEqual(g.on(),[one.id,two.id]);
    assert.deepEqual((await g.rows()).map(item=>item.state),['READY','READY'],'what a start brought is here, whatever an earlier load said');
    assert.deepEqual(g.service.loadingState().games.map(value=>[value.state,value.code]),[['READY',null]]);await g.manager.close();
  }
});
test('a game first seen while it is on opens after three minutes without the button that is missing',{timeout:60000},async t=>{
  const g=await game(t,[[bad(),2],[good(),1]],{now:DURING});
  assert.equal(await g.look(),'WAITING');assert.equal(await g.look(2*60000),'WAITING');assert.equal(await g.look(60000),'ON');assert.deepEqual(g.names(),['Good']);
});
test('a game with nothing but the missing button waits for it, and one with a graphic plays that',{timeout:60000},async t=>{
  const g=await game(t,[[bad(),1]]);g.clock.now=DURING;
  assert.equal(await g.look(),'PREPARE_FAILED');await g.arrive();assert.equal(await g.look(60000),'ON');assert.deepEqual(g.names(),['Bad']);
  const media=bad(),[year,eventKey]=media.identityTuple,pack=graphics.pack();
  const h=await game(t,[[media,1]],{before:async f=>{graphics.publish(f.config.sourceRoot,{systems,packages:[pack],lineups:[graphics.lineupOf([{bytes:pack,output:3}],{edit(doc){
    Object.assign(doc,{feedId:f.config.binding.feedId,epoch:f.config.binding.epoch,schoolYear:year,lineupTuple:[year,eventKey,'BD-9','graphics']});doc.event.eventKey=eventKey;doc.lineupId=lineupId(doc.lineupTuple);}})]});}});
  h.clock.now=DURING;assert.equal(await h.look(),'ON');assert.deepEqual(h.manager.snapshot().active.runtime.outputs.map(value=>value.empty),[true,true,false]);
});
test('media that was loaded plays also when its picture is gone or broken in the folder since, after a restart too',{timeout:60000},async t=>{
  for(const [again,harm] of [[false,file=>fs.rm(file)],[false,async file=>{const bytes=await fs.readFile(file);bytes[bytes.length-1]^=1;await fs.writeFile(file,bytes);}],[true,file=>fs.rm(file)]]){
    const g=await setUp(t,[[good(),1],[bad(),2]],{installationId:ME});await harm(path.join(g.f.config.sourceRoot,bad().assets[0].deliveryPath));g.clock.now=DURING;
    if(again){g.service.close();const service=g.open(),[{eventId}]=await service.playbackCatalog.list(),entry=await service.playbackCatalog.read(eventId),driver=await service.preparedMedia(entry.lineup[1].profile);
      assert.equal((await driver.initial({})).deck.slides.length>0,true);assert.equal(driver.failureCode(),null);driver.close();continue;}
    const [{eventId}]=await g.service.playbackCatalog.list(),started=await g.start(eventId);assert.equal(started.ok,true,started.code);assert.equal(g.manager.snapshot().active.runtime.lineup.length,2);
    assert.deepEqual(g.service.loadingState().games.map(value=>value.state),['READY']);
  }
});
test('a folder Drive is halfway through is waited for a minute, then the button is out and says so, though a copy of it is here',{timeout:60000},async t=>{
  for(const back of [true,false]){
    const g=await setUp(t,[[good(),1],[bad(),2]],{installationId:ME}),catalog=JSON.parse(await fs.readFile(path.join(g.f.config.sourceRoot,'catalog.json'),'utf8'));
    const file=path.join(g.f.config.sourceRoot,catalog.events[0].selections[1].manifestPath),opener=createOutputOpener({manager:g.manager,catalog:g.service.playbackCatalog,revision:()=>g.service.playbackRevision(),clock:()=>g.clock.now,setTimer:()=>0,clearTimer:()=>{},mode:{load:async()=>'automatic',current:()=>'automatic'}});
    t.after(()=>opener.close());await fs.rename(file,file+'.later');g.clock.now=DURING;
    assert.equal(await opener.check(),'PREPARE_FAILED');assert.deepEqual(g.service.loadingState().games.map(value=>value.state),['READY'],'nothing is said of it yet');
    if(back){await fs.rename(file+'.later',file);g.clock.now+=5000;assert.equal(await opener.check(),'ON');assert.equal(g.manager.snapshot().active.runtime.lineup.length,2);await g.manager.close();continue;}
    let looks=0;while(await opener.check()!=='ON'){g.clock.now+=5000;assert.ok(++looks<30);}
    assert.ok(looks*5>=60,'not before a minute');assert.deepEqual(g.built.at(-1).buttons,['Good']);assert.deepEqual(g.service.loadingState().games.map(value=>value.state),['COULD_NOT_LOAD']);
    await fs.rename(file+'.later',file);assert.equal((await g.manager.rebuildActive(g.request())).ok,true);assert.deepEqual(g.service.loadingState().games.map(value=>value.state),['READY']);assert.equal(g.manager.snapshot().active.runtime.lineup.length,2);
  }
});
test('the minute is the whole game\'s, however many buttons are halfway, and an earlier one that ended does not count',{timeout:60000},async t=>{
  const third=button('Third',50),g=await setUp(t,[[good(),1],[bad(),1],[third,2]],{installationId:ME}),catalog=JSON.parse(await fs.readFile(path.join(g.f.config.sourceRoot,'catalog.json'),'utf8'));
  const files=catalog.events[0].selections.slice(1).map(item=>path.join(g.f.config.sourceRoot,item.manifestPath)),move=async(from,to)=>{for(const file of files)await fs.rename(file+from,file+to);};
  const [{eventId}]=await g.service.playbackCatalog.list(),prepare=async after=>{g.clock.now+=after;return (await g.manager.prepare(eventId,g.request())).code;};
  // Half an hour before, in passing.
  g.clock.now=DURING-30*60000;await move('','.later');assert.equal(await prepare(0),'PREPARE_FAILED');await move('.later','');await g.refresh();
  g.clock.now=DURING;await move('','.later');assert.equal(await prepare(0),'PREPARE_FAILED','a new minute');assert.equal(await prepare(59000),'PREPARE_FAILED');
  assert.equal(await prepare(1000),undefined,'both at once');assert.deepEqual(g.built.at(-1).buttons,['Good']);
});
test('a button left out right after a restart still says so once the copies on this PC are read',{timeout:60000},async t=>{
  const g=await setUp(t,[[good(),1],[bad(),2]],{installationId:ME});g.clock.now=DURING;g.service.close();
  const service=g.open(),[{eventId}]=await service.playbackCatalog.list(),{lineup}=await service.playbackCatalog.read(eventId),file=JSON.parse(await fs.readFile(path.join(g.f.config.sourceRoot,'catalog.json'),'utf8')).events[0].selections[1].manifestPath;
  // The schedule is read, the copies are not yet: a load pass is cut short by the start.
  const pass=service.refreshCatalog();await pass;const whole=path.join(g.f.config.sourceRoot,file);await fs.rename(whole,whole+'.later');
  const build=service.preparedRuntimeFactory(async(profile,{preparedMedia})=>{await preparedMedia.initial({});throw Error('unreachable');});
  await assert.rejects(build(lineup[1].profile,{}));g.clock.now+=60000;await assert.rejects(build(lineup[1].profile,{}),error=>error.unplayable?.length===1);
  await service.refreshCatalog();for(let n=0;n<300&&service.loadingState().loading;n++)await new Promise(done=>setTimeout(done,10));
  assert.deepEqual(service.loadingState().selections.map(item=>item.state),['READY','FAILED']);
});
test('a button that is on the outputs is never left out of its game: it goes on as it was',{timeout:60000},async t=>{
  const g=await setUp(t,[[good(),1],[bad(),2]],{installationId:ME});g.clock.now=DURING;const [{eventId}]=await g.service.playbackCatalog.list();
  assert.equal((await g.start(eventId)).ok,true);const before=g.manager.snapshot().active.runtime.lineup.map(item=>item.id);assert.equal(before.length,2);
  const next=button('Bad',40,{sequence:2});await publish(g.f,[[good(),1],[next,2]],2,[ME]);await fs.rm(path.join(g.f.config.sourceRoot,next.assets[0].deliveryPath));
  assert.equal((await g.manager.rebuildActive(g.request())).code,'PREPARE_FAILED');assert.deepEqual(g.manager.snapshot().active.runtime.lineup.map(item=>item.id),before);
});
