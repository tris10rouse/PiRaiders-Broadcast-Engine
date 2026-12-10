'use strict';
// BE-006 source catalog service (slice 3b). One object, built only from a
// loader-made source machine, that owns the exchange source provider and the
// exact approval revalidator for that machine. It checks the retained
// canonical source spelling before every operation that reads the source,
// keeps catalog browsing behind its own refresh fence, and hands the manager
// and the provider the revalidator's hooks. Item 4c adds the PC confirmation:
// review (inspection plus the saved approval), confirm and revoke, written to
// this machine's approval store. No journal setup, store setup or source write.
// Item 4d adds playback of approved selections: a manager catalog that lists
// this machine's current confirmations and builds their exchange profiles
// from machine policy, and a runtime factory that hands each runtime this
// service's prepared-media driver.
const fs=require('node:fs/promises'),path=require('node:path'),crypto=require('node:crypto');
const {isGameDayMachineConfig}=require('./game-day-catalog.cjs');
const {createExchangeSourceProvider}=require('./exchange-source-provider.cjs');
const {createApprovalRevalidator}=require('./exchange-approval-policy.cjs');
const {normalizePreparedEventProfile}=require('./prepared-event-profile.cjs');
const {createExchangeApprovalStore}=require('./exchange-approval-store.cjs');
const {canonicalExchangeJSON}=require('./exchange-fingerprints.cjs');
const {normalizeWindow}=require('./production-window.cjs');
const {loadExchangeSnapshot}=require('./exchange-snapshot.cjs');
const {createExchangeReportWriter}=require('./exchange-report-writer.cjs');
const {isInstallationId}=require('./exchange-report.cjs');
const {createExchangeReportHooks}=require('./exchange-report-hooks.cjs');
const {planAcceptance,heldAt}=require('./game-day-acceptance.cjs');
const {EXCHANGE_APPROVAL_STORE_LIMITS}=require('./exchange-approval-store.cjs');
const {loadable,selectionLoadState,gameLoadState}=require('./game-day-loading.cjs');
const {EXCHANGE_SNAPSHOT_LIMITS}=require('./exchange-snapshot.cjs');

const CODE=/^[A-Z][A-Z0-9_]{1,63}$/,SHA=/^[a-f0-9]{64}$/,UUID=/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
// Snapshot folders the offline pin step looks at, at most.
const PIN_SCAN_LIMIT=512;
// Q-095: the service refreshes the catalog by itself every 5 minutes while it
// runs (a refresh by the page counts), bounded to 1 second .. 1 hour.
const ACCEPT_INTERVAL_MS=5*60*1000,ACCEPT_INTERVAL_BOUNDS=[1000,60*60*1000];
// Catalog events and selections one acceptance pass reads, at most. The
// selections agree with the approval store's live approvals (2048).
const ACCEPT_EVENT_LIMIT=1024,ACCEPT_SELECTION_LIMIT=EXCHANGE_APPROVAL_STORE_LIMITS.approvals;
function fault(code){const e=Error(code);e.code=code;return e;}
function codeOf(error){return error&&typeof error.code==='string'&&CODE.test(error.code)?error.code:'SOURCE_SERVICE_FAILED';}
function denied(code){return Object.freeze({ok:false,ready:false,code});}
function comparable(value){const resolved=path.resolve(value);return process.platform==='win32'?resolved.toLowerCase():resolved;}
function plainOptions(value,allowed){
  if(value===undefined)return{};
  if(!value||typeof value!=='object'||![Object.prototype,null].includes(Object.getPrototypeOf(value)))return null;
  const d=Object.getOwnPropertyDescriptors(value);
  if(Reflect.ownKeys(d).some(k=>typeof k!=='string'||!allowed.includes(k)||!Object.hasOwn(d[k],'value')||!d[k].enumerable))return null;
  if(d.signal&&d.signal.value!==undefined&&!(d.signal.value instanceof AbortSignal))return null;
  return d.signal&&d.signal.value!==undefined?{signal:d.signal.value}:{};
}
// Exact plain request objects for the confirmation writes: own enumerable
// data properties, exactly the listed keys.
function plainRequest(value,keys){
  if(!value||typeof value!=='object'||![Object.prototype,null].includes(Object.getPrototypeOf(value)))return false;
  const d=Object.getOwnPropertyDescriptors(value),names=Reflect.ownKeys(d);
  return names.length===keys.length&&names.every(k=>typeof k==='string'&&keys.includes(k)&&Object.hasOwn(d[k],'value')&&d[k].enumerable);
}
function canonical(value){try{return canonicalExchangeJSON(value);}catch{return null;}}
function acceptanceOptions(value){
  if(value===false)return false;
  const raw=value===undefined?{}:value;
  if(!raw||typeof raw!=='object'||Reflect.ownKeys(raw).some(k=>!['nowMs','setTimeout','clearTimeout','intervalMs','limits'].includes(k)))return null;
  const o={nowMs:raw.nowMs??Date.now,setTimeout:raw.setTimeout??setTimeout,clearTimeout:raw.clearTimeout??clearTimeout,intervalMs:raw.intervalMs??ACCEPT_INTERVAL_MS,
    // Tests may lower the pass's limits, never raise them.
    limits:raw.limits??{events:ACCEPT_EVENT_LIMIT,selections:ACCEPT_SELECTION_LIMIT}};
  const l=o.limits;
  if(!l||typeof l!=='object'||Reflect.ownKeys(l).some(k=>!['events','selections'].includes(k))||!Number.isSafeInteger(l.events)||l.events<1||l.events>ACCEPT_EVENT_LIMIT||
    !Number.isSafeInteger(l.selections)||l.selections<1||l.selections>ACCEPT_SELECTION_LIMIT)return null;
  if(typeof o.nowMs!=='function'||typeof o.setTimeout!=='function'||typeof o.clearTimeout!=='function'||!Number.isSafeInteger(o.intervalMs)||
    o.intervalMs<ACCEPT_INTERVAL_BOUNDS[0]||o.intervalMs>ACCEPT_INTERVAL_BOUNDS[1])return null;
  return o;
}
// A copy of a five-string identity tuple; the provider and the store apply
// the real tuple rules.
function ownTuple(value){
  if(!Array.isArray(value)||value.length!==5)return null;
  const copy=[];for(let i=0;i<5;i++){if(!Object.hasOwn(value,i)||typeof value[i]!=='string')return null;copy.push(value[i]);}
  return copy;
}
// The confirmed production window in the store's normal form, or null.
function confirmedWindow(value){
  if(!plainRequest(value,['start','end','prewarmMinutes'])&&!plainRequest(value,['start','end']))return null;
  try{const w=normalizeWindow({start:value.start,end:value.end,prewarmMinutes:value.prewarmMinutes});
    return{start:new Date(w.startMs).toISOString(),end:new Date(w.endMs).toISOString(),prewarmMinutes:w.prewarmMs/60000};}catch{return null;}
}

function createExchangeSourceService(machine,trusted={}){
  if(!isGameDayMachineConfig(machine)||!machine.source||typeof machine.source!=='object')throw fault('SOURCE_SERVICE_MACHINE_INVALID');
  if(!trusted||typeof trusted!=='object'||Reflect.ownKeys(trusted).some(k=>!['provider','approvalStore','realpath','reports','acceptance'].includes(k)))throw fault('SOURCE_SERVICE_OPTIONS_INVALID');
  // Q-095: `acceptance: false` (the setup command) accepts nothing and runs no
  // timer; an object gives it a clock, timers and an interval (tests).
  const accept=acceptanceOptions(trusted.acceptance);if(accept===null)throw fault('SOURCE_SERVICE_OPTIONS_INVALID');
  // Q-055: reports for the Scheduler, when the machine file has `source.reports`.
  // `reports: false` (the setup command) writes none; an object gives the writer and
  // its hooks a clock and timers (tests).
  const reportClock=trusted.reports===undefined?{}:trusted.reports;
  if(reportClock!==false&&(!reportClock||typeof reportClock!=='object'||Reflect.ownKeys(reportClock).some(k=>!['nowMs','offsetMinutes','setTimeout','clearTimeout'].includes(k))))throw fault('SOURCE_SERVICE_OPTIONS_INVALID');
  const s=machine.source,realpath=trusted.realpath??fs.realpath;
  if(typeof realpath!=='function')throw fault('SOURCE_SERVICE_OPTIONS_INVALID');
  // One store object reads for the revalidator and writes PC confirmations.
  const rawStore=trusted.approvalStore===undefined?createExchangeApprovalStore():trusted.approvalStore;
  // The newest completed read of the approval list, by whoever made it (the
  // listing, a review, an admission), for the diagnostics (5c-5): a listing
  // that cannot read the list says so, and one that reads it again says that.
  // Reads finish out of order; a read started earlier never replaces a newer
  // one. It decides nothing: admission stays the revalidator's own read.
  let reads=0,lastRead=null;
  // The shape every reader here needs: the listing's and the review's reader (openStore) uses the same test.
  const readableHead=head=>!!head&&head.ok===true&&Array.isArray(head.approvals)&&Number.isSafeInteger(head.revision)&&typeof head.headSha256==='string';
  // Delegates to the store itself, so a store's own methods keep their receiver (review, fence 84).
  const store=rawStore&&typeof rawStore.open==='function'?Object.freeze({
    open:async(...args)=>{
      const mine=++reads;let head;
      try{head=await rawStore.open(...args);}
      finally{
        const ok=readableHead(head);
        if(!lastRead||mine>lastRead.seq)lastRead={seq:mine,read:ok,revision:ok?head.revision:null,code:ok?null:head&&typeof head.code==='string'&&CODE.test(head.code)?head.code:'APPROVAL_IO_FAILED'};
      }
      return head;},
    append:(...args)=>rawStore.append(...args),
    ...(typeof rawStore.compact==='function'?{compact:(...args)=>rawStore.compact(...args)}:{})}):rawStore;
  const revalidator=createApprovalRevalidator({machine,store});
  let provider,reportHooks=null,courierModule=null;
  // Q-109: this machine's installation id is its report folder's own name
  // (E7); without a valid one it is named in no catalog's `systems` and keeps
  // what a machine not paired yet keeps (EVENT_CATALOG_2.md section 4).
  const leaf=s.reports?path.basename(s.reports.folder):null,installationId=isInstallationId(leaf)?leaf:null;
  try{
    // The provider reads through the retained canonical spelling, never the
    // configured alias (5b-2, SOURCE_MACHINE_POLICY.md › Linked source root):
    // every read below is preceded by sourceRootCode(), which proves the alias
    // resolves to exactly that spelling, and the reader still refuses any link
    // at or inside it.
    provider=createExchangeSourceProvider({providerId:s.providerId,sourceRoot:s.expectedCanonicalRoot,cacheDir:machine.cacheRoot,
      journalDir:s.journalDirectory,storeId:s.journalStoreId,binding:{feedId:s.binding.feedId,epoch:s.binding.epoch},installationId},
      s.reports&&reportClock!==false?{...(trusted.provider??{}),reports:event=>{if(reportHooks)reportHooks.observe(event);}}:trusted.provider??{});
  }catch(error){revalidator.close();throw error;}
  // The writer starts with the service (a heartbeat at start) and closes with it. A
  // writer that cannot be made writes nothing; Game Day runs as before.
  if(s.reports&&reportClock!==false){
    try{
      const engineVersion=String(require('../../package.json').version);
      const writer=createExchangeReportWriter({folder:s.reports.folder,stateDirectory:s.reports.stateDirectory,
        feedId:s.binding.feedId,epoch:s.binding.epoch,engineVersion},{...reportClock});
      reportHooks=createExchangeReportHooks(writer,
        {nowMs:reportClock.nowMs,setTimeout:reportClock.setTimeout,clearTimeout:reportClock.clearTimeout,installationId});
      // Q-074: the courier module, when the machine file has `courier`, reports through this same writer (one
      // instance, one queue and counter: report-2.md E1). It starts with the service and closes before the writer.
      if(machine.courier){
        try{
          courierModule=require('./courier-module.cjs').createCourierModule({courier:machine.courier,writer},
            {...(reportClock.nowMs?{nowMs:reportClock.nowMs}:{}),...(reportClock.setTimeout?{setTimeout:reportClock.setTimeout}:{}),...(reportClock.clearTimeout?{clearTimeout:reportClock.clearTimeout}:{})});
          void courierModule.start();
        }catch{courierModule=null;}
      }
    }catch{reportHooks=null;}
  }
  let closed=false,attempt=0,browsable=false,catalogCode='CATALOG_NOT_READ',writing=false,reading=null,preparationCode=null;
  let lastRefreshMs=null,timer=null,acceptance=Object.freeze({code:'ACCEPTANCE_NOT_RUN',at:null,catalogSequence:null,counts:null,selections:Object.freeze([])});
  // Q-096: the load pass (see loadPass). Its input is the newest finished
  // acceptance pass; `loads` keeps, per accepted selection, what it found.
  let loadInput=null,loadFlight=null,loadAgain=false,loadCall=null,refreshing=0,loadMeta=Object.freeze({code:'LOADING_NOT_RUN',at:null});
  const loads=new Map();
  // Q-096: full verifications of cache folders, reused while each folder's
  // signature (sizes, times, inodes) is unchanged; at most PIN_SCAN_LIMIT.
  const verifiedFolders=new Map();

  // The configured media root may be an alias, but what it resolves to now
  // must be the canonical spelling retained in machine policy. The loader
  // already keeps that spelling apart from every private root, so a match
  // also proves the live source is not one of them. Checked per operation:
  // a remounted or redirected folder is caught on the next read.
  async function sourceRootCode(){
    let actual;try{actual=await realpath(machine.mediaRoot);}catch{return'SOURCE_UNAVAILABLE';}
    if(typeof actual!=='string'||!path.isAbsolute(actual))return'SOURCE_UNAVAILABLE';
    return comparable(actual)===comparable(s.expectedCanonicalRoot)?null:'SOURCE_ROOT_MISMATCH';
  }

  // Browsing authority exists only after this service's newest refresh
  // completed with a matching source root and a provider catalog. Entry to a
  // refresh withdraws it; any failure or newer attempt leaves it withdrawn.
  // Q-095: a refresh that cannot read the catalog is recorded in the
  // acceptance state (its fixed code and time; the last pass's decisions
  // stay beside it), so a stale answer never looks current.
  async function refreshCatalog(options){
    // Q-096: while a refresh runs (and its acceptance pass), the load pass
    // starts no source read; the refresh waits for the one already running.
    refreshing++;
    let answer;try{answer=await refreshOnce(options);}finally{refreshing--;}
    // Then the load pass runs (again) from the newest acceptance pass.
    if(accept&&!closed&&answer.ok===true&&refreshing===0)startLoad();
    if(accept&&!closed&&answer.ok!==true&&!['CATALOG_REFRESH_SUPERSEDED','SOURCE_SERVICE_CLOSED'].includes(answer.code))failedPass(answer.code);
    return answer;
  }
  function failedPass(code){
    acceptanceAnswer(code,{catalogSequence:acceptance.catalogSequence,counts:acceptance.counts,selections:acceptance.selections});
  }
  async function refreshOnce(options){
    const mine=++attempt;browsable=false;
    if(closed)return denied('SOURCE_SERVICE_CLOSED');
    if(accept)lastRefreshMs=accept.nowMs();
    const opts=plainOptions(options,['signal']);
    if(!opts){catalogCode='SOURCE_SERVICE_OPTIONS_INVALID';return denied(catalogCode);}
    const rootCode=await sourceRootCode();
    if(closed)return denied('SOURCE_SERVICE_CLOSED');
    if(mine!==attempt)return denied('CATALOG_REFRESH_SUPERSEDED');
    if(rootCode){catalogCode=rootCode;return denied(rootCode);}
    // An older refresh of this service may still hold the provider's one
    // slot. Wait for it rather than be refused BUSY: the older one is already
    // overtaken and grants nothing, so a BUSY here would leave neither (Q-005).
    while(reading||loadCall){
      await (reading||loadCall).then(()=>{},()=>{});
      if(closed)return denied('SOURCE_SERVICE_CLOSED');
      if(mine!==attempt)return denied('CATALOG_REFRESH_SUPERSEDED');
    }
    let value,call;
    try{call=provider.refreshCatalog(opts);reading=call;value=await call;}
    catch(error){if(mine===attempt&&!closed)catalogCode=codeOf(error);return denied(closed?'SOURCE_SERVICE_CLOSED':mine!==attempt?'CATALOG_REFRESH_SUPERSEDED':codeOf(error));}
    finally{if(call&&reading===call)reading=null;}
    if(closed)return denied('SOURCE_SERVICE_CLOSED');
    if(mine!==attempt)return denied('CATALOG_REFRESH_SUPERSEDED');
    browsable=true;catalogCode=null;
    // Q-095: every refresh that reads the catalog accepts what it lists.
    if(accept)await acceptCatalog(mine);
    return Object.freeze({ok:true,ready:false,catalogSequence:value.catalogSequence,catalog:value.catalog});
  }
  // Q-095 (Q-085 part 2): accepted by itself, never in its game. After a
  // refresh, the catalog's listed events and this machine's confirmations go
  // through game-day-acceptance.cjs; its confirmations are written (each
  // selection inspected again first: an ineligible or unreadable one writes
  // nothing) and its revocations made, one write at a time, under the same
  // one-writer rule as the screen's. A newer refresh or a close stops it.
  // What it decided per selection stays for the page (acceptanceState):
  // selection id, event key and a fixed code, never a path or label.
  function acceptanceAnswer(code,extra={}){
    acceptance=Object.freeze({code,at:new Date(accept.nowMs()).toISOString(),...extra});return acceptance;
  }
  function readCatalogEvents(revision){
    const events=[];let offset=0,count=0;
    for(;;){
      const page=provider.catalogEventsPage({revision,offset,limit:64});
      if(!page||page.ok!==true)throw fault(page&&typeof page.code==='string'&&CODE.test(page.code)?page.code:'CATALOG_UNAVAILABLE');
      for(const event of page.events){
        if(events.length>=accept.limits.events)throw fault('ACCEPTANCE_CAPACITY');
        const selections=[];let at=0;
        for(;;){
          const part=provider.catalogSelectionsPage({revision,eventKey:event.eventKey,offset:at,limit:64});
          if(!part||part.ok!==true)throw fault(part&&typeof part.code==='string'&&CODE.test(part.code)?part.code:'CATALOG_UNAVAILABLE');
          count+=part.selections.length;if(count>accept.limits.selections)throw fault('ACCEPTANCE_CAPACITY');
          selections.push(...part.selections);
          if(part.nextOffset===null)break;at=part.nextOffset;
        }
        events.push({eventKey:event.eventKey,eligibility:event.eligibility,timingProposal:event.timingProposal,selections});
      }
      if(page.nextOffset===null)return events;offset=page.nextOffset;
    }
  }
  async function acceptCatalog(mine){
    const stopped=()=>closed||mine!==attempt;
    const answer=await exclusive(async()=>{
      const state=provider.catalogState();
      if(stopped())return denied('CATALOG_REFRESH_SUPERSEDED');
      if(!state||state.available!==true||!state.catalog)return denied('CATALOG_UNAVAILABLE');
      let events;try{events=readCatalogEvents(state.catalog.revision);}catch(error){return denied(codeOf(error));}
      const head=await openStore();
      if(stopped())return denied('CATALOG_REFRESH_SUPERSEDED');
      if(!head.ok)return denied(head.code);
      const binding=canonical(s.binding);
      const records=head.approvals.filter(a=>a&&a.type==='confirm'&&a.providerId===s.providerId&&canonical(a.binding)===binding);
      const plan=planAcceptance({events,records,policyFingerprint:revalidator.policyFingerprint,nowMs:accept.nowMs(),
        setAside:state.catalog.setAside.map(item=>item.eventKey)});
      const codes=new Map(plan.selections.map(item=>[item.selectionId,item.code]));
      const counts={confirmed:0,revoked:0,failed:0,capacityExceeded:0};let heldUnlisted=0;
      // The hold is checked again on the injected clock right before every
      // write: a long pass that began before a warm-up writes nothing of that
      // game once it has begun.
      const heldNow=item=>{
        if(!heldAt(plan.windowsByEvent.get(item.eventKey),accept.nowMs()))return false;
        if(item.selectionId)codes.set(item.selectionId,'HELD_IN_GAME');else heldUnlisted++;return true;
      };
      const failed=(item,code)=>{counts.failed++;if(code==='APPROVAL_CAPACITY_EXCEEDED')counts.capacityExceeded++;if(item.selectionId)codes.set(item.selectionId,code);};
      // Q-106: the store compacts itself (when enough superseded history
      // stands, the store's own rule) at the start of a pass, before its
      // first write, so never between its revocations and its confirmations;
      // and never while any game is in its warm-up or game: every catalog
      // window and every saved window in the store, whatever its provider or
      // binding, asked again on the injected clock before every step.
      const windows=[...[...plan.windowsByEvent.values()].flat(),...head.approvals.filter(a=>a&&a.type==='confirm').map(a=>a.productionWindow)];
      const anyHeld=()=>heldAt(windows,accept.nowMs());
      let compaction=null;
      if(typeof store.compact==='function'&&!anyHeld()){
        let compacted;
        try{compacted=await store.compact(s.approvalDirectory,{expectedStoreId:s.approvalStoreId,expectedRevision:head.revision,expectedHeadSha256:head.headSha256},
          {proceed:async()=>!stopped()&&!anyHeld()});}catch{compacted=null;}
        // No revalidator reread: a compaction never changes an approval, and
        // its next read (at the next write or admission) sees a higher revision.
        if(compacted&&compacted.ok===true){if(compacted.compacted===true)compaction='COMPACTED';}
        else compaction=compacted&&typeof compacted.code==='string'&&CODE.test(compacted.code)?compacted.code:'APPROVAL_IO_FAILED';
        if(stopped())return denied('CATALOG_REFRESH_SUPERSEDED');
      }
      // Revocations first: a nearly full store still takes media away.
      for(const item of plan.revoke){
        if(stopped())return denied('CATALOG_REFRESH_SUPERSEDED');
        if(heldNow(item))continue;
        const written=await write({type:'revoke',providerId:s.providerId,binding:{feedId:s.binding.feedId,epoch:s.binding.epoch},identityTuple:item.identityTuple,confirmation:true},item.identityTuple);
        if(written.ok)counts.revoked++;else failed(item,written.code);
      }
      for(const item of plan.confirm){
        if(stopped())return denied('CATALOG_REFRESH_SUPERSEDED');
        const inspected=await inspectSelection(item.identityTuple);
        if(stopped())return denied('CATALOG_REFRESH_SUPERSEDED');
        let code=null;
        if(!inspected||inspected.ok!==true||!inspected.inspection)code=inspected&&typeof inspected.code==='string'&&CODE.test(inspected.code)?inspected.code:'SOURCE_SERVICE_FAILED';
        else if(inspected.admissionEligible!==true)code='APPROVAL_SELECTION_INELIGIBLE';
        else if(heldNow(item))continue;
        else{
          const written=await write({type:'confirm',providerId:s.providerId,binding:{feedId:s.binding.feedId,epoch:s.binding.epoch},identityTuple:item.identityTuple,
            confirmation:true,machinePolicyFingerprint:revalidator.policyFingerprint,productionWindow:item.productionWindow,offline:item.offline},item.identityTuple);
          if(!written.ok)code=written.code;
        }
        if(code)failed(item,code);else counts.confirmed++;
      }
      const selections=plan.selections.map(item=>Object.freeze({selectionId:item.selectionId,eventKey:item.eventKey,code:codes.get(item.selectionId)}));
      const tally=code=>selections.filter(item=>item.code===code).length;
      // Q-096: what the load pass works from. "Confirmed" (a confirmation
      // under this machine's policy saved before the pass) matters only for
      // a selection whose change is held in its game: it still plays.
      const current=new Set(records.filter(a=>a.machinePolicyFingerprint===revalidator.policyFingerprint).map(a=>canonical(a.identityTuple)));
      const load=Object.freeze({catalogSequence:state.catalog.catalogSequence,windows,windowsByEvent:plan.windowsByEvent,
        events:events.map(event=>Object.freeze({eventKey:event.eventKey,selections:event.selections.map(item=>Object.freeze({selectionId:item.selectionId,
          identityTuple:[...item.identityTuple],playbackFingerprint:item.playbackFingerprint,code:codes.get(item.selectionId),confirmed:current.has(canonical(item.identityTuple))}))}))});
      return Object.freeze({ok:true,catalogSequence:state.catalog.catalogSequence,load,
        // A full approval store is loud: the pass's own code, and counted.
        code:counts.capacityExceeded?'APPROVAL_CAPACITY_EXCEEDED':null,compaction,
        counts:Object.freeze({...counts,accepted:tally('ACCEPTED'),held:tally('HELD_IN_GAME')+plan.heldRevocations+heldUnlisted,windowNotDefined:tally('WINDOW_NOT_DEFINED')}),
        selections:Object.freeze(selections)});
    });
    if(closed)return;
    // A pass a newer refresh overtook leaves the last finished answer.
    if(answer.ok){acceptanceAnswer(answer.code,{catalogSequence:answer.catalogSequence,counts:answer.counts,selections:answer.selections,compaction:answer.compaction});loadInput=answer.load;}
    else if(answer.code!=='CATALOG_REFRESH_SUPERSEDED'&&answer.code!=='SOURCE_SERVICE_CLOSED')acceptanceAnswer(answer.code,{catalogSequence:null,counts:null,selections:Object.freeze([])});
  }
  function acceptanceState(){
    if(!accept)return Object.freeze({code:'ACCEPTANCE_OFF',at:null,catalogSequence:null,counts:null,selections:Object.freeze([])});
    return acceptance;
  }
  // Q-096 (Q-085 part 3): media loaded by itself, Ready or Loading. After
  // every finished acceptance pass, in the background (the refresh does not
  // wait for it), one pass loads each accepted selection's pictures into this
  // PC's cache, one selection at a time:
  // - A verified snapshot of exactly the current playback already in the
  //   cache is Ready: nothing is staged again. The cache is indexed from each
  //   snapshot's small manifest (at most PIN_SCAN_LIMIT folders); a match is
  //   read and verified in full (hashes and pictures) once, and again only
  //   when its folder, manifest or a media file changes (size, times, inode).
  // - Otherwise the provider prepares it (prepareSelection: stage, verify).
  //   A load still running when any game's warm-up begins is aborted at once
  //   (an injected-clock timer); staging publishes by rename, so an abort
  //   leaves no snapshot behind.
  // - Never in a game: while any of this machine's games (every catalog
  //   window and every saved window) is between its warm-up and its end, the
  //   pass makes no source read and no cache verification at all, so a
  //   reload or a press in a game never meets a busy source. Asked again on
  //   the injected clock before every selection. A hold is not a failure:
  //   what was Ready stays Ready (new media for it is held, UPDATE_HELD_IN_GAME,
  //   and loaded after the games end); anything else waits, held
  //   (HELD_IN_GAME), until the games end.
  // - A refresh (the page's or the timer's) wins: the pass starts no cache
  //   check and no source read while one runs (it stops there), and a refresh
  //   that reads the catalog runs it again once its acceptance pass finished.
  // - A selection that keeps failing backs off: 5, then 15, then 60 minutes
  //   between tries; a new catalog or new media for it tries again at once.
  // Nothing here writes the approval store, prepares a runtime or touches
  // playback; activating stays a press.
  const LOAD_BACKOFF_MS=[5*60*1000,15*60*1000,60*60*1000];
  const CACHE_REFUSED=new Set(['CACHE_CHANGED','CACHE_PROVENANCE_MISMATCH','INVALID_MANIFEST','UNEXPECTED_CONTENT','UNSAFE_CACHE','INVALID_SNAPSHOT']);
  function startLoad(){
    if(!accept||closed||!loadInput)return;
    if(loadFlight){loadAgain=true;return;}
    loadFlight=(async()=>{
      do{
        loadAgain=false;
        try{await loadPass(loadInput);}
        catch{
          if(closed)break;
          // Nothing stays "loading" from a pass that broke.
          for(const [id,entry] of loads)if(entry.state==='loading')loads.set(id,{...entry,state:'failed',code:'LOAD_FAILED'});
          loadMeta=Object.freeze({code:'LOAD_FAILED',at:new Date(accept.nowMs()).toISOString()});
        }
      }while(loadAgain&&!closed);
    })().finally(()=>{loadFlight=null;});
  }
  // Resolves once no load pass runs (tests and the setup tooling).
  async function whenLoaded(){while(loadFlight)await loadFlight.then(()=>{},()=>{});}
  async function cacheIndex(){
    let names;
    try{names=(await fs.readdir(machine.cacheRoot)).filter(n=>UUID.test(n)).sort();}
    catch(error){if(error&&error.code==='ENOENT')return new Map();throw fault('LOAD_CACHE_UNREADABLE');}
    if(names.length>PIN_SCAN_LIMIT)throw fault('LOAD_CACHE_TOO_LARGE');
    const index=new Map();
    for(const name of names){
      if(closed)break;
      try{
        const file=path.join(machine.cacheRoot,name,'manifest.json'),st=await fs.lstat(file);
        if(!st.isFile()||st.size<1||st.size>EXCHANGE_SNAPSHOT_LIMITS.manifestBytes)continue;
        const m=JSON.parse(await fs.readFile(file,'utf8')),p=m&&m.source;
        if(m.schemaVersion!==2||!p||p.feedId!==s.binding.feedId||p.epoch!==s.binding.epoch||typeof p.selectionId!=='string'||typeof p.playbackFingerprint!=='string')continue;
        const k=p.selectionId+'\n'+p.playbackFingerprint;
        if(!index.has(k))index.set(k,[]);index.get(k).push(name);
      }catch{}
    }
    return index;
  }
  // A cheap signature of one snapshot folder: the folder, its manifest, its
  // media folder and every media file (size, modified and changed times,
  // inode). A full verification is reused only while it is the same.
  async function folderSignature(dir){
    const part=st=>[st.size,st.mtimeNs,st.ctimeNs,st.ino].join(':');
    const media=path.join(dir,'media'),parts=[part(await fs.lstat(dir,{bigint:true})),part(await fs.lstat(path.join(dir,'manifest.json'),{bigint:true})),part(await fs.lstat(media,{bigint:true}))];
    const names=(await fs.readdir(media)).sort();
    if(names.length>EXCHANGE_SNAPSHOT_LIMITS.maxFiles)return null;
    for(const name of names)parts.push(name+'='+part(await fs.lstat(path.join(media,name),{bigint:true})));
    return parts.join('|');
  }
  async function verifiedInCache(names,target){
    for(const name of names||[]){
      if(closed)return null;
      const dir=path.join(machine.cacheRoot,name);
      let before=null;try{before=await folderSignature(dir);}catch{}
      const known=verifiedFolders.get(name);
      if(before&&known&&known.signature===before&&known.selectionId===target.selectionId&&known.tuple===canonical(target.identityTuple)&&known.fingerprint===target.playbackFingerprint)return name;
      verifiedFolders.delete(name);
      let prepared;try{prepared=await loadExchangeSnapshot(dir);}catch{continue;}
      const p=prepared&&prepared.manifest&&prepared.manifest.source;
      if(p&&prepared.manifest.schemaVersion===2&&p.feedId===s.binding.feedId&&p.epoch===s.binding.epoch&&p.selectionId===target.selectionId&&
        canonical(p.identityTuple)===canonical(target.identityTuple)&&p.playbackFingerprint===target.playbackFingerprint){
        // Remembered only when the folder did not change while it was read.
        let after=null;try{after=await folderSignature(dir);}catch{}
        if(before&&after===before){
          if(verifiedFolders.size>=PIN_SCAN_LIMIT)verifiedFolders.delete(verifiedFolders.keys().next().value);
          verifiedFolders.set(name,{signature:before,selectionId:target.selectionId,tuple:canonical(target.identityTuple),fingerprint:target.playbackFingerprint});
        }
        return name;
      }
    }
    return null;
  }
  // The first warm-up start after nowMs among windows, or null.
  function nextWarmup(windows,nowMs){
    let next=null;
    for(const window of windows||[]){
      let n;try{n=normalizeWindow(window);}catch{continue;}
      const at=n.startMs-n.prewarmMs;if(at>nowMs&&(next===null||at<next))next=at;
    }
    return next;
  }
  // What a selection shows when its media is not loaded and a game holds the
  // pass: what was Ready stays Ready (new media held for after the game);
  // anything else is held, never a failure.
  function heldEntry(entry,fingerprint){
    if(entry&&entry.readyFingerprint)return{...entry,fingerprint,state:'ready',code:entry.readyFingerprint===fingerprint?null:'UPDATE_HELD_IN_GAME'};
    return{...(entry||{}),fingerprint,state:'held',code:'HELD_IN_GAME'};
  }
  async function loadPass(input){
    const iso=()=>new Date(accept.nowMs()).toISOString();
    const targets=[];
    for(const event of input.events)for(const item of event.selections)if(loadable(item.code,item.confirmed))targets.push({...item,eventKey:event.eventKey});
    const wanted=new Set(targets.map(t=>t.selectionId));
    for(const id of [...loads.keys()])if(!wanted.has(id))loads.delete(id);
    const anyInGame=()=>heldAt(input.windows,accept.nowMs());
    // New media for a selection, or a new catalog, resets its retries; new
    // media in a game is held on the Ready snapshot it has.
    for(const t of targets){
      const known=loads.get(t.selectionId);
      if(!known)loads.set(t.selectionId,{fingerprint:t.playbackFingerprint,state:'loading',code:null,readyFingerprint:null,failures:0,retryAt:null,sequence:input.catalogSequence});
      else if(known.fingerprint!==t.playbackFingerprint)loads.set(t.selectionId,{...(anyInGame()?heldEntry(known,t.playbackFingerprint):{...known,fingerprint:t.playbackFingerprint,state:'loading',code:null}),
        failures:0,retryAt:null,sequence:input.catalogSequence});
      else if(known.sequence!==input.catalogSequence)loads.set(t.selectionId,{...known,failures:0,retryAt:null,sequence:input.catalogSequence});
    }
    const set=(t,changes)=>{loads.set(t.selectionId,{...loads.get(t.selectionId),fingerprint:t.playbackFingerprint,...changes});};
    const ready=t=>set(t,{state:'ready',code:null,readyFingerprint:t.playbackFingerprint,failures:0,retryAt:null});
    const failed=(t,code)=>{
      const known=loads.get(t.selectionId),failures=known.code===code&&known.state==='failed'?known.failures+1:1;
      set(t,{state:'failed',code,failures,retryAt:accept.nowMs()+LOAD_BACKOFF_MS[Math.min(failures,LOAD_BACKOFF_MS.length)-1]});
    };
    // Stops the pass for a game: what is not loaded waits for the end.
    const holdAll=from=>{
      for(const t of targets.slice(from)){
        const known=loads.get(t.selectionId);
        if(known.state==='ready'&&known.readyFingerprint===t.playbackFingerprint)continue;
        loads.set(t.selectionId,heldEntry(known,t.playbackFingerprint));
      }
      loadMeta=Object.freeze({code:'LOAD_HELD_IN_GAME',at:iso()});
    };
    if(anyInGame())return holdAll(0);
    if(refreshing)return;
    let index;
    try{index=await cacheIndex();}
    catch(error){for(const t of targets)set(t,{state:'failed',code:codeOf(error)});loadMeta=Object.freeze({code:codeOf(error),at:iso()});return;}
    for(let i=0;i<targets.length;i++){
      const t=targets[i];
      if(closed)return;
      // A newer acceptance pass, or a refresh now: run again from it.
      if(loadAgain||loadInput!==input)return;
      if(refreshing)return;
      if(anyInGame())return holdAll(i);
      const name=await verifiedInCache(index.get(t.selectionId+'\n'+t.playbackFingerprint),t);
      if(closed)return;
      if(name){ready(t);continue;}
      const known=loads.get(t.selectionId);
      // Backing off after repeated failures: no try before its time.
      if(known.state==='failed'&&known.retryAt!==null&&accept.nowMs()<known.retryAt)continue;
      if(known.state!=='failed')set(t,{state:'loading',code:null});
      if(loadAgain||loadInput!==input)return;
      if(refreshing)return;
      if(anyInGame())return holdAll(i);
      const rootCode=await sourceRootCode();
      if(closed)return;
      if(rootCode){failed(t,rootCode);continue;}
      if(refreshing)return;
      if(anyInGame())return holdAll(i);
      // Aborted the moment any game's warm-up begins (asked again on the
      // injected clock when the timer fires).
      const abort=new AbortController();let abortTimer=null;
      const arm=()=>{
        const next=nextWarmup(input.windows,accept.nowMs());if(next===null)return;
        abortTimer=accept.setTimeout(()=>{abortTimer=null;if(anyInGame())abort.abort();else arm();},Math.min(Math.max(next-accept.nowMs(),0),2147483647));
        if(abortTimer&&typeof abortTimer.unref==='function')abortTimer.unref();
      };
      arm();
      let answer;
      try{
        // A copy in the cache whose bytes changed is dropped by the
        // coordinator when it refuses it; one more try stages afresh.
        for(let attempt=0;;attempt++){
          try{loadCall=provider.prepareSelection(t.identityTuple,{signal:abort.signal});answer=await loadCall;}
          catch(error){answer=denied(codeOf(error));}
          finally{loadCall=null;}
          if(attempt>0||answer.ok===true||!CACHE_REFUSED.has(answer.code)||closed||abort.signal.aborted||refreshing||anyInGame())break;
        }
      }finally{if(abortTimer!==null){try{accept.clearTimeout(abortTimer);}catch{}abortTimer=null;}}
      if(closed)return;
      if(abort.signal.aborted||anyInGame())return holdAll(i);
      // The source busy (a screen press holds it): still Loading; the next
      // refresh tries again. Media changed meanwhile: the next pass loads it.
      if(answer.ok===true&&answer.playbackFingerprint===t.playbackFingerprint)ready(t);
      else if(answer.ok===true)set(t,{state:'loading',code:'MEDIA_CHANGED'});
      else if(answer.code==='BUSY')set(t,{state:'loading',code:'BUSY'});
      else failed(t,answer.code);
    }
    loadMeta=Object.freeze({code:null,at:iso()});
  }
  // Per game: Ready, Loading, held for a game, Waiting for the Scheduler,
  // Could not load (a fixed code), ended, or none (no media assigned), with
  // counts; per selection its state and code. Event keys, selection ids and
  // fixed codes only: never a path, a label or a name.
  function loadingState(){
    if(!accept)return Object.freeze({code:'LOADING_OFF',at:null,catalogSequence:null,games:Object.freeze([]),selections:Object.freeze([])});
    const input=loadInput;
    // No acceptance pass has finished yet: its failure code, if it has one.
    if(!input)return Object.freeze({code:acceptance.code&&acceptance.code!=='ACCEPTANCE_NOT_RUN'?acceptance.code:loadMeta.code,at:acceptance.code&&acceptance.code!=='ACCEPTANCE_NOT_RUN'?acceptance.at:loadMeta.at,
      catalogSequence:null,games:Object.freeze([]),selections:Object.freeze([])});
    const inGame=heldAt(input.windows,accept.nowMs());
    const games=[],selections=[];
    for(const event of input.events){
      const items=event.selections.map(item=>{
        const known=loads.get(item.selectionId);
        // Media newer than what the pass has seen: in a game it is held on
        // the Ready snapshot (or held); otherwise it is loading.
        const load=!known?null:known.fingerprint===item.playbackFingerprint?known:inGame?heldEntry(known,item.playbackFingerprint):null;
        const value=selectionLoadState(item.code,item.confirmed,load);
        return Object.freeze({selectionId:item.selectionId,eventKey:event.eventKey,state:value.state,code:value.code});
      });
      selections.push(...items);
      games.push(Object.freeze({eventKey:event.eventKey,...gameLoadState(items)}));
    }
    return Object.freeze({code:loadMeta.code,at:loadMeta.at,catalogSequence:input.catalogSequence,games:Object.freeze(games),selections:Object.freeze(selections)});
  }
  // The timer: every interval, a refresh unless one started within it. It
  // keeps no process alive and stops with the service.
  function schedule(){
    if(!accept||closed)return;
    timer=accept.setTimeout(()=>{timer=null;void tick();},accept.intervalMs);
    if(timer&&typeof timer.unref==='function')timer.unref();
  }
  async function tick(){
    if(closed)return;
    try{if(lastRefreshMs===null||accept.nowMs()-lastRefreshMs>=accept.intervalMs)await refreshCatalog();}
    catch{try{if(!closed)failedPass('ACCEPTANCE_REFRESH_FAILED');}catch{}}
    schedule();
  }
  function browse(method,query){
    if(closed)return denied('SOURCE_SERVICE_CLOSED');
    if(!browsable)return denied('CATALOG_UNAVAILABLE');
    try{return provider[method](query);}catch(error){return denied(codeOf(error));}
  }
  function catalogState(){
    if(closed||!browsable)return Object.freeze({available:false,catalog:null});
    return provider.catalogState();
  }
  // Metadata only: the selected manifest and timing gate, never assets. An
  // inspection is review data for the PC confirmation, not an approval.
  async function inspectSelection(tuple,options){
    if(closed)return denied('SOURCE_SERVICE_CLOSED');
    const opts=plainOptions(options,['signal']);if(!opts)return denied('SOURCE_SERVICE_OPTIONS_INVALID');
    const rootCode=await sourceRootCode();
    if(closed)return denied('SOURCE_SERVICE_CLOSED');
    if(rootCode)return denied(rootCode);
    try{return await provider.inspectSelection(tuple,opts);}catch(error){return denied(closed?'SOURCE_SERVICE_CLOSED':codeOf(error));}
  }
  // PC confirmation (backlog item 4c). The store holds data only; the
  // revalidator stays the one place that decides admission. Every answer is
  // path-free and carries codes, never store or source paths.
  function recordFor(approvals,tuple){
    const binding=canonical(s.binding),key=canonical(tuple);
    return approvals.find(a=>a&&a.providerId===s.providerId&&canonical(a.binding)===binding&&canonical(a.identityTuple)===key)||null;
  }
  function describe(record){
    if(!record||record.type!=='confirm')return null;
    return Object.freeze({productionWindow:Object.freeze({...record.productionWindow}),
      // An approval saved under another machine policy (moved folders, new
      // store or feed) no longer admits anything; the screen says so.
      current:record.machinePolicyFingerprint===revalidator.policyFingerprint,offlinePinned:record.offline!==null});
  }
  async function openStore(){
    let head;try{head=await store.open(s.approvalDirectory,s.approvalStoreId);}catch{head=null;}
    if(!readableHead(head))
      return{ok:false,code:head&&typeof head.code==='string'&&CODE.test(head.code)?head.code:'APPROVAL_IO_FAILED'};
    return head;
  }
  async function approvalState(tuple){
    const head=await openStore();
    if(!head.ok)return Object.freeze({read:false,code:head.code,record:null});
    return Object.freeze({read:true,code:null,revision:head.revision,record:describe(recordFor(head.approvals,tuple))});
  }
  // Review data for the confirmation screen: a fresh metadata inspection and
  // what the store says now. It approves nothing.
  async function reviewSelection(tuple,options){
    if(closed)return denied('SOURCE_SERVICE_CLOSED');
    const owned=ownTuple(tuple);if(!owned)return denied('SOURCE_SELECTION_INVALID');
    const inspected=await inspectSelection(owned,options);
    if(closed)return denied('SOURCE_SERVICE_CLOSED');
    if(!inspected||inspected.ok!==true||!inspected.inspection)return denied(inspected&&typeof inspected.code==='string'?inspected.code:'SOURCE_SERVICE_FAILED');
    const approval=await approvalState(owned);
    if(closed)return denied('SOURCE_SERVICE_CLOSED');
    return Object.freeze({ok:true,ready:false,admissionEligible:inspected.admissionEligible===true,inspection:inspected.inspection,approval});
  }
  // One write at a time per service. The store's own expected revision and
  // head make a concurrent writer elsewhere an APPROVAL_CONFLICT. After any
  // attempt the revalidator rereads, so a revocation withdraws admission at
  // once and nothing admits from a read older than this write.
  async function write(approval,tuple){
    const head=await openStore();
    if(closed)return denied('SOURCE_SERVICE_CLOSED');
    if(!head.ok)return denied(head.code);
    let next;
    try{next=await store.append(s.approvalDirectory,{expectedStoreId:s.approvalStoreId,expectedRevision:head.revision,expectedHeadSha256:head.headSha256,approval});}
    catch{next=null;}
    await revalidator.refresh();
    if(!next||next.ok!==true||!Array.isArray(next.approvals))return denied(next&&typeof next.code==='string'&&CODE.test(next.code)?next.code:'APPROVAL_IO_FAILED');
    return Object.freeze({ok:true,ready:false,changed:next.changed===true,revision:next.revision,approval:describe(recordFor(next.approvals,tuple))});
  }
  async function exclusive(operation){
    if(closed)return denied('SOURCE_SERVICE_CLOSED');
    if(writing)return denied('BUSY');
    writing=true;try{return await operation();}catch{return denied('SOURCE_SERVICE_FAILED');}finally{writing=false;}
  }
  // Confirm: the operator saw one inspection (its revision) and chose one
  // production window. The selection is inspected again here; a changed
  // generation, an ineligible event or an unreachable source writes nothing.
  // Online confirmations only (offline:null): a new confirmation drops an
  // earlier offline pin; the setup command pins again (5b-3).
  function confirmSelection(request){
    if(closed)return Promise.resolve(denied('SOURCE_SERVICE_CLOSED'));
    if(!plainRequest(request,['identityTuple','inspectionRevision','productionWindow']))return Promise.resolve(denied('APPROVAL_REQUEST_INVALID'));
    const tuple=ownTuple(request.identityTuple),revision=request.inspectionRevision,window=confirmedWindow(request.productionWindow);
    if(!tuple||typeof revision!=='string'||!SHA.test(revision))return Promise.resolve(denied('APPROVAL_REQUEST_INVALID'));
    if(!window)return Promise.resolve(denied('APPROVAL_WINDOW_INVALID'));
    return exclusive(async()=>{
      const inspected=await inspectSelection(tuple);
      if(closed)return denied('SOURCE_SERVICE_CLOSED');
      if(!inspected||inspected.ok!==true||!inspected.inspection)return denied(inspected&&typeof inspected.code==='string'?inspected.code:'SOURCE_SERVICE_FAILED');
      if(inspected.inspection.revision!==revision)return denied('APPROVAL_INSPECTION_STALE');
      if(inspected.admissionEligible!==true)return denied('APPROVAL_SELECTION_INELIGIBLE');
      return write({type:'confirm',providerId:s.providerId,binding:{feedId:s.binding.feedId,epoch:s.binding.epoch},identityTuple:tuple,
        confirmation:true,machinePolicyFingerprint:revalidator.policyFingerprint,productionWindow:window,offline:null},tuple);
    });
  }
  // Offline pins (item 5b-3). Only the setup command calls this; no screen
  // or route does. For every current confirmation of this machine whose
  // button the source shows as eligible and complete, it looks in the cache
  // for a verified snapshot of exactly the current playback, and saves that
  // snapshot's id and playback fingerprint in the confirmation, keeping its
  // window, machine policy and confirmation. The confirmation stays good for
  // online startup. Nothing is pinned from source data alone: the cache must
  // hold the prepared pictures (prepared online earlier).
  async function cachedSnapshotId(tuple,selectionId,playbackFingerprint){
    let names;try{names=(await fs.readdir(machine.cacheRoot)).filter(n=>UUID.test(n)).sort();}catch{return null;}
    if(names.length>PIN_SCAN_LIMIT)throw fault('OFFLINE_PIN_CACHE_TOO_LARGE');
    for(const name of names){
      if(closed)return null;
      let prepared;try{prepared=await loadExchangeSnapshot(path.join(machine.cacheRoot,name));}catch{continue;}
      const p=prepared&&prepared.manifest&&prepared.manifest.source;
      if(p&&prepared.manifest.schemaVersion===2&&p.feedId===s.binding.feedId&&p.epoch===s.binding.epoch&&p.selectionId===selectionId&&
        canonical(p.identityTuple)===canonical(tuple)&&p.playbackFingerprint===playbackFingerprint)return name;
    }
    return null;
  }
  function currentConfirmations(head){
    const binding=canonical(s.binding);
    return head.approvals.filter(a=>a&&a.type==='confirm'&&a.confirmation===true&&a.providerId===s.providerId&&canonical(a.binding)===binding&&
      a.machinePolicyFingerprint===revalidator.policyFingerprint);
  }
  function pinOfflineSelections(){
    return exclusive(async()=>{
      const counts={pinned:0,unchanged:0,notPrepared:0,ineligible:0};
      const first=await openStore();
      if(closed)return denied('SOURCE_SERVICE_CLOSED');
      if(!first.ok)return denied(first.code);
      for(const approval of currentConfirmations(first)){
        const tuple=ownTuple(approval.identityTuple);if(!tuple)continue;
        const inspected=await inspectSelection(tuple);
        if(closed)return denied('SOURCE_SERVICE_CLOSED');
        if(!inspected||inspected.ok!==true||!inspected.inspection)return denied(inspected&&typeof inspected.code==='string'?inspected.code:'SOURCE_SERVICE_FAILED');
        const selection=inspected.inspection.selection;
        if(inspected.admissionEligible!==true){counts.ineligible++;continue;}
        if(selection.manifestState!=='complete'||!SHA.test(String(selection.playbackFingerprint))){counts.notPrepared++;continue;}
        let snapshotId;
        try{snapshotId=await cachedSnapshotId(tuple,selection.selectionId,selection.playbackFingerprint);}
        catch(error){await revalidator.refresh();return denied(codeOf(error));}
        if(closed)return denied('SOURCE_SERVICE_CLOSED');
        if(!snapshotId){counts.notPrepared++;continue;}
        const offline={snapshotId,playbackFingerprint:selection.playbackFingerprint};
        if(canonical(approval.offline)===canonical(offline)){counts.unchanged++;continue;}
        // The confirmation must still be exactly the one read above: a
        // revoke or a new confirmation since then wins, and nothing is pinned.
        const head=await openStore();
        if(closed)return denied('SOURCE_SERVICE_CLOSED');
        if(!head.ok)return denied(head.code);
        if(canonical(recordFor(head.approvals,tuple))!==canonical(approval)){await revalidator.refresh();return denied('APPROVAL_CONFLICT');}
        let next;
        try{next=await store.append(s.approvalDirectory,{expectedStoreId:s.approvalStoreId,expectedRevision:head.revision,expectedHeadSha256:head.headSha256,
          approval:{type:'confirm',providerId:approval.providerId,binding:{feedId:approval.binding.feedId,epoch:approval.binding.epoch},identityTuple:tuple,
            confirmation:true,machinePolicyFingerprint:approval.machinePolicyFingerprint,productionWindow:{...approval.productionWindow},offline}});}
        catch{next=null;}
        if(!next||next.ok!==true){await revalidator.refresh();return denied(next&&typeof next.code==='string'&&CODE.test(next.code)?next.code:'APPROVAL_IO_FAILED');}
        counts.pinned++;
      }
      await revalidator.refresh();
      return Object.freeze({ok:true,ready:false,offline:Object.freeze(counts)});
    });
  }
  // Revoke never reads the source: it works with the exchange folder gone.
  function revokeSelection(request){
    if(closed)return Promise.resolve(denied('SOURCE_SERVICE_CLOSED'));
    if(!plainRequest(request,['identityTuple']))return Promise.resolve(denied('APPROVAL_REQUEST_INVALID'));
    const tuple=ownTuple(request.identityTuple);if(!tuple)return Promise.resolve(denied('APPROVAL_REQUEST_INVALID'));
    return exclusive(()=>write({type:'revoke',providerId:s.providerId,binding:{feedId:s.binding.feedId,epoch:s.binding.epoch},identityTuple:tuple,confirmation:true},tuple));
  }
  // The branded prepared-media driver for one exact exchange profile, with
  // this machine's offline authorizer. Online startup checks the source root
  // first. Cached startup never contacts the source: it rereads the approval
  // store so the offline decision is from a completed, current read.
  async function preparedMedia(rawProfile){
    if(closed)throw fault('SOURCE_SERVICE_CLOSED');
    let profile;try{profile=normalizePreparedEventProfile(rawProfile);}catch{throw fault('SOURCE_SERVICE_PROFILE_INVALID');}
    if(profile.provider!=='exchange-v1')throw fault('SOURCE_SERVICE_PROFILE_INVALID');
    if(profile.media.startup.mode==='cached')await revalidator.refresh();
    else{const rootCode=await sourceRootCode();if(rootCode)throw fault(rootCode);}
    if(closed)throw fault('SOURCE_SERVICE_CLOSED');
    return provider.createPreparedMedia(profile,{authorizeOffline:revalidator.authorizeOffline});
  }
  // Playback of approved selections (item 4d). The manager's catalog lists
  // only this machine's current confirmations: same provider, binding and
  // machine-policy fingerprint. It reads the approval store, never the
  // source, so a listing works with the exchange folder gone; preparation
  // reads the source through preparedMedia, and the revalidator still decides
  // admission at every manager boundary. Profiles come from machine policy
  // plus the confirmed tuple and window, never from source data.
  function sha256(text){return crypto.createHash('sha256').update(text,'utf8').digest('hex');}
  function selectionEventId(tuple){return'sel-'+sha256(canonical({providerId:s.providerId,binding:s.binding,identityTuple:tuple})).slice(0,40);}
  function approvedName(tuple){
    // [school year, event key, board key, origin, button label]
    const text=[tuple[4],tuple[1],tuple[2]].filter(Boolean).join(' · ');
    return Array.from(text).slice(0,200).join('');
  }
  async function approvedEntries(){
    if(closed)throw fault('SOURCE_SERVICE_CLOSED');
    const head=await openStore();
    if(closed)throw fault('SOURCE_SERVICE_CLOSED');
    if(!head.ok)throw fault(head.code);
    const binding=canonical(s.binding),entries=[];
    for(const a of head.approvals){
      if(!a||a.type!=='confirm'||a.confirmation!==true||a.providerId!==s.providerId||canonical(a.binding)!==binding||
        a.machinePolicyFingerprint!==revalidator.policyFingerprint||!a.productionWindow)continue;
      const tuple=ownTuple(a.identityTuple);if(!tuple)continue;
      entries.push({eventId:selectionEventId(tuple),tuple,productionWindow:a.productionWindow,offline:a.offline});
    }
    // Soonest window first; the manager lists at most 128, so keep the latest.
    entries.sort((x,y)=>x.productionWindow.start<y.productionWindow.start?-1:x.productionWindow.start>y.productionWindow.start?1:x.eventId<y.eventId?-1:x.eventId>y.eventId?1:0);
    return entries.slice(-128);
  }
  async function listApproved(){
    const entries=await approvedEntries();
    return Object.freeze(entries.map(e=>Object.freeze({eventId:e.eventId,displayName:approvedName(e.tuple),status:'available'})));
  }
  async function readApproved(eventId){
    if(typeof eventId!=='string'||!/^sel-[a-f0-9]{40}$/.test(eventId))throw fault('CATALOG_INVALID');
    const entry=(await approvedEntries()).find(e=>e.eventId===eventId);
    if(!entry)throw fault('CATALOG_INVALID');
    // Cached startup (5b-3) only when the exchange folder is gone and this
    // confirmation carries an offline pin. A folder that resolves elsewhere
    // stays a source startup and is refused there; the provider and the
    // revalidator still check the pin, the snapshot and the approval.
    let startup={mode:'source'};
    if(entry.offline){
      const rootCode=await sourceRootCode();
      if(closed)throw fault('SOURCE_SERVICE_CLOSED');
      if(rootCode==='SOURCE_UNAVAILABLE')startup={mode:'cached',snapshotId:entry.offline.snapshotId,playbackFingerprint:entry.offline.playbackFingerprint};
    }
    const profile=normalizePreparedEventProfile({schemaVersion:1,provider:'exchange-v1',eventId,productionWindow:{...entry.productionWindow},
      spx:machine.spx,caspar:{...machine.caspar,runtimeDir:path.join(machine.runtimeRoot,eventId)},
      media:{provider:'exchange-ordered-v1',providerId:s.providerId,binding:{feedId:s.binding.feedId,epoch:s.binding.epoch},identityTuple:[...entry.tuple],
        cacheDir:machine.cacheRoot,startup},
      presentation:machine.presentation,rossTalk:machine.rossTalk,output:machine.output});
    const revision=sha256(canonical({eventId,identityTuple:entry.tuple,productionWindow:profile.productionWindow,policyFingerprint:revalidator.policyFingerprint,startup}));
    return Object.freeze({profile,descriptor:Object.freeze({eventId,displayName:approvedName(entry.tuple)}),revision});
  }
  // Wraps a prepared-event runtime factory: each exchange runtime gets this
  // service's driver. A runtime that is never built closes its driver here;
  // a built runtime closes it itself.
  // The cause of the last runtime that could not be built, for the
  // diagnostics (5c-4): the driver's own cause when it has one (a corrupt
  // cached snapshot is CACHE_CHANGED or INVALID_MANIFEST, not the runtime's
  // EVENT_PREPARE_FAILED), else the thrown code; null once a runtime is
  // built. The diagnostics show it only while the manager's last preparation
  // failed that way (PREPARE_FAILED).
  function preparedRuntimeFactory(base){
    if(typeof base!=='function')throw fault('SOURCE_SERVICE_OPTIONS_INVALID');
    return async(profile,options)=>{
      let media;
      try{media=await preparedMedia(profile);}catch(error){preparationCode=codeOf(error);throw error;}
      try{const runtime=await base(profile,{...options,preparedMedia:media});preparationCode=null;return runtime;}
      catch(error){
        let cause=null;try{cause=media.failureCode();}catch{}
        preparationCode=typeof cause==='string'&&CODE.test(cause)?cause:codeOf(error);
        try{media.close();}catch{}throw error;
      }
    };
  }
  function status(){
    const p=provider.snapshot(),v=revalidator.status();
    // A rollback or a closed policy holds until a restart, whatever a later read says.
    const a=v.rolledBack||v.closed||!lastRead?v:{...v,read:lastRead.read,revision:lastRead.revision,code:lastRead.code};
    return Object.freeze({scope:'exchange-source-service',ready:false,providerId:s.providerId,closed,
      catalog:Object.freeze({available:!closed&&browsable,code:closed?'SOURCE_SERVICE_CLOSED':browsable?null:catalogCode}),
      provider:Object.freeze({busy:p.busy,closed:p.closed,observationRevision:p.observationRevision}),
      approvals:Object.freeze({read:a.read,revision:a.revision,code:a.code,rolledBack:a.rolledBack,closed:a.closed}),
      preparation:Object.freeze({code:preparationCode})});
  }
  function close(){if(closed)return;closed=true;browsable=false;attempt++;if(timer!==null){try{accept.clearTimeout(timer);}catch{}timer=null;}revalidator.close();provider.close();if(courierModule){const stopping=courierModule.close();if(reportHooks){const hooks=reportHooks;void stopping.then(()=>hooks.close());}}else if(reportHooks)void reportHooks.close();}
  const service=Object.freeze({
    policyFingerprint:revalidator.policyFingerprint,
    refreshCatalog,catalogState,
    // Q-095: what the newest acceptance pass decided, per selection.
    acceptanceState,
    // Q-096: what is loaded on this PC, per game and per selection.
    loadingState,whenLoaded,
    catalogEventsPage:query=>browse('catalogEventsPage',query),
    catalogSelectionsPage:query=>browse('catalogSelectionsPage',query),
    inspectSelection,reviewSelection,confirmSelection,revokeSelection,preparedMedia,
    // The setup command's offline pin step (5b-3); no screen or route.
    pinOfflineSelections,
    // Pass to createGameDayManager as {catalog} and wrap its runtime factory.
    playbackCatalog:Object.freeze({list:listApproved,read:readApproved}),preparedRuntimeFactory,
    refreshApprovals:()=>revalidator.refresh(),
    // Pass these to createGameDayManager as {admitCandidate,refreshAdmission}.
    admission:Object.freeze({admitCandidate:revalidator.admitCandidate,refreshAdmission:revalidator.refreshAdmission}),
    // Diagnostics (5c-1): whether the exchange folder resolves to the
    // retained spelling now; a code only, never the path.
    // A file at that spelling is not a reachable folder (review, fence 77).
    rootState:async()=>{
      if(closed)return Object.freeze({code:'SOURCE_SERVICE_CLOSED'});
      const rootCode=await sourceRootCode();if(rootCode)return Object.freeze({code:rootCode});
      let folder=false;try{folder=(await fs.stat(s.expectedCanonicalRoot)).isDirectory();}catch{}
      return Object.freeze({code:folder?null:'SOURCE_UNAVAILABLE'});
    },
    // Q-055: the report hooks while the machine file has `source.reports` (Q-056's
    // pairing entry uses its writer), else null.
    reports:reportHooks,
    // Q-074: the courier module while the machine file has `courier` (and reports), else null.
    courier:courierModule,
    status,close});
  schedule();
  return service;
}
module.exports={createExchangeSourceService};
