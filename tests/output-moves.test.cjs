'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs/promises');
const os=require('node:os');
const path=require('node:path');
const {createOutputMoves}=require('../scripts/lib/output-moves.cjs');
function stub(t,name,replacement){const original=fs[name];fs[name]=(...args)=>replacement(original,...args);const restore=()=>{fs[name]=original;};t.after(restore);return restore;}
async function scratch(t){const dir=await fs.mkdtemp(path.join(os.tmpdir(),'q165-moves-'));t.after(()=>fs.rm(dir,{recursive:true,force:true}));return path.join(dir,'state','output-moves.json');}

test('Q-165: a move changes that game only and survives a restart',async t=>{
  const file=await scratch(t),moves=createOutputMoves({file});
  await moves.load();
  assert.equal(moves.outputFor('game-one','sel-a',undefined),1);
  assert.deepEqual(await moves.move({game:'game-one',item:'sel-a',output:3}),{ok:true,game:'game-one',item:'sel-a',output:3});
  assert.equal(moves.outputFor('game-one','sel-a',1),3);
  assert.equal(moves.outputFor('game-two','sel-a',2),2,'the next game uses the Scheduler\'s number');
  const again=createOutputMoves({file});await again.load();
  assert.equal(again.outputFor('game-one','sel-a',1),3);
  assert.deepEqual(again.snapshot('game-one'),{lastError:null,moves:[{item:'sel-a',output:3}]});
  assert.deepEqual((await fs.readdir(path.dirname(file))),['output-moves.json'],'no temp file left');
});

test('Q-165: a later catalog with a different output does not undo his move for that game',async t=>{
  const file=await scratch(t),moves=createOutputMoves({file});
  await moves.move({game:'game-one',item:'sel-a',output:2});
  for(const catalog of [1,2,3,undefined,null])assert.equal(moves.outputFor('game-one','sel-a',catalog),2);
  assert.equal(moves.outputFor('game-one','sel-b',3),3,'an item he did not move keeps the catalog\'s number');
});

test('Q-165: a bad request or an unreadable file changes nothing; only well-formed files are used',async t=>{
  const file=await scratch(t),moves=createOutputMoves({file});
  for(const raw of [{game:'g',item:'i',output:4},{game:'../g',item:'i',output:1},{game:'g',item:'',output:1},{game:'g',item:'i',output:'2'},undefined])
    assert.equal((await moves.move(raw)).code,'INVALID_REQUEST');
  await assert.rejects(fs.access(file));
  assert.throws(()=>createOutputMoves({file:'relative.json'}),{code:'MOVES_OPTIONS_INVALID'});
  await fs.mkdir(path.dirname(file),{recursive:true});
  for(const body of ['not json',JSON.stringify({schemaVersion:2,games:[]}),JSON.stringify({schemaVersion:1,games:[{game:'g',moves:[{item:'i',output:7}]}]})]){
    await fs.writeFile(file,body);
    const fresh=createOutputMoves({file});await fresh.load();
    assert.equal(fresh.outputFor('g','i',2),2);assert.equal(fresh.snapshot('g').lastError,'MOVES_UNREADABLE');
  }
  const fresh=createOutputMoves({file});
  assert.equal((await fresh.move({game:'g',item:'i',output:3})).ok,true,'a move rewrites an unreadable file');
  const reread=createOutputMoves({file});await reread.load();assert.equal(reread.outputFor('g','i',1),3);
});

test('Q-165: at most 64 games are kept, the oldest dropped first; moves to one game run in order',async t=>{
  const file=await scratch(t),moves=createOutputMoves({file});
  for(let n=0;n<65;n++)await moves.move({game:'game-'+n,item:'sel-a',output:2});
  assert.equal(moves.outputFor('game-0','sel-a',1),1);assert.equal(moves.outputFor('game-64','sel-a',1),2);
  const results=await Promise.all([moves.move({game:'game-5',item:'sel-a',output:3}),moves.move({game:'game-5',item:'sel-a',output:1})]);
  assert.ok(results.every(value=>value.ok));
  const reread=createOutputMoves({file});await reread.load();assert.equal(reread.outputFor('game-5','sel-a',2),1);
});

test('Q-165: a file locked for a moment keeps its moves; one locked for longer is never overwritten and is read again later',async t=>{
  const file=await scratch(t);await createOutputMoves({file}).move({game:'game-one',item:'sel-a',output:3});
  const saved=await fs.readFile(file,'utf8');
  let failures=1;const restore=stub(t,'readFile',(original,...args)=>failures-->0?Promise.reject(Object.assign(Error('locked'),{code:'EBUSY'})):original.call(fs,...args));
  const brief=createOutputMoves({file});assert.equal(await brief.load(),true);
  assert.equal(brief.outputFor('game-one','sel-a',1),3);
  failures=Infinity;const moves=createOutputMoves({file});
  assert.equal(await moves.load(),false);assert.equal(moves.snapshot('game-one').lastError,'MOVES_READ_FAILED');
  assert.deepEqual(await moves.move({game:'game-two',item:'sel-b',output:2}),{ok:false,code:'MOVES_READ_FAILED'});
  restore();assert.equal(await fs.readFile(file,'utf8'),saved);
  assert.equal((await moves.move({game:'game-two',item:'sel-b',output:2})).ok,true);
  const again=createOutputMoves({file});await again.load();
  assert.equal(again.outputFor('game-one','sel-a',1),3);assert.equal(again.outputFor('game-two','sel-b',1),2);
});

const three=[['a',1],['b',1],['c',2],['d',1]].map(([id,output])=>({id,output,name:id.toUpperCase()}));
const shown=(moves,items=three,game='g')=>moves.arrange(game,items).map(item=>item.id+item.output);
test('issue #343: a new order is kept for that game and output, survives a restart, and an item sent later follows the one before it',async t=>{
  const file=await scratch(t),moves=createOutputMoves({file});assert.deepEqual(shown(moves),['a1','b1','c2','d1']);
  assert.equal((await moves.move({game:'g',item:'d',output:1,order:['d','b','a']})).ok,true);
  const again=createOutputMoves({file});await again.load();
  for(const value of [moves,again])assert.deepEqual([shown(value),shown(value,three,'other')],[['d1','b1','c2','a1'],['a1','b1','c2','d1']]);
  assert.equal(again.arrange('g',three)[0].name,'D','the whole item moves');
  assert.deepEqual(shown(again,[{id:'new',output:1},three[0],{id:'late',output:1},...three.slice(1)]),['new1','d1','b1','a1','c2','late1']);
  assert.deepEqual(shown(again,three.slice(1)),['d1','c2','b1'],'one that is gone leaves no hole');
  // To another output without a place: after the item it follows in the Scheduler's order; back again, to its old place.
  await again.move({game:'g',item:'b',output:2});assert.deepEqual(shown(again),['d1','b2','c2','a1']);
  await again.move({game:'g',item:'b',output:1});assert.deepEqual(shown(again),['d1','b1','c2','a1']);
  await again.move({game:'g',item:'a',output:null});assert.deepEqual(shown(again),['anull','d1','c2','b1']);
});
test('issue #343: every item of the longest lineup can be given a place',async t=>{
  const file=await scratch(t),all=Array.from({length:228},(_,n)=>'i'+n);await fs.mkdir(path.dirname(file),{recursive:true});
  await fs.writeFile(file,JSON.stringify({schemaVersion:1,games:[{game:'g',moves:all.slice(1).map(item=>({item,output:1}))}]}));
  const moves=createOutputMoves({file});assert.equal((await moves.move({game:'g',item:'i0',output:1,order:[...all].reverse()})).ok,true);
  const again=createOutputMoves({file});await again.load();assert.equal(again.arrange('g',all.map(id=>({id,output:1})))[227].id,'i0');assert.equal(again.snapshot('g').moves.length,228,'none of the others is lost');
});
test('issue #343: an order that is not one is refused, or makes the file unreadable; a version without orders reads the file',async t=>{
  const file=await scratch(t),moves=createOutputMoves({file});
  for(const [output,order] of [[null,['a']],[1,['b']],[1,['a','a']],[1,'a'],[1,['a','../b']],[1,['a',...Array.from({length:228},(_,n)=>'i'+n)]]])assert.equal((await moves.move({game:'g',item:'a',output,order})).code,'INVALID_REQUEST',String(order));
  await moves.move({game:'g',item:'a',output:1,order:['b','a']});const saved=JSON.parse(await fs.readFile(file,'utf8'));
  assert.deepEqual(saved,{schemaVersion:1,games:[{game:'g',moves:[{item:'a',output:1}],orders:[{output:1,items:['b','a']}]}]});
  for(const orders of [{},[null],[{output:4,items:[]}],[{output:1,items:['a','a']}],[{output:1,items:[]},{output:1,items:[]}]]){
    saved.games[0].orders=orders;await fs.writeFile(file,JSON.stringify(saved));const fresh=createOutputMoves({file});await fresh.load();assert.equal(fresh.snapshot('g').lastError,'MOVES_UNREADABLE',JSON.stringify(orders));
  }
});

test('Q-165: the largest file the limits allow is read again after a restart',async t=>{
  const file=await scratch(t),long=(prefix,n)=>(prefix+n+'-').padEnd(64,'x');
  await fs.mkdir(path.dirname(file),{recursive:true});
  await fs.writeFile(file,JSON.stringify({schemaVersion:1,games:Array.from({length:64},(_,g)=>({game:long('g',g),moves:Array.from({length:100},(_,i)=>({item:long('i',i),output:2}))}))}));
  assert.equal((await createOutputMoves({file}).move({game:long('g',5),item:long('i',7),output:3})).ok,true);
  const again=createOutputMoves({file});await again.load();
  assert.equal(again.outputFor(long('g',5),long('i',7),1),3);assert.equal(again.outputFor(long('g',63),long('i',99),1),2);
});

test('Q-165: a save that fails says so and leaves the earlier file and moves as they were',async t=>{
  const file=await scratch(t),moves=createOutputMoves({file});await moves.move({game:'game-one',item:'sel-a',output:3});
  const saved=await fs.readFile(file,'utf8'),restore=stub(t,'rename',()=>Promise.reject(Object.assign(Error('denied'),{code:'EPERM'})));
  assert.deepEqual(await moves.move({game:'game-one',item:'sel-a',output:2}),{ok:false,code:'MOVE_NOT_SAVED'});
  restore();assert.equal(moves.outputFor('game-one','sel-a',1),3);assert.equal(await fs.readFile(file,'utf8'),saved);
  assert.deepEqual(await fs.readdir(path.dirname(file)),['output-moves.json']);
});

test('Q-165: moves made at the same moment are all kept, and a game moved again is not the oldest',async t=>{
  const file=await scratch(t),moves=createOutputMoves({file});
  await Promise.all(Array.from({length:64},(_,n)=>moves.move({game:'game-'+n,item:'sel-a',output:2})));
  await moves.move({game:'game-0',item:'sel-a',output:3});await moves.move({game:'game-64',item:'sel-a',output:2});
  const again=createOutputMoves({file});await again.load();
  assert.deepEqual([0,1,2,63,64].map(n=>again.outputFor('game-'+n,'sel-a',1)),[3,1,2,2,2]);
});
