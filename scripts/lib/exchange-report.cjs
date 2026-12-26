'use strict';
// piraiders-engine-report/1 producer (Scheduler contract section 8, draft 0.4.3, mode B only).
// Pure: no file, network, timer or clock of its own. The caller passes `nowMs`, the
// message id and the paired key, and writes the returned bytes (Q-052 wires it).
// Messages carry no free text, names, paths or crew: every field is picked by name
// and the whole message must pass the Scheduler's report schema before it is returned.
//
// Q-069: also piraiders-engine-report/2 (the courier's docs/contract/report-2.md, contract 1.0, frozen 2026-12-02).
// Version 2 holds only the five new kinds (E-d): delivered, delivery_failed, no_space, button_map and
// courier_heartbeat; the four kinds above stay version 1, unchanged. A version 2 message has version 1's envelope
// and signing, `feedId`/`epoch` both null on a courier-only installation, is checked against the pinned
// report-2.schema.json with board-list.schema.json (E4), and is at most 131,072 bytes (E2). Each version 2 part must
// hold exactly its fields: an unknown one is refused, never dropped, so no free text can ride along.
//
// Q-073: also piraiders-engine-report/3 (the courier's docs/contract/report-3.md, contract 1.1, frozen 2026-12-02).
// Version 3 holds only `button_check` (one board's pointer checks: keys and counts, never a name): version 2's
// envelope and signing, checked against the pinned report-3.schema.json and B1 (missingCount + uncheckedCount at most
// buttonCount, no more keys than missingCount), the missing keys sorted (B2: the writer sorts), at most 16,384 bytes.
// An unknown field is refused, never dropped. Versions 1 and 2 are unchanged.
const fs=require('node:fs');
const path=require('node:path');
const crypto=require('node:crypto');
const {canonicalExchangeJSON}=require('./exchange-fingerprints.cjs');
const {NEEDS}=require('./graphics-package.cjs');
const {loadSchemas}=require('./exchange-schema-gate.cjs');
const {rewriteDefaultContains}=require('./exchange-schema-rewrite.cjs');

const REPORT_CONTRACT='piraiders-engine-report/1';
const MAX_REPORT_BYTES=16384;
const WAIT_TIMEOUT_MS=15*60*1000;
const EPOCH_ORIGIN_MS=Date.UTC(2026,10,1); // E6: whole hours since 2026-11-01T00:00Z
const MAX_EPOCH=999999,MAX_SEQUENCE=9999999999;
const UUID_V4=/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const SHA256=/^[0-9a-f]{64}$/;
const V_RULE=/^V([1-9]|1[0-9]|20)$/;
const FILE_NAME=/^r([1-9][0-9]{0,5})-s([0-9]{10})\.json$/;
const BASE32='ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
const KINDS=Object.freeze(['prepared','preparation_failed','update_available','heartbeat']);
const BOUNDS=Object.freeze(['bytes','dimensions','pixels','occurrences','assets','total_bytes']);
const SCHEMA_DIR=path.join(__dirname,'report-schemas');
const SCHEMA_ID='https://schemas.piraiders.invalid/exchange/report.schema.json';
const REPORT_CONTRACT_2='piraiders-engine-report/2';
const MAX_REPORT_2_BYTES=131072;
const KINDS_2=Object.freeze(['delivered','delivery_failed','no_space','button_map','courier_heartbeat']);
const SCHEMA_2_ID='https://schemas.piraiders.invalid/exchange/report-2.schema.json';
const BOARD_LIST_ID='https://schemas.piraiders.invalid/exchange/board-list.schema.json';
const REPORT_CONTRACT_3='piraiders-engine-report/3';
const MAX_REPORT_3_BYTES=16384;
const KINDS_3=Object.freeze(['button_check']);
const SCHEMA_3_ID='https://schemas.piraiders.invalid/exchange/report-3.schema.json';
// report-2.md › Delivery failure codes: [willRetry, whether the failure names a job].
const FAILURES_2=Object.freeze({SYNC_TIMEOUT:[true,true],CHECKSUM_MISMATCH:[true,true],FOLDER_MISSING:[true,true],FOLDER_NOT_WRITABLE:[true,true],
 FILE_IN_USE:[true,true],NO_SPACE:[true,true],SEVERAL_FILES:[false,false],NOT_TAKEN:[false,false],INTERNAL_ERROR:[true,true]});

function fail(code){throw Error(code);}
function isInstallationId(value){return typeof value==='string'&&UUID_V4.test(value);}
function isCounter(epoch,sequence){return Number.isSafeInteger(epoch)&&epoch>=1&&epoch<=MAX_EPOCH&&Number.isSafeInteger(sequence)&&sequence>=1&&sequence<=MAX_SEQUENCE;}

// 8.2: RFC 4648 base32, upper case, no padding, 52 characters for 32 bytes; spaces and
// dashes ignored, lower case accepted. The 4 bits past the 32 bytes must be zero.
function decodePairingCode(code){
 if(typeof code!=='string'||code.length>256)fail('REPORT_PAIRING_CODE_INVALID');
 const text=code.replace(/[\s-]/g,'').toUpperCase();
 if(text.length!==52)fail('REPORT_PAIRING_CODE_INVALID');
 let bits=0,value=0;const out=[];
 for(const character of text){
  const index=BASE32.indexOf(character);if(index<0)fail('REPORT_PAIRING_CODE_INVALID');
  value=(value<<5)|index;bits+=5;
  if(bits>=8){bits-=8;out.push((value>>bits)&0xff);value&=(1<<bits)-1;}
 }
 if(out.length!==32||value!==0)fail('REPORT_PAIRING_CODE_INVALID');
 return Buffer.from(out);
}
function pairedKey(key){
 if(!key||typeof key!=='object'||typeof key.keyId!=='string'||!/^k[0-9]{1,4}$/.test(key.keyId)||!Buffer.isBuffer(key.secret)||key.secret.length!==32)fail('REPORT_NOT_PAIRED');
 return key;
}

function reportFileName(reportEpoch,reportSequence){
 if(!isCounter(reportEpoch,reportSequence))fail('REPORT_COUNTER_INVALID');
 return 'r'+reportEpoch+'-s'+String(reportSequence).padStart(10,'0')+'.json';
}
function parseReportFileName(name){
 const match=typeof name==='string'?FILE_NAME.exec(name):null;if(!match)return null;
 const reportEpoch=Number(match[1]),reportSequence=Number(match[2]);
 return isCounter(reportEpoch,reportSequence)?{reportEpoch,reportSequence}:null;
}

// E6: a lost counter restarts at the larger of (the leaf's highest epoch + 1) and
// (whole hours since 2026-11-01T00:00Z, capped at 999,999); never an epoch already used.
function recoverReportEpoch({leafNames=[],nowMs}={}){
 if(!Number.isFinite(nowMs)||!Array.isArray(leafNames))fail('REPORT_COUNTER_INVALID');
 let highest=0;for(const name of leafNames){const parsed=parseReportFileName(name);if(parsed&&parsed.reportEpoch>highest)highest=parsed.reportEpoch;}
 const hours=Math.min(MAX_EPOCH,Math.max(0,Math.floor((nowMs-EPOCH_ORIGIN_MS)/3600000)));
 const epoch=Math.max(highest+1,hours,1);
 if(epoch>MAX_EPOCH)fail('REPORT_COUNTER_EXHAUSTED');
 return epoch;
}
// The next counter after the last one written (`last.reportSequence` 0 = a new epoch).
function nextReportCounter(last){
 if(!last||!Number.isSafeInteger(last.reportEpoch)||last.reportEpoch<1||last.reportEpoch>MAX_EPOCH||!Number.isSafeInteger(last.reportSequence)||last.reportSequence<0||last.reportSequence>MAX_SEQUENCE)fail('REPORT_COUNTER_INVALID');
 if(last.reportSequence<MAX_SEQUENCE)return {reportEpoch:last.reportEpoch,reportSequence:last.reportSequence+1};
 if(last.reportEpoch>=MAX_EPOCH)fail('REPORT_COUNTER_EXHAUSTED');
 return {reportEpoch:last.reportEpoch+1,reportSequence:1};
}

// observedAt: the instant with the PC's own offset, milliseconds kept (diagnostic only).
function observedAtFrom(nowMs,offsetMinutes){
 if(!Number.isFinite(nowMs)||!Number.isInteger(offsetMinutes)||Math.abs(offsetMinutes)>18*60)fail('REPORT_TIME_INVALID');
 const local=new Date(Math.trunc(nowMs)+offsetMinutes*60000).toISOString().slice(0,23);
 const sign=offsetMinutes<0?'-':'+',abs=Math.abs(offsetMinutes);
 return local+sign+String(Math.floor(abs/60)).padStart(2,'0')+':'+String(abs%60).padStart(2,'0');
}

// 8.4a, the Engine's closed failure map. Unknown conditions and details that do not fit
// their code become INTERNAL_ERROR with a null detail: no free text ever travels.
function reportFailure(condition){
 const kind=condition&&typeof condition==='object'?condition.condition:undefined;
 const retry=Boolean(condition&&condition.willRetry===true);
 const sha=condition&&typeof condition.assetSha256==='string'&&SHA256.test(condition.assetSha256)?condition.assetSha256:null;
 const make=(code,detail,willRetry=retry)=>Object.freeze({code,detail,willRetry});
 switch(kind){
  case 'wait-timeout':return make('TIMEOUT',null,true);
  case 'manifest-gone':return make('MANIFEST_MISSING',null);
  case 'manifest-mismatch':return make('MANIFEST_MISMATCH',null);
  case 'asset-missing':return sha?make('ASSET_MISSING',sha):make('INTERNAL_ERROR',null);
  case 'asset-mismatch':return sha?make('ASSET_MISMATCH',sha):make('INTERNAL_ERROR',null);
  case 'decode-failed':return sha?make('DECODE_FAILED',sha):make('INTERNAL_ERROR',null);
  case 'gate-refused':return make('VALIDATION_FAILED',typeof condition.rule==='string'&&V_RULE.test(condition.rule)?condition.rule:null);
  case 'limit':return BOUNDS.includes(condition.bound)?make('LIMIT_EXCEEDED',condition.bound):make('INTERNAL_ERROR',null);
  case 'time-budget':return condition.budget==='decode'||condition.budget==='prepare'?make('LIMIT_EXCEEDED',condition.budget+'_time'):make('INTERNAL_ERROR',null);
  case 'storage-full':return make('STORAGE_FULL',null);
  default:return make('INTERNAL_ERROR',null);
 }
}

function descriptorOf(value){
 if(!value||typeof value!=='object')fail('REPORT_INVALID');
 return {selectionId:value.selectionId,generation:value.generation,generationSequence:value.generationSequence,manifestSha256:value.manifestSha256,playbackFingerprint:value.playbackFingerprint};
}
// E4: one wait clock per descriptor. `observe` answers 'timeout' exactly once, the first
// time it is called 15 minutes or more after the wait began; 'waiting' otherwise.
// The state is plain JSON so the journal can keep it.
function descriptorKey(descriptor){const fields=descriptorOf(descriptor);try{return canonicalExchangeJSON(fields);}catch{return fail('REPORT_INVALID');}}
// Each record keeps its newest WAIT_CLOCK_LIMIT descriptors (Q-060: the state is saved).
const WAIT_CLOCK_LIMIT=256;
function bounded(record,key,value){
 if(!(key in record)){const keys=Object.keys(record);for(let i=0;i<=keys.length-WAIT_CLOCK_LIMIT;i++)delete record[keys[i]];}
 record[key]=value;
}
function createWaitClock(state={started:{},timedOut:{}}){
 const started=Object.create(null),timedOut=Object.create(null);
 for(const [key,value] of Object.entries(state.started||{}))bounded(started,key,value);
 for(const [key,value] of Object.entries(state.timedOut||{}))bounded(timedOut,key,value);
 return Object.freeze({
  observe(descriptor,nowMs){
   if(!Number.isFinite(nowMs))fail('REPORT_TIME_INVALID');
   const key=descriptorKey(descriptor);if(timedOut[key])return 'waiting';
   if(!(key in started))bounded(started,key,nowMs);
   if(nowMs-started[key]>=WAIT_TIMEOUT_MS){bounded(timedOut,key,true);return 'timeout';}
   return 'waiting';
  },
  // When this descriptor's wait began (ms), or null.
  startedAt(descriptor){const key=descriptorKey(descriptor);return key in started?started[key]:null;},
  timedOut(descriptor){return timedOut[descriptorKey(descriptor)]===true;},
  // The TIMEOUT was not written after all: the next observe past 15 minutes answers it again.
  retry(descriptor){delete timedOut[descriptorKey(descriptor)];},
  ended(descriptor){delete started[descriptorKey(descriptor)];},
  snapshot(){return {started:{...started},timedOut:{...timedOut}};},
 });
}

let validator=null;
function reportValidator(){
 if(validator)return validator;
 const provenance=JSON.parse(fs.readFileSync(path.join(SCHEMA_DIR,'provenance.json'),'utf8'));
 const record=provenance.schemas&&provenance.schemas[0],bytes=fs.readFileSync(path.join(SCHEMA_DIR,'report.schema.json'));
 if(provenance.contract!==REPORT_CONTRACT||!record||record.id!==SCHEMA_ID||bytes.length!==record.bytes||crypto.createHash('sha256').update(bytes).digest('hex')!==record.sourceSha256)fail('REPORT_SCHEMA_MISMATCH');
 const schema=JSON.parse(bytes);if(schema.$id!==SCHEMA_ID)fail('REPORT_SCHEMA_MISMATCH');
 const Ajv2020=require('ajv/dist/2020'),addFormats=require('ajv-formats');
 const ajv=new Ajv2020({strictSchema:true,strictTypes:false,strictTuples:false,allErrors:false,ownProperties:true,coerceTypes:false,useDefaults:false,removeAdditional:false,validateFormats:true});
 ajv.addKeyword({keyword:'x-contract',schemaType:'string',valid:true});
 addFormats(ajv,{mode:'full',formats:['date-time']});
 ajv.addSchema(rewriteDefaultContains(loadSchemas().selection).schema);ajv.addSchema(schema);
 const validate=ajv.getSchema(SCHEMA_ID);if(typeof validate!=='function')fail('REPORT_SCHEMA_MISMATCH');
 validator=validate;return validator;
}
function validateReport(message){let validate;try{validate=reportValidator();}catch(error){fail(error&&error.message==='REPORT_SCHEMA_MISMATCH'?error.message:'REPORT_SCHEMA_UNAVAILABLE');}try{return validate(message)===true;}catch{return false;}}

// Version 2's validator: report-2.schema.json, whose button and file names $ref board-list.schema.json (E4). Both are
// the courier's frozen 1.0 bytes, pinned in provenance-2.json; any other byte is REPORT_SCHEMA_MISMATCH.
let validator2=null;
function reportValidator2(){
 if(validator2)return validator2;
 const provenance=JSON.parse(fs.readFileSync(path.join(SCHEMA_DIR,'provenance-2.json'),'utf8'));
 if(provenance.contract!==REPORT_CONTRACT_2||!Array.isArray(provenance.schemas))fail('REPORT_SCHEMA_MISMATCH');
 const load=(file,id,contract)=>{
  const record=provenance.schemas.find(item=>item&&item.file===file),bytes=fs.readFileSync(path.join(SCHEMA_DIR,file));
  if(!record||record.id!==id||record.contract!==contract||bytes.length!==record.bytes||crypto.createHash('sha256').update(bytes).digest('hex')!==record.sourceSha256)fail('REPORT_SCHEMA_MISMATCH');
  const schema=JSON.parse(bytes);if(schema.$id!==id||schema['x-contract']!==contract)fail('REPORT_SCHEMA_MISMATCH');
  return schema;
 };
 const report2=load('report-2.schema.json',SCHEMA_2_ID,REPORT_CONTRACT_2),boardList=load('board-list.schema.json',BOARD_LIST_ID,'piraiders-board-list/1');
 const Ajv2020=require('ajv/dist/2020'),addFormats=require('ajv-formats');
 const ajv=new Ajv2020({strictSchema:true,strictTypes:false,strictTuples:false,allErrors:false,ownProperties:true,coerceTypes:false,useDefaults:false,removeAdditional:false,validateFormats:true});
 ajv.addKeyword({keyword:'x-contract',schemaType:'string',valid:true});
 addFormats(ajv,{mode:'full',formats:['date-time']});
 ajv.addSchema(boardList);ajv.addSchema(report2);
 const validate=ajv.getSchema(SCHEMA_2_ID);if(typeof validate!=='function')fail('REPORT_SCHEMA_MISMATCH');
 validator2=validate;return validator2;
}
function validateReport2(message){let validate;try{validate=reportValidator2();}catch(error){fail(error&&error.message==='REPORT_SCHEMA_MISMATCH'?error.message:'REPORT_SCHEMA_UNAVAILABLE');}try{return validate(message)===true;}catch{return false;}}

// report-2.md's closed failure table. Any other code (a thrown error, an unknown condition) is INTERNAL_ERROR.
function deliveryFailure(code){
 const known=typeof code==='string'&&Object.hasOwn(FAILURES_2,code)?code:'INTERNAL_ERROR';
 return Object.freeze({code:known,willRetry:FAILURES_2[known][0],namesJob:FAILURES_2[known][1]});
}
// Exactly these own fields, nothing else (an array, or a hidden extra field, has a key not asked for): a version 2 part never drops an unknown field, it refuses it.
// Read from the descriptors, so no getter runs (an accessor reads as undefined, which the schema refuses).
function exact(value,keys){
 if(!value||typeof value!=='object'||![Object.prototype,null].includes(Object.getPrototypeOf(value)))fail('REPORT_INVALID');
 const descriptors=Object.getOwnPropertyDescriptors(value),names=Reflect.ownKeys(descriptors);
 if(names.length!==keys.length||!names.every(name=>typeof name==='string'&&keys.includes(name)))fail('REPORT_INVALID');
 const out={};for(const name of keys)out[name]=descriptors[name].value;return out;
}
function list(value,max){if(!Array.isArray(value)||value.length>max)fail('REPORT_INVALID');return Array.from(value);}
const DELIVERY=Object.freeze(['boardKey','listSequence','fileKey','version','job']);
function part2(input){
 switch(input.kind){
  case 'delivered':return {delivery:exact(input.delivery,[...DELIVERY,'size','md5'])};
  case 'delivery_failed':return {delivery:exact(input.delivery,DELIVERY),deliveryFailure:exact(input.deliveryFailure,['code','willRetry'])};
  case 'no_space':return {space:exact(input.space,['job','neededBytes','freeBytes'])};
  case 'button_map':{const map=exact(input.buttonMap,['boardKey','buttons']);return {buttonMap:{boardKey:map.boardKey,buttons:list(map.buttons,100).map(button=>exact(button,['buttonKey','buttonName','fileName']))}};}
  case 'courier_heartbeat':{
   const state=exact(input.courier,['paused','boards','jobs']);
   const boards=list(state.boards,8).map(board=>exact(board,['boardKey','listSequence'])),jobs=list(state.jobs,8).map(job=>exact(job,['job','state','waitingCount','folderFreeBytes']));
   // D6: each board and each job at most once (a rule the schema can't express).
   if(new Set(boards.map(board=>board.boardKey)).size!==boards.length||new Set(jobs.map(job=>job.job)).size!==jobs.length)fail('REPORT_INVALID');
   return {courier:{paused:state.paused,boards,jobs}};
  }
  default:return fail('REPORT_INVALID');
 }
}
function buildReport2(input,paired){
 const message={contractVersion:REPORT_CONTRACT_2,messageId:input.messageId,installationId:input.installationId,reportEpoch:input.reportEpoch,reportSequence:input.reportSequence,
  observedAt:input.observedAt,engineVersion:input.engineVersion,feedId:input.feedId,epoch:input.epoch,kind:input.kind,...part2(input)};
 let mac;try{mac=macOf(message,paired.secret);}catch{fail('REPORT_INVALID');}
 message.auth={alg:'HMAC-SHA256',keyId:paired.keyId,mac};
 if(!validateReport2(message))fail('REPORT_INVALID');
 const bytes=Buffer.from(JSON.stringify(message,null,2)+'\n','utf8');
 if(bytes.length>MAX_REPORT_2_BYTES)fail('REPORT_TOO_LARGE');
 return Object.freeze({message:deepFreeze(message),bytes,fileName:reportFileName(message.reportEpoch,message.reportSequence)});
}

// Version 3's validator: report-3.schema.json on its own (it refers to no other schema), the courier's frozen 1.1
// bytes pinned in provenance-3.json; any other byte is REPORT_SCHEMA_MISMATCH.
let validator3=null;
function reportValidator3(){
 if(validator3)return validator3;
 const provenance=JSON.parse(fs.readFileSync(path.join(SCHEMA_DIR,'provenance-3.json'),'utf8'));
 if(provenance.contract!==REPORT_CONTRACT_3||!Array.isArray(provenance.schemas)||provenance.schemas.length!==1)fail('REPORT_SCHEMA_MISMATCH');
 const record=provenance.schemas[0],bytes=fs.readFileSync(path.join(SCHEMA_DIR,'report-3.schema.json'));
 if(!record||record.file!=='report-3.schema.json'||record.id!==SCHEMA_3_ID||record.contract!==REPORT_CONTRACT_3||bytes.length!==record.bytes||crypto.createHash('sha256').update(bytes).digest('hex')!==record.sourceSha256)fail('REPORT_SCHEMA_MISMATCH');
 const schema=JSON.parse(bytes);if(schema.$id!==SCHEMA_3_ID||schema['x-contract']!==REPORT_CONTRACT_3)fail('REPORT_SCHEMA_MISMATCH');
 const Ajv2020=require('ajv/dist/2020'),addFormats=require('ajv-formats');
 const ajv=new Ajv2020({strictSchema:true,strictTypes:false,strictTuples:false,allErrors:false,ownProperties:true,coerceTypes:false,useDefaults:false,removeAdditional:false,validateFormats:true});
 ajv.addKeyword({keyword:'x-contract',schemaType:'string',valid:true});
 addFormats(ajv,{mode:'full',formats:['date-time']});
 ajv.addSchema(schema);
 const validate=ajv.getSchema(SCHEMA_3_ID);if(typeof validate!=='function')fail('REPORT_SCHEMA_MISMATCH');
 validator3=validate;return validator3;
}
function validateReport3(message){let validate;try{validate=reportValidator3();}catch(error){fail(error&&error.message==='REPORT_SCHEMA_MISMATCH'?error.message:'REPORT_SCHEMA_UNAVAILABLE');}try{return validate(message)===true;}catch{return false;}}
// A button check exactly as version 3 holds it: its own fields only, the missing keys copied and sorted by code unit
// (B2: the writer sorts), and B1, which the schema can't express. Anything else is REPORT_INVALID.
function buttonCheckPart(value){
 const check=exact(value,['boardKey','buttonCount','missingCount','uncheckedCount','missing']);
 const missing=list(check.missing,100);
 if(!missing.every(key=>typeof key==='string')||![check.buttonCount,check.missingCount,check.uncheckedCount].every(Number.isSafeInteger))fail('REPORT_INVALID');
 missing.sort((a,b)=>a<b?-1:a>b?1:0);
 if(check.missingCount+check.uncheckedCount>check.buttonCount||missing.length>check.missingCount)fail('REPORT_INVALID');
 return {boardKey:check.boardKey,buttonCount:check.buttonCount,missingCount:check.missingCount,uncheckedCount:check.uncheckedCount,missing};
}
function buildReport3(input,paired){
 const message={contractVersion:REPORT_CONTRACT_3,messageId:input.messageId,installationId:input.installationId,reportEpoch:input.reportEpoch,reportSequence:input.reportSequence,
  observedAt:input.observedAt,engineVersion:input.engineVersion,feedId:input.feedId,epoch:input.epoch,kind:input.kind,buttonCheck:buttonCheckPart(input.buttonCheck)};
 let mac;try{mac=macOf(message,paired.secret);}catch{fail('REPORT_INVALID');}
 message.auth={alg:'HMAC-SHA256',keyId:paired.keyId,mac};
 if(!validateReport3(message))fail('REPORT_INVALID');
 const bytes=Buffer.from(JSON.stringify(message,null,2)+'\n','utf8');
 if(bytes.length>MAX_REPORT_3_BYTES)fail('REPORT_TOO_LARGE');
 return Object.freeze({message:deepFreeze(message),bytes,fileName:reportFileName(message.reportEpoch,message.reportSequence)});
}

function macOf(unsigned,secret){return crypto.createHmac('sha256',secret).update(canonicalExchangeJSON(unsigned),'utf8').digest('hex');}

// Builds, signs, checks and serializes one message (version 1, version 2 for its five kinds, version 3 for button_check). Returns {message, bytes, fileName}.
function buildReport(input,key){
 if(!input||typeof input!=='object')fail('REPORT_INVALID');
 if(!isInstallationId(input.installationId))fail('REPORT_INSTALLATION_INVALID');
 const paired=pairedKey(key);
 if(!KINDS.includes(input.kind)&&!KINDS_2.includes(input.kind)&&!KINDS_3.includes(input.kind))fail('REPORT_INVALID');
 if(!isCounter(input.reportEpoch,input.reportSequence))fail('REPORT_COUNTER_INVALID');
 if(KINDS_2.includes(input.kind))return buildReport2(input,paired);
 if(KINDS_3.includes(input.kind))return buildReport3(input,paired);
 const message={contractVersion:REPORT_CONTRACT,messageId:input.messageId,installationId:input.installationId,reportEpoch:input.reportEpoch,reportSequence:input.reportSequence,
  observedAt:input.observedAt,engineVersion:input.engineVersion,feedId:input.feedId,epoch:input.epoch,kind:input.kind};
 if(input.kind!=='heartbeat')message.subject=descriptorOf(input.subject);
 if(input.kind==='preparation_failed'){const failure=input.failure;if(!failure||typeof failure!=='object')fail('REPORT_INVALID');message.failure={code:failure.code,detail:failure.detail,willRetry:failure.willRetry};}
 if(input.kind==='update_available')message.available=descriptorOf(input.available);
 if(input.kind==='heartbeat'){const engine=input.engine;if(!engine||typeof engine!=='object')fail('REPORT_INVALID');message.engine={catalogSequence:engine.catalogSequence,rebindRequired:engine.rebindRequired,waitingCount:engine.waitingCount};}
 let mac;try{mac=macOf(message,paired.secret);}catch{fail('REPORT_INVALID');}
 message.auth={alg:'HMAC-SHA256',keyId:paired.keyId,mac};
 if(!validateReport(message))fail('REPORT_INVALID');
 const bytes=Buffer.from(JSON.stringify(message,null,2)+'\n','utf8');
 if(bytes.length>MAX_REPORT_BYTES)fail('REPORT_TOO_LARGE');
 return Object.freeze({message:deepFreeze(message),bytes,fileName:reportFileName(message.reportEpoch,message.reportSequence)});
}
// Q-110: the capabilities file (EVENT_CATALOG_2.md section 5, Q-080 section 6): which catalog versions this Engine
// reads, signed exactly as a report (HMAC-SHA256 over JCS of the rest), and (GRAPHICS_1.md section 8) which graphics it
// plays. The Scheduler sends no graphics lineup to a PC without `graphics`. No names, paths or free text.
const CAPABILITIES_CONTRACT='piraiders-engine-capabilities/1';
const GRAPHICS=Object.freeze({contracts:['piraiders-graphics/1','piraiders-graphics/2'],packages:[1],needs:NEEDS});
const copyOf=value=>JSON.parse(JSON.stringify(value));
const MAX_CAPABILITIES_BYTES=4096;
const CATALOG_CONTRACT=/^piraiders-(?:event-catalog|videos)\/[1-9][0-9]{0,2}$/;
const ENGINE_VERSION=/^[0-9A-Za-z][0-9A-Za-z.+-]{0,39}$/;
const STAMP=/^[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}(\.[0-9]{1,3})?(Z|[+-][0-9]{2}:[0-9]{2})$/;
const CAPABILITIES_SCHEMA_ID='https://schemas.piraiders.invalid/exchange/engine-capabilities-1.schema.json';
let capabilitiesValidator=null;
function validateCapabilities(message){
 if(!capabilitiesValidator){
  let schema;try{schema=JSON.parse(fs.readFileSync(path.join(SCHEMA_DIR,'capabilities.schema.json'),'utf8'));}catch{fail('REPORT_SCHEMA_UNAVAILABLE');}
  if(schema.$id!==CAPABILITIES_SCHEMA_ID||schema['x-contract']!==CAPABILITIES_CONTRACT)fail('REPORT_SCHEMA_MISMATCH');
  const Ajv2020=require('ajv/dist/2020'),addFormats=require('ajv-formats');
  const ajv=new Ajv2020({strictSchema:true,strictTypes:false,strictTuples:false,allErrors:false,ownProperties:true,coerceTypes:false,useDefaults:false,removeAdditional:false,validateFormats:true});
  ajv.addKeyword({keyword:'x-contract',schemaType:'string',valid:true});
  addFormats(ajv,{mode:'full',formats:['date-time']});
  capabilitiesValidator=ajv.compile(schema);
 }
 try{return capabilitiesValidator(message)===true;}catch{return false;}
}
function buildCapabilities(input,key){
 if(!input||typeof input!=='object')fail('REPORT_INVALID');
 if(!isInstallationId(input.installationId))fail('REPORT_INSTALLATION_INVALID');
 const paired=pairedKey(key),catalogs=input.catalogs;
 if(typeof input.engineVersion!=='string'||!ENGINE_VERSION.test(input.engineVersion)||typeof input.writtenAt!=='string'||!STAMP.test(input.writtenAt)||Number.isNaN(Date.parse(input.writtenAt)))fail('REPORT_INVALID');
 if(!Array.isArray(catalogs)||catalogs.length<1||catalogs.length>8||new Set(catalogs).size!==catalogs.length||!catalogs.every(c=>typeof c==='string'&&CATALOG_CONTRACT.test(c)))fail('REPORT_INVALID');
 const message={contractVersion:CAPABILITIES_CONTRACT,installationId:input.installationId,engineVersion:input.engineVersion,writtenAt:input.writtenAt,catalogs:[...catalogs],graphics:copyOf(GRAPHICS)};
 let mac;try{mac=macOf(message,paired.secret);}catch{fail('REPORT_INVALID');}
 message.auth={alg:'HMAC-SHA256',keyId:paired.keyId,mac};
 if(!validateCapabilities(message))fail('REPORT_INVALID');
 const bytes=Buffer.from(JSON.stringify(message,null,2)+'\n','utf8');
 if(bytes.length>MAX_CAPABILITIES_BYTES)fail('REPORT_TOO_LARGE');
 return Object.freeze({message:deepFreeze(message),bytes});
}
function deepFreeze(value){if(value&&typeof value==='object'){for(const item of Object.values(value))deepFreeze(item);Object.freeze(value);}return value;}

module.exports={CAPABILITIES_CONTRACT,buildCapabilities,validateCapabilities,MAX_CAPABILITIES_BYTES,REPORT_CONTRACT,REPORT_CONTRACT_2,MAX_REPORT_2_BYTES,KINDS_2,REPORT_CONTRACT_3,MAX_REPORT_3_BYTES,KINDS_3,buttonCheckPart,validateReport3,deliveryFailure,validateReport2,MAX_REPORT_BYTES,WAIT_TIMEOUT_MS,WAIT_CLOCK_LIMIT,decodePairingCode,isInstallationId,reportFileName,parseReportFileName,recoverReportEpoch,nextReportCounter,observedAtFrom,reportFailure,createWaitClock,validateReport,buildReport};
