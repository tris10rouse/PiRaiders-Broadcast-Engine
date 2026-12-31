'use strict';
// Which playback system a PC, or a typed pairing code, is (the Scheduler's contract 8.2, "Which PC a code is for").
// The Scheduler keeps `From Engine/paired.json` beside the report folders: each paired playback system's name, its
// folder and a check made with its key, which the key can't be worked out from. A file that is missing, damaged,
// unknown or not copied yet decides nothing: every reader here answers null and its caller goes on without it.
const fs=require('node:fs/promises'),path=require('node:path'),crypto=require('node:crypto');
const {safeReadJSON}=require('./exchange-safe-read.cjs');
const VERSION='piraiders-paired/1',FILE='paired.json',MAX_BYTES=256*1024,MAX_SYSTEMS=200,ENGINE_KIND='NDI Playback Engine',STATE_DIRECTORY='private/reports';
const UUID4=/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const valid=s=>!!s&&typeof s==='object'&&!Array.isArray(s)&&['installationId','boardKey','name','kind','keyId','check'].every(key=>typeof s[key]==='string')&&UUID4.test(s.installationId)&&/^BD[0-9]{4,8}$/.test(s.boardKey)&&
  s.name.trim()!==''&&s.name.length<=100&&!/[\x00-\x1f\x7f]/.test(s.name)&&/^k[0-9]{1,4}$/.test(s.keyId)&&/^[0-9a-f]{64}$/.test(s.check);

// fromEngine: the `From Engine` folder. The systems as the Scheduler ordered them, or null.
async function readPairedSystems(fromEngine,{read=safeReadJSON}={}){
  let doc;try{doc=(await read({root:fromEngine,relative:FILE,limit:MAX_BYTES})).value;}catch{return null;}
  if(!doc||typeof doc!=='object'||doc.contractVersion!==VERSION||!Array.isArray(doc.systems)||doc.systems.length>MAX_SYSTEMS||!doc.systems.every(valid))return null;
  if(new Set(doc.systems.map(s=>s.installationId)).size!==doc.systems.length)return null;
  return doc.systems.map(({installationId,boardKey,name,kind,keyId,check})=>Object.freeze({installationId,boardKey,name:name.trim(),kind,keyId,check}));
}
function checkOf(secret,installationId,keyId){return crypto.createHmac('sha256',secret).update(VERSION+':'+installationId+':'+keyId,'utf8').digest();}
// The system a code (its key number and 32 key bytes) was made for, or null.
function systemOfCode(systems,{keyId,secret}){
  return (systems||[]).find(s=>s.keyId===keyId&&crypto.timingSafeEqual(checkOf(secret,s.installationId,keyId),Buffer.from(s.check,'hex')))||null;
}
// The system whose reports folder this is, or null.
async function systemOfFolder(folder,options){
  const systems=await readPairedSystems(path.dirname(folder),options),id=path.basename(folder);
  return (systems||[]).find(s=>s.installationId===id)||null;
}
// Where a PC keeps its pairing for this system: private/reports, unless another system's key is in it already (the PC was
// set up as another one before). Then a folder of its own, so the old key never signs into the new system's folder.
async function stateDirectoryFor(appRoot,system){
  if(!system)return STATE_DIRECTORY;
  let state;try{state=JSON.parse(await fs.readFile(path.join(appRoot,...STATE_DIRECTORY.split('/'),'pairing.json'),'utf8'));}
  catch(error){if(error?.code==='ENOENT')return STATE_DIRECTORY;}
  const secret=typeof state?.secret==='string'&&/^[0-9a-f]{64}$/.test(state.secret)?Buffer.from(state.secret,'hex'):null;
  return secret&&systemOfCode([system],{keyId:state.keyId,secret})?STATE_DIRECTORY:STATE_DIRECTORY+'-'+system.installationId.slice(0,8);
}
module.exports={stateDirectoryFor,STATE_DIRECTORY,readPairedSystems,systemOfCode,systemOfFolder,checkOf,VERSION,FILE,ENGINE_KIND};
