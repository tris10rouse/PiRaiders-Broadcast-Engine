'use strict';
// piraiders-engine-report/1 producer (Scheduler contract section 8, draft 0.4.3, mode B only).
// Pure: no file, network, timer or clock of its own. The caller passes `nowMs`, the
// message id and the paired key, and writes the returned bytes (Q-052 wires it).
// Messages carry no free text, names, paths or crew: every field is picked by name
// and the whole message must pass the Scheduler's report schema before it is returned.
const fs=require('node:fs');
const path=require('node:path');
const crypto=require('node:crypto');
const {canonicalExchangeJSON}=require('./exchange-fingerprints.cjs');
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

function macOf(unsigned,secret){return crypto.createHmac('sha256',secret).update(canonicalExchangeJSON(unsigned),'utf8').digest('hex');}

// Builds, signs, checks and serializes one message. Returns {message, bytes, fileName}.
function buildReport(input,key){
 if(!input||typeof input!=='object')fail('REPORT_INVALID');
 if(!isInstallationId(input.installationId))fail('REPORT_INSTALLATION_INVALID');
 const paired=pairedKey(key);
 if(!KINDS.includes(input.kind))fail('REPORT_INVALID');
 if(!isCounter(input.reportEpoch,input.reportSequence))fail('REPORT_COUNTER_INVALID');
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
function deepFreeze(value){if(value&&typeof value==='object'){for(const item of Object.values(value))deepFreeze(item);Object.freeze(value);}return value;}

module.exports={REPORT_CONTRACT,MAX_REPORT_BYTES,WAIT_TIMEOUT_MS,WAIT_CLOCK_LIMIT,decodePairingCode,isInstallationId,reportFileName,parseReportFileName,recoverReportEpoch,nextReportCounter,observedAtFrom,reportFailure,createWaitClock,validateReport,buildReport};
