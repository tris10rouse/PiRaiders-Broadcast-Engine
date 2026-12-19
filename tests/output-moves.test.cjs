'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs/promises');
const os=require('node:os');
const path=require('node:path');
const {createOutputMoves}=require('../scripts/lib/output-moves.cjs');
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
