'use strict';
const { randomBytes } = require('node:crypto');
const path = require('node:path');
const { types: { isPromise } } = require('node:util');
const { normalizePreparedEventProfile } = require('./prepared-event-profile.cjs');
const { normalizeWindow, rehearsalWindow, senderAllowed } = require('./production-window.cjs');
const { createPreparedEventRuntime } = require('./prepared-event-runtime.cjs');
const { OUTPUT_NUMBERS, outputLabel, outputNdiNames, outputProfile } = require('./output-set.cjs');
const { createGameOutputs, runtimeTokens } = require('./game-day-outputs.cjs');
const { sharedWindow, wholeWindow } = require('./game-lineups.cjs');
const { GRAPHIC_CODES } = require('./slideshow-controller.cjs');
const { isGraphicPart, withData } = require('./graphics-media.cjs');
const { isItemPart } = require('./lineup-media.cjs');
const ACTIONS = new Set(['launch','next','previous','toggle-auto','auto','manual','reload','stop']);
// Why a button did nothing, in its fixed word only.
const reason = button => (button.why === 'OUTPUT_STARTING' || GRAPHIC_CODES.includes(button.why) ? { why: button.why } : {});
const EVENT = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
const CANDIDATE = /^[a-f0-9]{48}$/;
const RUNTIME_ERRORS = new Set(['SERVICE_FAULT','RESOLVER_FAILED','RESOLVER_TIMEOUT','CONTROL_INHIBITED','CLOSED','CANCELLED','NOT_READY','BUSY','HANDLER_FAILED','HANDLER_TIMEOUT','CONSOLE_FAULT','EVENT_BOOTSTRAP_FAILED','EVENT_START_FAILED','EVENT_CLOSE_FAILED','SESSION_CLOSE_FAILED','STATE_UNAVAILABLE','CONSOLE_CLOSE_FAILED','CLOSE_FAILED','RENDER_FAILED','RENDER_TIMEOUT','PREPARE_FAILED','PREPARE_TIMEOUT','INVALID_SNAPSHOT','STALE_SESSION','NOT_PLAYING','FAULTED','PRESENTATION_FAILED','TRANSPORT_FAULT','LISTENER_FAILED','SEQUENCE_LIMIT',...GRAPHIC_CODES,'ADMISSION_DENIED','OUTPUT_EMPTY','OUTPUT_OFF','OUTPUT_STARTING','DISPATCH_FAILED','ITEM_NOT_IN_GAME','DELAY_ON']);
function fault(code) { return Object.assign(Error(code), { code }); }
function plain(value) { return value !== null && typeof value === 'object' && [Object.prototype,null].includes(Object.getPrototypeOf(value)); }
function record(value, keys) {
  if (!plain(value) || Reflect.ownKeys(value).length !== keys.length || keys.some(key => !Object.hasOwn(value,key))) return false;
  return Reflect.ownKeys(value).every(key => typeof key === 'string' && keys.includes(key) &&
    Object.hasOwn(Object.getOwnPropertyDescriptor(value,key),'value') && Object.getOwnPropertyDescriptor(value,key).enumerable);
}
function eventId(value) { return typeof value === 'string' && value.length <= 64 && EVENT.test(value); }
function descriptor(raw,{source=false}={}) {
  if (!record(raw,['eventId','displayName']) || !eventId(raw.eventId) || typeof raw.displayName !== 'string' ||
      !raw.displayName.trim() || (source ? raw.displayName.length > 400 || Array.from(raw.displayName).length > 200 : raw.displayName.length > 128) || /[\x00-\x1f\x7f]/.test(raw.displayName)) throw fault('CATALOG_INVALID');
  return Object.freeze({eventId:raw.eventId,displayName:raw.displayName});
}
function listDescriptor(raw) {
  if(record(raw,['eventId','displayName','status']) && raw.status==='available') {
    return Object.freeze({...descriptor({eventId:raw.eventId,displayName:raw.displayName}),status:'available'});
  }
  if(record(raw,['eventId','displayName','status','code']) && raw.status==='invalid' && raw.code==='CATALOG_INVALID' &&
      (raw.eventId===null||eventId(raw.eventId)) && raw.displayName==='Unavailable event') {
    return Object.freeze({eventId:raw.eventId,displayName:'Unavailable event',status:'invalid',code:'CATALOG_INVALID'});
  }
  throw fault('CATALOG_INVALID');
}
function absolute(value) { return typeof value==='string' && !!value && value.length<=4096 && !/[\x00-\x1f\x7f]/.test(value) && path.isAbsolute(value); }
function privateBoundaries(raw,sourceRoot) {
  if(!Array.isArray(raw)||Object.getPrototypeOf(raw)!==Array.prototype||raw.length>3||Reflect.ownKeys(raw).length!==raw.length+1||
      (raw.length>0&&sourceRoot===undefined))throw fault('MANAGER_OPTIONS_INVALID');
  const values=[];
  for(let index=0;index<raw.length;index++){
    const item=Object.getOwnPropertyDescriptor(raw,String(index));
    if(!item||!Object.hasOwn(item,'value')||!item.enumerable||!absolute(item.value))throw fault('MANAGER_OPTIONS_INVALID');
    values.push(item.value);
  }
  return Object.freeze(values);
}
// Every button of the game, in the order the catalog sent; a catalog that names
// no lineup hands over one item, the event itself.
// The profile one output is built from: its buttons share it, and the window they are all in.
function outputGroup(own) {
  return own.length===1?own[0].profile:normalizePreparedEventProfile({...own[0].profile,productionWindow:sharedWindow(own.map(item=>item.profile.productionWindow))});
}
// A game with only graphics has an empty lineup.
function lineupOf(entry,id,profile) {
  if(!Object.hasOwn(entry,'lineup')){
    const output=Object.hasOwn(entry,'output')?entry.output:1;
    if(!OUTPUT_NUMBERS.includes(output))throw fault('CATALOG_INVALID');
    return [{id,output,profile,admissionToken:null}];
  }
  const raw=entry.lineup;
  if(Object.hasOwn(entry,'output')||!Array.isArray(raw)||(raw.length<1&&!(Array.isArray(entry.graphics)&&entry.graphics.length>0))||raw.length>128)throw fault('CATALOG_INVALID');
  const items=raw.map(item=>{
    if(!record(item,['id','output','profile'])||!eventId(item.id)||!OUTPUT_NUMBERS.includes(item.output))throw fault('CATALOG_INVALID');
    const own=normalizePreparedEventProfile(item.profile);
    if(own.eventId!==id||own.provider!==profile.provider)throw fault('CATALOG_INVALID');
    return {id:item.id,output:item.output,profile:own,admissionToken:null};
  });
  if(new Set(items.map(item=>item.id)).size!==items.length)throw fault('CATALOG_INVALID');
  return items;
}
// The game's graphics and videos that this PC can play, each under `graphic`, in the Scheduler's order. ADR: docs/adr/graphics.md
function graphicsOf(entry,items) {
  if(!Object.hasOwn(entry,'graphics'))return [];
  const raw=entry.graphics,ids=new Set(items.map(item=>item.id));
  if(!Array.isArray(raw)||raw.length>200||raw.some(item=>!record(item,['id','output','graphic'])||!eventId(item.id)||ids.has(item.id)||!ids.add(item.id)||
      !OUTPUT_NUMBERS.includes(item.output)||!isItemPart(item.graphic)||item.graphic.item!==item.id))throw fault('CATALOG_INVALID');
  return raw.map(item=>({...item}));
}
// The game's whole lineup, also what can't play yet: an item without a place of its own follows the one before it here.
function everythingOf(entry,playing) {
  if(!Object.hasOwn(entry,'everything'))return playing;
  const raw=entry.everything,ids=new Set();
  if(!Array.isArray(raw)||raw.length>1000||raw.some(item=>!record(item,['id','output',...(item&&Object.hasOwn(item,'name')?['name']:[])])||(item.name!==undefined&&typeof item.name!=='string')||!eventId(item.id)||ids.has(item.id)||!ids.add(item.id)))throw fault('CATALOG_INVALID');
  return [...raw,...playing.filter(item=>!ids.has(item.id))];
}
function ndiNamesFor(profile) { return profile.output.type==='ndi' ? outputNdiNames(profile.output.name) : OUTPUT_NUMBERS.map(outputLabel); }
function publicOutput(value) {
  return Object.freeze({number:value.number,label:value.label,ndiName:value.ndiName,empty:value.empty===true,state:value.state,item:value.item,gaveUp:value.gaveUp===true,
    ready:value.ready===true,mode:value.mode??null,slideCount:value.slideCount??null,
    deck:typeof value.deck==='string'?value.deck:null,windowOpen:value.windowOpen===true,sending:value.sending===true,seenOnNetwork:value.seenOnNetwork,board:value.board,lastError:value.lastError===null?null:RUNTIME_ERRORS.has(value.lastError)?value.lastError:'STATE_UNAVAILABLE'});
}
// What each output of a prepared game was built with, in order: a move since then is not in it.
function publicLineup(value) {
  return Object.freeze(value.map(item=>Object.freeze({id:item.id,output:item.output,count:Number.isSafeInteger(item.count)&&item.count>0?item.count:null})));
}
function result(ok, code, extra) { return Object.freeze({ok,...(code ? {code} : {}),...extra}); }
function expected(raw, candidate = false) {
  return record(raw,['expectedEventId','expectedSelection',...(candidate ? ['candidateId'] : [])]) &&
    (raw.expectedEventId === null || eventId(raw.expectedEventId)) && Number.isSafeInteger(raw.expectedSelection) && raw.expectedSelection >= 0 &&
    (!candidate || (typeof raw.candidateId === 'string' && CANDIDATE.test(raw.candidateId)));
}

/** Trusted Node orchestration only. Catalog/filesystem/HTTP permissions are separate boundaries.
 * One application-owned SPX outlives these sender-only event runtimes.
 */
function createGameDayManager(options = {}) {
  if(!plain(options) || Reflect.ownKeys(options).some(key=>typeof key!=='string' || !['catalog','runtimeFactory','clock','sourceRoot','privateRoots','admitCandidate','refreshAdmission','threeOutputs','outputMoves','switcher'].includes(key) ||
      !Object.hasOwn(Object.getOwnPropertyDescriptor(options,key),'value') || !Object.getOwnPropertyDescriptor(options,key).enumerable)) throw fault('MANAGER_OPTIONS_INVALID');
  const {catalog,runtimeFactory=createPreparedEventRuntime,clock=Date.now,sourceRoot,privateRoots:rawPrivateRoots=[],admitCandidate,refreshAdmission,threeOutputs=false,outputMoves,switcher}=options;
  if(typeof threeOutputs!=='boolean')throw fault('MANAGER_OPTIONS_INVALID');
  if(outputMoves!==undefined&&(!threeOutputs||!outputMoves||['load','arrange','move'].some(key=>typeof outputMoves[key]!=='function')))throw fault('MANAGER_OPTIONS_INVALID');
  if(switcher!==undefined&&(!threeOutputs||!record(switcher,['table','listenerFor'])||typeof switcher.table!=='function'||typeof switcher.listenerFor!=='function'))throw fault('MANAGER_OPTIONS_INVALID');
  if((admitCandidate!==undefined&&typeof admitCandidate!=='function')||(refreshAdmission!==undefined&&typeof refreshAdmission!=='function'))throw fault('MANAGER_OPTIONS_INVALID');
  if(sourceRoot!==undefined && !absolute(sourceRoot)) throw fault('MANAGER_OPTIONS_INVALID');
  const privateRoots=privateBoundaries(rawPrivateRoots,sourceRoot);
  if (!catalog || typeof catalog.list !== 'function' || typeof catalog.read !== 'function' || typeof runtimeFactory !== 'function' || typeof clock !== 'function') throw fault('MANAGER_OPTIONS_INVALID');
  let selection=0, active=null, candidate=null, operation=null, flight=null, inventory=null, admissionFlight=null, closed=false, closing=false, closePromise=null, lastError=null, rebuild=null, lost=null, lastButton=null, refusedAt=null;
  const records = new Set();
  const activeId = () => active?.descriptor.eventId || null;
  function candidateContext(record,item) { return Object.freeze({profile:item.profile,descriptor:record.descriptor,
    revision:record.revision,admissionToken:item.admissionToken}); }
  async function refreshedCandidate(record,token) {
    if(!fresh(token))return false;
    const held={record,token};admissionFlight=held;
    // Every button of the game, one after another: one refusal refuses the game.
    try { for(const item of record.items)if(await refreshAdmission(candidateContext(record,item))!==true||!fresh(token))return false; }
    catch { return false; }
    finally { if(admissionFlight===held)admissionFlight=null; }
    // The caller must run passive admission AFTER awaiting this helper: a queued
    // microtask can invalidate an owner before the caller continuation resumes.
    return fresh(token);
  }
  function candidatePermitted(record) {
    try {
      const sourced=()=>record.profile.provider!=='exchange-v1'||record.items.every(item=>
        require('./exchange-source-provider.cjs').admitExchangeCandidate(item.admissionToken,item.profile)===true);
      if(!sourced())return false;
      if(admitCandidate===undefined)return true;
      for(const item of record.items) {
        const decision=admitCandidate(candidateContext(record,item));
        // Consume native/cross-realm rejected Promises without assimilating an
        // arbitrary truthy thenable. Only literal synchronous true authorizes.
        if(isPromise(decision))void Promise.prototype.then.call(decision,undefined,()=>{});
        if(decision!==true)return false;
      }
      // Optional policy may synchronously invalidate the mandatory source owner.
      return sourced();
    } catch {return false;}
  }
  function matches(raw) { return raw.expectedSelection === selection && raw.expectedEventId === activeId(); }
  function status(record) {
    try { const value=record.runtime.snapshot(); if (!plain(value) || typeof value.preparing !== 'boolean') throw fault('STATE_UNAVAILABLE'); return value; }
    catch { return null; }
  }
  function physicalBarrier() {
    let blocked=admissionFlight!==null;
    for (const record of records) {
      const value=status(record);
      if (!value || value.preparing) blocked=true;
      else if (record.closeState==='closed' && record!==active && record!==candidate) records.delete(record);
    }
    return blocked;
  }
  function policy() {
    let now; try { now=clock(); } catch { return 'CLOCK_INVALID'; }
    if (!Number.isFinite(now)) return 'CLOCK_INVALID';
    return active && senderAllowed(active.window,now) && !rebuilding(active) ? 'WINDOW_ACTIVE' : null;
  }
  // Issue #310: the game on now may be replaced inside its window by itself, built anew with
  // his moves, only while every one of its outputs is black, without a test pattern or a weather delay too. One Play meanwhile keeps it as it is.
  function rebuilding(record) {
    if(rebuild!==record)return false;
    if(record.closeState!=='open')return true;
    try{const live=record.runtime.onAir();return Array.isArray(live)&&live.length===0&&record.runtime.testing?.()!==true;}catch{return false;}
  }
  function admission(raw,{withCandidate=false,window=false,physical=false}={}) {
    if (!expected(raw,withCandidate)) return 'INVALID_REQUEST';
    if (closed) return 'CLOSED';
    if (!matches(raw)) return 'STALE_SELECTION';
    if (operation || flight) return 'BUSY';
    if (withCandidate && (!candidate || candidate.id!==raw.candidateId)) return 'STALE_CANDIDATE';
    if (physical && physicalBarrier()) return 'BUSY';
    const currentPolicy=window ? policy() : null;
    // Snapshot/clock dependencies are trusted code but may synchronously reenter.
    if(closed)return 'CLOSED';
    if(!matches(raw))return 'STALE_SELECTION';
    if(operation||flight)return 'BUSY';
    if(withCandidate&&(!candidate||candidate.id!==raw.candidateId))return 'STALE_CANDIDATE';
    return currentPolicy;
  }
  function settle(token,value) {
    if (token.settled) return;
    token.settled=true;token.resolve(value);token.resolve=null;
  }
  function fresh(token) { return !closed && token.selection===selection && operation===token; }
  function reserve(kind,work,{preparing=false}={}) {
    let resolve;
    const promise=new Promise(done=>{resolve=done;});
    const token={kind,selection,promise,resolve,settled:false};operation=token;
    if (preparing) flight=token;
    const complete=value=>{if(operation===token)operation=null;if(flight===token)flight=null;settle(token,value);};
    void Promise.resolve().then(()=>work(token)).then(complete,()=>{
      if (fresh(token)) lastError='OPERATION_FAILED';
      complete(result(false,closed?'CLOSED':'OPERATION_FAILED'));
    });
    return promise;
  }
  function closeRecord(record) {
    if (record.closePromise) return record.closePromise;
    let resolve,reject;
    const pending=new Promise((yes,no)=>{resolve=yes;reject=no;});record.closePromise=pending;record.closeState='closing';
    // Reserve ownership before trusted runtime callbacks can reenter close().
    let stopping;try { stopping=record.runtime.close(); } catch { stopping=Promise.reject(fault('CLOSE_FAILED')); }
    void Promise.resolve(stopping).then(()=>{record.closeState='closed';resolve();},()=>{
      record.closeState='failed';record.closePromise=null;lastError='CLOSE_FAILED';
      if(closed&&!closing)closePromise=null;
      reject(fault('CLOSE_FAILED'));
    });
    return pending;
  }
  async function cleanupRetiredFailures() {
    for(const value of records) if(value!==active && value!==candidate && value.closeState==='failed') await closeRecord(value);
    physicalBarrier();
  }
  function publicRecord(record,{candidateRecord=false}={}) {
    if (!record) return null;
    const value=status(record);
    const runtime=value ? Object.freeze({state:['prepared','waiting','starting','ready','closing','closed'].includes(value.state)?value.state:'unknown',
      ...(Array.isArray(value.outputs)&&value.outputs.length===OUTPUT_NUMBERS.length?{outputs:Object.freeze(value.outputs.map(publicOutput))}:{}),
      ...(Array.isArray(value.lineup)?{lineup:publicLineup(value.lineup)}:{}),autoMs:record.profile.playback.intervalMs,
      ready:value.ready===true,windowAllowed:value.windowAllowed===true,preparing:value.preparing,output:record.profile.output.type,slideCount:Number.isSafeInteger(value.slideCount)&&value.slideCount>=1&&value.slideCount<=64000?value.slideCount:null,sourceName:record.profile.output.type==='ndi'?record.profile.output.name:null,
      mode:['auto','manual'].includes(value.mode)?value.mode:null,index:Number.isSafeInteger(value.index)&&value.index>=0?value.index:null,restartsExhausted:value.restartsExhausted===true,
      lastError:RUNTIME_ERRORS.has(value.lastError)?value.lastError:value.lastError?'STATE_UNAVAILABLE':null}) :
      Object.freeze({state:'unknown',ready:false,windowAllowed:false,preparing:true,output:record.profile.output.type,slideCount:null,sourceName:record.profile.output.type==='ndi'?record.profile.output.name:null,mode:null,index:null,restartsExhausted:false,lastError:'STATE_UNAVAILABLE'});
    return Object.freeze({...record.descriptor,revision:record.revision,...(candidateRecord?{candidateId:record.id}:{}),
      productionWindow:record.rehearsal||record.profile.productionWindow,...(record.rehearsal?{rehearsal:true}:{}),cleanup:record.closeState,runtime});
  }
  // Issue #311: what the game's one listener heard. A computer that may not send is never named.
  function heard(value){
    if(value.refused===true)refusedAt=value.at;
    else lastButton=Object.freeze({gpi:value.gpi,at:value.at,worked:value.worked===true,listed:value.listed===true,...(value.missing===true?{missing:true}:{}),...reason(value)});
  }
  // The last switcher button any output heard, kept after its game ends: Health shows it.
  function noteButton() {
    const value=active?status(active):null;
    for(const button of [value?.lastButton,...(Array.isArray(value?.outputs)?value.outputs.map(output=>output?.lastButton):[])])
      if(plain(button)&&Number.isSafeInteger(button.gpi)&&button.gpi>=0&&Number.isFinite(button.at)&&(!lastButton||button.at>=lastButton.at))
        lastButton=Object.freeze({gpi:button.gpi,at:button.at,worked:button.worked===true,...reason(button)});
    return lastButton;
  }
  function switcherState(){
    let listening=false;try{listening=!!active&&active.closeState==='open'&&active.runtime.hears()===true;}catch{}
    return Object.freeze({listening,refusedAt});
  }
  function snapshot() {
    const blocked=physicalBarrier();
    const failed=[...records].some(record=>record.closeState==='failed');
    const state=closed?(failed?'faulted':closing?'closing':'closed'):operation?.kind || (failed?'faulted':active?'active':candidate?'prepared':'idle');
    return Object.freeze({state,closed,expectedEventId:activeId(),expectedSelection:selection,lastError,lost,lastButton:noteButton(),...(switcher?{switcher:switcherState()}:{}),
      active:publicRecord(active),candidate:publicRecord(candidate,{candidateRecord:true}),operation:operation?.kind||null,
      preparing:flight!==null,listing:inventory!==null,physicalBarrier:blocked,retired: [...records].filter(record=>record!==active&&record!==candidate).length,
      receiverVerified:false,boardVerified:false});
  }
  function listEvents() {
    if(closed)return Promise.resolve(result(false,'CLOSED'));
    if(inventory)return inventory.promise;
    let resolve;
    const promise=new Promise(done=>{resolve=done;});
    const token={promise,resolve,settled:false};inventory=token;
    const complete=value=>{if(inventory===token)inventory=null;settle(token,value);};
    // Reserve one physical inventory flight before invoking trusted callbacks.
    void Promise.resolve().then(()=>closed?null:catalog.list()).then(values=>{
      if(closed)return result(false,'CLOSED');
      if(!Array.isArray(values)||values.length>128)throw fault('CATALOG_INVALID');
      const events=values.map(listDescriptor),ids=events.map(value=>value.eventId).filter(value=>value!==null);
      if(new Set(ids).size!==ids.length)throw fault('CATALOG_INVALID');
      return result(true,null,{events:Object.freeze(events)});
    }).then(complete,()=>complete(result(false,closed?'CLOSED':'CATALOG_INVALID')));
    return promise;
  }
  // `during` makes it a rehearsal: the outputs send in that short time and never in the game's own window.
  function prepare(id,raw,during=null) {
    if(!eventId(id))return Promise.resolve(result(false,'INVALID_REQUEST'));
    let rehearsal=null;if(during!==null)try{rehearsal=rehearsalWindow(during);}catch{return Promise.resolve(result(false,'INVALID_REQUEST'));}
    const code=admission(raw,{window:true,physical:true});if(code)return Promise.resolve(result(false,code));
    return reserve('preparing',async token=>{
      if(!fresh(token))return result(false,'CLOSED');
      try{await cleanupRetiredFailures();}catch{return result(false,'CLOSE_FAILED');}
      if(!fresh(token))return result(false,'CLOSED');
      if(candidate){
        const old=candidate;try { await closeRecord(old); } catch { return result(false,'CLOSE_FAILED'); }
        if(!fresh(token))return result(false,'CLOSED');
        if(candidate===old)candidate=null;
        if(physicalBarrier())return result(false,'BUSY');
      }
      const currentPolicy=policy();if(currentPolicy)return result(false,currentPolicy);
      let entry,profile,desc,items,graphics,entries,groups,names=null,runtime,candidateId,window,build;
      // Built again without a button whose media can't be prepared, so the rest of the game plays.
      for(let without=[];;){
      typedMeanwhile.clear();
      try {
        entry=await(without.length?catalog.read(id,{without}):catalog.read(id));
        if(!fresh(token))return result(false,'CLOSED');
        if(!Object.isFrozen(entry)||!record(entry,['profile','descriptor','revision',...['output','lineup','graphics','everything','rehearsalOnly'].filter(key=>entry&&Object.hasOwn(entry,key))])||typeof entry.revision!=='string'||! /^[a-f0-9]{64}$/.test(entry.revision))throw fault('CATALOG_INVALID');
        // Media made up for practice never becomes a game, whoever asks for it.
        if(Object.hasOwn(entry,'rehearsalOnly')&&!rehearsal)return result(false,'INVALID_REQUEST');
        profile=normalizePreparedEventProfile(entry.profile);desc=descriptor(entry.descriptor,{source:profile.provider==='exchange-v1'});
        if(desc.eventId!==id||profile.eventId!==id)throw fault('CATALOG_INVALID');
        items=lineupOf(entry,id,profile);graphics=threeOutputs?graphicsOf(entry,items):[];
        if(!items.length&&!graphics.length)throw fault('CATALOG_INVALID');
        // The game on now is never built again without its media because the Scheduler is changing it: it stays as it is.
        if(!items.length&&rebuild?.descriptor.eventId===id&&rebuild.items.length)return result(false,'PREPARE_FAILED');
        const carrier=items[0]?.profile??profile;
        // Q-165: his move at this PC for this game wins over the catalog's number.
        if(outputMoves){
          await outputMoves.load();if(!fresh(token))return result(false,'CLOSED');
          const known=new Map([...items,...graphics].map(item=>[item.id,item])),every=everythingOf(entry,[...known.values()]);
          const placed=outputMoves.arrange(id,every.map(item=>known.get(item.id)||item)).filter(item=>known.has(item.id)&&item.output!==null);
          items=placed.filter(item=>!item.graphic);graphics=placed.filter(item=>item.graphic);entries=placed.map(item=>item.id);
          if(!items.length&&!graphics.length)return result(false,'LINEUP_EMPTY');
          if([...items,...graphics].some(item=>!OUTPUT_NUMBERS.includes(item.output)))throw fault('CATALOG_INVALID');
        }
        if(threeOutputs){
          names=ndiNamesFor(profile);
          items=items.map(item=>({...item,profile:normalizePreparedEventProfile(outputProfile(item.profile,item.output,names[item.output-1]))}));
        }
        groups=new Map((threeOutputs?OUTPUT_NUMBERS:[1]).map(n=>[n,items.filter(item=>!threeOutputs||item.output===n)]).filter(([,own])=>own.length>0)
          .map(([n,own])=>[n,outputGroup(own)]));
        // Each output plays media and graphics in one order; without a move here the graphics come last.
        const all=new Map([...items,...graphics].map(item=>[item.id,item]));entries=entries?entries.map(key=>all.get(key)):[...all.values()];
        // A switcher button for one item finds it by the name the page shows; an event of this PC is its own one item.
        const called=new Map((entry.everything||[]).map(item=>[item.id,item.name]));if(!entry.lineup)called.set(id,desc.displayName);
        entries=entries.map(item=>called.get(item.id)===undefined?item:{...item,name:called.get(item.id)});
        const window=items.length?wholeWindow(items.map(item=>item.profile.productionWindow)):carrier.productionWindow;
        // An output with only graphics sends as the game's media does, for as long as the game is on.
        for(const {output} of graphics)if(!groups.has(output))groups.set(output,normalizePreparedEventProfile({...outputProfile(carrier,output,names[output-1]),productionWindow:window}));
        profile=normalizePreparedEventProfile({...groups.get(Math.min(...groups.keys())),productionWindow:window});
      } catch {const why=without.length?'PREPARE_FAILED':'CATALOG_INVALID';if(fresh(token))lastError=why;return result(false,closed?'CLOSED':why);}
      const beforeFactory=policy();if(beforeFactory)return result(false,beforeFactory);
      if(physicalBarrier())return result(false,'BUSY');
      if(!fresh(token))return result(false,'CLOSED');
      try{candidateId=randomBytes(24).toString('hex');window=normalizeWindow(rehearsal||profile.productionWindow);}catch{lastError='PREPARE_FAILED';return result(false,'PREPARE_FAILED');}
      const factoryOptions={manageSpx:false,...(rehearsal?{senderWindow:rehearsal}:{}),...(switcher?{ownSwitcher:false}:{}),clock,privateRoots,canPrepare:()=>flight===null&&operation?.kind!=='restarting'&&!closed,...(sourceRoot===undefined?{}:{sourceRoot})};
      build=(number,all)=>{
        const own=all.filter(item=>!item.graphic),shown=all.filter(item=>item.graphic),places=all.map(item=>[...own,...shown].indexOf(item));
        return runtimeFactory(own.length?outputGroup(own):groups.get(number),{...factoryOptions,...(own.length>1?{lineup:Object.freeze(own.map(item=>item.profile))}:{}),
          ...(shown.length?{graphics:Object.freeze(shown.map(item=>item.graphic))}:{}),...(places.some((place,index)=>place!==index)?{places:Object.freeze(places)}:{}),...(own.length?{}:{preparedMedia:null})});
      };
      try { runtime=!threeOutputs?await build(1,items):await createGameOutputs({entries,ndiNames:names,build,...(typeof catalog.names==='function'?{namesNow:()=>catalog.names(id)}:{}),...(switcher?{listenerFor:({press})=>switcher.listenerFor({press,heard}),listenMs:()=>window.endMs-clock()}:{})});break; }
      catch(error) {
        // One the game on now plays is never left out of it: it stays as it is.
        const more=Array.isArray(error?.unplayable)?error.unplayable.filter(key=>!without.includes(key)):[];
        if(fresh(token)&&more.length&&!more.some(key=>rebuild?.items.some(item=>item.id===key))){without=[...without,...more];continue;}
        if(fresh(token))lastError='PREPARE_FAILED';return result(false,closed?'CLOSED':'PREPARE_FAILED');
      }
      }
      const next={runtime,profile,items,graphics:graphics.map(item=>typedMeanwhile.has(item.id)?{...item,graphic:withData(item.graphic,typedMeanwhile.get(item.id))}:item),entries:Object.freeze(entries.map(({id,output})=>Object.freeze({id,output}))),descriptor:desc,revision:entry.revision,id:candidateId,window,rehearsal,build,closeState:'open',closePromise:null,started:false};records.add(next);
      for(const item of next.graphics)if(typedMeanwhile.has(item.id))try{void Promise.resolve(runtime.updateGraphic(item.id,item.graphic.data)).catch(()=>{});}catch{}
      typedMeanwhile.clear();
      if(!fresh(token)){
        try{await closeRecord(next);}catch{}
        return result(false,'CLOSED');
      }
      let valid=false;try{valid=!!runtime&&['start','snapshot','dispatch','close'].every(key=>typeof runtime[key]==='function')&&!!status(next);}catch{}
      if(!valid){
        try{await closeRecord(next);}catch{return result(false,'CLOSE_FAILED');}
        lastError='RUNTIME_INVALID';return result(false,'RUNTIME_INVALID');
      }
      let permitted=false;
      try{
        if(profile.provider==='exchange-v1')for(const number of groups.keys()){
          const own=items.filter(item=>!threeOutputs||item.output===number),tokens=threeOutputs?runtime.admissionTokens(number):runtimeTokens(runtime,own.length);
          own.forEach((item,index)=>{item.admissionToken=tokens[index];});
        }
        permitted=refreshAdmission===undefined?candidatePermitted(next):(await refreshedCandidate(next,token))&&fresh(token)&&candidatePermitted(next);
      }catch{}
      if(!fresh(token)||!permitted){
        try{await closeRecord(next);}catch{return result(false,'CLOSE_FAILED');}
        if(!fresh(token))return result(false,'CLOSED');
        lastError='ADMISSION_DENIED';return result(false,'ADMISSION_DENIED');
      }
      const afterFactory=policy();
      const blockedAfterFactory=physicalBarrier();
      if(!fresh(token)||afterFactory||blockedAfterFactory){
        try{await closeRecord(next);}catch{return result(false,'CLOSE_FAILED');}
        return result(false,closed?'CLOSED':afterFactory||'BUSY');
      }
      // Policy/snapshot callbacks above may revoke a source or approval.
      // Keep the last admission check synchronous at publication.
      if((refreshAdmission!==undefined||profile.provider==='exchange-v1')&&!candidatePermitted(next)){
        try{await closeRecord(next);}catch{return result(false,'CLOSE_FAILED');}
        if(!fresh(token))return result(false,'CLOSED');
        lastError='ADMISSION_DENIED';return result(false,'ADMISSION_DENIED');
      }
      if(!fresh(token)){try{await closeRecord(next);}catch{}return result(false,'CLOSED');}
      candidate=next;lastError=null;
      return result(true,null,{candidateId:next.id,expectedSelection:selection});
    },{preparing:true});
  }
  function activate(raw) {
    const code=admission(raw,{withCandidate:true,window:true,physical:true});if(code)return Promise.resolve(result(false,code));
    if(!candidatePermitted(candidate))return Promise.resolve(result(false,closed?'CLOSED':'ADMISSION_DENIED'));
    // A trusted admission callback may synchronously reenter manager methods.
    const afterAdmission=admission(raw,{withCandidate:true,window:true,physical:true});
    if(afterAdmission)return Promise.resolve(result(false,afterAdmission));
    if(closed)return Promise.resolve(result(false,'CLOSED'));
    if(selection>=Number.MAX_SAFE_INTEGER)return Promise.resolve(result(false,'SELECTION_LIMIT'));
    // Epoch reservation happens before any asynchronous shutdown/start work.
    selection++;
    return reserve('activating',async token=>{
      if(!fresh(token))return result(false,'CLOSED');
      try{await cleanupRetiredFailures();}catch{return result(false,'CLOSE_FAILED');}
      if(!fresh(token))return result(false,'CLOSED');
      const next=candidate,retired=active;
      // A new awaited refresh after retirement cannot bypass an old window that
      // entered prewarm while the callback was outstanding. No rollback claimed.
      const activationPolicy=()=>{
        if(refreshAdmission===undefined||active||!retired)return policy();
        let now;try{now=clock();}catch{return 'CLOCK_INVALID';}
        return !Number.isFinite(now)?'CLOCK_INVALID':senderAllowed(retired.window,now)&&rebuild!==retired?'WINDOW_ACTIVE':null;
      };
      if(next.closeState!=='open')return result(false,'CANDIDATE_CLOSED');
      if(!(refreshAdmission===undefined?candidatePermitted(next):(await refreshedCandidate(next,token))&&fresh(token)&&candidatePermitted(next)))return result(false,closed?'CLOSED':'ADMISSION_DENIED');
      if(!fresh(token))return result(false,'CLOSED');
      const beforeStop=policy();
      if(!fresh(token))return result(false,'CLOSED');
      if(beforeStop)return result(false,beforeStop);
      if((refreshAdmission!==undefined||next.profile.provider==='exchange-v1')&&!candidatePermitted(next))return result(false,closed?'CLOSED':'ADMISSION_DENIED');
      if(!fresh(token))return result(false,'CLOSED');
      if(active){
        const old=active;
        try{await closeRecord(old);}catch{return result(false,'CLOSE_FAILED');}
        if(!fresh(token))return result(false,'CLOSED');
        if(physicalBarrier())return result(false,'BUSY');
        const afterStop=policy();
        if(!fresh(token))return result(false,'CLOSED');
        if(afterStop)return result(false,afterStop);
        if(active===old)active=null;
      }
      if(physicalBarrier())return result(false,'BUSY');
      if(!(refreshAdmission===undefined?candidatePermitted(next):(await refreshedCandidate(next,token))&&fresh(token)&&candidatePermitted(next)))return result(false,closed?'CLOSED':'ADMISSION_DENIED');
      if(!fresh(token))return result(false,'CLOSED');
      const beforeStart=activationPolicy();
      if(!fresh(token))return result(false,'CLOSED');
      if(beforeStart)return result(false,beforeStart);
      if((refreshAdmission!==undefined||next.profile.provider==='exchange-v1')&&!candidatePermitted(next))return result(false,closed?'CLOSED':'ADMISSION_DENIED');
      if(!fresh(token))return result(false,'CLOSED');
      try{await next.runtime.start();}
      catch(error){
        try{await closeRecord(next);}catch{return result(false,'CLOSE_FAILED');}
        if(!fresh(token))return result(false,'CLOSED');
        if(candidate===next)candidate=null;
        lastError='START_FAILED';
        return result(false,switcher&&error?.code==='SWITCHER_LISTEN_FAILED'?'SWITCHER_LISTEN_FAILED':'START_FAILED');
      }
      if(!fresh(token)){try{await closeRecord(next);}catch{}return result(false,'CLOSED');}
      const refreshed=refreshAdmission===undefined?true:await refreshedCandidate(next,token);
      if(!fresh(token)){try{await closeRecord(next);}catch{}return result(false,'CLOSED');}
      // A policy clock is trusted code too. Run it before the final passive
      // source/approval check, with no further callbacks before publication.
      const afterStartPolicy=refreshed&&refreshAdmission!==undefined?activationPolicy():null;
      if(!fresh(token)||afterStartPolicy){
        try{await closeRecord(next);}catch{return result(false,'CLOSE_FAILED');}
        if(!fresh(token))return result(false,'CLOSED');
        if(candidate===next)candidate=null;
        lastError=afterStartPolicy;return result(false,afterStartPolicy);
      }
      if(!refreshed||!candidatePermitted(next)){
        try{await closeRecord(next);}catch{return result(false,'CLOSE_FAILED');}
        if(!fresh(token))return result(false,'CLOSED');
        if(candidate===next)candidate=null;
        lastError='ADMISSION_DENIED';return result(false,'ADMISSION_DENIED');
      }
      if(!fresh(token)){try{await closeRecord(next);}catch{}return result(false,'CLOSED');}
      next.started=true;active=next;if(candidate===next)candidate=null;lastError=null;lost=null;
      return result(true,null,{eventId:next.descriptor.eventId,expectedSelection:selection});
    });
  }
  function discardCandidate(raw) {
    const code=admission(raw,{withCandidate:true});if(code)return Promise.resolve(result(false,code));
    return reserve('discarding',async token=>{
      const old=candidate;try{await closeRecord(old);}catch{return result(false,'CLOSE_FAILED');}
      if(!fresh(token))return result(false,'CLOSED');if(candidate===old)candidate=null;lastError=null;physicalBarrier();return result(true);
    });
  }
  // Q-009: the operator ends an active event whose renderer the supervisor gave up on (restart limit) inside
  // its window, or one whose close failed (it takes no command any more). Only those: never a live or acknowledged one, never one with a restart pending.
  // Nothing plays afterwards; the next event is prepared and activated as usual.
  function dead(record){if(record.closeState==='failed')return true;const value=status(record);return !!value&&value.restartsExhausted===true&&value.ready!==true&&value.preparing===false;}
  function endDeadEvent(raw) {
    const code=admission(raw);if(code)return Promise.resolve(result(false,code));
    const target=active;
    // A failed close of that dead event stays retryable here (closeRecord allows it); 'closing' is another operation's.
    if(!target||!target.started||!['open','failed'].includes(target.closeState))return Promise.resolve(result(false,'NOT_READY'));
    if(!dead(target))return Promise.resolve(result(false,'EVENT_NOT_DEAD'));
    // The snapshot callback is trusted code and may reenter: check again before the epoch moves.
    const again=admission(raw);if(again)return Promise.resolve(result(false,again));
    if(active!==target||!dead(target))return Promise.resolve(result(false,'EVENT_NOT_DEAD'));
    if(selection>=Number.MAX_SAFE_INTEGER)return Promise.resolve(result(false,'SELECTION_LIMIT'));
    selection++;
    return reserve('ending',async token=>{
      try{await closeRecord(target);}catch{return result(false,'CLOSE_FAILED');}
      if(!fresh(token))return result(false,'CLOSED');
      if(active===target)active=null;lastError=null;physicalBarrier();
      return result(true,null,{expectedSelection:selection});
    });
  }
  // Q-166: end an active event whose own window is over (its outputs are off already).
  function finished(record){let now;try{now=clock();}catch{return false;}return Number.isFinite(now)&&now>=record.window.endMs;}
  function endFinishedEvent(raw) { return endActive(raw,target=>finished(target)?null:'WINDOW_ACTIVE'); }
  // A rehearsal ends whenever he wants, and at once when a real game's time begins.
  function endRehearsal(raw) { return endActive(raw,target=>target.rehearsal?null:'NOT_READY'); }
  function endActive(raw,refused) {
    const code=admission(raw);if(code)return Promise.resolve(result(false,code));
    const target=active;
    if(!target||!target.started||!['open','failed'].includes(target.closeState))return Promise.resolve(result(false,'NOT_READY'));
    const why=refused(target);if(why)return Promise.resolve(result(false,why));
    const again=admission(raw);if(again)return Promise.resolve(result(false,again));
    if(selection>=Number.MAX_SAFE_INTEGER)return Promise.resolve(result(false,'SELECTION_LIMIT'));
    selection++;
    return reserve('ending',async token=>{
      try{await closeRecord(target);}catch{return result(false,'CLOSE_FAILED');}
      if(!fresh(token))return result(false,'CLOSED');
      if(active===target)active=null;lastError=null;physicalBarrier();
      return result(true,null,{expectedSelection:selection});
    });
  }
  function playbackTarget(action,raw,output) {
    if(typeof action!=='string'||!ACTIONS.has(action)||!expected(raw)||(output!==undefined&&(!threeOutputs||!OUTPUT_NUMBERS.includes(output))))return 'INVALID_REQUEST';
    if(closed)return 'CLOSED';
    if(!matches(raw))return 'STALE_SELECTION';
    const target=active || (action==='stop'&&operation?.kind==='activating'?candidate:null);
    if(!target||target.closeState!=='open'||(action!=='stop'&&!target.started))return 'NOT_READY';
    return target;
  }
  function dispatch(action,raw,output,item) {
    const target=playbackTarget(action,raw,output);
    if(typeof target==='string')return Promise.resolve(result(false,target));
    // Play on one item: the place of its button on the output it was built on.
    let part;
    if(item!==undefined){
      if(action!=='launch'||output===undefined)return Promise.resolve(result(false,'INVALID_REQUEST'));
      const own=target.entries.filter(value=>value.output===output);part=own.findIndex(value=>value.id===item);
      if(part<0)return Promise.resolve(result(false,'NOT_READY'));
    }
    // Playback, especially priority Stop, never queues behind lifecycle work.
    try{return Promise.resolve(output===undefined?target.runtime.dispatch(action):target.runtime.dispatchOutput(output,action,part)).then(value=>{
      if(!plain(value)||typeof value.ok!=='boolean')return result(false,'COMMAND_FAILED');
      return value.ok?result(true):result(false,RUNTIME_ERRORS.has(value.code)?value.code:'COMMAND_FAILED');
    },()=>result(false,'COMMAND_FAILED'));}catch{return Promise.resolve(result(false,'COMMAND_FAILED'));}
  }
  // A button of the switcher's table, tried from the page: the same way as from the switcher.
  // It says what it means to press, so a page with an older table never presses something else.
  function tryButton(raw,wanted) {
    const {gpi,output,action,item}=wanted||{},row=switcher?.table().find(value=>value.gpi===gpi&&value.output===output&&value.action===action&&value.item===item);
    if(!switcher||!Number.isSafeInteger(gpi))return Promise.resolve(result(false,'INVALID_REQUEST'));
    if(!row)return Promise.resolve(result(false,'SWITCHER_NOT_LISTED'));
    const target=playbackTarget(row.action,raw);
    if(typeof target==='string')return Promise.resolve(result(false,target));
    return Promise.resolve().then(()=>target.runtime.press({output:row.output,action:row.action,item:row.item})).then(value=>value?.ok===true?result(true,null,{gpi}):
      result(false,row.output==='all'?'STOP_INCOMPLETE':RUNTIME_ERRORS.has(value?.code)?value.code:'COMMAND_FAILED'),()=>result(false,'COMMAND_FAILED'));
  }
  // Issue #333: puts the test pattern on one output of the game on now, by his press only. A Stop takes it off.
  function testPattern(raw,output) {
    if(!threeOutputs||!OUTPUT_NUMBERS.includes(output))return Promise.resolve(result(false,'INVALID_REQUEST'));
    const target=playbackTarget('launch',raw,output);
    if(typeof target==='string')return Promise.resolve(result(false,target));
    // At once, never a moment later: a Stop sent right behind it must not overtake it.
    let shown;try{shown=Promise.resolve(target.runtime.testPattern(output));}catch{return Promise.resolve(result(false,'COMMAND_FAILED'));}
    return shown.then(value=>value?.ok===true?result(true,null,{output}):
      result(false,value?.code==='ON_AIR'||RUNTIME_ERRORS.has(value?.code)?value.code:'COMMAND_FAILED'),()=>result(false,'COMMAND_FAILED'));
  }
  // The weather delay notice, by his press only, on one output or on every output that sends. Stop takes it off.
  async function weatherDelay(raw,output) {
    if(!threeOutputs||(output!=='all'&&!OUTPUT_NUMBERS.includes(output)))return result(false,'INVALID_REQUEST');
    const target=playbackTarget('launch',raw,output==='all'?undefined:output);
    if(typeof target==='string')return result(false,target);
    let wanted;try{wanted=output==='all'?target.runtime.snapshot().outputs.filter(row=>row.sending===true||row.returning===true).map(row=>row.number):[output];}catch{return result(false,'COMMAND_FAILED');}
    if(!wanted.length)return result(false,'NOT_READY');
    const rows=await Promise.all(wanted.map(n=>Promise.resolve().then(()=>target.runtime.weatherDelay(n)).then(value=>({n,ok:value?.ok===true,code:value?.code}),()=>({n,ok:false}))));
    const failed=rows.filter(row=>!row.ok);
    if(!failed.length)return result(true,null,{outputs:wanted});
    return failed.length<rows.length?result(false,'DELAY_NOT_EVERYWHERE'):result(false,RUNTIME_ERRORS.has(failed[0].code)?failed[0].code:'COMMAND_FAILED');
  }
  function stopEverything(raw) {
    const target=playbackTarget('stop',raw);
    if(typeof target==='string')return Promise.resolve(result(false,target));
    if(!threeOutputs)return dispatch('stop',raw);
    try{return Promise.resolve(target.runtime.stopAll()).then(value=>{
      if(!plain(value)||typeof value.ok!=='boolean'||!Array.isArray(value.outputs))return result(false,'COMMAND_FAILED');
      const outputs=Object.freeze(value.outputs.map(item=>Object.freeze({number:item.number,ok:item.ok===true})));
      return value.ok?result(true,null,{outputs}):result(false,'STOP_INCOMPLETE',{outputs});
    },()=>result(false,'COMMAND_FAILED'));}catch{return Promise.resolve(result(false,'COMMAND_FAILED'));}
  }
  // Q-165: move an item to another output, or to another place on one (`order`, issue #343), for this game on this PC. Refused while
  // the item is on its output. The move is saved for the next preparation of the
  // game; it never changes a runtime that is already built.
  function moveItem(raw) {
    if(!record(raw,['eventId','itemId','output',...(raw&&Object.hasOwn(raw,'order')?['order']:[])])||!eventId(raw.eventId)||!eventId(raw.itemId)||(raw.output!==null&&!OUTPUT_NUMBERS.includes(raw.output)))return Promise.resolve(result(false,'INVALID_REQUEST'));
    if(!outputMoves)return Promise.resolve(result(false,'MOVES_UNAVAILABLE'));
    if(closed)return Promise.resolve(result(false,'CLOSED'));
    if(operation?.kind==='activating'&&candidate?.descriptor.eventId===raw.eventId)return Promise.resolve(result(false,'BUSY'));
    for(const record of records){
      if(record.descriptor.eventId!==raw.eventId||record.closeState==='closed')continue;
      let live;try{live=record.runtime.onAir();}catch{live=null;}
      if(!Array.isArray(live))return Promise.resolve(result(false,'STATE_UNAVAILABLE'));
      if(live.includes(raw.itemId))return Promise.resolve(result(false,'ON_AIR'));
    }
    return Promise.resolve(outputMoves.move({game:raw.eventId,item:raw.itemId,output:raw.output,...(Object.hasOwn(raw,'order')?{order:raw.order}:{})})).then(value=>
      value?.ok===true?result(true,null,{eventId:raw.eventId,itemId:raw.itemId,output:raw.output}):result(false,typeof value?.code==='string'&&/^[A-Z_]{1,32}$/.test(value.code)?value.code:'MOVE_NOT_SAVED'),
      ()=>result(false,'MOVE_NOT_SAVED'));
  }
  // New values for one graphic of a game that is prepared or on: kept for its next Play, and shown now when it is on.
  // Values that came while a game was being prepared, by graphic: they reach it once it is built.
  const typedMeanwhile=new Map();
  async function updateGraphic(id,item,data) {
    if(!eventId(id)||!eventId(item)||!plain(data))return result(false,'INVALID_REQUEST');
    if(closed)return result(false,'CLOSED');
    if(operation?.kind==='preparing')typedMeanwhile.set(item,data);
    const built=[...records].filter(record=>record.closeState==='open'&&record.descriptor.eventId===id&&record.graphics.some(value=>value.id===item));
    for(const record of built){
      record.graphics=record.graphics.map(value=>value.id===item?{...value,graphic:withData(value.graphic,data)}:value);
      let value=null;try{value=await record.runtime.updateGraphic(item,data);}catch{}
      if(value?.ok!==true)return result(false,RUNTIME_ERRORS.has(value?.code)?value.code:'COMMAND_FAILED');
    }
    return result(true);
  }
  // The Scheduler's newer words for a game already built and waiting for its window. In the window
  // the lineup itself is held, so there is nothing newer. `read(id)`: the game's graphics as a start would get them.
  // Answers which packages the games here play from, or nothing while one is being made.
  async function refreshGraphics(read) {
    for(const record of [...records]) {
      if(record.closeState!=='open'||!record.graphics.length)continue;
      for(const {id,graphic} of record.graphics) {
        const now=read(record.descriptor.eventId).find(item=>item.id===id)?.graphic;
        if(now&&now.deckId===graphic.deckId&&JSON.stringify(now.data)!==JSON.stringify(graphic.data))await updateGraphic(record.descriptor.eventId,id,now.data);
      }
    }
    return operation||flight?null:new Set([...records].flatMap(record=>record.graphics.map(item=>item.graphic.sha256)));
  }
  // The game's items as he arranged them: each one's output, or null when he took it off them all, in the order they play.
  async function arranged(id,items) {
    if(!eventId(id)||!outputMoves)return items;
    if(await outputMoves.load()!==true)throw fault('MOVES_READ_FAILED');
    return outputMoves.arrange(id,items);
  }
  // Issue #310: builds the game on now again, so his moves count now instead of at the next
  // start. It is prepared first: until that has worked, the game keeps running as it was.
  async function rebuildActive(raw) {
    const code=admission(raw,{physical:true});if(code)return result(false,code);
    const target=active;
    if(!target||!target.started||target.closeState!=='open')return result(false,'NOT_READY');
    if(rebuild)return result(false,'BUSY');
    rebuild=target;
    try{
      if(!rebuilding(target))return result(false,'ON_AIR');
      const id=target.descriptor.eventId,prepared=await prepare(id,raw,target.rehearsal);
      if(prepared.ok!==true)return result(false,prepared.code==='WINDOW_ACTIVE'?'ON_AIR':prepared.code);
      const activated=await activate({candidateId:prepared.candidateId,expectedEventId:raw.expectedEventId,expectedSelection:prepared.expectedSelection});
      if(activated.ok===true)return activated;
      if(!closed&&candidate?.id===prepared.candidateId)await discardCandidate({candidateId:prepared.candidateId,expectedEventId:activeId(),expectedSelection:selection});
      // The old one did not close: once more here, else the page offers to end it.
      if(!closed&&active===target&&target.closeState==='failed')await endDeadEvent({expectedEventId:activeId(),expectedSelection:selection});
      // It is off now, not by his choice: the opener turns it on again.
      if(!closed&&active===null){if(!target.rehearsal)lost=id;return result(false,'LINEUP_START_FAILED');}
      return result(false,activated.code==='WINDOW_ACTIVE'?'ON_AIR':activated.code);
    }finally{rebuild=null;}
  }
  // As a new preparation would: from the Scheduler's folder, or from the copy kept on this PC
  // when that folder is gone now. What was true when the game was prepared may not be any more.
  async function newestStartup(record,own) {
    if(record.profile.provider!=='exchange-v1')return own;
    try{
      const entry=await catalog.read(record.descriptor.eventId),read=normalizePreparedEventProfile(entry.profile);
      const media=new Map(lineupOf(entry,record.descriptor.eventId,read).map(item=>[item.id,item.profile.media]));
      return own.map(item=>{
        const now=media.get(item.id),before=item.profile.media;
        if(!now||JSON.stringify(now.identityTuple)!==JSON.stringify(before.identityTuple))return item;
        return {...item,profile:normalizePreparedEventProfile({...item.profile,media:{...before,startup:now.startup}})};
      });
    }catch{return own;}
  }
  // Issue #331: starts one output that gave up again, black, while the others play on. The game
  // stays the same, so its selection does too, and every Stop and Play meanwhile still counts.
  function restartOutput(raw,output) {
    if(!threeOutputs||!OUTPUT_NUMBERS.includes(output))return Promise.resolve(result(false,'INVALID_REQUEST'));
    const code=admission(raw,{physical:true});if(code)return Promise.resolve(result(false,code));
    const target=active;
    let now;try{now=clock();}catch{return Promise.resolve(result(false,'CLOCK_INVALID'));}
    if(!Number.isFinite(now))return Promise.resolve(result(false,'CLOCK_INVALID'));
    if(!target||!target.started||target.closeState!=='open'||!senderAllowed(target.window,now))return Promise.resolve(result(false,'NOT_READY'));
    return reserve('restarting',async token=>{
      if(!fresh(token))return result(false,'CLOSED');
      const held=target.items.filter(item=>item.output===output);let own=held,shown=[];
      const value=await target.runtime.restart(output,async runtime=>{
        const tokens=target.profile.provider==='exchange-v1'?runtimeTokens(runtime,own.length):[];
        const items=own.map((item,index)=>({...item,...(tokens.length?{admissionToken:tokens[index]}:{})})),trial={...target,items};
        const permitted=refreshAdmission===undefined?candidatePermitted(trial):(await refreshedCandidate(trial,token))&&fresh(token)&&candidatePermitted(trial);
        if(!permitted||!fresh(token))return false;
        held.forEach((item,index)=>Object.assign(item,items[index]));
        return true;
      },async number=>{own=await newestStartup(target,held);shown=target.graphics.filter(item=>item.output===number);const all=new Map([...own,...shown].map(item=>[item.id,item]));return target.build(number,target.entries.filter(item=>item.output===number).map(item=>all.get(item.id)));});
      if(!fresh(token))return result(false,'CLOSED');
      // Words typed while it was being built went to the runtime that is gone now.
      if(value.ok===true)for(const item of target.graphics)if(isGraphicPart(item.graphic)&&item.output===output&&!shown.includes(item))await target.runtime.updateGraphic(item.id,item.graphic.data);
      return value.ok===true?result(true,null,{output}):result(false,value.code);
    });
  }
  // The picture at one place of an output of the game on now, for the page's preview.
  function slide(output,index,deck) {
    if(!active||active.closeState!=='open'||!OUTPUT_NUMBERS.includes(output)||!Number.isSafeInteger(index)||index<0||typeof active.runtime.slide!=='function')return null;
    try{return active.runtime.slide(output,index,deck);}catch{return null;}
  }
  // What the outputs of the game on now send, for its record. A rehearsal is not a game.
  function playing() {
    if(!active||active.rehearsal||active.closeState!=='open'||typeof active.runtime.showing!=='function')return null;
    try{return {eventId:active.descriptor.eventId,name:active.descriptor.displayName,startMs:active.window.startMs,showing:active.runtime.showing()};}catch{return null;}
  }
  function close() {
    if(closePromise)return closePromise;
    let resolve;
    const pendingClose=new Promise(done=>{resolve=done;});closePromise=pendingClose;closing=true;
    if(!closed){closed=true;if(selection<Number.MAX_SAFE_INTEGER)selection++;}
    if(operation)settle(operation,result(false,'CLOSED'));
    if(inventory)settle(inventory,result(false,'CLOSED'));
    // Native cleanup starts now; do not await catalog/factory/start settlement.
    const pending=[...records].map(closeRecord);
    void Promise.allSettled(pending).then(values=>{
      closing=false;
      if(values.some(value=>value.status==='rejected')||[...records].some(value=>value.closeState==='failed')){lastError='CLOSE_FAILED';if(closePromise===pendingClose)closePromise=null;resolve(result(false,'CLOSE_FAILED'));}
      else{physicalBarrier();lastError=null;resolve(result(true));}
    });
    return pendingClose;
  }
  return Object.freeze({listEvents,snapshot,prepare,activate,discardCandidate,endDeadEvent,endFinishedEvent,endRehearsal,dispatch,testPattern,weatherDelay,stopEverything,tryButton,moveItem,updateGraphic,refreshGraphics,arranged,rebuildActive,restartOutput,slide,playing,close});
}
module.exports={createGameDayManager};
