'use strict';
// The games a PC had nothing of when they were on already: when each may be listed for playback, also after a restart.
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs/promises'),os=require('node:os'),path=require('node:path');
const {createFirstArrivals}=require('../scripts/lib/first-arrivals.cjs');
const START=Date.parse('2026-10-23T18:00:00Z'),MINUTE=60000,WINDOW={start:'2026-10-23T18:00:00.000Z',end:'2026-10-23T21:00:00.000Z',prewarmMinutes:15};
async function setUp(t){
  const folder=await fs.mkdtemp(path.join(os.tmpdir(),'first-arrivals-'));const all=[];t.after(async()=>{for(const value of all)await value.saved();await fs.rm(folder,{recursive:true,force:true});});
  const file=path.join(folder,'runtime','first-arrivals.json'),clock={now:START},late=new Set(),open=async()=>{const value=createFirstArrivals({file,nowMs:()=>clock.now});for(const before of all)await before.saved();all.push(value);assert.equal(await value.load(),true);return value;};
  const note=(value,keys,had=[])=>value.note({first:new Map(keys.map(key=>[key,new Set(['sel_'+key])])),had:new Set(had),windowsByEvent:new Map(keys.map(key=>[key,[WINDOW]])),gameIdOf:key=>'game-'+key});
  return{file,clock,late,open,note,ask:(value,busy=false)=>value.waiting({busy,missing:key=>late.has(key)})};
}
test('a game waits for its first pass and all its parts, three minutes at most, and is forgotten when it is over',async t=>{
  const g=await setUp(t),a=await g.open();await g.note(a,['A']);
  assert.deepEqual(g.ask(a),['game-A'],'nothing was looked for yet');
  g.late.add('A');a.passed(['A']);assert.deepEqual(g.ask(a),['game-A']);g.late.clear();assert.equal(a.some(),true);
  assert.deepEqual(g.ask(a),[]);assert.equal(a.some(),false);
  g.late.add('A');assert.deepEqual(g.ask(a),[],'once listed it stays listed');assert.equal(a.has('A','sel_A'),true);assert.equal(a.has('A','sel_B'),false);
  const b=await g.open();await g.note(b,['B']);g.late.add('B');b.passed(['B']);
  g.clock.now+=3*MINUTE-1;assert.deepEqual(g.ask(b),['game-B']);g.clock.now+=1;assert.deepEqual(g.ask(b),[]);
  const c=await g.open();await g.note(c,['C']);g.clock.now=Date.parse(WINDOW.end);assert.equal(c.some(),false);assert.deepEqual(g.ask(c),[]);
  await g.note(c,[]);assert.equal(c.has('C','sel_C'),false);
});
test('while a game is on the outputs the wait stands still, and starts over after it',async t=>{
  const g=await setUp(t),a=await g.open();await g.note(a,['A']);a.passed(['A']);
  assert.deepEqual(g.ask(a,true),['game-A'],'not even one that is all here');g.late.add('A');
  g.clock.now+=60*MINUTE;assert.deepEqual(g.ask(a,true),['game-A']);assert.deepEqual(g.ask(a),['game-A']);
  g.clock.now+=3*MINUTE-1;assert.deepEqual(g.ask(a),['game-A']);g.clock.now+=1;assert.deepEqual(g.ask(a),[]);
});
test('of two games none is listed before the other one can be too, so the outputs never choose by what came first',async t=>{
  const g=await setUp(t),a=await g.open();await g.note(a,['A','B']);a.passed(['A','B']);g.late.add('B');
  assert.deepEqual(g.ask(a),['game-A','game-B']);g.late.clear();assert.deepEqual(g.ask(a),[]);
});
test('a game nothing came of yet holds back another one for three minutes at most, and waits for its own parts when they come',async t=>{
  const g=await setUp(t),a=await g.open();g.late.add('A');await g.note(a,['A','B']);
  for(let minute=0;minute<3;minute++){a.passed(['A','B']);assert.deepEqual(g.ask(a),['game-A','game-B']);g.clock.now+=MINUTE;await g.note(a,['A','B'],['B']);}
  a.passed(['A','B']);assert.deepEqual(g.ask(a),[]);
  for(let minute=0;minute<5;minute++){g.clock.now+=MINUTE;await g.note(a,['A','B'],['B']);a.passed(['A','B']);assert.equal(g.ask(a).includes('game-B'),false);}
  await g.note(a,['A','B'],['B']);assert.deepEqual(g.ask(a),['game-A']);g.late.clear();a.passed(['A']);assert.deepEqual(g.ask(a),[]);
});
test('a clock set back does not make the wait longer',async t=>{
  const g=await setUp(t),a=await g.open();g.late.add('A');await g.note(a,['A']);a.passed(['A']);g.clock.now-=10*MINUTE;assert.deepEqual(g.ask(a),['game-A']);
  g.clock.now+=3*MINUTE;assert.deepEqual(g.ask(a),[]);
});
test('a restart goes on with the same games and the same three minutes; a game there was something of never starts over',async t=>{
  const g=await setUp(t),a=await g.open();g.late.add('A');await g.note(a,['A']);a.passed(['A']);
  g.clock.now+=2*MINUTE;await g.note(a,['A'],['A']);assert.deepEqual(g.ask(a),['game-A']);
  const b=await g.open();assert.deepEqual([...b.selections()],[['A',new Set(['sel_A'])]]);assert.deepEqual(g.ask(b),['game-A']);
  g.clock.now+=MINUTE;assert.deepEqual(g.ask(b),[]);await g.note(b,['A'],['A']);assert.deepEqual(g.ask(b),[]);
  const c=await g.open();assert.equal(c.some(),false,'listed before the restart, listed after it');assert.equal(c.has('A','sel_A'),true);
});
test('a file that is not one starts over, and one that can not be saved stops nothing',async t=>{
  const g=await setUp(t);await fs.mkdir(path.dirname(g.file));
  for(const text of ['{','{"schemaVersion":1,"games":[{"eventKey":"A"}]}','{"schemaVersion":2,"games":[]}']){await fs.writeFile(g.file,text);const a=await g.open();assert.equal(a.selections().size,0);}
  await fs.rm(path.dirname(g.file),{recursive:true});const a=await g.open();await fs.writeFile(path.dirname(g.file),'in the way');
  await g.note(a,['A']);assert.deepEqual(g.ask(a),['game-A']);
  await fs.rm(path.dirname(g.file));await g.note(a,['A']);assert.equal((await g.open()).has('A','sel_A'),true);
});
