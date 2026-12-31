'use strict';
// The games this PC had nothing of when they were on already: set up or paired that day, or made shortly before.
// What was listed for one then may still come in, and until it is here, or three minutes went by, the game is not listed
// for playback: outputs turned on with a part of it could not take the rest. Remembered over a restart.
// docs/design/GAME_DAY_LOADS_BY_ITSELF.md
const fs=require('node:fs/promises');
const path=require('node:path');
const {randomBytes}=require('node:crypto');
const {heldAt}=require('./game-day-acceptance.cjs');
const WAIT_MS=3*60*1000,MAX_BYTES=4*1024*1024;
const text=value=>typeof value==='string'&&value.length>0&&value.length<=512;

function parse(raw){
  const value=JSON.parse(raw),games=new Map();
  if(value?.schemaVersion!==1||!Array.isArray(value.games))throw Error('FIRST_ARRIVALS_INVALID');
  for(const game of value.games){
    if(!text(game?.eventKey)||!text(game.gameId)||!Array.isArray(game.windows)||!Array.isArray(game.selections)||!game.selections.every(text)||
      typeof game.arriving!=='boolean'||!(game.since===null||Number.isFinite(game.since)))throw Error('FIRST_ARRIVALS_INVALID');
    games.set(game.eventKey,{gameId:game.gameId,windows:game.windows,selections:new Set(game.selections),arriving:game.arriving,since:game.since,passed:false});
  }
  return games;
}
function createFirstArrivals({file,nowMs}){
  let games=new Map(),loaded=false,reading=null,saved=null,chain=Promise.resolve();
  // True once the file was read, or there is none that can be; a locked file is tried again next time.
  function load(){
    if(loaded)return Promise.resolve(true);
    return reading??=(async()=>{
      let raw;
      try{raw=await fs.readFile(file,'utf8');}catch(error){if(error?.code!=='ENOENT')return false;loaded=true;return true;}
      try{if(raw.length<=MAX_BYTES){games=new Map([...parse(raw),...games]);saved=raw;}}catch{/* It starts over. */}
      loaded=true;return true;
    })().finally(()=>{reading=null;});
  }
  function save(){
    const raw=JSON.stringify({schemaVersion:1,games:[...games].map(([eventKey,{gameId,windows,selections,arriving,since}])=>({eventKey,gameId,windows,selections:[...selections],arriving,since}))});
    if(raw===saved||!loaded||saved===null&&!games.size)return chain;
    saved=raw;
    return chain=chain.then(async()=>{
      const temp=path.join(path.dirname(file),'.'+path.basename(file)+'.'+randomBytes(6).toString('hex')+'.tmp');
      try{await fs.mkdir(path.dirname(file),{recursive:true});await fs.writeFile(temp,raw,{flag:'wx'});await fs.rename(temp,file);}
      catch{saved='';await fs.rm(temp,{force:true}).catch(()=>{});/* The next change tries again. */}
    });
  }
  // After a plan, before anything it confirms is written. `first`: planAcceptance's answer. `had`: the games there was something of.
  function note({first,had,windowsByEvent,gameIdOf}){
    const next=new Map();
    // One that nothing came of in its three minutes gets new ones, and holds back no other game with them.
    for(const [eventKey,selections] of first){
      const before=games.get(eventKey),windows=windowsByEvent.get(eventKey)||[];
      next.set(eventKey,before&&(before.arriving||had.has(eventKey))?{...before,windows,selections}:{gameId:gameIdOf(eventKey),windows,selections,arriving:true,since:nowMs(),passed:false});
    }
    games=next;return save();
  }
  const selections=()=>new Map([...games].map(([eventKey,game])=>[eventKey,game.selections]));
  const has=(eventKey,selectionId)=>!!games.get(eventKey)?.selections.has(selectionId);
  // Every part of these games was looked for once.
  function passed(eventKeys){for(const eventKey of eventKeys){const game=games.get(eventKey);if(game)game.passed=true;}}
  const some=()=>[...games.values()].some(game=>game.arriving&&heldAt(game.windows,nowMs()));
  // The ids of the games not to list yet. `busy`: a game's outputs are on, which stops the clock: nothing of these could turn on,
  // and their graphics and videos wait. Several of them are listed together, so he chooses, not the one that was here first.
  function waiting({busy,missing}){
    const now=nowMs(),open=[...games].filter(([,game])=>game.arriving&&heldAt(game.windows,now));
    for(const [,game] of open)if(busy)game.since=null;else game.since=Math.min(game.since??now,now);
    const done=!busy&&open.every(([eventKey,game])=>game.passed&&!missing(eventKey,game.gameId)||now-game.since>=WAIT_MS);
    if(done)for(const [,game] of open)game.arriving=false;
    if(open.length)void save();
    return done?[]:open.map(([,game])=>game.gameId);
  }
  return Object.freeze({load,note,selections,has,passed,some,waiting,saved:()=>chain});
}
module.exports={createFirstArrivals};
