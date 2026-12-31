'use strict';
const path=require('node:path');
const {createHash}=require('node:crypto');
const OUTPUT_NUMBERS=Object.freeze([1,2,3]);
const NAME=/^[\x20-\x7e]{1,64}$/;
function failure(code){return Object.assign(Error(code),{code});}
function result(ok,code=null){return Object.freeze(ok?{ok:true}:{ok:false,code});}
function number(value){return OUTPUT_NUMBERS.includes(value);}
function outputLabel(value){if(!number(value))throw failure('OUTPUT_INVALID');return 'Output '+value;}
function validName(value){return typeof value==='string'&&NAME.test(value)&&value.trim()===value;}
function outputNdiNames(base){
  if(!validName(base))throw failure('NDI_NAME_INVALID');
  const names=OUTPUT_NUMBERS.map(n=>{if(n===1)return base;const suffix=' '+outputLabel(n);return base.slice(0,64-suffix.length).trimEnd()+suffix;});
  if(!names.every(validName)||new Set(names.map(name=>name.toLowerCase())).size!==names.length)throw failure('NDI_NAME_INVALID');
  return Object.freeze(names);
}
function shifted(port,fallback,n,min){
  const base=port===undefined?fallback:port;
  if(!Number.isSafeInteger(base))throw failure('OUTPUT_PORT_INVALID');
  if(base===0&&min===0)return 0;
  const value=base+n-1;
  if(value<Math.max(min,1)||value>65535)throw failure('OUTPUT_PORT_INVALID');
  return value;
}
function own(dir,n){return typeof dir==='string'?path.join(dir,'output-'+n):dir;}
// Which pictures an output holds, for a preview's address: it changes with them and names nothing.
function deckTag(id){return createHash('sha256').update(id).digest('hex').slice(0,16);}
function outputProfile(raw,n,ndiName){
  if(!number(n))throw failure('OUTPUT_INVALID');
  if(!raw||typeof raw!=='object'||!raw.rossTalk||typeof raw.rossTalk!=='object')throw failure('PROFILE_INVALID');
  const output=raw.output===undefined||raw.output?.type!=='ndi'?raw.output:(validName(ndiName)?{...raw.output,name:ndiName}:(()=>{throw failure('NDI_NAME_INVALID');})());
  const presentation=raw.presentation===undefined?{}:raw.presentation;
  const caspar=raw.caspar&&typeof raw.caspar==='object'?{caspar:{...raw.caspar,runtimeDir:own(raw.caspar.runtimeDir,n)}}:{};
  const media=raw.media&&typeof raw.media==='object'&&raw.media.provider!=='exchange-ordered-v1'&&raw.media.startup?.mode!=='cached'?{media:{...raw.media,cacheDir:own(raw.media.cacheDir,n)}}:{};
  return {...raw,...caspar,...media,presentation:{...presentation,port:shifted(presentation.port,0,n,0)},
    rossTalk:{...raw.rossTalk,port:shifted(raw.rossTalk.port,7788,n,1)},...(output===undefined?{}:{output})};
}
function outputLineups(entries){
  if(!Array.isArray(entries))throw failure('LINEUP_INVALID');
  const lineups=new Map(OUTPUT_NUMBERS.map(n=>[n,[]]));
  for(const entry of entries){
    if(!entry||typeof entry!=='object')throw failure('LINEUP_INVALID');
    const n=entry.output===undefined||entry.output===null?1:entry.output;
    if(!number(n))throw failure('OUTPUT_INVALID');
    lineups.get(n).push(entry);
  }
  return Object.freeze(Object.fromEntries(OUTPUT_NUMBERS.map(n=>[n,Object.freeze(lineups.get(n))])));
}
function createOutputSet({ndiNames,runtimeFor,outputs=OUTPUT_NUMBERS}={}){
  if(!Array.isArray(outputs)||!outputs.every(number)||new Set(outputs).size!==outputs.length)throw failure('OUTPUT_SET_INVALID');
  const running=Object.freeze([...outputs].sort());
  if(!Array.isArray(ndiNames)||ndiNames.length!==OUTPUT_NUMBERS.length||!ndiNames.every(validName)||
    new Set(ndiNames.map(name=>name.toLowerCase())).size!==ndiNames.length||typeof runtimeFor!=='function')throw failure('OUTPUT_SET_INVALID');
  const names=Object.freeze([...ndiNames]);
  const slots=new Map(OUTPUT_NUMBERS.map(n=>[n,{runtime:null,stale:null,lastError:null,flight:null}]));
  let closed=false;
  async function shut(n){
    const slot=slots.get(n),runtime=slot.runtime||slot.stale;
    slot.runtime=null;slot.stale=runtime;
    if(!runtime)return Object.freeze({number:n,ok:true});
    try{await runtime.close();slot.stale=null;return Object.freeze({number:n,ok:true});}
    catch{slot.lastError='CLOSE_FAILED';return Object.freeze({number:n,ok:false});}
  }
  async function open(n){
    const slot=slots.get(n);
    if(slot.stale&&!(await shut(n)).ok)return Object.freeze({number:n,ok:false,code:'CLOSE_FAILED'});
    let runtime=null;
    try{
      runtime=await runtimeFor(n);
      if(!runtime||!['start','snapshot','dispatch','close'].every(key=>typeof runtime[key]==='function'))throw failure('RUNTIME_INVALID');
      if(closed){slot.stale=runtime;throw failure('CLOSED');}
      try{await runtime.start();}
      catch(error){slot.stale=runtime;await shut(n);throw error;}
      slot.runtime=runtime;slot.lastError=null;
      return Object.freeze({number:n,ok:true,code:null});
    }catch(error){
      const code=typeof error?.code==='string'&&/^[A-Z][A-Z0-9_]{0,63}$/.test(error.code)?error.code:'OUTPUT_START_FAILED';
      if(!closed)slot.lastError=code;
      return Object.freeze({number:n,ok:false,code});
    }
  }
  function serial(n,work){
    const slot=slots.get(n);
    const next=(slot.flight||Promise.resolve()).catch(()=>{}).then(work);
    slot.flight=next;void next.finally(()=>{if(slot.flight===next)slot.flight=null;}).catch(()=>{});
    return next;
  }
  function start(){
    if(closed)return Promise.reject(failure('CLOSED'));
    return Promise.all(running.map(n=>serial(n,()=>closed?Object.freeze({number:n,ok:false,code:'CLOSED'}):slots.get(n).runtime?Object.freeze({number:n,ok:true,code:null}):open(n))));
  }
  function restart(n){
    if(closed)return Promise.reject(failure('CLOSED'));
    if(!number(n))return Promise.reject(failure('OUTPUT_INVALID'));
    if(!running.includes(n))return Promise.resolve(Object.freeze({number:n,ok:false,code:'OUTPUT_EMPTY'}));
    return serial(n,async()=>{if(!(await shut(n)).ok)return Object.freeze({number:n,ok:false,code:'CLOSE_FAILED'});return closed?Object.freeze({number:n,ok:false,code:'CLOSED'}):open(n);});
  }
  // `wanted` is asked when its turn comes: a press that waited may be over by then.
  function dispatch(n,action,part,wanted=()=>true){
    if(closed)return Promise.resolve(result(false,'CLOSED'));
    if(!number(n))return Promise.resolve(result(false,'OUTPUT_INVALID'));
    if(!running.includes(n))return Promise.resolve(result(false,'OUTPUT_EMPTY'));
    return serial(n,async()=>{
      if(closed)return result(false,'CLOSED');
      const runtime=slots.get(n).runtime;
      if(!runtime)return result(false,'OUTPUT_OFF');
      if(!wanted())return result(false,'CANCELLED');
      // A weather delay may wait for a page that comes back; a game that closes does not wait for that.
      if(action==='delay')return Promise.race([Promise.resolve().then(()=>runtime.dispatch('delay')).catch(()=>result(false,'DISPATCH_FAILED')),closing]);
      try{return await (part===undefined?runtime.dispatch(action):runtime.dispatch(action,part));}catch{return result(false,'DISPATCH_FAILED');}
    });
  }
  let endWaits;const closing=new Promise(resolve=>{endWaits=resolve;});
  function describe(n){
    const slot=slots.get(n);
    let value=null;
    if(slot.runtime){try{value=slot.runtime.snapshot();}catch{value=null;}}
    const faulted=!!slot.lastError||(slot.runtime&&!value)||value?.restartsExhausted===true||value?.state==='faulted';
    const sending=!faulted&&value?.ready===true&&value?.windowAllowed===true;
    const index=Number.isSafeInteger(value?.index)&&value.index>=0?value.index:null;
    const state=faulted?'faulted':!slot.runtime?'off':sending&&index!==null?'showing':sending&&value.delay===true?'delay':sending&&value.pattern===true?'pattern':'black';
    return Object.freeze({number:n,label:outputLabel(n),ndiName:names[n-1],empty:!running.includes(n),state,item:state==='showing'?index+1:null,
      ready:!faulted&&value?.ready===true,mode:value?.mode==='auto'||value?.mode==='manual'?value.mode:null,slideCount:Number.isSafeInteger(value?.slideCount)&&value.slideCount>0?value.slideCount:null,
      windowOpen:value?.windowAllowed===true,deck:typeof value?.deckId==='string'?deckTag(value.deckId):null,sending,seenOnNetwork:'not-checked',board:'not-confirmed',lastError:slot.lastError||(typeof value?.lastError==='string'?value.lastError:null),lastButton:value?.lastButton??null,...(!faulted&&value?.returning===true?{returning:true}:{})});
  }
  function snapshot(){return Object.freeze({closed,outputs:Object.freeze(OUTPUT_NUMBERS.map(describe))});}
  function close(){
    closed=true;endWaits(result(false,'CLOSED'));
    return Promise.all(OUTPUT_NUMBERS.map(n=>serial(n,()=>shut(n))));
  }
  return Object.freeze({start,restart,dispatch,snapshot,close});
}
module.exports={OUTPUT_NUMBERS,outputLabel,outputNdiNames,outputProfile,outputLineups,createOutputSet,deckTag};
