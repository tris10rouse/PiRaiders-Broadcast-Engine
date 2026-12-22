'use strict';
// A game's buttons as Game Day plays them: the order and output the catalog
// last gave each one, remembered at this PC. ADR: docs/adr/game-outputs.md
const fs=require('node:fs/promises');
const path=require('node:path');
const {randomBytes}=require('node:crypto');
const {OUTPUT_NUMBERS}=require('./output-set.cjs');
const {normalizeWindow}=require('./production-window.cjs');
const ID=/^[a-z0-9]+(?:-[a-z0-9]+)*$/;
const GAMES=1024,ITEMS=128,MAX_BYTES=4*1024*1024;
function failure(code){return Object.assign(Error(code),{code});}
function id(value){return typeof value==='string'&&value.length<=64&&ID.test(value);}
// Names as the Scheduler shows them, so a PC that starts without it still has them: one plain line.
function plainName(value){
  const text=typeof value==='string'?Array.from(value.replace(/[\x00-\x1f\x7f]+/g,' ').trim()).slice(0,200).join(''):'';
  return text||null;
}
function named(value){const name=plainName(value.name);return name?{name}:{};}
function item(value){
  if(!value||typeof value!=='object'||!id(value.id)||!OUTPUT_NUMBERS.includes(value.output)||typeof value.waiting!=='boolean')throw failure('LINEUPS_INVALID');
  return Object.freeze({id:value.id,output:value.output,waiting:value.waiting,...named(value)});
}
function lineup(values){
  if(!Array.isArray(values)||values.length>ITEMS)throw failure('LINEUPS_INVALID');
  const items=values.map(item);
  if(new Set(items.map(value=>value.id)).size!==items.length)throw failure('LINEUPS_INVALID');
  return Object.freeze(items);
}
function parse(text){
  const raw=JSON.parse(text);
  if(!raw||typeof raw!=='object'||raw.schemaVersion!==1||!Array.isArray(raw.games)||raw.games.length>GAMES)throw failure('LINEUPS_INVALID');
  const games=new Map(),titles=new Map();
  for(const game of raw.games){
    if(!game||typeof game!=='object'||!id(game.game)||games.has(game.game))throw failure('LINEUPS_INVALID');
    games.set(game.game,lineup(game.items));titles.set(game.game,title(game));
  }
  return{games,titles};
}
function title(game){return Object.freeze({...named(game),...(/^\d{4}-\d{2}-\d{2}$/.test(game.date)?{date:game.date}:{})});}
function serialize(games,titles){return JSON.stringify({schemaVersion:1,games:[...games].map(([game,items])=>({game,...titles.get(game),items}))});}
// During its game a button keeps its place and output; what the catalog adds goes last,
// and what it no longer lists has nothing to prepare.
function heldLineup(before,now){
  const listed=new Map(now.map(value=>[value.id,value])),known=new Set(before.map(value=>value.id));
  const items=[...before.map(value=>({...value,waiting:listed.has(value.id)?listed.get(value.id).waiting:true})),...now.filter(value=>!known.has(value.id))];
  // Over the limit only the buttons no longer listed can go: the listed ones always fit.
  return lineup(items.length>ITEMS?items.filter(value=>listed.has(value.id)):items);
}
function createGameLineups({file}={}){
  if(typeof file!=='string'||!path.isAbsolute(file))throw failure('LINEUPS_OPTIONS_INVALID');
  let games=new Map(),titles=new Map(),loaded=false,reading=null,saved=null;
  // True once the file was read (or there is none); a locked file is tried again next time.
  function load(){
    if(loaded)return Promise.resolve(true);
    if(!reading)reading=(async()=>{
      let text;
      try{text=await fs.readFile(file,'utf8');}
      catch(error){if(error?.code!=='ENOENT')return false;loaded=true;return true;}
      try{if(Buffer.byteLength(text)>MAX_BYTES)throw failure('LINEUPS_INVALID');const before=parse(text);games=new Map([...before.games,...games]);titles=new Map([...before.titles,...titles]);saved=text;}catch{}
      loaded=true;return true;
    })().finally(()=>{reading=null;});
    return reading;
  }
  async function save(){
    const text=serialize(games,titles);if(text===saved)return;
    const temp=path.join(path.dirname(file),'.'+path.basename(file)+'.'+randomBytes(6).toString('hex')+'.tmp');
    await fs.mkdir(path.dirname(file),{recursive:true});
    try{
      const handle=await fs.open(temp,'wx');
      try{await handle.writeFile(text);await handle.sync();}finally{await handle.close();}
      await fs.rename(temp,file);saved=text;
    }catch(error){await fs.rm(temp,{force:true}).catch(()=>{});throw error;}
  }
  // One finished catalog pass: `current` is [{game,held,items,name,date}]; games in `retain`
  // that it does not list are kept as they were, every other one is forgotten.
  // Answers whether it is on disk; what is in memory applies either way.
  async function record(current,retain=new Set()){
    const known=await load(),next=new Map(),called=new Map();
    for(const {game,held,items,...about} of current){
      if(!id(game))throw failure('LINEUPS_INVALID');
      const before=games.get(game),now=lineup(items);
      next.set(game,held&&before?heldLineup(before,now):now);called.set(game,title(about));
    }
    for(const [game,items] of games)if(retain.has(game)&&!next.has(game)){next.set(game,items);called.set(game,titles.get(game));}
    games=next;titles=called;
    if(!known)return false;
    try{await save();return true;}catch{return false;}
  }
  return Object.freeze({load,record,lineupFor:game=>games.get(game)||null,titleFor:game=>titles.get(game)||null});
}
function bounds(windows){
  return windows.map(window=>{const n=normalizeWindow(window);return{start:n.startMs,end:n.endMs,prewarm:n.prewarmMs/60000};});
}
function made(start,end,prewarmMinutes){
  const window=Object.freeze({start:new Date(start).toISOString(),end:new Date(end).toISOString(),prewarmMinutes});
  normalizeWindow(window);return window;
}
// The time every one of these windows allows (an output sends only then), and
// the time any of them does (the game is on, so nothing replaces it).
function sharedWindow(windows){const all=bounds(windows);return made(Math.max(...all.map(w=>w.start)),Math.min(...all.map(w=>w.end)),Math.min(...all.map(w=>w.prewarm)));}
function wholeWindow(windows){const all=bounds(windows);return made(Math.min(...all.map(w=>w.start)),Math.max(...all.map(w=>w.end)),Math.max(...all.map(w=>w.prewarm)));}
module.exports={createGameLineups,sharedWindow,wholeWindow};
