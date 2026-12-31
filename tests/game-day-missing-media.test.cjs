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
test('a file that is only half here is tried once more before the game opens without it',{timeout:60000},async t=>{
  const g=await game(t,[[good(),1],[bad(),2]]);await fs.writeFile(g.pictures[0],(await fs.readFile(g.pictures[0]+'.later')).subarray(0,20));g.clock.now=DURING;
  assert.equal(await g.look(),'PREPARE_FAILED');assert.equal(await g.look(),'ON');assert.deepEqual(g.names(),['Good']);
});
test('a button that is on the outputs is never left out of its game: it goes on as it was',{timeout:60000},async t=>{
  const g=await setUp(t,[[good(),1],[bad(),2]],{installationId:ME});g.clock.now=DURING;const [{eventId}]=await g.service.playbackCatalog.list();
  assert.equal((await g.start(eventId)).ok,true);const before=g.manager.snapshot().active.runtime.lineup.map(item=>item.id);assert.equal(before.length,2);
  const next=button('Bad',40,{sequence:2});await publish(g.f,[[good(),1],[next,2]],2,[ME]);await fs.rm(path.join(g.f.config.sourceRoot,next.assets[0].deliveryPath));
  assert.equal((await g.manager.rebuildActive(g.request())).code,'PREPARE_FAILED');assert.deepEqual(g.manager.snapshot().active.runtime.lineup.map(item=>item.id),before);
});
