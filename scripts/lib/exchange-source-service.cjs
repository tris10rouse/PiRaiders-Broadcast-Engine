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
const {loadExchangeSnapshot,readExchangeManifest,readExchangePicture}=require('./exchange-snapshot.cjs');
const {createMediaLibrary}=require('./media-library.cjs');
const {createExchangeReportWriter}=require('./exchange-report-writer.cjs');
const {isInstallationId}=require('./exchange-report.cjs');
const {createExchangeReportHooks}=require('./exchange-report-hooks.cjs');
const {planAcceptance,deadApprovals,catalogWindow,heldAt,heldFor}=require('./game-day-acceptance.cjs');
const {readSendNow,SEND_NOW_CODES,SEND_NOW_MAX_BYTES}=require('./exchange-send-now.cjs');
const {createGameLineups,wholeWindow}=require('./game-lineups.cjs');
const {createFirstArrivals}=require('./first-arrivals.cjs');
const {safeReadFile}=require('./exchange-safe-read.cjs');
const {keepSpxProjects}=require('./graphics-spx.cjs');
const {createClearOut}=require('./clear-out.cjs');
const {createStayMarks}=require('./stay-marks.cjs');
const {createGraphicsExchange}=require('./graphics-exchange.cjs');
const {createVideosExchange}=require('./videos-exchange.cjs');
const {createGameItems}=require('./game-items.cjs');
const {selectionLoadState,graphicLoadState,gameStates,gameLoadState,loadQueue,loadReason}=require('./game-day-loading.cjs');
const {EXCHANGE_APPROVAL_STORE_LIMITS}=require('./exchange-approval-store.cjs');
const {joinSchools}=require('./rehearsal-matchup.cjs');

const CODE=/^[A-Z][A-Z0-9_]{1,63}$/,SHA=/^[a-f0-9]{64}$/,UUID=/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
// Snapshot folders the offline pin step looks at, at most.
const PIN_SCAN_LIMIT=4096;
// A game this near keeps clearing out away, as a game that is on does.
const CLEAR_OUT_AHEAD_MS=60*60*1000;
// Q-095: the service refreshes the catalog by itself every 5 minutes while it
// runs (a refresh by the page counts), bounded to 1 second .. 1 hour.
// The first look comes soon after a start, page or no page; then one every interval.
// After a restart in a game's window it waits a minute, so the outputs come back first.
const FIRST_READ_MS=1000,FIRST_READ_IN_GAME_MS=60*1000;
// Google Drive often starts after PiRaiders at sign-in: a read that could not reach the exchange folder is tried again
// soon, more often in the first minutes, so the games come once Drive is there. A PC with no games yet (just paired:
// the Scheduler answers a few minutes later) looks each minute too.
const RETRY_MS=15*1000,SOON_MS=60*1000,RETRY_FOR_MS=15*60*1000,UNREACHED=new Set(['SOURCE_UNAVAILABLE','INPUT_UNAVAILABLE','CATALOG_UNAVAILABLE']);
const ACCEPT_INTERVAL_MS=5*60*1000,ACCEPT_INTERVAL_BOUNDS=[1000,60*60*1000];
// Catalog events and selections one acceptance pass reads, at most. The
// selections agree with the approval store's live approvals (2048).
const ACCEPT_EVENT_LIMIT=1024,ACCEPT_SELECTION_LIMIT=EXCHANGE_APPROVAL_STORE_LIMITS.approvals;
// Q-096: selections one load pass prepares, at most (one at a time); the rest
// load in the next pass.
const LOAD_PER_PASS=16;
// Q-117: how often a running load asks the injected clock whether a game's
// window has begun. Asking again, not one long timer, follows a corrected
// clock or a PC that slept.
const LOAD_HOLD_CHECK_MS=1000;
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

function warmWindows(windows){
  return Object.freeze(windows.map(window=>{
    try{const n=normalizeWindow(window);return Object.freeze({start:new Date(n.startMs-n.prewarmMs).toISOString(),end:new Date(n.endMs).toISOString()});}
    catch{return Object.freeze({start:null,end:null});}
  }));
}
// What a file says that Drive has not brought yet, or not whole.
const COMING=new Set(['MEDIA_FILE_MISSING','LENGTH_MISMATCH']);
function createExchangeSourceService(machine,trusted={}){
  if(!isGameDayMachineConfig(machine)||!machine.source||typeof machine.source!=='object')throw fault('SOURCE_SERVICE_MACHINE_INVALID');
  if(!trusted||typeof trusted!=='object'||Reflect.ownKeys(trusted).some(k=>!['provider','approvalStore','realpath','reports','acceptance','spxFolder','graphicsRead','playing','gamePlays'].includes(k)))throw fault('SOURCE_SERVICE_OPTIONS_INVALID');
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
  const lineups=createGameLineups({file:path.join(machine.runtimeRoot,'game-lineups.json')});
  const arrivals=createFirstArrivals({file:path.join(machine.runtimeRoot,'first-arrivals.json'),nowMs:()=>accept.nowMs()});
  let provider,reportHooks=null,courierModule=null,makeCourier=null,courierShut=null;
  // Q-109: this machine's installation id is its report folder's own name
  // (E7); without a valid one it is named in no catalog's `systems` and keeps
  // what a machine not paired yet keeps (EVENT_CATALOG_2.md section 4).
  const leaf=s.reports?path.basename(s.reports.folder):null,installationId=isInstallationId(leaf)?leaf:null;
  const graphics=createGraphicsExchange({root:s.expectedCanonicalRoot,storeRoot:path.join(machine.cacheRoot,'graphics'),stateFile:path.join(machine.runtimeRoot,'game-graphics.json'),
    typedFile:path.join(machine.runtimeRoot,'game-graphics-typed.json'),binding:s.binding,installationId,gameId:tuple=>gameEventId(tuple)});
  const videos=createVideosExchange({root:s.expectedCanonicalRoot,storeRoot:path.join(machine.cacheRoot,'videos'),stateFile:path.join(machine.runtimeRoot,'game-videos.json'),
    binding:s.binding,installationId,gameId:tuple=>gameEventId(tuple)});
  const drawn=createGameItems({graphics,videos});
  const hasGraphics=eventKey=>drawn.lined().some(tuple=>tuple[1]===eventKey);
  try{
    // The provider reads through the retained canonical spelling, never the
    // configured alias (5b-2, SOURCE_MACHINE_POLICY.md › Linked source root):
    // every read below is preceded by sourceRootCode(), which proves the alias
    // resolves to exactly that spelling, and the reader still refuses any link
    // at or inside it.
    provider=createExchangeSourceProvider({providerId:s.providerId,sourceRoot:s.expectedCanonicalRoot,cacheDir:machine.cacheRoot,
      journalDir:s.journalDirectory,storeId:s.journalStoreId,binding:{feedId:s.binding.feedId,epoch:s.binding.epoch},installationId},
      s.reports&&reportClock!==false?{hasGraphics,...(trusted.provider??{}),reports:event=>{if(reportHooks)reportHooks.observe(event);}}:{hasGraphics,...(trusted.provider??{})});
  }catch(error){revalidator.close();throw error;}
  // The writer starts with the service (a heartbeat at start) and closes with it. A
  // writer that cannot be made writes nothing; Game Day runs as before.
  if(s.reports&&reportClock!==false){
    try{
      const engineVersion=require('./engine-own-version.cjs').ownVersion(path.resolve(__dirname,'..','..'),String(require('../../package.json').version));
      const writer=createExchangeReportWriter({folder:s.reports.folder,stateDirectory:s.reports.stateDirectory,
        feedId:s.binding.feedId,epoch:s.binding.epoch,engineVersion},{...reportClock});
      reportHooks=createExchangeReportHooks(writer,
        {nowMs:reportClock.nowMs,setTimeout:reportClock.setTimeout,clearTimeout:reportClock.clearTimeout,installationId});
      // Q-074: the courier module, when the machine file has `courier`, reports through this same writer (one
      // instance, one queue and counter: report-2.md E1). It starts with the service and closes before the writer.
      if(machine.courier){
        makeCourier=()=>{
          const made=require('./courier-module.cjs').createCourierModule({courier:machine.courier,writer},
            {...(reportClock.nowMs?{nowMs:reportClock.nowMs}:{}),...(reportClock.setTimeout?{setTimeout:reportClock.setTimeout}:{}),...(reportClock.clearTimeout?{clearTimeout:reportClock.clearTimeout}:{})});
          void made.start();
          return made;
        };
        try{courierModule=makeCourier();}catch{courierModule=null;}
      }
    }catch{reportHooks=null;}
  }
  let removing=null,closed=false,attempt=0,browsable=false,catalogCode='CATALOG_NOT_READ',writing=false,reading=null,preparationCode=null;
  let lastRefreshMs=null,refreshing=0,timer=null,acceptance=Object.freeze({code:'ACCEPTANCE_NOT_RUN',at:null,catalogSequence:null,counts:null,selections:Object.freeze([])});
  // Q-096: background loading. loadBase: the newest finished acceptance pass's
  // games (event key; each selection's id, tuple, playback fingerprint and
  // code) and windows. cached: selection id + playback fingerprint -> the
  // verified snapshot's id in the cache (null until the first pass reads the
  // cache). failures: selection id -> {playbackFingerprint, code}.
  let loadBase=null,listsOf=null,cached=null,loader=null,loadCode='LOADING_NOT_RUN',loadAt=null,loadingNow=null;
  const failures=new Map();
  // Copies here that no schedule named when the cache was read: checked in full once one does.
  const dormant=new Map();
  // Q-133: selection id -> the playback fingerprint whose Send now load waits
  // because that selection's playback is open on this PC (MEDIA_ON_OUTPUT).
  const onOutput=new Map();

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
    refreshing++;let answer;
    // A file he cleared out goes first: it is one at a time, and was asked for by the schedule there is.
    while(removing)await removing.catch(()=>{});
    try{answer=await refreshOnce(options);}finally{refreshing--;}
    if(accept&&!closed&&answer.ok!==true&&!['CATALOG_REFRESH_SUPERSEDED','SOURCE_SERVICE_CLOSED'].includes(answer.code))failedPass(answer.code);
    return answer;
  }
  function failedPass(code){
    acceptanceAnswer(code,{catalogSequence:acceptance.catalogSequence,counts:acceptance.counts,selections:acceptance.selections,
      ...(acceptance.sendNow?{sendNow:acceptance.sendNow}:{})});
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
    // Q-096: a background load holds the provider's slot; it stops for the refresh.
    await stopLoading();
    if(closed)return denied('SOURCE_SERVICE_CLOSED');
    if(mine!==attempt)return denied('CATALOG_REFRESH_SUPERSEDED');
    // An older refresh of this service may still hold the provider's one
    // slot. Wait for it rather than be refused BUSY: the older one is already
    // overtaken and grants nothing, so a BUSY here would leave neither (Q-005).
    while(reading){
      await reading.then(()=>{},()=>{});
      if(closed)return denied('SOURCE_SERVICE_CLOSED');
      if(mine!==attempt)return denied('CATALOG_REFRESH_SUPERSEDED');
    }
    // Which games have graphics or videos decides which ones the catalog lists.
    await drawn.load().catch(()=>{});
    if(closed)return denied('SOURCE_SERVICE_CLOSED');
    if(mine!==attempt)return denied('CATALOG_REFRESH_SUPERSEDED');
    let value,call;
    try{call=provider.refreshCatalog(opts);reading=call;value=await call;}
    catch(error){if(mine===attempt&&!closed)catalogCode=codeOf(error);return denied(closed?'SOURCE_SERVICE_CLOSED':mine!==attempt?'CATALOG_REFRESH_SUPERSEDED':codeOf(error));}
    finally{if(call&&reading===call)reading=null;}
    if(closed)return denied('SOURCE_SERVICE_CLOSED');
    if(mine!==attempt)return denied('CATALOG_REFRESH_SUPERSEDED');
    browsable=true;catalogCode=null;
    // Q-095: every refresh that reads the catalog accepts what it lists.
    // Q-096: then its media loads by itself, in the background.
    if(accept&&await acceptCatalog(mine))startLoading(mine);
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
        events.push({eventKey:event.eventKey,displayName:event.displayName,eventDate:event.eventDate,eligibility:event.eligibility,timingProposal:event.timingProposal,selections});
      }
      if(page.nextOffset===null)return events;offset=page.nextOffset;
    }
  }
  // Q-132 (Q-111 part 2): `send-now.json` beside the catalog, read on each
  // pass by the safe read (no link, inside the root, at most 262,144 bytes
  // before any parse). Absent is null (no marks); an unreadable file is
  // SEND_NOW_UNREADABLE and one over the bound SEND_NOW_TOO_LARGE: the whole
  // file is ignored, never the catalog.
  async function readSendNowBytes(){
    try{await fs.lstat(path.join(s.expectedCanonicalRoot,'send-now.json'));}
    catch(error){if(error&&(error.code==='ENOENT'||error.code==='ENOTDIR'))return{bytes:null};return{code:SEND_NOW_CODES.unreadable};}
    try{return{bytes:(await safeReadFile({root:s.expectedCanonicalRoot,relative:'send-now.json',limit:SEND_NOW_MAX_BYTES})).bytes};}
    catch(error){return{code:error&&error.message==='LIMIT_EXCEEDED'?SEND_NOW_CODES.tooLarge:SEND_NOW_CODES.unreadable};}
  }
  async function acceptCatalog(mine){
    const stopped=()=>closed||mine!==attempt;
    const answer=await exclusive(async()=>{
      const state=provider.catalogState();
      if(stopped())return denied('CATALOG_REFRESH_SUPERSEDED');
      if(!state||state.available!==true||!state.catalog)return denied('CATALOG_UNAVAILABLE');
      let events;try{events=readCatalogEvents(state.catalog.revision);}catch(error){return denied(codeOf(error));}
      const file=await readSendNowBytes();
      if(stopped())return denied('CATALOG_REFRESH_SUPERSEDED');
      const marks=file.code?{code:file.code,marks:[],ignored:[]}:
        readSendNow({bytes:file.bytes,feed:{feedId:s.binding.feedId,epoch:s.binding.epoch},catalog:{catalogSequence:state.catalog.catalogSequence,events}});
      const head=await openStore();
      await Promise.all([lineups.load(),arrivals.load(),drawn.load().catch(()=>{})]);
      if(stopped())return denied('CATALOG_REFRESH_SUPERSEDED');
      if(!head.ok)return denied(head.code);
      const binding=canonical(s.binding),year=state.catalog.schoolYear;
      const records=head.approvals.filter(a=>a&&a.type==='confirm'&&a.providerId===s.providerId&&canonical(a.binding)===binding);
      const plan=planAcceptance({events,records,policyFingerprint:revalidator.policyFingerprint,nowMs:accept.nowMs(),
        setAside:state.catalog.setAside.map(item=>item.eventKey),marks:[...marks.marks],saved:savedWindows(),first:arrivals.selections()});
      const had=new Set([...records.map(a=>a.identityTuple[1]),...savedWindows().map(item=>item.eventKey)]);
      // Before its first confirmation, which is what makes it a game there is something of.
      await arrivals.note({first:plan.first,had,windowsByEvent:plan.windowsByEvent,gameIdOf:eventKey=>gameEventId([year,eventKey])});
      if(stopped())return denied('CATALOG_REFRESH_SUPERSEDED');
      const codes=new Map(plan.selections.map(item=>[item.selectionId,item.code]));
      const counts={confirmed:0,revoked:0,retired:0,failed:0,capacityExceeded:0};let heldUnlisted=0;
      // The hold is checked again on the injected clock right before every
      // write: a long pass that began before a warm-up writes nothing of that
      // game once it has begun.
      const heldNow=item=>{
        if(!heldFor(item,plan.windowsByEvent.get(item.eventKey),accept.nowMs()))return false;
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
      // Before any approval is written, so a new button is never playable without its output.
      await rememberLineups(events,records,plan,state.catalog.setAside,year);
      if(stopped())return denied('CATALOG_REFRESH_SUPERSEDED');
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
      // Q-107: confirmations of this feed under an older epoch can never be
      // used again here (game-day-acceptance.cjs `deadApprovals`): revoked
      // first, each by a normal revocation under its own binding (a failed one
      // stops them until the next pass), only while
      // no game anywhere is from its warm-up to its end (asked again before
      // each one), so they never fill the store for the current binding.
      for(const dead of deadApprovals(head.approvals,s.providerId,s.binding)){
        if(stopped())return denied('CATALOG_REFRESH_SUPERSEDED');
        if(anyHeld())break;
        const written=await write({type:'revoke',providerId:dead.providerId,binding:dead.binding,identityTuple:dead.identityTuple,confirmation:true},dead.identityTuple);
        if(written.ok)counts.retired++;else{counts.failed++;if(written.code==='APPROVAL_CAPACITY_EXCEEDED')counts.capacityExceeded++;break;}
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
      if(stopped())return denied('CATALOG_REFRESH_SUPERSEDED');
      const selections=plan.selections.map(item=>Object.freeze({selectionId:item.selectionId,eventKey:item.eventKey,code:codes.get(item.selectionId)}));
      // Q-133: each selection's kept Send now mark goes with it to loading,
      // which asks on its own clock whether the mark counts before every load.
      const markOf=new Map(marks.marks.map(mark=>[canonicalExchangeJSON([mark.eventKey,mark.selectionId]),mark]));
      const base=Object.freeze({year,catalogSequence:state.catalog.catalogSequence,setAside:Object.freeze(state.catalog.setAside.map(item=>item.eventKey)),windowsByEvent:plan.windowsByEvent,events:Object.freeze(events.map(event=>Object.freeze({eventKey:event.eventKey,gameId:gameEventId([year,event.eventKey]),eligible:event.eligibility?.eligible===true,
        selections:Object.freeze(event.selections.map(item=>Object.freeze({selectionId:item.selectionId,identityTuple:Object.freeze([...item.identityTuple]),label:item.displayLabel,
          playbackFingerprint:typeof item.playbackFingerprint==='string'?item.playbackFingerprint:null,acceptance:codes.get(item.selectionId)||null,
          mark:markOf.get(canonicalExchangeJSON([event.eventKey,item.selectionId]))||null})))})))});
      const tally=code=>selections.filter(item=>item.code===code).length;
      // Q-132: the file's code, the marks that count now, and every ignored
      // mark counted by its fixed code (never a key or a name).
      const ignored=new Map(plan.sendNow.ignored);for(const item of marks.ignored)ignored.set(item.code,(ignored.get(item.code)||0)+1);
      const sendNow=Object.freeze({code:marks.code,counting:plan.sendNow.counting,
        ignored:Object.freeze([...ignored].sort((a,b)=>a[0]<b[0]?-1:1).map(([code,count])=>Object.freeze({code,marks:count})))});
      return Object.freeze({ok:true,catalogSequence:state.catalog.catalogSequence,sendNow,
        // A full approval store is loud: the pass's own code, and counted.
        code:counts.capacityExceeded?'APPROVAL_CAPACITY_EXCEEDED':null,compaction,
        counts:Object.freeze({...counts,accepted:tally('ACCEPTED'),held:tally('HELD_IN_GAME')+plan.heldRevocations+heldUnlisted,windowNotDefined:tally('WINDOW_NOT_DEFINED')}),
        selections:Object.freeze(selections),base});
    });
    if(closed)return false;
    // A pass a newer refresh overtook leaves the last finished answer.
    if(answer.ok){acceptanceAnswer(answer.code,{catalogSequence:answer.catalogSequence,counts:answer.counts,selections:answer.selections,compaction:answer.compaction,sendNow:answer.sendNow});loadBase=answer.base;return true;}
    if(answer.code!=='CATALOG_REFRESH_SUPERSEDED'&&answer.code!=='SOURCE_SERVICE_CLOSED')acceptanceAnswer(answer.code,{catalogSequence:null,counts:null,selections:Object.freeze([])});
    return false;
  }
  // Q-171: the order and output of every button, for the playback catalog. A
  // change waits while its game is on (EVENT_CATALOG_3.md section 4), and a game
  // the catalog set aside, or dropped while it was on, stays as it was.
  // The window of every game goes with them, for one that has only graphics or videos.
  async function rememberLineups(events,records,plan,setAside,year){
    const nowMs=accept.nowMs(),on=eventKey=>heldAt(plan.windowsByEvent.get(eventKey)||[],nowMs),aside=new Set(setAside.map(item=>item.eventKey));
    const current=events.map(event=>({game:gameEventId([year,event.eventKey]),window:event.eligibility?.eligible===true?catalogWindow(event.timingProposal):null,held:on(event.eventKey),name:event.displayName,date:event.eventDate,
      items:event.selections.map(item=>({id:selectionEventId(item.identityTuple),output:item.output,waiting:item.waiting!==null,name:item.displayLabel}))}));
    const kept=[...records.map(a=>a.identityTuple),...drawn.lined()].filter(tuple=>aside.has(tuple[1])||on(tuple[1]));
    await lineups.record(current,new Set(kept.map(tuple=>gameEventId(tuple))),nowMs);
  }
  // When this PC last knew each game with graphics or videos to be on.
  function savedWindows(){
    return drawn.lined().map(tuple=>({eventKey:tuple[1],window:lineups.windowFor(gameEventId(tuple))})).filter(item=>item.window);
  }
  // Q-096 (Q-085 part 3): media loaded by itself. After each finished
  // acceptance pass, every accepted selection whose media the cache does not
  // hold yet (verified, with the catalog's playback fingerprint) is prepared
  // into the cache through the provider, one at a time, at most LOAD_PER_PASS
  // a pass. Never while any game is in its window (its warm-up to its end,
  // asked again on the injected clock before every load): its slot would
  // stand in the way of that game's Reload or Stop. A load already running
  // when a window begins is stopped (Q-117): it waits, it did not fail, and
  // the pass after the game loads it. The provider refuses
  // while a playback is prepared on this PC (PLAYBACK_OPEN). A newer refresh,
  // a playback preparation, a page's inspection or a close stops the pass;
  // the next pass goes on. Nothing here activates playback: that stays a press.
  // Q-133 (Q-111 part 3, docs/design/SEND_NOW.md): a selection whose Send now
  // mark counts now (its own game in its window, pressed in that window,
  // before `until`) loads during its game, beside an open playback; nothing
  // else does. Media whose playback is open waits (MEDIA_ON_OUTPUT); a
  // playback's own work stops the load (LOAD_PREEMPTED, not a failure).
  const cacheKey=(selectionId,fingerprint)=>selectionId+'\n'+fingerprint;
  async function indexCache(stopped){
    const index=new Map();
    let names;try{names=await fs.readdir(machine.cacheRoot);}catch{return index;}
    // Cleared out, but cut off before it was gone.
    for(const name of names)if(/^\.clearing-[0-9a-f]{16}$/.test(name))await fs.rm(path.join(machine.cacheRoot,name),{recursive:true,force:true}).catch(()=>{});
    names=names.filter(n=>UUID.test(n)).sort();
    if(names.length>PIN_SCAN_LIMIT)throw fault('LOAD_CACHE_TOO_LARGE');
    // A copy stays all season, so only what the schedule names is read whole.
    const named=new Set(loadBase?loadBase.events.flatMap(event=>event.selections.map(item=>cacheKey(item.selectionId,item.playbackFingerprint))):[]);
    for(const name of names){
      if(stopped())return null;
      let prepared;try{const {source}=(await readExchangeManifest(path.join(machine.cacheRoot,name))).manifest;const key=cacheKey(source.selectionId,source.playbackFingerprint);
        if(!named.has(key)){if(source.feedId===s.binding.feedId&&source.epoch===s.binding.epoch)dormant.set(key,name);continue;}
        prepared=await loadExchangeSnapshot(path.join(machine.cacheRoot,name));}catch{continue;}
      const p=prepared&&prepared.manifest&&prepared.manifest.source;
      if(p&&prepared.manifest.schemaVersion===2&&p.feedId===s.binding.feedId&&p.epoch===s.binding.epoch&&typeof p.selectionId==='string'&&SHA.test(String(p.playbackFingerprint)))
        index.set(cacheKey(p.selectionId,p.playbackFingerprint),name);
    }
    return index;
  }
  // Q-117: each game's catalog window and its saved windows under this
  // machine's binding, the only games this service can play. Saved windows of
  // another provider, feed or epoch count for compaction (it rewrites the
  // whole store) but never here: no playback of theirs can need the slot.
  function loadWindows(base){return[...base.windowsByEvent.values()].flat();}
  // Q-133: whether the selection's Send now mark lifts its game's hold now.
  function lifted(base,item,nowMs){
    const windows=base.windowsByEvent.get(item.eventKey);
    return isFirst(base,item,nowMs)||!!item.mark&&heldAt(windows,nowMs)&&!heldFor(item,windows,nowMs);
  }
  // The first media of a game this PC had nothing for: it loads in its game, beside whatever plays, as media sent now does.
  function isFirst(base,item,nowMs){
    return arrivals.has(item.eventKey,item.selectionId)&&heldAt(base.windowsByEvent.get(item.eventKey),nowMs)&&
      !!cached&&![...cached.keys(),...dormant.keys()].some(key=>key.startsWith(cacheKey(item.selectionId,'')));
  }
  // Whether a game's outputs are on, or about to be. A rehearsal holds nothing back: it ends when a game's time begins.
  const gamePlays=()=>(trusted.gamePlays??trusted.playing)?.();
  // The games first seen while they are on that are not all here yet (first-arrivals.cjs).
  function stillArriving(){
    if(!arrivals.some())return[];
    const items=loadBase?loadItems(loadBase,accept.nowMs()):[],unread=[graphics.status().code,videos.status().code].some(code=>/_CATALOG_UNREADABLE$/.test(code||''));
    return arrivals.waiting({busy:gamePlays()===true,missing:(eventKey,gameId)=>unread||graphics.arriving(eventKey)||
      drawn.items(gameId).some(item=>item.code==='GRAPHIC_ARRIVING'||item.code==='VIDEO_ARRIVING')||
      items.some(item=>item.eventKey===eventKey&&(item.acceptance==='INPUT_UNAVAILABLE'||item.acceptance==='ACCEPTED'&&!item.ready&&(!item.failure||COMING.has(item.failure))))});
  }
  // Graphics and videos come in only while no game is on, except for such a game while no outputs are.
  function quiet(base,nowMs){return !heldAt(loadWindows(base),nowMs)||arrivals.some()&&gamePlays()===false;}
  function loadItems(base,nowMs){
    const items=[];
    for(const event of base.events){
      const inGame=heldAt(base.windowsByEvent.get(event.eventKey),nowMs);
      for(const item of event.selections){
        const failure=failures.get(item.selectionId),sent=lifted(base,{...item,eventKey:event.eventKey},nowMs);
        items.push({...item,eventKey:event.eventKey,held:inGame&&!sent,sent,ready:!!cached&&item.playbackFingerprint!==null&&cached.has(cacheKey(item.selectionId,item.playbackFingerprint)),
          failure:failure&&failure.playbackFingerprint===item.playbackFingerprint?failure.code:null});
      }
    }
    return items;
  }
  function startLoading(mine){
    if(!accept||closed||!loadBase)return;
    const abort=new AbortController(),run={abort,done:null};
    const stopped=()=>closed||mine!==attempt||abort.signal.aborted;
    run.done=(async()=>{
      // The videos' list and the graphics first: they are small and wait for no media. The videos themselves come last.
      const base=loadBase,nowMs=()=>accept.nowMs();
      await forgetTyped();
      const before=new Set(drawn.lined().map(tuple=>tuple[1]));
      const heldGame=eventKey=>heldAt(base.windowsByEvent.get(eventKey),nowMs()),there=!await sourceRootCode().catch(()=>'SOURCE_UNAVAILABLE');
      try{if(there&&!stopped())await videos.refresh({stopped,heldGame});}catch{/* Its status says so. */}
      try{if(there&&!stopped())await graphics.refresh({stopped,heldGame,anyGameOn:()=>!quiet(base,nowMs())});
        // Cut short, the lists are still an earlier schedule's.
        if(there&&!stopped())listsOf=base;
        if(!closed&&typeof trusted.graphicsRead==='function'){const playing=await trusted.graphicsRead(graphics.newest);if(playing)drawn.release(playing);}
        if(!stopped()&&!heldAt(loadWindows(base),nowMs()))await keepSpx(stopped);}catch{/* Its status says so; the media loads anyway. */}
      // The catalog leaves out a game whose media was all removed. With its first graphics or videos it is listed: read it again now.
      if(!stopped()&&drawn.lined().some(tuple=>!before.has(tuple[1])&&!base.events.some(event=>event.eventKey===tuple[1]))){void refreshCatalog().catch(()=>{});}
      try{if(!stopped())loadCode=await loadPass(base,stopped,abort.signal);}
      catch(error){if(!stopped())loadCode=codeOf(error);}
      finally{loadingNow=null;
        if(!stopped())arrivals.passed(base.windowsByEvent.keys());
        // One file can take longer than the time to the next pass, so the copies go on by themselves until a game is on.
        if(there&&!stopped())void videos.copy({stopped:()=>closed,anyGameOn:()=>!loadBase||!quiet(loadBase,nowMs())});
        if(loader===run)loader=null;try{loadAt=new Date(accept.nowMs()).toISOString();}catch{}}
    })();
    loader=run;
  }
  // Only the clock decides when what he typed for a game goes: at every tick and with every read.
  async function forgetTyped(){
    const endOf=eventKey=>{const ends=(loadBase?.windowsByEvent.get(eventKey)||[]).map(window=>Date.parse(window.end)).filter(Number.isFinite);return ends.length?Math.max(...ends):null;};
    try{await graphics.forget({nowMs:accept.nowMs(),endOf});}catch{/* The next one tries again. */}
  }
  // SPX's own project and rundowns of the graphics, for its pages under Settings › Advanced. Nothing plays from them.
  async function keepSpx(stopped){
    const folder=typeof trusted.spxFolder==='function'?trusted.spxFolder():null;
    if(typeof folder==='string'&&folder)await keepSpxProjects({folder:path.resolve(folder),games:graphics.games(),stopped}).catch(()=>{});
  }
  async function stopLoading(){
    const run=loader;if(!run)return;
    run.abort.abort();await run.done;
  }
  // Q-117: one load's own stop, when any game's window begins while it runs.
  // `held()` says it was stopped for that; `end()` stops asking.
  function holdWatch(base,signal){
    const abort=new AbortController();let hold=null,over=false;
    const ask=()=>{
      hold=null;if(over||signal.aborted)return;
      let begun=false;try{begun=heldAt(loadWindows(base),accept.nowMs());}catch{}
      if(begun)abort.abort();else arm();
    };
    const arm=()=>{hold=accept.setTimeout(ask,LOAD_HOLD_CHECK_MS);if(hold&&typeof hold.unref==='function')hold.unref();};
    arm();
    return{signal:AbortSignal.any([signal,abort.signal]),held:()=>abort.signal.aborted,
      end(){over=true;if(hold!==null)accept.clearTimeout(hold);hold=null;}};
  }
  async function loadPass(base,stopped,signal){
    if(cached===null){const index=await indexCache(stopped);if(index===null)return loadCode;cached=index;
      // One a start had to leave out before this says so until its copy is looked at again.
      for(const [selectionId,{playbackFingerprint}] of failures){const key=cacheKey(selectionId,playbackFingerprint);if(cached.has(key)){dormant.set(key,cached.get(key));cached.delete(key);}}}
    // Media removed from the cache since (by hand) is loaded again.
    for(const [k,name] of [...cached]){
      if(stopped())return loadCode;
      try{if(!(await fs.stat(path.join(machine.cacheRoot,name))).isDirectory())cached.delete(k);}catch{cached.delete(k);}
    }
    let loads=0,paused=false;
    for(const item of loadQueue(loadItems(base,accept.nowMs()))){
      if(stopped())return loadCode;
      if(item.playbackFingerprint===null||cached.has(cacheKey(item.selectionId,item.playbackFingerprint)))continue;
      if(loads>=LOAD_PER_PASS)return paused?'LOAD_PAUSED':null;
      // Asked again on the injected clock before every load: during any
      // game only media whose Send now mark counts now loads (Q-133).
      const sent=lifted(base,item,accept.nowMs());
      if(!sent&&heldAt(loadWindows(base),accept.nowMs())){paused=true;continue;}
      const rootCode=await sourceRootCode();
      if(stopped())return loadCode;
      if(rootCode)return rootCode;
      if(sent?!lifted(base,item,accept.nowMs()):heldAt(loadWindows(base),accept.nowMs())){paused=true;continue;}
      // A version the schedule came back to may still be here.
      const key=cacheKey(item.selectionId,item.playbackFingerprint),old=dormant.get(key);dormant.delete(key);
      if(old&&await loadExchangeSnapshot(path.join(machine.cacheRoot,old)).then(()=>true,()=>false)){cached.set(key,old);failures.delete(item.selectionId);if(stopped())return loadCode;continue;}
      if(stopped())return loadCode;
      loads++;loadingNow=item.selectionId;
      // Media sent now loads during its game on purpose: no window stops it.
      const watch=sent?null:holdWatch(base,signal);
      let answer;
      try{answer=await provider.prepareSelection([...item.identityTuple],sent?{signal,beside:true}:{signal:watch.signal});}catch(error){answer={ok:false,code:codeOf(error)};}
      finally{watch?.end();}
      loadingNow=null;
      // Stopped by a newer refresh, a playback or a close: not a failure.
      if(stopped())return loadCode;
      if(answer.ok===true){
        cached.set(cacheKey(answer.selectionId,answer.playbackFingerprint),answer.snapshotId);
        if(answer.playbackFingerprint===item.playbackFingerprint)failures.delete(item.selectionId);
        onOutput.delete(item.selectionId);
        continue;
      }
      // Q-117: stopped because a game's window began: it waits, not a failure.
      if(watch?.held()){paused=true;continue;}
      if(answer.code==='PLAYBACK_OPEN')return answer.code;
      // Q-133: a playback's own work went first (or holds the provider now,
      // BUSY, for a Send now load beside it); the next pass goes on.
      if(answer.code==='LOAD_PREEMPTED'||sent&&answer.code==='BUSY')return loadCode;
      // Q-133: its playback is open: the new version waits, not a failure.
      if(answer.code==='MEDIA_ON_OUTPUT'){onOutput.set(item.selectionId,item.playbackFingerprint);continue;}
      failures.set(item.selectionId,{playbackFingerprint:item.playbackFingerprint,code:answer.code});
    }
    return paused?'LOAD_PAUSED':null;
  }
  // Per game one state and per selection its load state, from the newest
  // acceptance pass and what the cache holds now. Ids, event keys, states,
  // counts and fixed codes only: never a path, label or name. mediaId
  // is the selection's own id and gameId its game's, the one the start route takes (Q-171).
  function loadingState(){
    if(!accept)return Object.freeze({code:'LOADING_OFF',at:null,loading:false,games:Object.freeze([]),selections:Object.freeze([])});
    const base=loadBase;
    if(!base)return Object.freeze({code:'LOADING_NOT_RUN',at:null,loading:false,games:Object.freeze([]),selections:Object.freeze([])});
    const nowMs=accept.nowMs(),anyHeld=heldAt(loadWindows(base),nowMs);
    const paused=anyHeld?'LOAD_PAUSED':loadCode==='PLAYBACK_OPEN'?'PLAYBACK_OPEN':null;
    const byEvent=new Map(base.events.map(event=>[event.eventKey,[]])),selections=[];
    for(const item of loadItems(base,nowMs)){
      // Q-133: media sent now is not paused by its game; it waits only while its playback is open.
      const why=item.sent?onOutput.get(item.selectionId)===item.playbackFingerprint?'MEDIA_ON_OUTPUT':null:paused;
      const state=selectionLoadState({acceptance:item.acceptance,ready:item.ready,failure:item.failure,held:item.held,paused:why});
      byEvent.get(item.eventKey).push(state);
      if(state)selections.push(Object.freeze({selectionId:item.selectionId,eventKey:item.eventKey,mediaId:selectionEventId(item.identityTuple),gameId:gameEventId(item.identityTuple),state:state.state,code:state.code,loadingNow:loadingNow===item.selectionId}));
    }
    // Q-098: a game that could not load carries its fixed reason (loadReason), else null.
    // gameId: the game the start route takes, null for one with nothing lined up.
    const games=base.events.map(event=>{
      const window=lineups.windowFor(event.gameId),shown=drawn.items(event.gameId);
      const states=shown.map(item=>graphicLoadState(item,{window,over:!!window&&Date.parse(window.end)<=nowMs,eligible:event.eligible,paused:anyHeld?'LOAD_PAUSED':null}));
      const game=gameLoadState(gameStates(byEvent.get(event.eventKey),states));
      return Object.freeze({eventKey:event.eventKey,gameId:shown.length||event.selections.length?event.gameId:null,...game,reason:game.state==='COULD_NOT_LOAD'?loadReason(game.code):null});});
    // The newest finished load pass's code (null: it loaded all it could);
    // PLAYBACK_OPEN is told per selection instead.
    const code=loadCode==='PLAYBACK_OPEN'||loadCode==='LOADING_NOT_RUN'&&loader?null:loadCode;
    return Object.freeze({code,at:loadAt,loading:!!loader,
      games:Object.freeze(games),selections:Object.freeze(selections)});
  }
  // Q-122: whether a game is in its window now (its warm-up to its end), from
  // the newest acceptance pass's windows on the injected clock. Before a pass,
  // or with acceptance off, none is known: false.
  function gameOn(){
    if(!accept||!loadBase||closed)return false;
    try{return heldAt(loadWindows(loadBase),accept.nowMs());}catch{return false;}
  }
  // ADR: docs/adr/engine-running-look.md
  function gameWindows(){
    if(!accept)return Object.freeze([]);
    if(!loadBase||closed)return null;
    return warmWindows(loadWindows(loadBase));
  }
  const courierControl=Object.freeze({
    close(){
      if(!courierModule)return Promise.resolve();
      if(!courierShut)courierShut=courierModule.close();
      return courierShut;
    },
    async reopen(){
      if(closed)throw fault('SOURCE_SERVICE_CLOSED');
      if(!courierShut||!makeCourier)return;
      await courierShut;
      if(closed)throw fault('SOURCE_SERVICE_CLOSED');
      courierModule=makeCourier();courierShut=null;
    },
  });
  function acceptanceState(){
    if(!accept)return Object.freeze({code:'ACCEPTANCE_OFF',at:null,catalogSequence:null,counts:null,selections:Object.freeze([])});
    return acceptance;
  }
  // The timer: soon after the start, then every interval, a refresh unless one started within it. It
  // keeps no process alive and stops with the service.
  let waitMs=accept?accept.intervalMs:null,firstTickMs=null;
  function schedule(ms,run=tick){
    if(!accept||closed)return;
    timer=accept.setTimeout(()=>{timer=null;void run();},ms);
    if(timer&&typeof timer.unref==='function')timer.unref();
  }
  async function firstTick(){
    if(closed)return;
    let inGame=false;
    try{const saved=(await approvedGames()).flatMap(entry=>[entry.productionWindow,...entry.items.map(item=>item.productionWindow)]);inGame=saved.length>0&&heldAt(saved,accept.nowMs());}catch{/* None known: read. */}
    if(inGame)schedule(FIRST_READ_IN_GAME_MS);else await tick();
  }
  async function tick(){
    if(closed)return;
    try{firstTickMs??=accept.nowMs();if(lastRefreshMs===null||accept.nowMs()-lastRefreshMs>=waitMs)await refreshCatalog();}
    catch{try{if(!closed)failedPass('ACCEPTANCE_REFRESH_FAILED');}catch{}}
    // After the read, which may say the game moved; without the exchange folder too.
    if(!closed)await forgetTyped();
    waitMs=Math.min(accept.intervalMs,await nextWait());
    schedule(waitMs);
  }
  async function nextWait(){
    if(UNREACHED.has(catalogCode))return accept.nowMs()-firstTickMs<RETRY_FOR_MS?RETRY_MS:SOON_MS;
    if(stillArriving().length)return SOON_MS;
    if(catalogCode===null&&!(await approvedGames().catch(()=>[null])).length)return SOON_MS;
    return accept.intervalMs;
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
    // Q-096: a page's inspection goes before a background load.
    await stopLoading();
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
      let prepared;try{if((await readExchangeManifest(path.join(machine.cacheRoot,name))).manifest.source.selectionId!==selectionId)continue;
        prepared=await loadExchangeSnapshot(path.join(machine.cacheRoot,name));}catch{continue;}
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
    // Q-096: a playback preparation goes before a background load; the
    // provider then refuses loads while its driver is open.
    await stopLoading();
    if(closed)throw fault('SOURCE_SERVICE_CLOSED');
    if(profile.media.startup.mode==='cached')await revalidator.refresh();
    else{const rootCode=await sourceRootCode();if(rootCode)throw fault(rootCode);}
    if(closed)throw fault('SOURCE_SERVICE_CLOSED');
    return provider.createPreparedMedia(profile,{authorizeOffline:revalidator.authorizeOffline,kept});
  }
  // The copy of exactly this version on this PC, also before the first load pass has read them all.
  async function kept(selectionId,playbackFingerprint){
    const key=cacheKey(selectionId,playbackFingerprint),known=cached?.get(key)??dormant.get(key);
    if(known||cached)return known??null;
    for(const name of (await fs.readdir(machine.cacheRoot).catch(()=>[])).filter(n=>UUID.test(n)))try{
      const {source}=(await readExchangeManifest(path.join(machine.cacheRoot,name))).manifest;
      if(source.selectionId===selectionId&&source.playbackFingerprint===playbackFingerprint)return name;
    }catch{/* Not a copy. */}
    return null;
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
  function gameEventId(tuple){return'game-'+sha256(canonical({providerId:s.providerId,binding:s.binding,game:[tuple[0],tuple[1]]})).slice(0,40);}
  // The game's name as the Scheduler last sent it, else what it plays: never an event or board key.
  function gameName(eventId,items){
    const known=lineups.titleFor(eventId)?.name;if(known)return known;
    return Array.from([...new Set(items.map(labelOf))].join(', ')).slice(0,200).join('');
  }
  // tuple: [school year, event key, board key, origin, button label]
  function labelOf(item){return item.name||item.tuple[4];}
  // One entry per game (Q-171): its confirmed buttons in the order the catalog sent.
  async function approvedGames(){
    if(closed)throw fault('SOURCE_SERVICE_CLOSED');
    const head=await openStore();
    if(closed)throw fault('SOURCE_SERVICE_CLOSED');
    if(!head.ok)throw fault(head.code);
    await arrivals.load();const remembered=await lineups.load();
    if(closed)throw fault('SOURCE_SERVICE_CLOSED');
    const binding=canonical(s.binding),games=new Map();
    for(const a of head.approvals){
      if(!a||a.type!=='confirm'||a.confirmation!==true||a.providerId!==s.providerId||canonical(a.binding)!==binding||
        a.machinePolicyFingerprint!==revalidator.policyFingerprint||!a.productionWindow)continue;
      const tuple=ownTuple(a.identityTuple);if(!tuple)continue;
      const eventId=gameEventId(tuple);if(!games.has(eventId))games.set(eventId,[]);
      games.get(eventId).push({id:selectionEventId(tuple),tuple,productionWindow:a.productionWindow,offline:a.offline});
    }
    const entries=[...games].map(([eventId,approved])=>{
      const lineup=lineups.lineupFor(eventId),place=new Map((lineup||[]).map((item,index)=>[item.id,{index,output:item.output,waiting:item.waiting,name:item.name}]));
      const named=approved.filter(item=>place.has(item.id)),known=named.length>0;
      // Outputs are never guessed: a button the saved lineup does not name is left out. With
      // none named (a PC just updated, say) every button is listed, and `read` decides.
      const items=(known?named:approved).map(item=>({...item,index:0,output:1,waiting:false,...place.get(item.id)}))
        .sort((x,y)=>x.index-y.index||(x.id<y.id?-1:x.id>y.id?1:0));
      // A waiting button can still have the window of before a reschedule. One game whose
      // times do not go together is refused when read; it never hides the others.
      let productionWindow;try{productionWindow=wholeWindow(playable(items).map(item=>item.productionWindow));}catch{productionWindow=items[0].productionWindow;}
      return{eventId,items,known,remembered,productionWindow};
    });
    // A game with graphics or videos and no approved media: nothing of it needs an approval, only its time (docs/adr/graphics.md).
    try{await drawn.load();}catch{/* Its status says so; the games with media are listed. */}
    if(closed)throw fault('SOURCE_SERVICE_CLOSED');
    const lined=drawn.lined(),nowMs=lined.length&&accept?accept.nowMs():Date.now();
    for(const tuple of lined){
      const eventId=gameEventId(tuple),productionWindow=lineups.windowFor(eventId);
      if(!games.has(eventId)&&productionWindow&&Date.parse(productionWindow.end)>nowMs)entries.push({eventId,items:[],tuple,known:true,remembered,productionWindow});
    }
    // Soonest window first; the manager lists at most 128, so keep the latest.
    entries.sort((x,y)=>x.productionWindow.start<y.productionWindow.start?-1:x.productionWindow.start>y.productionWindow.start?1:x.eventId<y.eventId?-1:x.eventId>y.eventId?1:0);
    return entries.slice(-128);
  }
  // The Library: every media on this PC and the coming games each is lined up in. A store or
  // a lineup that cannot be read leaves the count unknown; the pictures still show.
  const pictures=createMediaLibrary({cacheRoot:machine.cacheRoot,binding:s.binding});
  async function mediaLibrary(){
    if(closed)throw fault('SOURCE_SERVICE_CLOSED');
    let games=null,coming=null;
    try{
      const nowMs=accept?accept.nowMs():Date.now(),found=new Map(),next=new Set();
      for(const game of await approvedGames()){if(Date.parse(game.productionWindow.end)>nowMs)next.add(game.eventId);for(const item of game.items){
        if(Date.parse(item.productionWindow.end)<=nowMs)continue;
        const key=canonical(item.tuple);if(!found.has(key))found.set(key,new Set());found.get(key).add(game.eventId);
      }}
      games=found;coming=next;
    }catch(error){if(closed)throw error;}
    const newest=new Map();
    if(loadBase)for(const event of loadBase.events)for(const item of event.selections)newest.set(canonical(item.identityTuple),item);
    const media=await pictures.list({gamesOf:tuple=>games&&(games.get(canonical(tuple))||new Set()),newestOf:tuple=>newest.get(canonical(tuple))?.playbackFingerprint??null,nameOf:tuple=>newest.get(canonical(tuple))?.label??labelOf({tuple,name:lineups.lineupFor(gameEventId(tuple))?.find(item=>item.id===selectionEventId(tuple))?.name})});
    return Object.freeze({...media,graphics:await graphicsLibrary(coming),videos:await videosLibrary(coming)});
  }
  // The graphics on this PC, with the coming games each is lined up in.
  async function graphicsLibrary(coming){
    try{await graphics.load();}catch{return Object.freeze([]);}
    return Object.freeze(graphics.library().map(({graphic,games})=>Object.freeze({id:'graphic-'+graphic.sha256,name:graphic.name,games:coming?[...games].filter(game=>coming.has(game)).length:null})).sort((a,b)=>a.name.localeCompare(b.name,'en',{numeric:true})));
  }
  async function videosLibrary(coming){
    try{await videos.load();}catch{return Object.freeze([]);}
    return Object.freeze(videos.library().map(({video,name,games})=>Object.freeze({id:'video-'+video.sha256,name,seconds:Math.round(video.durationMs/1000),codec:video.codec,type:video.type,games:coming?[...games].filter(game=>coming.has(game)).length:null})).sort((a,b)=>a.name.localeCompare(b.name,'en',{numeric:true})));
  }
  // Clear out old files: everything on this PC that no coming game needs, or why nothing may go now. Only a schedule
  // read and accepted just now says so: what is missing, old or unreadable never does. ADR: docs/adr/clear-out.md
  async function clearOutLook(){
    // A refresh takes a moment and says nothing by itself.
    for(let tries=0;(refreshing>0||(loader&&listsOf!==loadBase))&&!removing&&tries<40&&!closed;tries++)await new Promise(resolve=>setTimeout(resolve,250));
    const base=loadBase,state=closed?null:provider.catalogState();
    if(!accept||closed||!browsable||!base||!state.available||!state.catalog||state.catalog.catalogSequence!==base.catalogSequence||await sourceRootCode())return{code:'CLEAR_OUT_NO_SCHEDULE'};
    const nowMs=accept.nowMs(),coming=window=>!(Date.parse(window.end)<=nowMs);
    if(warmWindows(loadWindows(base)).some(window=>coming(window)&&!(Date.parse(window.start)>nowMs+CLEAR_OUT_AHEAD_MS)))return{code:'CLEAR_OUT_GAME_NEAR'};
    if(provider.playbackOpen()||trusted.playing?.())return{code:'CLEAR_OUT_IN_USE'};
    await Promise.all([lineups.load(),drawn.load()]);
    const head=await openStore();if(!head.ok)return{code:'CLEAR_OUT_NO_SCHEDULE'};
    // The copy a game starts with when the exchange folder is gone.
    const pinned=new Set(head.approvals.filter(a=>a?.offline&&(!a.productionWindow||coming(a.productionWindow))).map(a=>a.offline.snapshotId));
    const newest=new Map(base.events.flatMap(event=>event.selections.map(item=>[canonical(item.identityTuple),item])));
    const needed=({name,own,prepared})=>{
      const {identityTuple:tuple,playbackFingerprint}=prepared.manifest.source,item=newest.get(canonical(tuple));
      if(pinned.has(name))return true;
      if(!own)return false;
      if(tuple[0]>base.year||base.setAside.includes(tuple[1]))return true;
      // An older version of a button's pictures is needed until the newest is here.
      return!!item&&(item.playbackFingerprint===null||item.playbackFingerprint===playbackFingerprint||!cached?.has(cacheKey(item.selectionId,item.playbackFingerprint)));
    };
    // The graphics and the videos of this very schedule, read to the end.
    if(listsOf!==base)return{code:'CLEAR_OUT_LOADING'};
    const graphicsHere=graphics.stored(),videosHere=videos.stored();if(!graphicsHere||!videosHere)return{code:'CLEAR_OUT_NO_SCHEDULE'};
    const items=(await pictures.everything()).filter(copy=>!needed(copy)).map(({name,prepared})=>{
      const {source,files}=prepared.manifest,tuple=source.identityTuple;
      return{kind:'pictures',key:name,name:labelOf({tuple,name:lineups.lineupFor(gameEventId(tuple))?.find(item=>item.id===selectionEventId(tuple))?.name})||null,year:tuple[0],bytes:files.reduce((sum,file)=>sum+file.bytes,0),md5s:()=>picturesMd5(name,prepared)};
    });
    for(const [kind,from] of [['video',videosHere],['graphic',graphicsHere]])for(const row of from)if(!row.needed&&!(row.year>base.year))
      items.push({kind,key:row.sha256,name:row.name,year:row.year,bytes:row.bytes,
        // A graphic can't be marked: it is no media of the Media Organizer.
        md5s:kind==='graphic'?async()=>[NOT_MARKED]:async()=>[await videos.md5Of(row.sha256,{active:clearOutActive})]});
    return{year:base.year,items};
  }
  const NOT_MARKED='0'.repeat(32),pictureMd5=new Map();
  function clearOutActive(){if(closed||gameOn())throw fault('CLEAR_OUT_GAME_NEAR');}
  async function picturesMd5(name,prepared){
    if(!pictureMd5.has(name)){
      const all=[];
      for(let index=0;index<prepared.deck.slides.length;index++){clearOutActive();all.push(crypto.createHash('md5').update((await readExchangePicture(prepared,index)).bytes).digest('hex'));}
      pictureMd5.set(name,all);
    }
    return pictureMd5.get(name);
  }
  async function clearOutRemove(kind,keys){
    if(kind==='pictures'){
      await provider.removeSnapshots(keys).catch(()=>{/* What is left is counted below. */});
      const gone=await Promise.all(keys.map(name=>fs.lstat(path.join(machine.cacheRoot,name)).then(()=>false,error=>error?.code==='ENOENT')));
      for(const [index,name] of keys.entries())if(gone[index]){pictureMd5.delete(name);if(cached)for(const [key,value] of [...cached])if(value===name)cached.delete(key);}
      return gone.every(Boolean);
    }
    return(kind==='video'?videos:graphics).remove(keys[0]);
  }
  // The schedule and the media still loading go first; until this one file is gone the next look at the schedule waits.
  async function clearOutTurn(work){
    for(let tries=0;(refreshing>0||loader)&&tries<480&&!closed;tries++)await new Promise(resolve=>setTimeout(resolve,250));
    if(closed||refreshing>0||loader)throw fault('CLEAR_OUT_LOADING');
    removing=Promise.resolve().then(work);
    try{return await removing;}finally{removing=null;}
  }
  const stayMarks=createStayMarks({toEngine:s.expectedCanonicalRoot,boards:machine.courier?.boards.length?machine.courier.boards:null,stateFile:path.join(machine.runtimeRoot,'stay-marks.json')});
  const clearOut=createClearOut({look:clearOutLook,marks:stayMarks.marks,remove:clearOutRemove,turn:clearOutTurn});
  // One game's media for Game Day: each button's name, the Scheduler's output, whether this PC
  // can play it now, and its pictures. Null for a game this PC does not know.
  // Every media of the game, also what still waits, in the Scheduler's order. What the Scheduler removed goes with its approval.
  const mediaRows=(eventId,entry)=>{
    const own=new Set((entry?.items||[]).map(item=>item.id)),gone=new Set((loadBase?.events.find(event=>event.gameId===eventId)?.selections||[]).filter(item=>item.acceptance==='MEDIA_REMOVED').map(item=>selectionEventId(item.identityTuple)));
    return(lineups.lineupFor(eventId)||(entry?.items||[]).map(item=>({id:item.id,output:item.output}))).filter(item=>own.has(item.id)||!gone.has(item.id));
  };
  async function gameLineup(eventId){
    if(typeof eventId!=='string'||!/^game-[a-f0-9]{40}$/.test(eventId))return null;
    const entry=(await approvedGames()).find(value=>value.eventId===eventId),loading=new Map(loadingState().selections.filter(item=>item.gameId===eventId).map(item=>[item.mediaId,item]));
    const shown=await gameGraphics(eventId),clips=await gameVideos(eventId);
    if(!entry&&!lineups.lineupFor(eventId)&&!loading.size&&!shown.items.length&&!clips.items.length)return null;
    await mediaLibrary();
    const approved=new Map((entry?.items||[]).map(item=>[item.id,item])),rows=mediaRows(eventId,entry);
    const items=rows.map(row=>{
      const own=approved.get(row.id),state=loading.get(row.id),kept=own?pictures.find(own.tuple):null;
      return Object.freeze({id:row.id,name:row.name||(own?own.tuple[4]:'Media waiting for the Scheduler'),output:row.output,
        media:kept?.id??null,pictures:kept?.pictures??null,state:state?.state??(own&&kept?'READY':'WAITING'),code:state?.code??null});
    });
    const title=lineups.titleFor(eventId);
    return Object.freeze({name:gameName(eventId,entry?entry.items:[])||'A saved game',date:title?.date??null,items:Object.freeze([...items,...clips.items,...shown.items]),graphics:shown.about.code||!clips.code?shown.about:Object.freeze({...shown.about,code:clips.code})});
  }
  // The game's graphics as items of its lineup, with the fields he can change and the schools whose logo is not on this PC.
  async function gameGraphics(eventId){
    try{await graphics.load();}catch{return{items:[],about:Object.freeze({code:'GRAPHICS_STATE_UNREADABLE',missingLogos:Object.freeze([]),missingNames:Object.freeze([])})};}
    const {code,items}=graphics.gameGraphics(eventId),missing=[];
    for(const logo of graphics.logoCodes(eventId))if(!courierModule||!await Promise.resolve(courierModule.hasLogo(logo)).catch(()=>false))missing.push(logo);
    const known=new Map((missing.length?await schools():[]).map(school=>[school.code,school.name]));
    return{items:items.map(item=>Object.freeze({id:item.id,name:item.name,output:item.output,media:null,pictures:null,state:item.state==='FAILED'?'COULD_NOT_LOAD':item.state,code:item.code,graphic:Object.freeze({picture:item.picture&&'graphic-'+item.picture,fields:item.fields})})),
      about:Object.freeze({code,missingLogos:Object.freeze(missing.sort()),missingNames:Object.freeze(missing.map(logo=>known.get(logo)??null))})};
  }
  async function gameVideos(eventId){
    try{await videos.load();}catch{return{items:[],code:'VIDEOS_STATE_UNREADABLE'};}
    const {code,items}=videos.gameVideos(eventId);
    return{code,items:items.map(item=>Object.freeze({id:item.id,name:item.name,output:item.output,media:null,pictures:null,state:item.state==='FAILED'?'COULD_NOT_LOAD':item.state,code:item.code,video:item.video}))};
  }
  // For a rehearsal's matchups (rehearsal-matchup.cjs): every school this PC knows, by name, and every graphic a game here has now.
  async function schools(){
    await graphics.load().catch(()=>{});
    return joinSchools(courierModule?await courierModule.schools().catch(()=>[]):[],graphics.schools());
  }
  async function graphicsHere(){await graphics.load().catch(()=>{});return graphics.library().filter(value=>value.games.size).map(value=>value.graphic);}
  // What he typed for one graphic of one game: kept on this PC until that game is over. Answers all its fields' values.
  async function typeGraphic(eventId,itemId,values){
    const entry=(await approvedGames()).find(value=>value.eventId===eventId);
    if(!entry)throw fault('GRAPHIC_NOT_READY');
    return graphics.setTyped(eventId,itemId,values,Date.parse(entry.productionWindow.end));
  }
  // The buttons a start can prepare. One still waiting for the Scheduler, or with the
  // exchange folder gone one with no pinned copy, never holds back the rest; when
  // that is all of them, all stay and the preparation says why it is refused.
  function playable(items,offline=false){
    const ready=items.filter(item=>offline?!!item.offline:!item.waiting);
    if(!offline)return ready.length?ready:items;
    // Offline a waiting button plays its pinned copy, unless its game has moved since:
    // then its saved window is the old one.
    const times=new Set(ready.filter(item=>!item.waiting).map(item=>canonical(item.productionWindow)));
    const current=times.size?ready.filter(item=>!item.waiting||times.has(canonical(item.productionWindow))):ready;
    return current.length?current:items;
  }
  async function listApproved(){
    const all=await approvedGames();
    // Asked last: the opener takes this list for the one of the revision it reads right after.
    const coming=new Set(stillArriving()),entries=all.filter(e=>!coming.has(e.eventId)&&(e.items.length>0||graphicsReady(e.eventId)));
    return Object.freeze(entries.map(e=>Object.freeze({eventId:e.eventId,displayName:gameName(e.eventId,playable(e.items)),status:'available'})));
  }
  const graphicsReady=eventId=>drawn.items(eventId).some(item=>item.state==='READY');
  // What can turn a game's outputs on besides the approvals: the games with only graphics or videos, and when each is on.
  function playbackRevision(){
    const approvals=status().approvals.revision;
    // A file of these that could not be read when it was asked for is tried again here; what it says changes the answer.
    void lineups.load();void drawn.load().catch(()=>{});
    return approvals===null?null:approvals+' '+stillArriving().join()+' '+sha256(canonical(drawn.lined().map(tuple=>{const id=gameEventId(tuple);return[id,lineups.windowFor(id),graphicsReady(id),(lineups.lineupFor(id)||[]).some(item=>!item.waiting)];})));
  }
  // `without`: buttons whose media could not be prepared just now. The rest of the game plays without them, as without
  // one that still waits for the Scheduler.
  async function readApproved(eventId,{without=[]}={}){
    if(typeof eventId!=='string'||!/^game-[a-f0-9]{40}$/.test(eventId))throw fault('CATALOG_INVALID');
    const entry=(await approvedGames()).find(e=>e.eventId===eventId);
    // Saved outputs that cannot be read right now are never guessed.
    if(!entry||!entry.remembered)throw fault('CATALOG_INVALID');
    // Cached startup (5b-3) only when the exchange folder is gone and this
    // confirmation carries an offline pin. A folder that resolves elsewhere
    // stays a source startup and is refused there; the provider and the
    // revalidator still check the pin, the snapshot and the approval.
    let offline=false;
    if(!entry.known||entry.items.some(item=>item.offline)){
      const rootCode=await sourceRootCode();
      if(closed)throw fault('SOURCE_SERVICE_CLOSED');
      offline=rootCode==='SOURCE_UNAVAILABLE';
    }
    // No outputs saved yet: the catalog says them, so read it now instead of at the next
    // interval. With the folder gone
    // nothing can, and a service that accepts nothing by itself saves none: Output 1.
    if(accept&&!entry.known&&!offline){
      // Until one pass has finished, and never over a refresh that is still running.
      if(!loadBase&&refreshing===0)void refreshCatalog().catch(()=>{});
      throw fault('CATALOG_INVALID');
    }
    // Media that all waits for the Scheduler again, though it was approved before, leaves a game with only graphics.
    const left=entry.items.filter(item=>!without.includes(item.id)),none=left.every(item=>item.waiting);
    const own=lineups.windowFor(eventId),alone=!offline&&entry.known&&entry.items.length>0&&none&&own&&graphicsReady(eventId);
    const items=alone?[]:playable(left,offline);
    const startupOf=item=>offline&&item.offline?{mode:'cached',snapshotId:item.offline.snapshotId,playbackFingerprint:item.offline.playbackFingerprint}:{mode:'source'};
    // A game with only graphics names no media: its label is no button of the Scheduler's, so nothing could be approved or
    // read for it. The profile carries this PC's renderer and output settings, and the game's own time.
    const carrier={tuple:[...(entry.tuple||entry.items[0].tuple).slice(0,2),'','event','Graphics'],productionWindow:alone?own:entry.productionWindow};
    const profileOf=item=>normalizePreparedEventProfile({schemaVersion:1,provider:'exchange-v1',eventId,productionWindow:{...item.productionWindow},
      spx:machine.spx,caspar:{...machine.caspar,runtimeDir:path.join(machine.runtimeRoot,eventId)},
      media:{provider:'exchange-ordered-v1',providerId:s.providerId,binding:{feedId:s.binding.feedId,epoch:s.binding.epoch},identityTuple:[...item.tuple],
        cacheDir:machine.cacheRoot,startup:startupOf(item)},
      presentation:machine.presentation,rossTalk:machine.rossTalk,output:machine.output});
    const lineup=Object.freeze(items.map(item=>Object.freeze({id:item.id,output:item.output,profile:profileOf(item)})));
    const profile=items.length?normalizePreparedEventProfile({...lineup[0].profile,productionWindow:wholeWindow(items.map(item=>item.productionWindow))}):profileOf(carrier);
    // Graphics and videos that can't be read never hold back the media.
    let shown=Object.freeze([]),all=mediaRows(eventId,entry);await drawn.load().catch(()=>{});try{shown=drawn.parts(eventId);all=[...all,...drawn.items(eventId)];}catch{}
    if(!items.length&&!shown.length)throw fault('CATALOG_INVALID');
    const tuples=new Map(entry.items.map(item=>[item.id,item.tuple]));
    const revision=sha256(canonical({eventId,policyFingerprint:revalidator.policyFingerprint,...(items.length?{}:{productionWindow:profile.productionWindow}),
      lineup:lineup.map(({id,output,profile:own})=>({id,output,identityTuple:own.media.identityTuple,productionWindow:own.productionWindow,startup:own.media.startup})),
      ...(shown.length?{graphics:shown.map(({id,output,graphic})=>({id,output,deck:graphic.deckId}))}:{})}));
    return Object.freeze({profile,descriptor:Object.freeze({eventId,displayName:gameName(eventId,items)}),revision,lineup,...(shown.length?{graphics:shown}:{}),
      // Also what can't play yet: his order counts from the same list his page shows.
      everything:Object.freeze(all.map(({id,output,name})=>{const shownAs=name||tuples.get(id)?.[4];return Object.freeze({id,output,...(shownAs?{name:shownAs}:{})});}))});
  }
  // A game's items by the names the catalog has now: a game that is on can be renamed after its start.
  function namesNow(eventId){
    let shown=[];try{shown=drawn.items(eventId);}catch{}
    return new Map([...mediaRows(eventId),...shown].filter(item=>item.name).map(item=>[item.id,item.name]));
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
  // One button's media that can't be prepared never holds back the game: the error names it (`unplayable`), and the
  // manager builds the game again without it. What may only be Drive halfway through a change (its files don't go
  // together yet, or one can't be read) is named once its game's start has met such a thing for a minute, or a load had failed on it before.
  // Anything else is the whole game's, and names none.
  // The minute is the game's, not each button's, and one that ended a while ago says nothing about a new one.
  const PASSING_MS=60*1000,PASSED_MS=3*60*1000,stumbled=new Map(),PASSING=new Set(['file-changed','too-slow','checks-failed']),ITS_OWN=new Set(['file-missing','picture-unreadable','video-unplayable','too-large']);
  function unplayable(profiles,drivers){
    const ids=[],nowMs=accept?accept.nowMs():Date.now();
    drivers.forEach((driver,index)=>{
      let code=null;try{code=driver.failureCode();}catch{}
      if(typeof code!=='string')return;
      const tuple=profiles[index].media.identityTuple,id=selectionEventId(tuple),reason=loadReason(code),own=ITS_OWN.has(reason);
      if(!own&&!PASSING.has(reason)&&!['INPUT_UNAVAILABLE','SNAPSHOT_IO'].includes(code))return;
      const item=loadBase?.events.flatMap(event=>event.selections).find(value=>canonical(value.identityTuple)===canonical(tuple));
      const version=item?.playbackFingerprint,before=version&&failures.get(item.selectionId)?.playbackFingerprint===version;
      if(!own&&!before){
        const game=profiles[index].eventId,was=stumbled.get(game),since=was&&was.last<=nowMs&&nowMs-was.last<PASSED_MS?was.since:nowMs;
        stumbled.set(game,{since,last:nowMs});if(nowMs-since<PASSING_MS)return;
      }
      ids.push(id);
      if(!version)return;
      // It says it could not load until a load or a start brings it: a copy that is here is looked at again then.
      failures.set(item.selectionId,{playbackFingerprint:version,code});
      const key=cacheKey(item.selectionId,version),copy=cached?.get(key);if(copy){cached.delete(key);dormant.set(key,copy);}
    });
    return ids;
  }
  // Media a preparation brought is here now, also when a load of it failed before.
  function notePrepared(drivers){
    for(const driver of drivers){
      let here=null;try{here=driver.preparedSource();}catch{}
      if(!here)continue;
      const key=cacheKey(here.selectionId,here.playbackFingerprint);cached?.set(key,here.snapshotId);dormant.delete(key);
      if(failures.get(here.selectionId)?.playbackFingerprint===here.playbackFingerprint)failures.delete(here.selectionId);
    }
  }
  function preparedRuntimeFactory(base){
    if(typeof base!=='function')throw fault('SOURCE_SERVICE_OPTIONS_INVALID');
    return async(profile,options)=>{
      const lineup=options?.lineup,media=[],shut=()=>{for(const driver of media)try{driver.close();}catch{}};
      const bare=options?.preparedMedia===null;
      const logos=options?.graphics?{readLogo:code=>courierModule?courierModule.readLogo(code):null}:{};
      try{for(const own of bare?[]:lineup??[profile])media.push(await preparedMedia(own));}catch(error){preparationCode=codeOf(error);shut();throw error;}
      try{const runtime=await base(profile,{...options,...logos,preparedMedia:bare?null:lineup?media:media[0]});preparationCode=null;notePrepared(media);return runtime;}
      catch(error){
        let cause=null;for(const driver of media)try{cause??=driver.failureCode();}catch{}
        preparationCode=typeof cause==='string'&&CODE.test(cause)?cause:codeOf(error);
        const ids=unplayable(lineup??[profile],media);notePrepared(media);
        shut();throw ids.length?Object.assign(fault(codeOf(error)),{unplayable:ids}):error;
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
  function close(){if(closed)return;closed=true;browsable=false;attempt++;if(loader)loader.abort.abort();if(timer!==null){try{accept.clearTimeout(timer);}catch{}timer=null;}revalidator.close();provider.close();if(courierModule){const stopping=courierModule.close();if(reportHooks){const hooks=reportHooks;void stopping.then(()=>hooks.close());}}else if(reportHooks)void reportHooks.close();}
  const service=Object.freeze({
    policyFingerprint:revalidator.policyFingerprint,playbackRevision,
    refreshCatalog,catalogState,mediaLibrary,clearOut,gameLineup,typeGraphic,schools,graphicsHere,graphicPicture:sha=>closed?Promise.reject(fault('SOURCE_SERVICE_CLOSED')):graphics.picture(sha),graphicPackage:sha=>graphics.graphic(sha),graphicsState:()=>graphics.status(),videoFile:sha=>closed?null:videos.video(sha),videosState:()=>videos.status(),mediaPicture:(id,index)=>closed?Promise.reject(fault('SOURCE_SERVICE_CLOSED')):pictures.picture(id,index),
    // Q-095: what the newest acceptance pass decided, per selection.
    acceptanceState,
    // Q-096: per game Ready, Loading, Waiting or Could not load.
    loadingState,
    // Q-122: a game in its window now (the tray's Quit asks first then).
    gameOn,
    catalogEventsPage:query=>browse('catalogEventsPage',query),
    catalogSelectionsPage:query=>browse('catalogSelectionsPage',query),
    inspectSelection,reviewSelection,confirmSelection,revokeSelection,preparedMedia,
    // The setup command's offline pin step (5b-3); no screen or route.
    pinOfflineSelections,
    // Pass to createGameDayManager as {catalog} and wrap its runtime factory.
    playbackCatalog:Object.freeze({list:listApproved,read:readApproved,names:namesNow}),preparedRuntimeFactory,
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
    get courier(){return courierModule;},
    courierControl,gameWindows,
    status,close});
  schedule(FIRST_READ_MS,firstTick);
  return service;
}
module.exports={createExchangeSourceService,warmWindows};
