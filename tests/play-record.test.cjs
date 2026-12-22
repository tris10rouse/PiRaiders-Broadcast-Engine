'use strict';
// What played in a game: one file per game, from a look at the outputs each second.
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs/promises'),os=require('node:os'),path=require('node:path');
const {createPlayRecord}=require('../scripts/lib/play-record.cjs');
const START=Date.parse('2026-10-23T23:00:00Z');
const loop={id:'item-loop',name:'Synthetic loop'},half={id:'item-half',name:'Synthetic halftime'};
async function setUp(t){
  const parent=await fs.mkdtemp(path.join(os.tmpdir(),'piraiders-played-')),folder=path.join(parent,'runtime','played'),f={folder,now:START,game:{eventId:'game-a',name:'Game A',startMs:START},on:{}};
  // A save may still be running when a test ends: the folder goes after it.
  t.after(async()=>{await f.record?.close();await fs.rm(parent,{recursive:true,force:true});});
  f.open=()=>createPlayRecord({folder,clock:()=>f.now,setTimer:()=>({}),clearTimer:()=>{},playing:()=>f.game&&{...f.game,showing:Object.entries(f.on).map(([output,item])=>({output:Number(output),...item}))}});
  f.record=f.open();
  f.run=async(seconds,on)=>{f.on=on;for(let n=0;n<seconds;n++){await f.record.check();f.now+=1000;}};
  f.runs=async(id='game-a')=>(await f.record.read(id))?.runs.map(([item,output,from,to])=>[item,output,(from-START)/1000,(to-START)/1000]);
  return f;
}
test('each item on each output with the time it came on and went off; black and a game that never played leave nothing',async t=>{
  const f=await setUp(t);await f.run(3,{});assert.deepEqual(await f.record.list(),[]);
  await f.run(10,{1:loop});await f.run(5,{1:loop,2:half});await f.run(2,{1:half});await f.run(1,{});
  assert.deepEqual(await f.runs(),[[0,1,3,18],[1,2,13,18],[1,1,18,20]]);const read=await f.record.read('game-a');assert.deepEqual([read.name,read.items,read.full],['Game A',['Synthetic loop','Synthetic halftime'],false]);
  await f.record.close();assert.deepEqual(await fs.readdir(f.folder),['game-a.json'],'no temporary file stays');f.record=f.open();assert.deepEqual(await f.record.list(),[{eventId:'game-a',name:'Game A',startMs:START}]);assert.equal((await f.runs()).length,3);
  assert.equal(await f.record.read('../game-a'),null);assert.equal(await f.record.read('game-b'),null);
});
test('a restart goes on in the same game; a gap or a clock set back counts for nobody; the next game has its own file',async t=>{
  const f=await setUp(t);await f.run(4,{1:loop});await f.record.close();
  f.now+=60000;f.record=f.open();await f.run(3,{1:loop});assert.deepEqual(await f.runs(),[[0,1,0,4],[0,1,64,66]]);
  f.now+=20000;await f.run(2,{1:loop});assert.deepEqual((await f.runs()).at(-1),[0,1,87,88]);
  f.now-=50000;await f.run(2,{1:loop});assert.deepEqual((await f.runs()).at(-1),[0,1,39,40]);
  f.game={eventId:'game-b',name:'Game B',startMs:START+86400000};f.on={2:half};await f.record.check();await f.record.check();f.now+=1000;await f.record.check();assert.equal((await f.runs('game-b')).length,1);
  await f.record.close();assert.deepEqual((await f.open().list()).map(game=>game.eventId),['game-b','game-a'],'newest first');
});
test('the same event with another name and other media is another item',async t=>{
  const f=await setUp(t);await f.run(3,{1:loop});await f.run(2,{1:{...loop,name:'Synthetic other sponsor'}});await f.run(1,{1:loop});await f.run(1,{});
  assert.deepEqual((await f.record.read('game-a')).items,['Synthetic loop','Synthetic other sponsor']);assert.deepEqual(await f.runs(),[[0,1,0,3],[1,1,3,5],[0,1,5,6]]);
});
test('what is on is saved every half minute, and a file that is damaged or cannot be written never stops it',async t=>{
  const f=await setUp(t),file=path.join(f.folder,'game-a.json'),saved=async()=>JSON.parse(await fs.readFile(file,'utf8')).runs.at(-1)[3];
  await f.run(33,{1:loop});await new Promise(resolve=>setTimeout(resolve,50));assert.ok(await saved()>=START+30000);
  await f.record.close();await fs.writeFile(file,'{"schemaVersion":1,"eventId":"game-a"}');f.record=f.open();await f.run(2,{1:loop});assert.equal((await f.runs()).length,1);await f.record.close();
  // One that can't be read right now is never written over: it is tried again with each look.
  await fs.rm(file);await fs.mkdir(file);f.record=f.open();await f.run(2,{1:loop});await assert.rejects(f.record.read('game-a'),{code:'PLAY_RECORD_UNREADABLE'});await fs.rmdir(file);await f.run(2,{1:loop});assert.equal((await f.runs()).length,1);
  // It can't be written now: kept in memory, and written once it can.
  await new Promise(resolve=>setTimeout(resolve,50));await fs.rm(file);await fs.mkdir(path.join(file,'in the way'),{recursive:true});await f.run(3,{2:half});await new Promise(resolve=>setTimeout(resolve,50));await fs.rm(file,{recursive:true});await f.run(31,{2:half});await f.record.close();assert.equal(JSON.parse(await fs.readFile(file,'utf8')).runs.length,2);assert.deepEqual(await fs.readdir(f.folder),['game-a.json']);
});
test('it is bounded: 1000 times in one game, said so, and the newest 200 games',async t=>{
  const f=await setUp(t);for(let n=0;n<1005;n++){f.on={1:n%2?loop:half};await f.record.check();f.now+=1000;}
  const read=await f.record.read('game-a');assert.deepEqual([read.runs.length,read.full],[1000,true]);await f.record.close();
  const text=await fs.readFile(path.join(f.folder,'game-a.json'),'utf8');for(let n=0;n<204;n++){const id='game-old-'+n,file=path.join(f.folder,id+'.json');await fs.writeFile(file,JSON.stringify({schemaVersion:1,eventId:id,name:'Old',startMs:n,items:[],runs:[]}));await fs.utimes(file,n,n);}
  assert.ok(text.length<100000);f.game={eventId:'game-new',name:'New',startMs:START};f.record=f.open();await f.run(1,{1:loop});await f.record.close();const names=await fs.readdir(f.folder);assert.equal(names.length,201);assert.ok(names.includes('game-a.json')&&names.includes('game-new.json')&&!names.includes('game-old-3.json'));
});
