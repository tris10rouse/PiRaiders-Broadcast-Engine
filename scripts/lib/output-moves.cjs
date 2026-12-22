'use strict';
// Moves made at this PC: which output an item plays on for one game, kept in one
// small file so a move survives a restart. ADR: docs/adr/game-outputs.md
const fs=require('node:fs/promises');
const path=require('node:path');
const {randomBytes}=require('node:crypto');
const {OUTPUT_NUMBERS}=require('./output-set.cjs');
const KEY=/^[A-Za-z0-9][A-Za-z0-9._:-]{0,63}$/;
const GAMES=64,ITEMS=100,MAX_BYTES=1024*1024,READ_TRIES=3,READ_WAIT_MS=100;
function failure(code){return Object.assign(Error(code),{code});}
function result(ok,code=null,extra={}){return Object.freeze(ok?{ok:true,...extra}:{ok:false,code,...extra});}
function key(value){return typeof value==='string'&&KEY.test(value);}
// null keeps the item in this game's media but on no output.
function number(value){return value===null||OUTPUT_NUMBERS.includes(value);}
// Only a well-formed file is used; anything else means no moves (the Scheduler's numbers apply).
function parse(text){
  const raw=JSON.parse(text);
  if(!raw||typeof raw!=='object'||raw.schemaVersion!==1||!Array.isArray(raw.games)||raw.games.length>GAMES)throw failure('MOVES_INVALID');
  const games=new Map();
  for(const game of raw.games){
    if(!game||typeof game!=='object'||!key(game.game)||games.has(game.game)||!Array.isArray(game.moves)||game.moves.length>ITEMS)throw failure('MOVES_INVALID');
    const moves=new Map();
    for(const move of game.moves){
      if(!move||typeof move!=='object'||!key(move.item)||moves.has(move.item)||!number(move.output))throw failure('MOVES_INVALID');
      moves.set(move.item,move.output);
    }
    games.set(game.game,moves);
  }
  return games;
}
function createOutputMoves({file}={}){
  if(typeof file!=='string'||!path.isAbsolute(file))throw failure('MOVES_OPTIONS_INVALID');
  let games=new Map(),loaded=false,reading=null,chain=Promise.resolve(),lastError=null;
  function load(){
    if(loaded)return Promise.resolve(true);
    if(!reading)reading=read().finally(()=>{reading=null;});
    return reading;
  }
  async function read(){
    let text=null;
    for(let tries=1;text===null;tries++){
      try{text=await fs.readFile(file,'utf8');}
      catch(error){
        if(error?.code==='ENOENT'){loaded=true;lastError=null;return true;}
        if(tries>=READ_TRIES){lastError='MOVES_READ_FAILED';return false;}
        await new Promise(resolve=>setTimeout(resolve,READ_WAIT_MS));
      }
    }
    try{if(Buffer.byteLength(text)>MAX_BYTES)throw failure('MOVES_INVALID');games=parse(text);lastError=null;}
    catch{games=new Map();lastError='MOVES_UNREADABLE';}
    loaded=true;return true;
  }
  // The output an item plays on for this game: his move, else the catalog's number (none means Output 1);
  // null when he took it off every output.
  function outputFor(game,item,catalogOutput){
    const moved=games.get(game)?.get(item);
    if(moved!==undefined)return moved;
    return catalogOutput===undefined||catalogOutput===null?1:catalogOutput;
  }
  async function write(next){
    const body=JSON.stringify({schemaVersion:1,games:[...next].map(([game,moves])=>({game,moves:[...moves].map(([item,output])=>({item,output}))}))});
    const temp=path.join(path.dirname(file),'.'+path.basename(file)+'.'+randomBytes(6).toString('hex')+'.tmp');
    await fs.mkdir(path.dirname(file),{recursive:true});
    try{
      const handle=await fs.open(temp,'wx');
      try{await handle.writeFile(body);await handle.sync();}finally{await handle.close();}
      await fs.rename(temp,file);
    }catch(error){await fs.rm(temp,{force:true}).catch(()=>{});throw error;}
  }
  // onAir is checked by the caller just before; a move never touches a running output.
  function move({game,item,output}={}){
    if(!key(game)||!key(item)||!number(output))return Promise.resolve(result(false,'INVALID_REQUEST'));
    const work=chain.then(load).then(async known=>{
      if(!known)return result(false,'MOVES_READ_FAILED');
      const next=new Map([...games].map(([g,moves])=>[g,new Map(moves)]));
      const moves=next.get(game)||new Map();
      if(!moves.has(item)&&moves.size>=ITEMS)return result(false,'MOVES_FULL');
      moves.set(item,output);
      next.delete(game);next.set(game,moves);
      while(next.size>GAMES)next.delete(next.keys().next().value);
      try{await write(next);}catch{return result(false,'MOVE_NOT_SAVED');}
      games=next;lastError=null;
      return result(true,null,{game,item,output});
    });
    chain=work.catch(()=>{});
    return work;
  }
  function snapshot(game){
    const moves=games.get(game);
    return Object.freeze({lastError,moves:Object.freeze(moves?[...moves].map(([item,output])=>Object.freeze({item,output})):[])});
  }
  return Object.freeze({load,outputFor,move,snapshot});
}
module.exports={createOutputMoves};
