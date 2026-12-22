'use strict';
// BE-006 item 5c part 1: six distinct diagnostic states for the Game Day page
// and the diagnostics command. Each state has its own name, value and code;
// none implies another, and none is "on air": a sender running is not a
// source discovered, a receiver connected or a board input selected, and this
// module never reports those. Inputs are the source service (source machine
// only) and the Game Day manager; every answer is path-free and id-free.
const STATES=Object.freeze(['exchangeFolder','catalogSequence','approvals','prepared','renderer','ndiSender']);
const NEVER_CLAIMED=Object.freeze(['sourceDiscovered','receiverConnected','boardInputSelected','onAir']);
const CODE=/^[A-Z][A-Z0-9_]{0,63}$/;
const {loadReason}=require('./game-day-loading.cjs');
const {LOGO_STATES,TEAM_CODE,MAX_MISSING}=require('./school-logos.cjs');
// The manager's lastError values that mean its last preparation was refused.
const PREPARATION_REFUSALS=new Set(['ADMISSION_DENIED','CATALOG_INVALID','RUNTIME_INVALID']);
function code(value){return typeof value==='string'&&CODE.test(value)?value:value?'STATE_UNAVAILABLE':null;}
function entry(state,codeValue=null,extra={}){return Object.freeze({state,code:code(codeValue),...extra});}
async function exchangeFolder(source){
  if(!source)return entry('not-used');
  if(typeof source.rootState!=='function')return entry('unknown','STATE_UNAVAILABLE');
  let value;try{value=await source.rootState();}catch{return entry('unknown','STATE_UNAVAILABLE');}
  const c=value?.code;
  if(c===null)return entry('reachable');
  if(c==='SOURCE_UNAVAILABLE')return entry('unreachable',c);
  if(c==='SOURCE_ROOT_MISMATCH')return entry('mismatch',c);
  if(c==='SOURCE_SERVICE_CLOSED')return entry('unknown',c);
  return entry('unknown','STATE_UNAVAILABLE');
}
function catalogSequence(source,status){
  if(!source)return entry('not-used',null,{sequence:null});
  let catalog;try{catalog=source.catalogState();}catch{return entry('unknown','STATE_UNAVAILABLE',{sequence:null});}
  const sequence=catalog?.available===true?catalog.catalog?.catalogSequence:undefined;
  // Q-082: how many events the catalog set aside, beside the sequence; 0 when none.
  if(Number.isSafeInteger(sequence)&&sequence>=0){const aside=catalog.catalog.setAside;return entry('read',null,{sequence,setAside:Array.isArray(aside)?aside.length:0});}
  return entry('unavailable',status?.catalog?.code||'CATALOG_UNAVAILABLE',{sequence:null});
}
function approvals(source,status){
  if(!source)return entry('not-used');
  const a=status?.approvals;
  if(!a||typeof a!=='object')return entry('unknown','STATE_UNAVAILABLE');
  if(a.closed===true)return entry('unknown','SOURCE_SERVICE_CLOSED');
  if(a.read===true)return entry('readable');
  // The app reads the list when it lists, prepares or admits a button; before
  // its first read it has no answer either way.
  if(!a.code||a.code==='APPROVAL_NOT_READ')return entry('not-read',a.code);
  return entry('unreadable',a.code);
}
function prepared(snapshot,missing,status){
  if(!snapshot||typeof snapshot!=='object')return entry('unknown',missing);
  const c=snapshot.candidate;
  if(c&&c.cleanup==='open')return entry('prepared');
  if(c)return entry('cleanup',c.cleanup==='failed'?'CLOSE_FAILED':null);
  if(snapshot.preparing===true||snapshot.operation==='preparing')return entry('preparing');
  // Nothing prepared: when the manager's last preparation was refused, its
  // code names why (5c-4). A runtime that could not be built is the manager's
  // PREPARE_FAILED; the source service's cause replaces it there, for example
  // CACHE_CHANGED for a cached snapshot whose bytes changed. A refusal after
  // the runtime was built (ADMISSION_DENIED) or before it (CATALOG_INVALID)
  // is the manager's own. The manager clears it when a preparation succeeds.
  const last=snapshot.lastError;
  if(last==='PREPARE_FAILED')return entry('none',status?.preparation?.code??last);
  return entry('none',PREPARATION_REFUSALS.has(last)?last:null);
}
function activeRuntime(snapshot){const a=snapshot?.active;return a&&a.cleanup==='open'?a.runtime||null:null;}
function renderer(snapshot,missing){
  if(!snapshot||typeof snapshot!=='object')return entry('unknown',missing);
  const r=activeRuntime(snapshot);
  if(!r||r.state==='closed'||r.state==='closing')return entry('not-active');
  if(r.ready===true)return entry('acknowledged');
  if(r.state==='unknown')return entry('unknown',r.lastError||'STATE_UNAVAILABLE');
  return entry('waiting',r.lastError);
}
function ndiSender(snapshot,missing){
  if(!snapshot||typeof snapshot!=='object')return entry('unknown',missing);
  const r=activeRuntime(snapshot);
  if(!r)return entry('not-running');
  if(r.output!=='ndi')return entry(r.output==='none'?'not-configured':'unknown',r.output==='none'?null:'STATE_UNAVAILABLE');
  // Running means this event's Caspar generation is up with its NDI consumer
  // and its renderer acknowledged; nothing here has seen the source on a network.
  if(r.state==='ready'&&r.ready===true)return entry('running');
  if(r.state==='starting')return entry('starting');
  return entry('not-running',r.lastError);
}
// How many of the active game's outputs send now, of those with something lined up; null with no game's outputs.
function ndiOutputs(snapshot){
  const r=activeRuntime(snapshot),used=r&&r.output==='ndi'&&Array.isArray(r.outputs)?r.outputs.filter(o=>o&&o.empty!==true):null;
  return used?Object.freeze({used:used.length,sending:used.filter(o=>o.sending===true).length}):null;
}
// Q-098 (Q-085 part 5): what this PC loaded by itself, beside the six states:
// games per load state and, for games that could not load, each fixed code
// with its reason and how many games it holds back. Counts and codes only;
// never an event key, name or path. state: read, not-run (no load pass yet),
// off (loading not set up), not-used (local mode) or unknown.
const GAME_KEYS=Object.freeze({READY:'ready',LOADING:'loading',WAITING:'waiting',COULD_NOT_LOAD:'couldNotLoad',NO_MEDIA:'noMedia',FINISHED:'finished'});
const MAX_LOAD_CODES=16;
function loading(source){
  if(!source)return Object.freeze({state:'not-used',code:null,games:null,couldNotLoad:Object.freeze([])});
  const unknown=Object.freeze({state:'unknown',code:'STATE_UNAVAILABLE',games:null,couldNotLoad:Object.freeze([])});
  if(typeof source.loadingState!=='function')return unknown;
  let value;try{value=source.loadingState();}catch{return unknown;}
  if(!value||typeof value!=='object'||!Array.isArray(value.games))return unknown;
  if(value.code==='LOADING_OFF'||value.code==='LOADING_NOT_RUN')return Object.freeze({state:value.code==='LOADING_OFF'?'off':'not-run',code:value.code,games:null,couldNotLoad:Object.freeze([])});
  const games={ready:0,loading:0,waiting:0,couldNotLoad:0,noMedia:0,finished:0},failed=new Map();
  for(const game of value.games){
    const key=GAME_KEYS[game?.state];if(!key)continue;games[key]++;
    if(key!=='couldNotLoad')continue;
    const c=code(game.code)||'LOAD_FAILED',was=failed.get(c);
    failed.set(c,{code:c,reason:loadReason(c),games:(was?was.games:0)+1});
  }
  const list=[...failed.values()].sort((a,b)=>b.games-a.games||(a.code<b.code?-1:1)).slice(0,MAX_LOAD_CODES).map(x=>Object.freeze(x));
  return Object.freeze({state:'read',code:code(value.code),games:Object.freeze(games),couldNotLoad:Object.freeze(list)});
}
// Q-132 (Q-111 part 2): the Send now marks file as the newest acceptance pass
// read it: its fixed code, how many marks count now, and each ignored mark
// counted by its fixed code. Counts and codes only; never a key or a name.
// state: read, not-run (no pass yet), off (acceptance not set up), not-used
// (local mode) or unknown.
const MAX_SEND_NOW_CODES=16;
function sendNow(source){
  const empty=(state,c)=>Object.freeze({state,code:c,counting:null,ignored:Object.freeze([])});
  if(!source)return empty('not-used',null);
  if(typeof source.acceptanceState!=='function')return empty('unknown','STATE_UNAVAILABLE');
  let value;try{value=source.acceptanceState();}catch{return empty('unknown','STATE_UNAVAILABLE');}
  if(!value||typeof value!=='object')return empty('unknown','STATE_UNAVAILABLE');
  if(value.code==='ACCEPTANCE_OFF')return empty('off',value.code);
  const n=value.sendNow;
  if(n===undefined||n===null)return empty('not-run',null);
  if(typeof n!=='object'||!Number.isSafeInteger(n.counting)||n.counting<0||!Array.isArray(n.ignored))return empty('unknown','STATE_UNAVAILABLE');
  const ignored=n.ignored.filter(x=>x&&typeof x.code==='string'&&CODE.test(x.code)&&Number.isSafeInteger(x.marks)&&x.marks>0).slice(0,MAX_SEND_NOW_CODES).map(x=>Object.freeze({code:x.code,marks:x.marks}));
  return Object.freeze({state:'read',code:code(n.code),counting:n.counting,ignored:Object.freeze(ignored)});
}
// The team codes of coming games with no school logo on this PC, from the
// courier module. A team code names a school, never a person.
async function logos(source){
  const empty=(state,c)=>Object.freeze({state,code:c,missingCount:null,missing:Object.freeze([])});
  if(!source)return empty('not-used',null);
  if(!source.courier)return empty('off','LOGOS_OFF');
  let value;try{value=await source.courier.logoState();}catch{return empty('unknown','STATE_UNAVAILABLE');}
  return validLogos(value)?Object.freeze({state:value.state,code:value.code,missingCount:value.missingCount,missing:Object.freeze([...value.missing])}):empty('unknown','STATE_UNAVAILABLE');
}
function validLogos(v){
  return !!v&&typeof v==='object'&&LOGO_STATES.includes(v.state)&&(v.code===null||typeof v.code==='string'&&CODE.test(v.code))&&
    (v.missingCount===null||Number.isSafeInteger(v.missingCount)&&v.missingCount>=0)&&
    Array.isArray(v.missing)&&v.missing.length<=MAX_MISSING&&v.missing.length<=(v.missingCount??0)&&v.missing.every(c=>typeof c==='string'&&TEAM_CODE.test(c));
}
async function diagnose({source=null,manager=null}={}){
  let status=null;if(source){try{status=source.status();}catch{status=null;}}
  let snapshot=null,missing='SOURCE_PLAYBACK_NOT_READY';
  if(manager){try{snapshot=manager.snapshot();}catch{snapshot=null;}missing='STATE_UNAVAILABLE';}
  const states={exchangeFolder:await exchangeFolder(source),catalogSequence:catalogSequence(source,status),approvals:approvals(source,status),
    prepared:prepared(snapshot,missing,status),renderer:renderer(snapshot,missing),ndiSender:ndiSender(snapshot,missing)};
  return Object.freeze({scope:'game-day-diagnostics',ready:false,mode:source?'source':'local',
    states:Object.freeze(states),neverClaimed:NEVER_CLAIMED,loading:loading(source),sendNow:sendNow(source),ndiOutputs:ndiOutputs(snapshot),logos:await logos(source)});
}
module.exports={diagnose,validLogos,SEND_NOW_DIAGNOSTIC_STATES:Object.freeze(['read','not-run','off','not-used','unknown']),MAX_SEND_NOW_CODES,DIAGNOSTIC_STATES:STATES,NEVER_CLAIMED,LOADING_STATES:Object.freeze(['read','not-run','off','not-used','unknown']),LOADING_GAME_KEYS:Object.freeze(Object.values(GAME_KEYS)),MAX_LOAD_CODES};
