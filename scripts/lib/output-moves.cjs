'use strict';
// Moves made at this PC: which output an item plays on for one game, and in which place, kept in one
// small file so a move survives a restart. ADR: docs/adr/game-outputs.md
const fs=require('node:fs/promises');
const path=require('node:path');
const {randomBytes}=require('node:crypto');
const {OUTPUT_NUMBERS}=require('./output-set.cjs');
const KEY=/^[A-Za-z0-9][A-Za-z0-9._:-]{0,63}$/;
const GAMES=64,ITEMS=100,MAX_ORDER=228,MAX_BYTES=8*1024*1024,READ_TRIES=3,READ_WAIT_MS=100;
function failure(code){return Object.assign(Error(code),{code});}
function result(ok,code=null,extra={}){return Object.freeze(ok?{ok:true,...extra}:{ok:false,code,...extra});}
function key(value){return typeof value==='string'&&KEY.test(value);}
// null keeps the item in this game's media but on no output.
function number(value){return value===null||OUTPUT_NUMBERS.includes(value);}
// The items of one output from first to last.
function sequence(value){return Array.isArray(value)&&value.length<=MAX_ORDER&&value.every(key)&&new Set(value).size===value.length;}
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
    const orders=new Map();
    // An older version leaves `orders` out and passes over it.
    for(const row of game.orders===undefined?[]:Array.isArray(game.orders)?game.orders:[null]){
      if(!row||typeof row!=='object'||!OUTPUT_NUMBERS.includes(row.output)||orders.has(row.output)||!sequence(row.items))throw failure('MOVES_INVALID');
      orders.set(row.output,Object.freeze([...row.items]));
    }
    games.set(game.game,{moves,orders});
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
    const moved=games.get(game)?.moves.get(item);
    if(moved!==undefined)return moved;
    return catalogOutput===undefined||catalogOutput===null?1:catalogOutput;
  }
  // The game's items with the output each plays on, in the order they play there. An item he never
  // placed (new in the lineup, say) follows the one it follows in the Scheduler's order.
  function arrange(game,items){
    const placed=items.map(item=>({...item,output:outputFor(game,item.id,item.output)})),orders=games.get(game)?.orders;
    if(orders)for(const [output,order] of orders){
      const own=placed.filter(item=>item.output===output),wanted=order.map(id=>own.find(item=>item.id===id)).filter(Boolean);
      own.forEach((item,index)=>{if(!wanted.includes(item))wanted.splice(index?wanted.indexOf(own[index-1])+1:0,0,item);});
      for(let index=0;index<placed.length;index++)if(placed[index].output===output)placed[index]=wanted.shift();
    }
    return placed;
  }
  async function write(next){
    const body=JSON.stringify({schemaVersion:1,games:[...next].map(([game,{moves,orders}])=>({game,moves:[...moves].map(([item,output])=>({item,output})),
      ...(orders.size?{orders:[...orders].map(([output,items])=>({output,items}))}:{})}))});
    const temp=path.join(path.dirname(file),'.'+path.basename(file)+'.'+randomBytes(6).toString('hex')+'.tmp');
    await fs.mkdir(path.dirname(file),{recursive:true});
    try{
      const handle=await fs.open(temp,'wx');
      try{await handle.writeFile(body);await handle.sync();}finally{await handle.close();}
      await fs.rename(temp,file);
    }catch(error){await fs.rm(temp,{force:true}).catch(()=>{});throw error;}
  }
  // onAir is checked by the caller just before; a move never touches a running output.
  // `order`: every item of that output from first to last, with this one in its new place.
  function move({game,item,output,order}={}){
    if(!key(game)||!key(item)||!number(output)||(order!==undefined&&(output===null||!sequence(order)||!order.includes(item))))return Promise.resolve(result(false,'INVALID_REQUEST'));
    const work=chain.then(load).then(async known=>{
      if(!known)return result(false,'MOVES_READ_FAILED');
      const next=new Map(games);
      const moves=new Map(games.get(game)?.moves),orders=new Map(games.get(game)?.orders);
      if(!moves.has(item)&&moves.size>=ITEMS)return result(false,'MOVES_FULL');
      moves.set(item,output);if(order)orders.set(output,Object.freeze([...order]));
      next.delete(game);next.set(game,{moves,orders});
      while(next.size>GAMES)next.delete(next.keys().next().value);
      try{await write(next);}catch{return result(false,'MOVE_NOT_SAVED');}
      games=next;lastError=null;
      return result(true,null,{game,item,output});
    });
    chain=work.catch(()=>{});
    return work;
  }
  function snapshot(game){
    const moves=games.get(game)?.moves;
    return Object.freeze({lastError,moves:Object.freeze(moves?[...moves].map(([item,output])=>Object.freeze({item,output})):[])});
  }
  return Object.freeze({load,outputFor,arrange,move,snapshot});
}
module.exports={createOutputMoves};
