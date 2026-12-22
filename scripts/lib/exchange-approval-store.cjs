'use strict';
// Detached persistence only. An approval record is not an authorization decision.
const fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto');
const {TextDecoder}=require('node:util');
const {canonicalExchangeJSON}=require('./exchange-fingerprints.cjs');
const {normalizeWindow}=require('./production-window.cjs');
const LIMITS=Object.freeze({records:4096,approvals:2048,recordBytes:65536,totalBytes:67108864,temporaryFiles:32});
const UUID=/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const SHA=/^[0-9a-f]{64}$/,RECORD=/^[0-9]{12}\.json$/,TEMP=/^\.tmp-[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const CODES=new Set(['APPROVAL_ARGUMENT_INVALID','APPROVAL_EXISTS','APPROVAL_MISSING','APPROVAL_INVALID','APPROVAL_CAPACITY_EXCEEDED','APPROVAL_CONFLICT','APPROVAL_RECORD_REJECTED','APPROVAL_IO_FAILED','APPROVAL_COMMIT_UNCERTAIN','APPROVAL_COMPACTION_HELD']);
const FIELDS=['schemaVersion','kind','storeId','revision','parentSha256','approval'];
// Q-106: how many times a read starts again when a record it listed was
// removed by a compaction meanwhile, or the listing missed a new one.
const READ_ATTEMPTS=3;
function fail(code){throw Error(code);}
function moved(){throw Object.assign(Error('APPROVAL_INVALID'),{moved:true});}
function again(code){throw Object.assign(Error(code),{again:true});}
function frozen(v){if(v&&typeof v==='object'){Object.values(v).forEach(frozen);Object.freeze(v);}return v;}
function shape(v,keys,required=keys,code='APPROVAL_ARGUMENT_INVALID'){
 if(!v||typeof v!=='object'||![Object.prototype,null].includes(Object.getPrototypeOf(v)))fail(code);
 const d=Object.getOwnPropertyDescriptors(v),names=Reflect.ownKeys(d);
 if(required.some(k=>!Object.hasOwn(d,k))||names.some(k=>typeof k!=='string'||!keys.includes(k)||!d[k].enumerable||!Object.hasOwn(d[k],'value')))fail(code);
}
function ownJSON(value){try{return JSON.parse(canonicalExchangeJSON(value));}catch{fail('APPROVAL_RECORD_REJECTED');}}
function identity(raw){
 if(typeof raw.providerId!=='string'||!/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(raw.providerId)||raw.providerId.length>64)fail('APPROVAL_RECORD_REJECTED');
 shape(raw.binding,['feedId','epoch'],undefined,'APPROVAL_RECORD_REJECTED');
 if(typeof raw.binding.feedId!=='string'||!UUID.test(raw.binding.feedId)||!Number.isSafeInteger(raw.binding.epoch)||raw.binding.epoch<1||raw.binding.epoch>999999)fail('APPROVAL_RECORD_REJECTED');
 const t=raw.identityTuple;
 if(!Array.isArray(t)||t.length!==5||t.some((v,i)=>typeof v!=='string'||Array.from(v).length>[9,64,64,6,200][i]||/[\x00-\x1f\x7f]/.test(v))||!/^\d{4}-\d{4}$/.test(t[0])||!t[1]||!['event','season'].includes(t[3])||!t[4]||t[3]==='season'&&!t[2])fail('APPROVAL_RECORD_REJECTED');
 return{providerId:raw.providerId,binding:{...raw.binding},identityTuple:[...t]};
}
function normalizeApproval(input){
 const raw=ownJSON(input);
 const common=['type','providerId','binding','identityTuple','confirmation'];
 if(raw?.type==='confirm')shape(raw,[...common,'machinePolicyFingerprint','productionWindow','offline'],[...common,'machinePolicyFingerprint','productionWindow','offline'],'APPROVAL_RECORD_REJECTED');
 else if(raw?.type==='revoke')shape(raw,common,common,'APPROVAL_RECORD_REJECTED');else fail('APPROVAL_RECORD_REJECTED');
 if(raw.confirmation!==true)fail('APPROVAL_RECORD_REJECTED');
 const id=identity(raw);
 if(raw.type==='revoke')return frozen({type:'revoke',...id,confirmation:true});
 if(typeof raw.machinePolicyFingerprint!=='string'||!SHA.test(raw.machinePolicyFingerprint))fail('APPROVAL_RECORD_REJECTED');
 shape(raw.productionWindow,['start','end','prewarmMinutes'],['start','end'],'APPROVAL_RECORD_REJECTED');
 let window;try{window=normalizeWindow(raw.productionWindow);}catch{fail('APPROVAL_RECORD_REJECTED');}
 let offline=null;
 if(raw.offline!==null){shape(raw.offline,['snapshotId','playbackFingerprint'],undefined,'APPROVAL_RECORD_REJECTED');
  if(typeof raw.offline.snapshotId!=='string'||!UUID.test(raw.offline.snapshotId)||typeof raw.offline.playbackFingerprint!=='string'||!SHA.test(raw.offline.playbackFingerprint))fail('APPROVAL_RECORD_REJECTED');offline={...raw.offline};}
 return frozen({type:'confirm',...id,machinePolicyFingerprint:raw.machinePolicyFingerprint,
  productionWindow:{start:new Date(window.startMs).toISOString(),end:new Date(window.endMs).toISOString(),prewarmMinutes:window.prewarmMs/60000},offline,confirmation:true});
}
function key(approval){return canonicalExchangeJSON([approval.providerId,approval.binding.feedId,approval.binding.epoch,approval.identityTuple]);}
function byKey(a,b){const x=key(a),y=key(b);return x<y?-1:x>y?1:0;}
function digest(bytes){return crypto.createHash('sha256').update(bytes).digest('hex');}
function filename(revision){return String(revision).padStart(12,'0')+'.json';}
function encoded(record){return Buffer.from(canonicalExchangeJSON(record)+'\n');}
function sameFile(a,b){return a.dev===b.dev&&a.ino===b.ino;}
function signature(s){return[s.dev,s.ino,s.size,s.mtimeNs,s.ctimeNs].join(':');}
// Issue #346: the same file, size and write time; only its status time moved. A save does that to
// its new record when it removes the record's temporary name, so the record is read again.
function onlyStatusMoved(a,b){return signature(a)!==signature(b)&&sameFile(a,b)&&a.size===b.size&&a.mtimeNs===b.mtimeNs;}
function createExchangeApprovalStore(options={}){
 shape(options,['io','phase','limits'],[]);
 const {io=fs.promises,phase=async()=>{},limits=LIMITS}=options;
 shape(limits,Object.keys(LIMITS));
 for(const name of Object.keys(LIMITS))if(!Number.isSafeInteger(limits[name])||limits[name]<1||limits[name]>LIMITS[name])fail('APPROVAL_ARGUMENT_INVALID');
 if(typeof phase!=='function')fail('APPROVAL_ARGUMENT_INVALID');
 const bounds={...limits};
 function absolute(directory){if(typeof directory!=='string'||directory.length>4096||/[\x00-\x1f\x7f]/.test(directory)||!path.isAbsolute(directory)||path.resolve(directory)!==directory||process.platform==='win32'&&path.parse(directory).root.startsWith('\\\\'))fail('APPROVAL_ARGUMENT_INVALID');}
 async function pinRoot(directory){
  absolute(directory);const ancestry=[],parsed=path.parse(directory);let cursor=parsed.root;
  for(const segment of ['',...path.relative(parsed.root,directory).split(path.sep).filter(Boolean)]){
   if(segment)cursor=path.join(cursor,segment);let stat;
   try{stat=await io.lstat(cursor,{bigint:true});}catch(e){if(e.code==='ENOENT')fail('APPROVAL_MISSING');throw e;}
   if(!stat.isDirectory()||stat.isSymbolicLink())fail('APPROVAL_INVALID');ancestry.push({path:cursor,stat});
  }return ancestry;
 }
 async function currentRoot(pin){for(const p of pin){const stat=await io.lstat(p.path,{bigint:true});if(!stat.isDirectory()||stat.isSymbolicLink()||(!sameFile(stat,p.stat)||stat.birthtimeNs!==p.stat.birthtimeNs))fail('APPROVAL_INVALID');}}
 async function readFile(directory,name,pin){
  for(let attempt=1;;attempt++)try{return await readFileOnce(directory,name,pin);}
  catch(e){if(!e?.moved||attempt>=READ_ATTEMPTS)throw e;}
 }
 async function readFileOnce(directory,name,pin){
  await currentRoot(pin);const target=path.join(directory,name),before=await io.lstat(target,{bigint:true});
  if(!before.isFile()||before.isSymbolicLink()||before.size<1n||before.size>BigInt(bounds.recordBytes))fail('APPROVAL_INVALID');
  const handle=await io.open(target,fs.constants.O_RDONLY|(fs.constants.O_NOFOLLOW||0));
  try{
   const opened=await handle.stat({bigint:true});if(onlyStatusMoved(opened,before))moved();if(signature(opened)!==signature(before))fail('APPROVAL_INVALID');
   const bytes=Buffer.alloc(Number(before.size)+1);let offset=0;
   while(offset<bytes.length){const p=await handle.read(bytes,offset,bytes.length-offset,offset);if(!p.bytesRead)break;offset+=p.bytesRead;}
   const after=await handle.stat({bigint:true});await currentRoot(pin);const named=await io.lstat(target,{bigint:true});
   if(offset===Number(before.size)&&named.isFile()&&(signature(after)===signature(opened)||onlyStatusMoved(after,opened))&&onlyStatusMoved(named,opened))moved();
   if(offset!==Number(before.size)||signature(after)!==signature(opened)||signature(named)!==signature(opened)||!named.isFile()||named.isSymbolicLink())fail('APPROVAL_INVALID');
   return{bytes:bytes.subarray(0,offset),stat:opened};
  }finally{await handle.close();}
 }
 function apply(approvals,approval){const id=key(approval),old=approvals.get(id);
  if(approval.type==='revoke'){if(!old)return false;approvals.delete(id);return true;}
  if(old&&canonicalExchangeJSON(old)===canonicalExchangeJSON(approval))return false;
  if(!old&&approvals.size>=bounds.approvals)fail('APPROVAL_CAPACITY_EXCEEDED');approvals.set(id,approval);return true;
 }
 // Q-106: the append limit counts the records a read reads (the newest base
 // and what stands above it). Superseded history below the base, which a held
 // compaction may leave until the game ends, never blocks a write; files on
 // disk are bounded by twice the record limit plus room for two blocks.
 const onDisk=()=>2*bounds.records+2*(bounds.approvals+1);
 // One record's bytes, checked: exact canonical bytes, store, revision, kind.
 function parseRecord(bytes,expectedStoreId,revision){
  let r;try{r=JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(bytes));shape(r,r&&r.kind==='checkpoint'?[...FIELDS,'carried']:FIELDS,undefined,'APPROVAL_INVALID');if(!encoded(r).equals(bytes))fail('APPROVAL_INVALID');}catch{fail('APPROVAL_INVALID');}
  if(r.schemaVersion!==1||r.storeId!==expectedStoreId||r.revision!==revision||r.parentSha256!==null&&(typeof r.parentSha256!=='string'||!SHA.test(r.parentSha256)))fail('APPROVAL_INVALID');
  if(r.kind==='genesis'){if(revision!==0||r.parentSha256!==null||r.approval!==null)fail('APPROVAL_INVALID');return{kind:r.kind};}
  if(r.parentSha256===null)fail('APPROVAL_INVALID');
  if(r.kind==='checkpoint'){if(r.approval!==null||!Number.isSafeInteger(r.carried)||r.carried<0||r.carried>bounds.approvals)fail('APPROVAL_INVALID');return{kind:r.kind,carried:r.carried,parentSha256:r.parentSha256};}
  if(r.kind!=='approval'&&r.kind!=='carry')fail('APPROVAL_INVALID');
  let approval;try{approval=normalizeApproval(r.approval);}catch{fail('APPROVAL_INVALID');}
  if(canonicalExchangeJSON(approval)!==canonicalExchangeJSON(r.approval)||r.kind==='carry'&&approval.type!=='confirm')fail('APPROVAL_INVALID');
  return{kind:r.kind,approval,parentSha256:r.parentSha256};
 }
 // Q-106: the store's state is its newest complete base, then every record
 // after it. A base is the genesis (revision 0) or a checkpoint followed by
 // exactly `carried` carry records (the live approvals then, in key order).
 // Records below the newest complete base are superseded history: a
 // compaction removes them, lowest first, and a read never opens them (nor
 // minds a gap among them). A
 // checkpoint block that a later record interrupts (a stopped or crashed
 // compaction) is abandoned: its carries must still equal the live approvals,
 // and it changes nothing.
 async function replayOnce(directory,expectedStoreId){
  const pin=await pinRoot(directory),names=[];let temps=0;const iterator=await io.opendir(directory);
  for await(const entry of iterator){
   await currentRoot(pin);
   if(RECORD.test(entry.name)){if(!entry.isFile())fail('APPROVAL_INVALID');if(names.length>=onDisk())fail('APPROVAL_CAPACITY_EXCEEDED');names.push(entry.name);}
   else if(TEMP.test(entry.name)){if(!entry.isFile())fail('APPROVAL_CAPACITY_EXCEEDED');let s;
    // A temp removed while the listing ran (a publication finishing) is simply gone.
    try{s=await io.lstat(path.join(directory,entry.name),{bigint:true});}catch(e){if(e?.code==='ENOENT')continue;throw e;}
    if(++temps>bounds.temporaryFiles)fail('APPROVAL_CAPACITY_EXCEEDED');if(!s.isFile()||s.isSymbolicLink()||s.size>BigInt(bounds.recordBytes))fail('APPROVAL_INVALID');}
   else fail('APPROVAL_INVALID');
  }
  names.sort();if(!names.length)fail('APPROVAL_INVALID');
  const present=new Set(names),number=n=>Number(n.slice(0,12)),low=number(names[0]),top=number(names[names.length-1]);
  const read=new Map();let totalBytes=0,base=null;
  for(let revision=top;revision>=low&&base===null;revision--){
   // From the head down to the base every revision must be there. A gap there
   // can be a record linked while the listing ran: read again. Below the base
   // (superseded history a compaction is removing) gaps do not matter.
   if(!present.has(filename(revision)))again('APPROVAL_INVALID');
   let file;try{file=await readFile(directory,filename(revision),pin);}catch(e){if(e?.code==='ENOENT')again('APPROVAL_INVALID');throw e;}
   totalBytes+=file.bytes.length;if(totalBytes>bounds.totalBytes)fail('APPROVAL_CAPACITY_EXCEEDED');
   const r=parseRecord(file.bytes,expectedStoreId,revision);read.set(revision,{...file,r});
   if(r.kind==='genesis')base=revision;
   else if(r.kind==='checkpoint'&&revision+r.carried<=top){let whole=true;for(let i=1;i<=r.carried;i++)if(read.get(revision+i).r.kind!=='carry')whole=false;if(whole)base=revision;}
  }
  // A listing made during a compaction can miss both the new base and the old one just removed.
  if(base===null)again('APPROVAL_INVALID');
  let headSha256=null,headIdentity=null,block=null,blockEnd=null;const approvals=new Map();
  for(let revision=base;revision<=top;revision++){
   const {bytes,stat,r}=read.get(revision);
   if(revision>base&&(r.kind==='genesis'||r.parentSha256!==headSha256))fail('APPROVAL_INVALID');
   if(r.kind==='checkpoint'){
    if(revision===base){block={remaining:r.carried,expected:null,index:0,last:null};blockEnd=revision+r.carried;}
    else{if(r.carried!==approvals.size)fail('APPROVAL_INVALID');block={remaining:r.carried,expected:[...approvals.values()].sort(byKey),index:0};}
   }
   else if(r.kind==='carry'){
    if(!block||block.remaining<1)fail('APPROVAL_INVALID');
    if(block.expected){if(canonicalExchangeJSON(block.expected[block.index++])!==canonicalExchangeJSON(r.approval))fail('APPROVAL_INVALID');}
    else{const id=key(r.approval);if(block.last!==null&&!(block.last<id))fail('APPROVAL_INVALID');block.last=id;approvals.set(id,r.approval);}
    block.remaining--;
   }
   else if(r.kind==='approval'){block=null;if(!apply(approvals,r.approval))fail('APPROVAL_INVALID');}
   headSha256=digest(bytes);headIdentity=stat;
  }
  await currentRoot(pin);
  return{storeId:expectedStoreId,revision:top,headSha256,approvals,totalBytes,records:names.length,pin,headIdentity,base,readable:top-base+1,below:names.map(number).filter(n=>n<base),
   baseEndsAtHead:base===top||blockEnd===top};
 }
 async function replay(directory,expectedStoreId){
  if(typeof expectedStoreId!=='string'||!UUID.test(expectedStoreId))fail('APPROVAL_ARGUMENT_INVALID');
  for(let attempt=1;;attempt++){
   try{return await replayOnce(directory,expectedStoreId);}
   catch(e){if(!e?.again||attempt>=READ_ATTEMPTS)throw e?.again?Error(e.message):e;}
  }
 }
 function snapshot(head,extra={}){return frozen({ok:true,scope:'exchange-approval-store',ready:false,storeId:head.storeId,revision:head.revision,headSha256:head.headSha256,approvals:[...head.approvals.values()].sort(byKey),...extra});}
 async function publish(directory,record,pin,previous=null){
  const bytes=encoded(record);if(bytes.length>bounds.recordBytes)fail('APPROVAL_CAPACITY_EXCEEDED');
  const temp=path.join(directory,'.tmp-'+crypto.randomUUID()),target=path.join(directory,filename(record.revision));
  let handle,owned=null,published=false;
  async function parentCurrent(){if(previous){const {bytes,stat}=await readFile(directory,filename(previous.revision),pin);if(!sameFile(stat,previous.headIdentity)||stat.birthtimeNs!==previous.headIdentity.birthtimeNs||stat.mtimeNs!==previous.headIdentity.mtimeNs||stat.size!==previous.headIdentity.size||digest(bytes)!==previous.headSha256)fail('APPROVAL_INVALID');}}
  async function ownTemp(){await currentRoot(pin);const stat=await io.lstat(temp,{bigint:true});if(!stat.isFile()||stat.isSymbolicLink()||!owned||!sameFile(stat,owned)||stat.birthtimeNs!==owned.birthtimeNs||stat.mtimeNs!==owned.mtimeNs||stat.size!==owned.size)fail('APPROVAL_INVALID');return stat;}
  try{
   await currentRoot(pin);handle=await io.open(temp,'wx',0o600);owned=await handle.stat({bigint:true});await phase('created');
   await ownTemp();await handle.writeFile(bytes);owned=await handle.stat({bigint:true});await phase('written');
   await ownTemp();await handle.sync();await phase('synced');
   await ownTemp();await handle.close();handle=null;await phase('before-link');
   await ownTemp();const {bytes:delivered}=await readFile(directory,path.basename(temp),pin);if(!delivered.equals(bytes))fail('APPROVAL_INVALID');
   await ownTemp();await parentCurrent();try{await io.link(temp,target);}catch(e){if(e.code==='EEXIST')fail('APPROVAL_CONFLICT');fail('APPROVAL_COMMIT_UNCERTAIN');}
   published=true;await phase('published');await parentCurrent();const {bytes:check,stat:committed}=await readFile(directory,filename(record.revision),pin);if(!sameFile(committed,owned)||committed.birthtimeNs!==owned.birthtimeNs||committed.mtimeNs!==owned.mtimeNs||committed.size!==owned.size||!check.equals(bytes))fail('APPROVAL_COMMIT_UNCERTAIN');return{headSha256:digest(bytes),headIdentity:committed};
  }catch(e){if(published)fail('APPROVAL_COMMIT_UNCERTAIN');throw e;}
  finally{
   if(handle)await handle.close().catch(()=>{});
   // Never clean by pathname after the original directory or temp was replaced.
   if(owned)try{await ownTemp();await io.unlink(temp);}catch{}
  }
 }
 async function result(operation){try{return await operation();}catch(e){return frozen({ok:false,scope:'exchange-approval-store',ready:false,code:CODES.has(e?.message)?e.message:'APPROVAL_IO_FAILED'});}}
 return Object.freeze({
  initialize(directory,storeId){return result(async()=>{
   if(typeof storeId!=='string'||!UUID.test(storeId))fail('APPROVAL_ARGUMENT_INVALID');absolute(directory);const parent=await pinRoot(path.dirname(directory));await currentRoot(parent);
   try{await io.mkdir(directory,{mode:0o700});}catch(e){if(e.code==='EEXIST')fail('APPROVAL_EXISTS');throw e;}
   await currentRoot(parent);const pin=await pinRoot(directory);const record={schemaVersion:1,kind:'genesis',storeId,revision:0,parentSha256:null,approval:null};
   if(encoded(record).length>bounds.totalBytes)fail('APPROVAL_CAPACITY_EXCEEDED');await publish(directory,record,pin);
   try{await currentRoot(pin);const head=await replay(directory,storeId);await currentRoot(pin);return snapshot(head,{committed:true,changed:true});}catch{fail('APPROVAL_COMMIT_UNCERTAIN');}
  });},
  open(directory,expectedStoreId){return result(async()=>snapshot(await replay(directory,expectedStoreId),{committed:false,changed:false}));},
  append(directory,request){return result(async()=>{
   shape(request,['expectedStoreId','expectedRevision','expectedHeadSha256','approval']);
   const expectedStoreId=request.expectedStoreId,expectedRevision=request.expectedRevision,expectedHeadSha256=request.expectedHeadSha256;
   if(!Number.isSafeInteger(expectedRevision)||expectedRevision<0||typeof expectedHeadSha256!=='string'||!SHA.test(expectedHeadSha256))fail('APPROVAL_ARGUMENT_INVALID');
   const approval=normalizeApproval(request.approval),head=await replay(directory,expectedStoreId);
   if(head.revision!==expectedRevision||head.headSha256!==expectedHeadSha256)fail('APPROVAL_CONFLICT');
   const next=new Map(head.approvals);if(!apply(next,approval))return snapshot(head,{committed:false,changed:false});
   const record={schemaVersion:1,kind:'approval',storeId:head.storeId,revision:head.revision+1,parentSha256:head.headSha256,approval};
   if(head.readable>=bounds.records||head.totalBytes+encoded(record).length>bounds.totalBytes)fail('APPROVAL_CAPACITY_EXCEEDED');
   const {headSha256}=await publish(directory,record,head.pin,head);return snapshot({...head,revision:record.revision,headSha256,approvals:next},{committed:true,changed:true});
  });},
  // Q-106: compaction. The live approvals are written again as one block (a
  // checkpoint, then one carry per approval, each published like any record:
  // a synced temp file in this folder, checked, then linked to the next
  // revision with no overwrite), the store is read back and must give exactly
  // the same approvals, and only then is the superseded history below the
  // block removed, lowest first. Revisions only grow. At every step the store
  // reads as before: a stop, a crash or a full disk leaves the old base and,
  // at most, an abandoned block or some history still to remove. `proceed`
  // (the caller's hold, on its own clock) is asked before every write and
  // every removal; anything but true stops with APPROVAL_COMPACTION_HELD.
  // It runs only when at least `after` superseded records stand (records on
  // disk beyond the genesis or checkpoint and one per live approval); by
  // default an eighth of the record limit (512).
  compact(directory,request,control={}){return result(async()=>{
   shape(request,['expectedStoreId','expectedRevision','expectedHeadSha256']);shape(control,['proceed','after'],[]);
   const expectedStoreId=request.expectedStoreId,expectedRevision=request.expectedRevision,expectedHeadSha256=request.expectedHeadSha256,proceed=control.proceed??(async()=>true),after=control.after??Math.max(1,Math.floor(bounds.records/8));
   if(!Number.isSafeInteger(expectedRevision)||expectedRevision<0||typeof expectedHeadSha256!=='string'||!SHA.test(expectedHeadSha256)||typeof proceed!=='function'||!Number.isSafeInteger(after)||after<0||after>bounds.records)fail('APPROVAL_ARGUMENT_INVALID');
   let head=await replay(directory,expectedStoreId);
   if(head.revision!==expectedRevision||head.headSha256!==expectedHeadSha256)fail('APPROVAL_CONFLICT');
   if(head.records-1-head.approvals.size<Math.max(after,1))return snapshot(head,{committed:false,changed:false,compacted:false,removed:0});
   const go=async()=>{let ok=false;try{ok=await proceed();}catch{ok=false;}if(ok!==true)fail('APPROVAL_COMPACTION_HELD');};
   let wrote=false,removed=0;
   // Superseded history below the base, lowest first: never read, so removed
   // first (history a held compaction left), and again below a new block.
   async function removeBelow(){
    for(const revision of head.below){
     // Never by name in a folder that was replaced; one already gone (another compaction) is skipped.
     await go();await phase('before-remove');await currentRoot(head.pin);
     try{await io.unlink(path.join(directory,filename(revision)));removed++;}catch(e){if(e.code!=='ENOENT')throw e;}
    }
    if(head.below.length)head=await replay(directory,head.storeId);
   }
   await removeBelow();
   if(!head.baseEndsAtHead){
    const carried=[...head.approvals.values()].sort(byKey),records=[{schemaVersion:1,kind:'checkpoint',storeId:head.storeId,revision:head.revision+1,parentSha256:head.headSha256,approval:null,carried:carried.length},
     ...carried.map((approval,i)=>({schemaVersion:1,kind:'carry',storeId:head.storeId,revision:head.revision+2+i,parentSha256:null,approval}))];
    if(head.records+records.length>onDisk()||head.totalBytes+records.reduce((n,r)=>n+encoded(r).length,0)>bounds.totalBytes)fail('APPROVAL_CAPACITY_EXCEEDED');
    let previous=head;
    for(const record of records){
     await go();record.parentSha256=previous.headSha256;
     const next=await publish(directory,record,head.pin,previous);wrote=true;previous={revision:record.revision,...next};
    }
    // Read back before anything is removed: the whole store must replay with
    // exactly the head just written (the hash chain then proves every record
    // of the block is the bytes written from the approvals read above, so it
    // is the base and answers exactly as before). Anything else removes nothing.
    let after;try{after=await replay(directory,head.storeId);}catch{fail('APPROVAL_COMMIT_UNCERTAIN');}
    if(after.revision!==previous.revision||after.headSha256!==previous.headSha256)fail('APPROVAL_CONFLICT');
    head=after;
   }
   await removeBelow();
   return snapshot(head,{committed:wrote,changed:false,compacted:removed>0||wrote,removed});
  });}
 });
}
module.exports={createExchangeApprovalStore,EXCHANGE_APPROVAL_STORE_LIMITS:LIMITS};
