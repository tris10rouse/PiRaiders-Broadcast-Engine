'use strict';
// What each output sent during a game: which item, from when to when. Kept in one file per
// game on this PC only. It looks at the outputs once a second and never takes part in a press.
// ADR: docs/adr/game-outputs.md
const fs=require('node:fs/promises');
const path=require('node:path');
const {randomBytes}=require('node:crypto');
const LOOK_MS=1000,GAP_MS=5000,SAVE_MS=30000,MAX_RUNS=1000,MAX_ITEMS=300,MAX_GAMES=200,MAX_BYTES=1024*1024;
const ID=/^[a-z0-9]+(?:-[a-z0-9]+)*$/;
function failure(code){return Object.assign(Error(code),{code});}
const text=(value,max)=>typeof value==='string'&&value.length>0&&value.length<=max;
const time=value=>Number.isSafeInteger(value)&&value>=0;
const isId=value=>text(value,64)&&ID.test(value);
// A run is [place in items, output, from, to].
function valid(raw,eventId){
  return !!raw&&raw.schemaVersion===1&&raw.eventId===eventId&&text(raw.name,400)&&time(raw.startMs)&&
    Array.isArray(raw.items)&&raw.items.length<=MAX_ITEMS&&raw.items.every(item=>Array.isArray(item)&&item.length===2&&isId(item[0])&&text(item[1],1000))&&
    Array.isArray(raw.runs)&&raw.runs.length<=MAX_RUNS&&raw.runs.every(run=>Array.isArray(run)&&run.length===4&&run.every(time)&&run[0]<raw.items.length&&[1,2,3].includes(run[1])&&run[3]>=run[2]);
}
// `playing` answers null, or {eventId,name,startMs,showing:[{output,id,name}]} for the game that is on.
function createPlayRecord({folder,playing,clock=Date.now,setTimer=setTimeout,clearTimer=clearTimeout}={}){
  if(typeof folder!=='string'||!path.isAbsolute(folder)||[playing,clock,setTimer,clearTimer].some(value=>typeof value!=='function'))throw failure('PLAY_RECORD_OPTIONS_INVALID');
  const fileOf=eventId=>path.join(folder,eventId+'.json');
  let game=null,on=new Map(),lookedAt=null,savedAt=0,dirty=false,timer=null,running=null,closed=false;
  // Null when there is none; 'unreadable' when there is one that can't be read now.
  async function load(eventId){
    try{const bytes=await fs.readFile(fileOf(eventId));if(bytes.length>MAX_BYTES)return null;const raw=JSON.parse(bytes.toString('utf8'));return valid(raw,eventId)?raw:null;}
    catch(error){return error?.code==='ENOENT'||error instanceof SyntaxError?null:'unreadable';}
  }
  // A slow disk never holds up the next look: only the newest text of each file waits to be written.
  const waiting=new Map();let writing=null;
  function save(){
    if(!game||!dirty)return;
    waiting.set(game.eventId,JSON.stringify(game));dirty=false;savedAt=clock();
    if(!writing)writing=write().then(()=>{writing=null;});
  }
  async function write(){
    for(const eventId of waiting.keys()){
      const bytes=waiting.get(eventId),temp=path.join(folder,'.'+eventId+'.'+randomBytes(6).toString('hex')+'.tmp');waiting.delete(eventId);
      try{
        await fs.mkdir(folder,{recursive:true});
        const handle=await fs.open(temp,'wx');
        try{await handle.writeFile(bytes);await handle.sync();}finally{await handle.close();}
        await fs.rename(temp,fileOf(eventId));
      }catch{await fs.rm(temp,{force:true}).catch(()=>{});if(game?.eventId===eventId)dirty=true;}
    }
  }
  async function forgetOldest(){
    try{
      const names=(await fs.readdir(folder)).filter(name=>name.endsWith('.json')&&isId(name.slice(0,-5)));if(names.length<=MAX_GAMES)return;
      const aged=await Promise.all(names.map(async name=>[name,(await fs.stat(path.join(folder,name))).mtimeMs]));
      for(const [name] of aged.sort((a,b)=>a[1]-b[1]).slice(0,names.length-MAX_GAMES))await fs.rm(path.join(folder,name),{force:true});
    }catch{}
  }
  function note(showing,now){
    // After a gap (the PC slept, or its clock was set) nobody knows what was sent in it.
    if(lookedAt===null||now<lookedAt||now-lookedAt>GAP_MS)on=new Map();
    const next=new Map();let changed=false;
    for(const {output,id,name} of showing){
      // An event of this PC keeps its id when he gives it other media and another name: that is another item.
      const called=name.slice(0,1000),is=item=>item[0]===id&&item[1]===called,before=on.get(output);
      if(before&&is(game.items[before[0]])){before[3]=now;next.set(output,before);dirty=true;continue;}
      if(before)before[3]=now;
      let item=game.items.findIndex(is);
      if(item<0){if(game.items.length>=MAX_ITEMS)continue;item=game.items.push([id,called])-1;}
      if(game.runs.length>=MAX_RUNS)continue;
      const run=[item,output,now,now];game.runs.push(run);next.set(output,run);dirty=changed=true;
    }
    // It went off since the last look.
    for(const [output,run] of on)if(!next.has(output)){run[3]=now;dirty=changed=true;}
    on=next;return changed;
  }
  async function look(){
    let value=null;try{value=playing();}catch{}
    const now=clock();if(!time(now))return;
    if(game&&value?.eventId!==game.eventId){note([],now);lookedAt=null;save();game=null;on=new Map();}
    if(!value||(!game&&!value.showing.length))return;
    if(!game){
      const kept=await load(value.eventId);if(kept==='unreadable')return;
      game=kept||{schemaVersion:1,eventId:value.eventId,name:value.name,startMs:value.startMs,items:[],runs:[]};
      Object.assign(game,{name:value.name,startMs:value.startMs});on=new Map();lookedAt=null;
      if(!kept)await forgetOldest();
    }
    const changed=note(value.showing,now);lookedAt=now;
    if(changed||dirty&&!(now-savedAt<SAVE_MS&&now>=savedAt))save();
  }
  function check(){if(!running)running=look().catch(()=>{}).then(()=>{running=null;});return running;}
  function arm(){if(closed)return;timer=setTimer(()=>{timer=null;void check().then(arm);},LOOK_MS);timer?.unref?.();}
  arm();
  // The games with a record, newest first.
  async function list(){
    let names;try{names=(await fs.readdir(folder)).filter(name=>name.endsWith('.json')&&isId(name.slice(0,-5)));}catch(error){if(error?.code==='ENOENT')return Object.freeze([]);throw failure('PLAY_RECORD_UNREADABLE');}
    const games=[];
    for(const name of names){const raw=await load(name.slice(0,-5));if(raw&&raw!=='unreadable'&&raw.runs.length)games.push(Object.freeze({eventId:raw.eventId,name:raw.name,startMs:raw.startMs}));}
    return Object.freeze(games.sort((a,b)=>b.startMs-a.startMs||(a.eventId<b.eventId?-1:1)));
  }
  async function read(eventId){
    if(!isId(eventId))return null;
    const raw=game?.eventId===eventId?game:await load(eventId);if(raw==='unreadable')throw failure('PLAY_RECORD_UNREADABLE');
    return raw?{eventId,name:raw.name,startMs:raw.startMs,items:raw.items.map(item=>item[1]),runs:raw.runs.map(run=>[...run]),full:raw.runs.length>=MAX_RUNS}:null;
  }
  // The last look before the outputs are closed, so the end of what is on is kept.
  async function close(){if(closed)return;closed=true;if(timer!==null){clearTimer(timer);timer=null;}await running;await check();if(game){save();game=null;}await writing;}
  return Object.freeze({check,list,read,close});
}
module.exports={createPlayRecord,PLAY_RECORD_LOOK_MS:LOOK_MS};
