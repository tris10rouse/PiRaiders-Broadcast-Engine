'use strict';
// Q-055: what the source coordinator saw, turned into reports for the Scheduler
// (contract section 8.4, with E3-E5). The coordinator calls `observe(event)` and never
// waits for it; this module decides which report, if any, the writer (Q-054) writes.
//
// - prepared: a preparation that ended CONTENT_PREPARED (verified snapshot), once per
//   descriptor until something else happens to it.
// - preparation_failed: a refusal with a descriptor, through the 8.4a map. A wait (the
//   manifest or a picture not there yet) is not a failure: it starts the descriptor's
//   wait clock, and 15 minutes later one TIMEOUT (willRetry true) is written, once (E4).
//   The same failure twice in a row for one descriptor is written once.
// - update_available: a catalog or current.json the coordinator accepted names a newer
//   generation of a selection whose prepared generation is older (E3: pictures are
//   checked on Reload, not before). Once per (prepared, newer) pair.
// - heartbeat: the writer's own timer, plus every change of catalogSequence (the last
//   accepted catalog), rebindRequired (the journal or feed binding refused) and
//   waitingCount (descriptors waiting now).
// - Q-060: what was reported survives a restart; a refused write is taken back. The wait clock, the last outcome per
//   descriptor, the prepared selections and the offers made are the writer's saved state
//   (`memory()` at start, `keep()` from then on, saved before each report file); events
//   that arrive while it is read wait for it. An unreadable or foreign state starts empty.
const report=require('./exchange-report.cjs');
const {canonicalExchangeJSON}=require('./exchange-fingerprints.cjs');
const {catalogScope,keepsSelection,servesEvent}=require('./game-day-listing.cjs');

const SHA=/^[0-9a-f]{64}$/;
const MAX_TRACKED=256,MAX_BUFFERED=1024;
// Engine codes that are a wait while Drive syncs (8.4a first row, E4).
const WAIT_CODES=new Set(['INPUT_UNAVAILABLE']);
// Codes that are not about the deck: the operator's own abort, a close, the binding.
const SILENT=new Set(['COORDINATOR_ABORTED','COORDINATOR_CLOSED','COORDINATOR_BUSY','METADATA_ACCEPTED','CATALOG_ACCEPTED','CONTENT_PREPARED','SELECTION_NOT_KEPT']);
const REBIND=/^(REBIND_REQUIRED|JOURNAL_BINDING_MISMATCH)$/;
const VALIDATION=new Set(['METADATA_INVALID','METADATA_SCHEMA_INVALID','METADATA_CONFLICT','METADATA_STALE','DESCRIPTOR_CONTEXT_INVALID','INVALID_SOURCE_MANIFEST',
 'INVALID_MANIFEST','ASSET_PLAN_ALIAS_MISMATCH','ALIAS_MISMATCH','SELECTION_FINGERPRINT_INVALID','SELECTION_REFERENCES_INVALID']);
const DECODE=new Set(['IMAGE_DECODE_FAILED','INVALID_IMAGE','UNSUPPORTED_IMAGE','IMAGE_FORMAT_MISMATCH','IMAGE_METADATA_MISMATCH','IMAGE_ABORTED']);
const LIMITS=Object.freeze({TOTAL_LIMIT:'total_bytes',FILE_LIMIT:'bytes',FILE_COUNT_LIMIT:'assets',IMAGE_DIMENSION_LIMIT:'dimensions',IMAGE_TOO_LARGE:'bytes'});

// The five descriptor fields a report carries (8.4 `subject` / `available`), or null.
function descriptorOf(value){
 if(!value||typeof value!=='object')return null;
 const d={selectionId:value.selectionId,generation:value.generation,generationSequence:value.generationSequence,manifestSha256:value.manifestSha256,playbackFingerprint:value.playbackFingerprint};
 if(typeof d.selectionId!=='string'||typeof d.generation!=='string'||!Number.isSafeInteger(d.generationSequence)||typeof d.manifestSha256!=='string'||!SHA.test(d.manifestSha256)||typeof d.playbackFingerprint!=='string'||!SHA.test(d.playbackFingerprint))return null;
 return Object.freeze(d);
}
function keyOf(d){return canonicalExchangeJSON(d);}
// A saved key back to its descriptor, only when it is exactly that descriptor's key.
function savedDescriptor(key){
 if(typeof key!=='string'||key.length>2048)return null;
 let d;try{d=descriptorOf(JSON.parse(key));}catch{return null;}
 return d&&keyOf(d)===key?d:null;
}
function newest(list){return Array.isArray(list)?list.slice(-MAX_TRACKED):[];}
// The saved state, checked entry by entry; anything else is dropped.
function restoredState(saved){
 const out={clock:{started:{},timedOut:{}},outcomes:[],loaded:[],offered:[]};
 if(!saved||typeof saved!=='object')return out;
 const clock=saved.clock&&typeof saved.clock==='object'?saved.clock:{};
 for(const [key,value] of newest(Object.entries(clock.started&&typeof clock.started==='object'?clock.started:{})))if(savedDescriptor(key)&&Number.isSafeInteger(value))out.clock.started[key]=value;
 for(const [key,value] of newest(Object.entries(clock.timedOut&&typeof clock.timedOut==='object'?clock.timedOut:{})))if(savedDescriptor(key)&&value===true)out.clock.timedOut[key]=true;
 for(const item of newest(saved.outcomes))if(Array.isArray(item)&&item.length===2&&savedDescriptor(item[0])&&typeof item[1]==='string'&&item[1].length<=1024)out.outcomes.push(item);
 for(const item of newest(saved.loaded)){const d=descriptorOf(item);if(d)out.loaded.push(d);}
 for(const pair of newest(saved.offered)){
  if(typeof pair!=='string'||pair.length>4096)continue;
  let both;try{both=JSON.parse(pair);}catch{continue;}
  if(Array.isArray(both)&&both.length===2&&both.every(x=>descriptorOf(x))&&keyOf([descriptorOf(both[0]),descriptorOf(both[1])])===pair)out.offered.push(pair);
 }
 return out;
}
// An Engine refusal (code plus what the staging step knew) as an 8.4a condition, or
// 'wait', 'rebind' or null (nothing to report).
function conditionFor(fault){
 const code=fault&&typeof fault.code==='string'?fault.code:null;
 if(!code||SILENT.has(code))return null;
 if(REBIND.test(code))return 'rebind';
 const sha=typeof fault.assetSha256==='string'&&SHA.test(fault.assetSha256)?fault.assetSha256:null;
 if(WAIT_CODES.has(code)||code==='SNAPSHOT_IO'&&fault.assetMissing===true)return 'wait';
 if(code==='SNAPSHOT_IO'&&fault.storageFull===true||code==='STORAGE_FULL')return {condition:'storage-full'};
 if(code==='HASH_MISMATCH'||code==='LENGTH_MISMATCH')return sha?{condition:'asset-mismatch',assetSha256:sha}:{condition:'internal'};
 if(DECODE.has(code))return sha?{condition:'decode-failed',assetSha256:sha}:{condition:'internal'};
 if(code==='IMAGE_TIMEOUT')return {condition:'time-budget',budget:'decode'};
 if(code==='COORDINATOR_TIMEOUT'||code==='CAPTURE_TIMEOUT')return {condition:'time-budget',budget:'prepare'};
 if(code==='ASSET_PLAN_LIMIT')return {condition:'limit',bound:fault.bound};
 if(Object.hasOwn(LIMITS,code))return {condition:'limit',bound:LIMITS[code]};
 if(VALIDATION.has(code)||/^(TIMING|PROBLEM)_[A-Z0-9_]+$/.test(code))return {condition:'gate-refused',rule:typeof fault.rule==='string'?fault.rule:null};
 return {condition:'internal'};
}

function createExchangeReportHooks(writer,trusted={}){
 if(!writer||typeof writer.heartbeat!=='function'||typeof writer.prepared!=='function'||typeof writer.preparationFailed!=='function'||typeof writer.updateAvailable!=='function'||typeof writer.close!=='function')throw Error('REPORT_HOOKS_OPTIONS_INVALID');
 const nowMs=trusted.nowMs??(()=>Date.now()),setTimer=trusted.setTimeout??setTimeout,clearTimer=trusted.clearTimeout??clearTimeout;
 // Q-109: this machine's installation id (or null): a version 2 catalog's entries it
 // does not keep are never reported (no update offered, a wait on one ends).
 const installationId=typeof trusted.installationId==='string'?trusted.installationId:null;
 let clock=report.createWaitClock();
 let closed=false,catalogSequence=null,rebindRequired=false,restoring=false;
 const buffered=[];
 const waiting=new Map();   // descriptor key -> {descriptor, timer}
 const outcomes=new Map();  // descriptor key -> last outcome written ('prepared' or a failure key)
 const loaded=new Map();    // selectionId -> descriptor of the last verified preparation
 const offered=new Set();   // (loaded, newer) pairs already written
 const pending=new Set();
 function track(promise){const p=Promise.resolve(promise).catch(()=>{});pending.add(p);p.finally(()=>pending.delete(p));}
 function remember(map,key,value){if(!map.has(key)&&map.size>=MAX_TRACKED)map.delete(map.keys().next().value);map.set(key,value);}
 function engine(){return {catalogSequence,rebindRequired,waitingCount:waiting.size};}
 function beat(){if(!closed)track(writer.heartbeat(engine()));}
 // A report whose write was refused (not paired, folder gone, disk full, a failed copy)
 // is not reported: its entry is taken back, in memory and in the saved state, so the
 // next time it is seen it is written (Q-060 review: a refused write is never lost).
 function written(answer,undo){
  track(Promise.resolve(answer).then(result=>{
   if(!result||result.ok!==false)return;
   undo();
   if(!closed&&typeof writer.remember==='function')track(writer.remember());
  }));
 }
 function endWait(key){
  const entry=waiting.get(key);if(!entry)return false;
  if(entry.timer!==null)clearTimer(entry.timer);
  waiting.delete(key);clock.ended(entry.descriptor);return true;
 }
 function timeoutCheck(key){
  const entry=waiting.get(key);if(closed||!entry)return;
  if(clock.observe(entry.descriptor,nowMs())==='timeout'){const d=entry.descriptor;written(writer.preparationFailed(d,{condition:'wait-timeout'}),()=>clock.retry(d));}
 }
 function startWait(descriptor){
  const key=keyOf(descriptor),known=waiting.has(key);
  if(!known&&waiting.size>=MAX_TRACKED)return;
  if(!known)waiting.set(key,{descriptor,timer:null});
  timeoutCheck(key); // a later refusal past 15 minutes also counts (once)
  if(!known&&!clock.timedOut(descriptor)){
   // The rest of the 15 minutes since the wait began (before a restart, too).
   const entry=waiting.get(key),began=clock.startedAt(descriptor);
   const left=began===null?report.WAIT_TIMEOUT_MS:Math.min(report.WAIT_TIMEOUT_MS,Math.max(0,began+report.WAIT_TIMEOUT_MS-nowMs()));
   entry.timer=setTimer(()=>{entry.timer=null;timeoutCheck(key);},left);
   if(entry.timer&&typeof entry.timer.unref==='function')entry.timer.unref();
  }
  outcomes.delete(key);
  if(!known)beat();
 }
 function offer(subject,newer){
  if(!subject||!newer||newer.selectionId!==subject.selectionId||newer.generationSequence<=subject.generationSequence)return;
  const pair=keyOf([subject,newer]);if(offered.has(pair))return;
  if(offered.size>=MAX_TRACKED)offered.delete(offered.values().next().value);
  offered.add(pair);written(writer.updateAvailable(subject,newer),()=>offered.delete(pair));
 }
 // An accepted catalog: its sequence, the binding is good, superseded waits end, and
 // a newer generation of a prepared selection is offered.
 function catalog(receipt){
  const value=receipt&&receipt.catalog;
  if(!value||!Number.isSafeInteger(receipt.catalogSequence)||!Array.isArray(value.events))return;
  const entries=new Map();
  const scope=catalogScope(value,installationId);
  for(const event of value.events){if(!servesEvent(event,scope))continue;for(const entry of Array.isArray(event&&event.selections)?event.selections:[]){if(!keepsSelection(entry,scope))continue;const d=descriptorOf(entry);if(d)entries.set(d.selectionId,d);}}
  let changed=catalogSequence!==receipt.catalogSequence||rebindRequired;
  catalogSequence=receipt.catalogSequence;rebindRequired=false;
  // A wait ends when the catalog drops its selection or names a newer generation
  // (a current.json ahead of the catalog keeps its wait).
  for(const [key,entry] of [...waiting]){const now=entries.get(entry.descriptor.selectionId);if(!now||now.generationSequence>entry.descriptor.generationSequence)changed=endWait(key)||changed;}
  if(changed)beat();
  for(const d of loaded.values())offer(d,entries.get(d.selectionId));
 }
 function prepared(descriptor){
  const key=keyOf(descriptor),ended=endWait(key);
  remember(loaded,descriptor.selectionId,descriptor);
  if(outcomes.get(key)!=='prepared'){remember(outcomes,key,'prepared');written(writer.prepared(descriptor),()=>{if(outcomes.get(key)==='prepared')outcomes.delete(key);});}
  if(ended)beat();
 }
 function refused(descriptor,fault){
  const condition=conditionFor(fault);
  if(condition===null)return;
  if(condition==='rebind'){if(!rebindRequired){rebindRequired=true;beat();}return;}
  if(!descriptor)return;
  if(condition==='wait'){startWait(descriptor);return;}
  const key=keyOf(descriptor),ended=endWait(key);
  const failure=report.reportFailure(condition),same=canonicalExchangeJSON(failure);
  if(outcomes.get(key)!==same){remember(outcomes,key,same);written(writer.preparationFailed(descriptor,condition),()=>{if(outcomes.get(key)===same)outcomes.delete(key);});}
  if(ended)beat();
 }
 function handle(event){
  try{
   if(event.type==='catalog')catalog(event.receipt);
   else if(event.type==='selected'){const loadedNow=descriptorOf(event.descriptor)&&loaded.get(event.descriptor.selectionId);if(loadedNow)offer(loadedNow,descriptorOf(event.descriptor));}
   else if(event.type==='prepared'){const d=descriptorOf(event.descriptor);if(d)prepared(d);}
   else if(event.type==='refused')refused(descriptorOf(event.descriptor),event.fault);
  }catch{}
  // State that changed without a report (a wait began) is saved on its own.
  if(!closed&&typeof writer.remember==='function')track(writer.remember());
 }
 function saved(){return {clock:clock.snapshot(),outcomes:[...outcomes],loaded:[...loaded.values()],offered:[...offered]};}
 beat(); // at start
 let ready=Promise.resolve();
 if(typeof writer.memory==='function'&&typeof writer.keep==='function'){
  restoring=true;
  ready=Promise.resolve().then(()=>writer.memory()).catch(()=>null).then(value=>{
   if(closed)return;
   const state=restoredState(value);
   clock=report.createWaitClock(state.clock);
   for(const [key,outcome] of state.outcomes)remember(outcomes,key,outcome);
   for(const d of state.loaded)remember(loaded,d.selectionId,d);
   for(const pair of state.offered)offered.add(pair);
   writer.keep(saved);
  }).catch(()=>{}).then(()=>{
   restoring=false;
   for(const event of buffered.splice(0))if(!closed)handle(event);
  });
  track(ready);
 }
 return Object.freeze({
  // One call per thing the coordinator saw. Never throws, never waits.
  observe(event){
   if(closed||!event||typeof event!=='object')return;
   if(restoring){if(buffered.length<MAX_BUFFERED)buffered.push(event);return;}
   handle(event);
  },
  engine:()=>Object.freeze(engine()),
  writer,
  idle:async()=>{await ready;while(pending.size)await Promise.all([...pending]);await writer.idle();},
  close(){
   if(closed)return writer.close();
   closed=true;for(const key of [...waiting.keys()])endWait(key);
   return writer.close();
  },
 });
}
module.exports={createExchangeReportHooks,conditionFor};
