'use strict';
// How the outputs turn on at this PC: by themselves in each game's window, or
// only when he starts them. ADR: docs/adr/game-outputs.md
const fs=require('node:fs/promises');
const path=require('node:path');
const {randomBytes}=require('node:crypto');
const MODES=Object.freeze(['automatic','manual']);
const MAX_BYTES=4096;
function failure(code){return Object.assign(Error(code),{code});}
function parse(text){
  const raw=JSON.parse(text);
  if(!raw||typeof raw!=='object'||raw.schemaVersion!==1||!MODES.includes(raw.mode))throw failure('OUTPUT_MODE_INVALID');
  return raw.mode;
}
function createOutputMode({file}={}){
  if(typeof file!=='string'||!path.isAbsolute(file))throw failure('OUTPUT_MODE_OPTIONS_INVALID');
  let mode=null,settled=false,chain=Promise.resolve();
  // Answers the mode, or null while the file cannot be read (locked, say). It is
  // read again each time until it was found once: a missing file means automatic
  // for now, never for good (its folder can come back with his choice in it).
  // The file exists only because he chose once, so one that is not well formed counts as manual.
  async function load(){
    if(settled)return mode;
    let read;
    try{
      const text=await fs.readFile(file,'utf8');read='manual';
      try{if(Buffer.byteLength(text)<=MAX_BYTES)read=parse(text);}catch{}
    }catch(error){if(!settled)mode=error?.code==='ENOENT'?'automatic':null;return mode;}
    if(!settled){mode=read;settled=true;}
    return mode;
  }
  function set(value){
    if(!MODES.includes(value))return Promise.resolve(Object.freeze({ok:false,code:'INVALID_REQUEST'}));
    const work=chain.then(async()=>{
      const temp=path.join(path.dirname(file),'.'+path.basename(file)+'.'+randomBytes(6).toString('hex')+'.tmp');
      try{
        await fs.mkdir(path.dirname(file),{recursive:true});
        const handle=await fs.open(temp,'wx');
        try{await handle.writeFile(JSON.stringify({schemaVersion:1,mode:value}));await handle.sync();}finally{await handle.close();}
        await fs.rename(temp,file);
      }catch{await fs.rm(temp,{force:true}).catch(()=>{});return Object.freeze({ok:false,code:'OUTPUT_MODE_NOT_SAVED'});}
      mode=value;settled=true;return Object.freeze({ok:true,mode});
    });
    chain=work.catch(()=>{});return work;
  }
  return Object.freeze({load,set,current:()=>mode});
}
module.exports={OUTPUT_MODES:MODES,createOutputMode};
