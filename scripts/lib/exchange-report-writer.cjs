'use strict';
// Q-054: the report writer for the Scheduler (contract section 8, mode B). It owns the
// paired key, the report counter, the write into the leaf, the 14-day clean-up and the
// heartbeat timer. The messages themselves come from exchange-report.cjs (Q-051).
//
// - The leaf is the machine file's `source.reports.folder` (`From Engine/<installationId>`);
//   its name is the installationId (E7). Files go into its `reports/` folder (8.1).
// - The state directory is private and local: `pairing.json` (key id and the 32 key
//   bytes) and `counter.json` (the last report epoch and sequence). The key is never
//   returned, shown, logged or put in an answer; answers carry fixed codes only.
// - The counter is saved before its file is written, so a crash never reuses a number;
//   a lost counter is recovered by E6 from the leaf's file names and the clock.
// - Each file is written whole to a local temporary name in the state directory, then
//   copied into the leaf without replacing anything (on Windows Drive for desktop is its
//   own drive, so the move is a copy; R2's grace covers a copy Drive sees early, E8).
//   Q-071: a copy that fails midway removes what it wrote under the report name (only a shorter
//   start of its own bytes), so the counter never moves past a cut-off file; all its bytes there
//   means written; a cut-off file it cannot remove adds `leftover: REPORT_CUT_OFF_LEFT` to the answer.
// - Clean-up deletes report files (by name) older than 14 days, always keeping the newest.
// - Heartbeat: at start, whenever an engine field changes, otherwise every 15 minutes.
// - Q-060: `reported.json` beside the counter keeps what the hooks already reported (their
//   wait clock and last outcome per descriptor), so a restart sends nothing twice. Once
//   the hooks call `keep(source)`, it is saved before each report file, like the counter,
//   and by `remember()` when only that state changed. It names no path and no key.
// - Q-070: version 2 (the courier's report-2.md, contract 1.0) through this same instance, queue, counter
//   and leaf (E1, E-c): delivered, deliveryFailed, noSpace, buttonMap and courierHeartbeat, for the Engine's
//   courier module. Its memory (E-b) is its own file, `courier.json`, keyed by module and installation, never by
//   feedId/epoch, so a feed change keeps it and the hooks' `reported.json` is never touched: E-f's "a list was
//   received" flag, D3's last outcome per (board, file, version), no_space's neededBytes per job and the last
//   courier heartbeat sent. Saved after its report file is in the leaf: a crash in between sends one repeat,
//   which D3 says the Scheduler never counts, rather than losing a delivery.
// - E-f: before boardListReceived() nothing version 2 is written but courier_heartbeat (REPORT_NO_BOARD_LIST).
// - Q-073: version 3 (the courier's report-3.md, contract 1.1): buttonCheck(), one board's pointer checks, through the
//   same queue, counter and leaf, written when its counts or missing keys differ from the last written for that board,
//   or when that one is RESEND_MS (23 hours) old or more, or the clock is now before it (B3: at least once every 24
//   hours; the courier module asks at every pass, so 23 hours keeps the gap under 24, as the courier's own writer).
//   B3's "at start": the first check for each board after this writer starts is written even when unchanged (once
//   per board per process, kept only once it is in the leaf); then the change and 23-hour rules. courier.json keeps
//   the last check and its time per board (E-b) for those rules across restarts; nothing before the module's first
//   board list (REPORT_NO_BOARD_LIST); a check that was not written is not remembered. Same as the courier's C-027.
// - Q-110: `capabilities.json` in the leaf itself (EVENT_CATALOG_2.md section 5): the catalog versions this Engine reads,
//   signed with the pairing key exactly as a report. Written whole to a local temporary name in the state directory
//   (never in the synced leaf, R-176 8.1), then moved over the old file: a rename where the two share a volume (one
//   step for a reader), a copy where they do not (Drive for desktop is its own drive letter, E8; a reader that sees a
//   cut-off copy fails its mac and ignores it, and the write is tried again with the next heartbeat). Written once per
//   process and key: with the first heartbeat, after a new pairing, and with each heartbeat after a failed write (or a
//   key changed under it). Never without a paired key. Deleted mid-run, it comes back at the next start or pairing.
const fsModule=require('node:fs');
const path=require('node:path');
const crypto=require('node:crypto');
const report=require('./exchange-report.cjs');
const {canonicalExchangeJSON}=require('./exchange-fingerprints.cjs');
const {CATALOG_VERSIONS}=require('./exchange-metadata-reader.cjs');
// What this Engine reads besides the event catalog: the Scheduler sends videos only to one that says so (VIDEOS_1.md section 6).
const READS=Object.freeze([...CATALOG_VERSIONS,'piraiders-videos/1']);

const HEARTBEAT_MS=15*60*1000;
const KEEP_MS=14*24*60*60*1000;
const KEY_ID=/^k[0-9]{1,4}$/;
const UUID=/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const CAPABILITIES='capabilities.json';
const CAPABILITIES_TEMP=/^\.capabilities\.json-[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\.tmp$/;
const {readPairedSystems,systemOfCode}=require('./paired-systems.cjs');
const PAIRED_LIST_MS=5000;
const PAIRING='pairing.json',COUNTER='counter.json',MEMORY='reported.json',REPORTS='reports',COURIER='courier.json';
const COURIER_MODULE='courier',OUTCOME_LIMIT=4096;
// B3: a check unchanged for this long is written again; the per-board memory keeps at most CHECKED_BOARDS boards.
const RESEND_MS=23*60*60*1000,CHECKED_BOARDS=64,BOARD_KEY=/^BD[0-9]{4,8}$/,MAX_SHAPE=4096;
// D3's memory: `<boardKey>|<fileKey>|<version>` → `d:<job>[,<job>…]` (the jobs it was delivered for since the last
// failure; `null` for none) or `f:<code>` (the failure sent last).
const OUTCOME_KEY=/^BD[0-9]{4,8}\|[A-Z]{2}[0-9]{4,8}(?:-[A-Z0-9]{1,8})?\|[1-9][0-9]{0,9}$/,OUTCOME_TOKEN=/^(?:d:[a-z_]{1,20}(?:,[a-z_]{1,20}){0,4}|f:[A-Z_]{1,32})$/;
const JOBS=Object.freeze(['hype_videos','game_night_stills','logos','school_colours']);
// A throwaway envelope and key: each version 2 part is built and checked when it is asked for, before it can touch
// the queue, the counter or the memory. Nothing built with them is written.
const PROBE_KEY=Object.freeze({keyId:'k0',secret:Buffer.alloc(32)});
const PROBE={messageId:'00000000-0000-4000-8000-000000000000',installationId:'00000000-0000-4000-8000-000000000000',reportEpoch:1,reportSequence:1,observedAt:'2026-11-01T00:00:00.000+00:00'};
const MAX_STATE_BYTES=4096,MAX_MEMORY_BYTES=1024*1024,MAX_LEAF_NAMES=100000;

function fault(code){return Object.assign(Error(code),{code});}
function codeOf(error,fallback){const code=error&&(error.code||error.message);return typeof code==='string'&&/^REPORT_[A-Z0-9_]+$/.test(code)?code:error&&error.code==='ENOSPC'?'REPORT_STORAGE_FULL':fallback;}
function plain(value,keys){
 if(!value||typeof value!=='object'||Array.isArray(value)||![Object.prototype,null].includes(Object.getPrototypeOf(value)))return false;
 const d=Object.getOwnPropertyDescriptors(value),names=Reflect.ownKeys(d);
 return names.every(k=>typeof k==='string'&&keys.includes(k)&&d[k].enumerable&&Object.hasOwn(d[k],'value'));
}
function freshCourier(){return {listReceived:false,outcomes:{},space:{},heartbeat:null,checks:{}};}
// The courier module's saved state, or a fresh one if it is missing, unreadable or another installation's.
function courierFrom(saved,installationId){
 const fresh=freshCourier();
 if(!plain(saved,['installationId','module','state'])||saved.installationId!==installationId||saved.module!==COURIER_MODULE)return fresh;
 const state=saved.state;
 if(!plain(state,['listReceived','outcomes','space','heartbeat','checks']))return fresh;
 const out=freshCourier();
 out.listReceived=state.listReceived===true;
 if(state.outcomes&&typeof state.outcomes==='object')for(const [key,token] of Object.entries(state.outcomes).slice(-OUTCOME_LIMIT))if(OUTCOME_KEY.test(key)&&typeof token==='string'&&OUTCOME_TOKEN.test(token))out.outcomes[key]=token;
 if(plain(state.space,JOBS))for(const [job,bytes] of Object.entries(state.space))if(Number.isSafeInteger(bytes)&&bytes>=0)out.space[job]=bytes;
 out.heartbeat=typeof state.heartbeat==='string'&&state.heartbeat.length<=65536?state.heartbeat:null;
 // Q-073: the last button check written per board: its shape (the canonical part) and when, as far as each is valid.
 if(plain(state.checks,Object.keys(state.checks||{})))for(const [board,sent] of Object.entries(state.checks).slice(-CHECKED_BOARDS))
  if(BOARD_KEY.test(board)&&plain(sent,['shape','atMs'])&&Object.keys(sent).length===2&&typeof sent.shape==='string'&&sent.shape.length<=MAX_SHAPE&&Number.isSafeInteger(sent.atMs))out.checks[board]={shape:sent.shape,atMs:sent.atMs};
 return out;
}
function sameEngine(a,b){return !!a&&!!b&&a.catalogSequence===b.catalogSequence&&a.rebindRequired===b.rebindRequired&&a.waitingCount===b.waitingCount;}

function createExchangeReportWriter(options,trusted={}){
 if(!plain(options,['folder','stateDirectory','feedId','epoch','engineVersion'])||!plain(trusted,['fs','nowMs','offsetMinutes','randomUUID','setTimeout','clearTimeout']))throw fault('REPORT_WRITER_OPTIONS_INVALID');
 const {folder,stateDirectory,feedId,epoch,engineVersion}=options;
 if([folder,stateDirectory].some(v=>typeof v!=='string'||!path.isAbsolute(v)||path.resolve(v)!==v)||typeof feedId!=='string'||!UUID.test(feedId)||
  !Number.isSafeInteger(epoch)||epoch<1||epoch>999999||typeof engineVersion!=='string')throw fault('REPORT_WRITER_OPTIONS_INVALID');
 const fs=trusted.fs??fsModule.promises,nowMs=trusted.nowMs??(()=>Date.now());
 const offsetMinutes=trusted.offsetMinutes??(ms=>-new Date(ms).getTimezoneOffset());
 const randomUUID=trusted.randomUUID??(()=>crypto.randomUUID());
 const setTimer=trusted.setTimeout??setTimeout,clearTimer=trusted.clearTimeout??clearTimeout;
 // E7: the installationId is the leaf's own name; anything else writes nothing.
 const installationId=path.basename(folder),installationValid=report.isInstallationId(installationId);
 const reportsDir=path.join(folder,REPORTS);
 let closed=false,chain=Promise.resolve(),timer=null,engine=null,lastHeartbeatEngine=null,written=0,lastCode=null,pairedId=null;
 let memorySource=null,savedMemory=null,rememberQueued=null;
 let courier=null,courierNow=null,courierTimer=null,courierSentKey=null;
 let capabilitiesFor=null; // Q-110: the key (a digest of it) whose capabilities file this process wrote
 const checkedThisRun=new Set(); // Q-073: boards whose check this process has written (B3, at start)

 async function readState(name,limit=MAX_STATE_BYTES){
  let bytes;try{bytes=await fs.readFile(path.join(stateDirectory,name));}catch(error){if(error&&error.code==='ENOENT')return null;throw fault('REPORT_STATE_IO_FAILED');}
  if(bytes.length>limit)return undefined;
  try{return JSON.parse(bytes.toString('utf8'));}catch{return undefined;}
 }
 // Whole-file replace: a temporary name in the same folder, flushed, then renamed.
 async function writeState(name,value){
  const temporary=path.join(stateDirectory,'.tmp-'+randomUUID());
  try{
   const handle=await fs.open(temporary,'wx',0o600);
   try{await handle.writeFile(JSON.stringify(value)+'\n','utf8');await handle.sync();}finally{await handle.close();}
   await fs.rename(temporary,path.join(stateDirectory,name));
  }catch(error){await fs.rm(temporary,{force:true}).catch(()=>{});throw fault(error&&error.code==='ENOSPC'?'REPORT_STORAGE_FULL':'REPORT_STATE_IO_FAILED');}
 }
 async function stateDirectoryReady(){
  try{await fs.mkdir(stateDirectory,{recursive:true,mode:0o700});const stat=await fs.lstat(stateDirectory);if(!stat.isDirectory()||stat.isSymbolicLink())throw fault('REPORT_STATE_IO_FAILED');}
  catch{throw fault('REPORT_STATE_IO_FAILED');}
 }
 async function pairedList(){
  let late;
  return await Promise.race([readPairedSystems(path.dirname(folder)).catch(()=>null),new Promise(resolve=>{late=globalThis.setTimeout(()=>resolve(null),PAIRED_LIST_MS);})]).finally(()=>clearTimeout(late));
 }
 async function readKey(){
  const value=await readState(PAIRING);
  if(!value||!plain(value,['keyId','secret'])||typeof value.keyId!=='string'||!KEY_ID.test(value.keyId)||typeof value.secret!=='string'||!/^[0-9a-f]{64}$/.test(value.secret))return null;
  return {keyId:value.keyId,secret:Buffer.from(value.secret,'hex')};
 }
 async function leafNames(){
  let names;try{names=await fs.readdir(reportsDir);}catch(error){if(error&&error.code==='ENOENT')return [];throw fault('REPORT_FOLDER_UNAVAILABLE');}
  if(names.length>MAX_LEAF_NAMES)throw fault('REPORT_FOLDER_UNAVAILABLE');
  return names.filter(name=>report.parseReportFileName(name)!==null);
 }
 async function leafReady(){
  let stat;try{stat=await fs.stat(folder);}catch{throw fault('REPORT_FOLDER_UNAVAILABLE');}
  if(!stat.isDirectory())throw fault('REPORT_FOLDER_UNAVAILABLE');
  try{await fs.mkdir(reportsDir);}catch(error){if(!error||error.code!=='EEXIST')throw fault('REPORT_FOLDER_UNAVAILABLE');}
 }
 // The next counter, saved before the file is written. A missing or unreadable
 // counter (reinstall, new disk, another leaf) restarts by E6.
 async function claimCounter(now){
  const saved=await readState(COUNTER);let next;
  if(saved&&plain(saved,['installationId','reportEpoch','reportSequence'])&&saved.installationId===installationId){
   try{next=report.nextReportCounter({reportEpoch:saved.reportEpoch,reportSequence:saved.reportSequence});}catch(error){if(codeOf(error)==='REPORT_COUNTER_EXHAUSTED')throw error;next=null;}
  }
  if(!next)next={reportEpoch:report.recoverReportEpoch({leafNames:await leafNames(),nowMs:now}),reportSequence:1};
  await writeState(COUNTER,{installationId,reportEpoch:next.reportEpoch,reportSequence:next.reportSequence});
  return next;
 }
 // The hooks' state, saved when it changed. Too large to keep (cannot happen within the
 // hooks' bounds) saves nothing rather than refusing the report.
 async function saveMemory(){
  if(!memorySource)return;
  let value,text;try{value={installationId,feedId,epoch,state:memorySource()};text=JSON.stringify(value);}catch{return;}
  if(text===savedMemory||Buffer.byteLength(text,'utf8')>MAX_MEMORY_BYTES)return;
  await writeState(MEMORY,value);savedMemory=text;
 }
 async function cleanUp(now){
  let names;try{names=await leafNames();}catch{return;}
  const ordered=names.map(name=>({name,...report.parseReportFileName(name)})).sort((a,b)=>a.reportEpoch-b.reportEpoch||a.reportSequence-b.reportSequence);
  ordered.pop(); // always keep the newest (E6: the leaf remembers the last epoch)
  for(const item of ordered){
   if(closed)return;
   const file=path.join(reportsDir,item.name);
   try{const stat=await fs.lstat(file);if(stat.isFile()&&now-stat.mtimeMs>KEEP_MS)await fs.unlink(file);}catch{}
  }
 }
 // Q-071: after a failed copy (not EEXIST), what is under the report name. `whole`: this report's every byte is
 // there (the copy failed after writing it all), so the write is done. `removed`: a shorter start of its bytes (an
 // empty file included: COPYFILE_EXCL means this copy created it) was there and is gone. `none`: nothing there, or
 // something this copy did not write (another content, a link, a folder), never touched. `left`: a cut-off file
 // that could not be read or removed (a busy drive), answered as REPORT_CUT_OFF_LEFT beside the failure's code.
 async function settleFailedCopy(target,bytes){
  let stat;
  try{stat=await fs.lstat(target);}catch(error){return error&&error.code==='ENOENT'?'none':'left';}
  if(!stat.isFile()||stat.size>bytes.length)return 'none';
  let there;
  try{there=await fs.readFile(target);}catch(error){return error&&error.code==='ENOENT'?'none':'left';}
  if(there.length>bytes.length||!bytes.subarray(0,there.length).equals(there))return 'none';
  if(there.length===bytes.length)return 'whole';
  try{await fs.unlink(target);return 'removed';}catch(error){return error&&error.code==='ENOENT'?'removed':'left';}
 }
 async function writeOne(input){
  if(!installationValid)throw fault('REPORT_INSTALLATION_INVALID');
  const key=await readKey();if(!key)throw fault('REPORT_NOT_PAIRED');
  await leafReady();
  const now=nowMs(),counter=await claimCounter(now);
  await saveMemory();
  const built=report.buildReport({...input,installationId,reportEpoch:counter.reportEpoch,reportSequence:counter.reportSequence,messageId:randomUUID(),
   observedAt:report.observedAtFrom(now,offsetMinutes(now)),engineVersion,feedId,epoch},key);
  const temporary=path.join(stateDirectory,'.out-'+randomUUID()+'.json');
  try{
   const handle=await fs.open(temporary,'wx',0o600);
   try{await handle.writeFile(built.bytes);await handle.sync();}finally{await handle.close();}
   // Never replaces a file: an existing name means a counter was reused, which is refused.
   const target=path.join(reportsDir,built.fileName);
   try{await fs.copyFile(temporary,target,fsModule.constants.COPYFILE_EXCL);}
   catch(error){
    // Q-071: a copy that failed midway (the drive full or gone) must not leave a cut-off report the counter has
    // moved past, and the answer must agree with the leaf (settleFailedCopy).
    if(error&&error.code==='EEXIST')throw error;
    const settled=await settleFailedCopy(target,built.bytes);
    if(settled!=='whole')throw Object.assign(fault(error&&error.code==='ENOSPC'?'REPORT_STORAGE_FULL':'REPORT_WRITE_FAILED'),settled==='left'?{leftover:'REPORT_CUT_OFF_LEFT'}:{});
   }
  }catch(error){
   if(error&&/^REPORT_/.test(error.code||''))throw error;
   throw fault(error&&error.code==='EEXIST'?'REPORT_NAME_TAKEN':error&&error.code==='ENOSPC'?'REPORT_STORAGE_FULL':'REPORT_WRITE_FAILED');
  }
  finally{await fs.rm(temporary,{force:true}).catch(()=>{});}
  written++;
  await cleanUp(now);
  return {fileName:built.fileName,reportEpoch:counter.reportEpoch,reportSequence:counter.reportSequence,kind:input.kind};
 }
 // Q-110: the capabilities file, whole: a local temporary name in the state directory, flushed, then moved over
 // capabilities.json (rename, or a copy across volumes). Unchanged (this process already wrote it with this key): nothing written.
 async function writeCapabilities(){
  if(!installationValid)throw fault('REPORT_INSTALLATION_INVALID');
  const key=await readKey();if(!key)throw fault('REPORT_NOT_PAIRED');
  try{
   const marker=crypto.createHash('sha256').update(key.keyId+':').update(key.secret).digest('hex');
   if(marker===capabilitiesFor)return Object.freeze({ok:true,unchanged:true});
   let stat;try{stat=await fs.stat(folder);}catch{throw fault('REPORT_FOLDER_UNAVAILABLE');}
   if(!stat.isDirectory())throw fault('REPORT_FOLDER_UNAVAILABLE');
   // A temporary file the first draft of Q-110 wrote in the leaf (exactly that name) is removed first.
   try{for(const name of await fs.readdir(folder))if(CAPABILITIES_TEMP.test(name))await fs.rm(path.join(folder,name),{force:true}).catch(()=>{});}catch{}
   const now=nowMs();
   const built=report.buildCapabilities({installationId,engineVersion,writtenAt:report.observedAtFrom(now,offsetMinutes(now)),catalogs:READS},key);
   const temporary=path.join(stateDirectory,'.cap-'+randomUUID()+'.json'),target=path.join(folder,CAPABILITIES);
   try{
    const handle=await fs.open(temporary,'wx',0o600);
    try{await handle.writeFile(built.bytes);await handle.sync();}finally{await handle.close();}
    try{await fs.rename(temporary,target);}
    catch(error){if(!error||error.code!=='EXDEV')throw error;await fs.copyFile(temporary,target);}
   }catch(error){
    throw fault(error&&error.code==='ENOSPC'?'REPORT_STORAGE_FULL':'REPORT_WRITE_FAILED');
   }finally{await fs.rm(temporary,{force:true}).catch(()=>{});}
   capabilitiesFor=marker;
   return Object.freeze({ok:true,capabilities:true});
  }finally{key.secret.fill(0);}
 }
 function capabilitiesNow(){return queued(writeCapabilities);}
 // One write at a time, in order. Answers are fixed codes and counters, never paths.
 function enqueue(input){return queued(async()=>Object.freeze({ok:true,...await writeOne(input)}));}
 // `task` answers a frozen answer, or throws a REPORT_ code; a written report clears the last code.
 function queued(task){
  if(closed)return Promise.resolve(Object.freeze({ok:false,code:'REPORT_WRITER_CLOSED'}));
  const run=chain.then(async()=>{
   if(closed)return Object.freeze({ok:false,code:'REPORT_WRITER_CLOSED'});
   try{await stateDirectoryReady();const answer=await task();if(answer.fileName||answer.capabilities)lastCode=null;return answer;}
   catch(error){lastCode=codeOf(error,'REPORT_WRITE_FAILED');return Object.freeze({ok:false,code:lastCode,...(error&&error.leftover==='REPORT_CUT_OFF_LEFT'?{leftover:error.leftover}:{})});}
  });
  chain=run.then(()=>{},()=>{});
  return run;
 }
 // --- Version 2, the courier module (Q-070) ---
 async function courierMemory(){
  if(!courier){let saved=null;try{saved=await readState(COURIER,MAX_MEMORY_BYTES);}catch{saved=null;}courier=courierFrom(saved,installationId);}
  return courier;
 }
 // Saved whole after its report is in the leaf. A failed save keeps what this run knows; the next save retries it.
 async function saveCourier(){try{await writeState(COURIER,{installationId,module:COURIER_MODULE,state:courier});}catch{}}
 function remembered(record,key,value,limit=OUTCOME_LIMIT){if(!(key in record)){const keys=Object.keys(record);for(let i=0;i<=keys.length-limit;i++)delete record[keys[i]];}else delete record[key];record[key]=value;}
 // Built and checked now (no getter is read, nothing kept from the caller's objects); a part that cannot be
 // built is refused before it reaches the queue.
 function probe(kind,parts){
  const built=report.buildReport({...PROBE,engineVersion,feedId,epoch,kind,...parts},PROBE_KEY);
  const {contractVersion,messageId,installationId:_i,reportEpoch,reportSequence,observedAt,engineVersion:_v,feedId:_f,epoch:_e,kind:_k,auth,...part}=built.message;
  return part;
 }
 // One version 2 report: E-f's gate, then `decide` (the memory's say: null = already sent), then the write,
 // then the memory. Nothing is remembered for a report that was not written.
 function courierReport(kind,parts,decide){
  if(closed)return Promise.resolve(Object.freeze({ok:false,code:'REPORT_WRITER_CLOSED'}));
  let part;try{part=probe(kind,parts);}catch(error){return Promise.resolve(Object.freeze({ok:false,code:codeOf(error,'REPORT_INVALID')}));}
  return queued(async()=>{
   const memory=await courierMemory();
   if(kind!=='courier_heartbeat'&&!memory.listReceived)return Object.freeze({ok:false,code:'REPORT_NO_BOARD_LIST'});
   const commit=decide(memory,part);if(!commit)return Object.freeze({ok:true,unchanged:true});
   const written=await writeOne({kind,...part});
   commit();await saveCourier();
   return Object.freeze({ok:true,...written});
  });
 }
 function deliveryKey(delivery){return delivery.boardKey+'|'+delivery.fileKey+'|'+delivery.version;}
 // D3: once per (board, file, version, outcome) until the outcome changes; `delivered` once per job.
 // `delivered` once per (board, file, version, job): the jobs delivered since the last failure are kept together.
 function deliveredOnce(memory,part){
  const key=deliveryKey(part.delivery),job=String(part.delivery.job),now=memory.outcomes[key];
  const jobs=typeof now==='string'&&now.startsWith('d:')?now.slice(2).split(','):[];
  return jobs.includes(job)?null:()=>remembered(memory.outcomes,key,'d:'+[...jobs,job].join(','));
 }
 function failedOnce(memory,part){const key=deliveryKey(part.delivery),token='f:'+part.deliveryFailure.code;return memory.outcomes[key]===token?null:()=>remembered(memory.outcomes,key,token);}
 // The courier heartbeat without folderFreeBytes: what "a field changes" compares.
 function heartbeatKey(state){return canonicalExchangeJSON({paused:state.paused,boards:state.boards,jobs:state.jobs.map(({folderFreeBytes,...job})=>job)});}
 function scheduleCourier(){if(courierTimer!==null)clearTimer(courierTimer);courierTimer=closed?null:setTimer(()=>{courierTimer=null;void courierHeartbeatNow();},HEARTBEAT_MS);if(courierTimer&&typeof courierTimer.unref==='function')courierTimer.unref();}
 function courierHeartbeatNow(){
  if(closed||!courierNow)return Promise.resolve(Object.freeze({ok:false,code:closed?'REPORT_WRITER_CLOSED':'REPORT_NOT_STARTED'}));
  const sent=courierNow,key=heartbeatKey(sent.courier);scheduleCourier();
  // Only a heartbeat in the leaf counts as sent: after a failed write the same state is tried again.
  return courierReport('courier_heartbeat',sent,memory=>()=>{memory.heartbeat=key;courierSentKey=key;});
 }
 function engineState(value){
  if(!plain(value,['catalogSequence','rebindRequired','waitingCount'])||!(value.catalogSequence===null||Number.isSafeInteger(value.catalogSequence)&&value.catalogSequence>=1)||
   typeof value.rebindRequired!=='boolean'||!Number.isSafeInteger(value.waitingCount)||value.waitingCount<0||value.waitingCount>4096)throw fault('REPORT_INVALID');
  return Object.freeze({catalogSequence:value.catalogSequence,rebindRequired:value.rebindRequired,waitingCount:value.waitingCount});
 }
 function schedule(){if(timer!==null)clearTimer(timer);timer=closed?null:setTimer(()=>{timer=null;void heartbeatNow();},HEARTBEAT_MS);if(timer&&typeof timer.unref==='function')timer.unref();}
 function heartbeatNow(){
  if(closed||!engine)return Promise.resolve(Object.freeze({ok:false,code:closed?'REPORT_WRITER_CLOSED':'REPORT_NOT_STARTED'}));
  const sent=engine;lastHeartbeatEngine=sent;schedule();
  void capabilitiesNow(); // Q-110: at start, and again while it is not written for this key
  return enqueue({kind:'heartbeat',engine:{...sent}});
 }
 return Object.freeze({
  // Pairing (8.2): the key number the Scheduler shows (k<n>) and its 52-character
  // code. Re-pairing replaces the key. The answer never carries the key.
  async pair(request){
   if(closed)return Object.freeze({ok:false,code:'REPORT_WRITER_CLOSED'});
   if(!plain(request,['keyId','code'])||Reflect.ownKeys(request).length!==2||typeof request.keyId!=='string'||!KEY_ID.test(request.keyId))return Object.freeze({ok:false,code:'REPORT_PAIRING_CODE_INVALID'});
   let secret;try{secret=report.decodePairingCode(request.code);}catch{return Object.freeze({ok:false,code:'REPORT_PAIRING_CODE_INVALID'});}
   // A code the Scheduler made for another playback system would pair here and then never be heard: refused, and
   // the pairing there is stays. A list that is missing, unread or slow, or that knows no such code, refuses nothing.
   // So is this PC's own code from before Pair again…: the list has a newer key number for it.
   const listed=await pairedList(),made=systemOfCode(listed,{keyId:request.keyId,secret}),own=(listed||[]).find(s=>s.installationId===installationId);
   const refused=made&&made!==own?'REPORT_PAIRING_CODE_OTHER':!made&&own&&Number(request.keyId.slice(1))<Number(own.keyId.slice(1))?'REPORT_PAIRING_CODE_INVALID':null;
   if(refused){secret.fill(0);return Object.freeze({ok:false,code:refused});}
   if(closed){secret.fill(0);return Object.freeze({ok:false,code:'REPORT_WRITER_CLOSED'});}
   const run=chain.then(async()=>{
    try{await stateDirectoryReady();await writeState(PAIRING,{keyId:request.keyId,secret:secret.toString('hex')});pairedId=request.keyId;return Object.freeze({ok:true,keyId:request.keyId});}
    catch(error){return Object.freeze({ok:false,code:codeOf(error,'REPORT_STATE_IO_FAILED')});}
    finally{secret.fill(0);}
   });
   chain=run.then(()=>{},()=>{});
   const answer=await run;
   // A newly paired key: tell the Scheduler at once that this PC is alive, and what it reads (Q-110).
   if(answer.ok){capabilitiesFor=null;if(engine)void heartbeatNow();else void capabilitiesNow();}
   return answer;
  },
  // Start (or update) the engine fields: a heartbeat at start and on every change.
  heartbeat(value){
   const next=engineState(value);engine=next;
   if(sameEngine(next,lastHeartbeatEngine))return Promise.resolve(Object.freeze({ok:true,unchanged:true}));
   return heartbeatNow();
  },
  // Q-060: what the hooks saved last time for this leaf, feed and epoch, or null.
  async memory(){
   try{const saved=await readState(MEMORY,MAX_MEMORY_BYTES);
    return saved&&plain(saved,['installationId','feedId','epoch','state'])&&saved.installationId===installationId&&saved.feedId===feedId&&saved.epoch===epoch&&saved.state&&typeof saved.state==='object'?saved.state:null;}
   catch{return null;}
  },
  // The hooks' state from now on: saved before each report file and by remember().
  keep(source){if(typeof source!=='function')throw fault('REPORT_WRITER_OPTIONS_INVALID');memorySource=source;},
  // Saves the hooks' state when it changed and no report carries it; one queued at a time.
  remember(){
   if(closed||!memorySource)return Promise.resolve(Object.freeze({ok:false,code:closed?'REPORT_WRITER_CLOSED':'REPORT_NOT_STARTED'}));
   if(rememberQueued)return rememberQueued;
   const run=chain.then(async()=>{
    rememberQueued=null;
    if(closed)return Object.freeze({ok:false,code:'REPORT_WRITER_CLOSED'});
    try{await stateDirectoryReady();await saveMemory();return Object.freeze({ok:true});}
    catch(error){return Object.freeze({ok:false,code:codeOf(error,'REPORT_STATE_IO_FAILED')});}
   });
   rememberQueued=run;chain=run.then(()=>{},()=>{});
   return run;
  },
  prepared:subject=>enqueue({kind:'prepared',subject}),
  // Q-070, version 2 for the courier module. Answers: {ok:true, fileName, ...}, {ok:true, unchanged:true} when its
  // memory says it was already sent, or {ok:false, code}.
  delivered:delivery=>courierReport('delivered',{delivery},deliveredOnce),
  deliveryFailed(delivery,code){
   const failure=report.deliveryFailure(code);
   return courierReport('delivery_failed',{delivery,deliveryFailure:{code:failure.code,willRetry:failure.willRetry}},failedOnce);
  },
  // D4: again only when that job's neededBytes changes.
  noSpace:space=>courierReport('no_space',{space},(memory,part)=>memory.space[part.space.job]===part.space.neededBytes?null:()=>{memory.space[part.space.job]=part.space.neededBytes;}),
  // The job's folder has room again: its next shortage is reported whatever its size. No report.
  spaceRecovered(job){
   if(!JOBS.includes(job))return Promise.resolve(Object.freeze({ok:false,code:'REPORT_INVALID'}));
   return queued(async()=>{const memory=await courierMemory();if(job in memory.space){delete memory.space[job];await saveCourier();}return Object.freeze({ok:true});});
  },
  buttonMap:buttonMap=>courierReport('button_map',{buttonMap},()=>()=>{}),
  // Q-073, version 3 (B3): one board's button check, written the first time this process is asked for that board, when
  // it differs from the last written for that board, or when that one is RESEND_MS old (or later than now);
  // {ok:true, unchanged:true} otherwise. Kept per board in courier.json.
  buttonCheck:buttonCheck=>courierReport('button_check',{buttonCheck},(memory,part)=>{
   const board=part.buttonCheck.boardKey,shape=canonicalExchangeJSON(part.buttonCheck),at=nowMs(),sent=memory.checks[board];
   if(!Number.isSafeInteger(at))return ()=>{checkedThisRun.add(board);}; // a clock it cannot keep: written, its time not remembered
   if(checkedThisRun.has(board)&&sent&&sent.shape===shape&&at>=sent.atMs&&at-sent.atMs<RESEND_MS)return null;
   return ()=>{checkedThisRun.add(board);remembered(memory.checks,board,{shape,atMs:at},CHECKED_BOARDS);};
  }),
  // E-f: the courier module received a board list. Kept across restarts; set once.
  boardListReceived(){
   return queued(async()=>{const memory=await courierMemory();if(!memory.listReceived){await writeState(COURIER,{installationId,module:COURIER_MODULE,state:{...memory,listReceived:true}});memory.listReceived=true;}return Object.freeze({ok:true});});
  },
  // At start (the first call of this run), whenever a field but folderFreeBytes changes, otherwise every 15 minutes.
  courierHeartbeat(state){
   let part;try{part=probe('courier_heartbeat',{courier:state});}catch(error){return Promise.resolve(Object.freeze({ok:false,code:codeOf(error,'REPORT_INVALID')}));}
   courierNow=part;
   if(courierSentKey!==null&&heartbeatKey(part.courier)===courierSentKey)return Promise.resolve(Object.freeze({ok:true,unchanged:true}));
   return courierHeartbeatNow();
  },
  preparationFailed:(subject,condition)=>enqueue({kind:'preparation_failed',subject,failure:report.reportFailure(condition)}),
  updateAvailable:(subject,available)=>enqueue({kind:'update_available',subject,available}),
  // Q-110: writes capabilities.json now unless this process already wrote it with this key.
  capabilities:()=>capabilitiesNow(),
  async status(){
   let paired=false,keyId=pairedId;
   try{const key=await readKey();paired=!!key;keyId=key?key.keyId:null;if(key)key.secret.fill(0);}catch{}
   return Object.freeze({installationValid,paired,keyId,written,code:lastCode});
  },
  idle:()=>chain,
  close(){closed=true;if(timer!==null){clearTimer(timer);timer=null;}if(courierTimer!==null){clearTimer(courierTimer);courierTimer=null;}return chain;},
 });
}
module.exports={createExchangeReportWriter,HEARTBEAT_MS,KEEP_MS,RESEND_MS};
