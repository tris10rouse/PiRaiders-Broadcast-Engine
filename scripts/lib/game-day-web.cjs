'use strict';
const express=require('express');
const path=require('node:path');
const os=require('node:os');
const fs=require('node:fs/promises');
const {randomBytes,timingSafeEqual,createHmac}=require('node:crypto');
const {canonicalAddress,itemName}=require('./rosstalk-protocol.cjs');
const {normalizeRemoteGameDay,peerAddress,isLoopbackPeer,isSamePc,hostOnArrival,remoteGameDayLine}=require('./remote-game-day.cjs');
const {loadGameDayMachineConfig,createLocalEventCatalog}=require('./game-day-catalog.cjs');
const {createGameDayManager}=require('./game-day-manager.cjs');
const {createOutputMoves}=require('./output-moves.cjs');
const {switcherTable,commandMapOf,checkRows,saveSwitcherTable,senderList,sendersChange,saveSwitcherSenders}=require('./switcher-table.cjs');
const {SwitcherListener}=require('./switcher-listener.cjs');
const {createWeatherDelay}=require('./weather-delay.cjs');
const {createPlayRecord}=require('./play-record.cjs');
const {OUTPUT_NUMBERS,outputNdiNames}=require('./output-set.cjs');
const {autostartReport}=require('./autostart.cjs');
const {firewallReport,firewallChange,STATES:FIREWALL_STATES}=require('./windows-firewall.cjs');
const {OUTPUT_MODES,createOutputMode}=require('./output-mode.cjs');
const {createOutputOpener}=require('./output-opener.cjs');
const {createRehearsalMedia,REHEARSAL_ID}=require('./rehearsal-media.cjs');
const {createRehearsalMatchup}=require('./rehearsal-matchup.cjs');
const {readExchangePicture}=require('./exchange-snapshot.cjs');
const {readPairingCode}=require('./exchange-pairing-code.cjs');
const {createExchangeSourceService}=require('./exchange-source-service.cjs');
const {createPreparedEventRuntime}=require('./prepared-event-runtime.cjs');
const {diagnose}=require('./game-day-diagnostics.cjs');
const {createSpxGraphicFiles}=require('./graphics-spx.cjs');
const {createGraphicTestPlay}=require('./graphics-test-play.cjs');
const {foreignRefusal}=require('./foreign-page.cjs');
const {createLogoHandler}=require('./school-logos.cjs');
const {trayState}=require('./tray-state.cjs');
const {casparReport,ensureSoftwareCaspar}=require('./bundled-caspar.cjs');
const {startRunningLook}=require('./engine-update-running.cjs');
const {followMachine}=require('./exchange-follow.cjs');
const {updateView}=require('./engine-update-words.cjs');
const {createLivePictures,livePicturesProgram,packPictures}=require('./live-pictures.cjs');
const ASSETS=Object.freeze({'/css/piraiders-game-day.css':['static/css/piraiders-game-day.css','text/css'],
 ...Object.fromEntries(['words','page','game-day','library','health','settings','weather'].map(name=>['/js/piraiders-'+name+'.js',['static/js/piraiders-'+name+'.js','application/javascript']]))});
const PAGES=Object.freeze({'/game-day':['view-game-day','tabGameDay'],'/game-day/library':['view-library','tabLibrary'],'/game-day/health':['view-health','tabHealth'],'/game-day/settings':['view-settings','tabSettings']});
const ACTIONS=new Set(['launch','next','previous','toggle-auto','auto','manual','reload','stop']);
const ID=/^[a-z0-9]+(?:-[a-z0-9]+)*$/;
const TOKEN=/^[a-f0-9]{64}$/;
const MARK=Symbol('game-day-protected');
const REMOTE=Symbol('game-day-remote-peer');
const SPX_REMOTE=Symbol('spx-remote-peer');
const CSP="default-src 'none'; script-src 'self'; style-src 'self'; connect-src 'self'; img-src 'self'; font-src 'self'; base-uri 'none'; form-action 'self'; frame-ancestors 'none'; object-src 'none'";
function failure(code){return Object.assign(Error(code),{code});}
function send(res,status,code){if(!res.destroyed&&!res.writableEnded)res.status(status).json({ok:false,code});}
function namespace(value){return /^\/game-day(?:\/|$)/i.test(value)||Object.keys(ASSETS).some(asset=>value.replace(/\/+$/,'').toLowerCase()===asset);}
function inspect(req){
 const target=req.originalUrl||req.url||'',absoluteForm=/^[a-z][a-z0-9+.-]*:\/\//i.test(target);
 const url=absoluteForm?(target.replace(/^[a-z][a-z0-9+.-]*:\/\/[^/]*/i,'')||'/'):target,raw=url.split('?')[0];let decoded,normalized;
 try{decoded=decodeURIComponent(raw);normalized=path.posix.normalize(decoded.replace(/\\/g,'/'));}catch{return{protected:namespace(raw),valid:false};}
 const protectedPath=namespace(raw)||namespace(decoded)||namespace(normalized);
 const direct=/^\/game-day(?:\/|$)/i.test(raw)||Object.keys(ASSETS).some(asset=>new RegExp('^'+asset.replace(/[.*+?^${}()|[\]\\]/g,'\\$&')+'/?$','i').test(raw));
 return{protected:protectedPath,valid:!absoluteForm&&direct&&raw===decoded&&raw===normalized&&!url.includes('?')};
}
function headers(res){res.set({'Cache-Control':'no-store','Referrer-Policy':'no-referrer','Content-Security-Policy':CSP,'X-Frame-Options':'DENY','X-Content-Type-Options':'nosniff','Cross-Origin-Resource-Policy':'same-origin'});}
function countHeader(req,name){let count=0;for(let i=0;i<req.rawHeaders.length;i+=2)if(req.rawHeaders[i].toLowerCase()===name)count++;return count;}
function metadata(req,mutation){
 const site=req.headers['sec-fetch-site'],mode=req.headers['sec-fetch-mode'],dest=req.headers['sec-fetch-dest'];
 if(site!==undefined&&!(mutation?site==='same-origin':['none','same-origin'].includes(site)))return false;
 if(mode!==undefined&&!(mutation?['cors','same-origin'].includes(mode):['navigate','cors','same-origin','no-cors'].includes(mode)))return false;
 if(dest!==undefined&&!(mutation?dest==='empty':['document','empty','script','style','image'].includes(dest)))return false;
 return true;
}
// The switcher's button for each action of each output (its lowest GPI number), for the page to print beside its own.
// The buttons for one item are in the switcher's own table.
function buttonsOf(table){
 const found={1:{},2:{},3:{},all:{}};for(const {gpi,output,action} of table)if(output!=='item'&&!Object.hasOwn(found[output],action))found[output][action]=gpi;
 return found;
}
// Where the switcher sends to. A machine file that listens on every address gets this PC's own IPv4 addresses.
function switcherAddresses(host,interfaces){
 if(!['0.0.0.0','::'].includes(host))return[host];
 return Object.values(interfaces||{}).flat().filter(value=>value&&!value.internal&&(value.family==='IPv4'||value.family===4)&&typeof value.address==='string').map(value=>value.address).slice(0,8);
}
function id(value){return typeof value==='string'&&value.length<=64&&ID.test(value);}
function body(raw,keys){return !!raw&&typeof raw==='object'&&!Array.isArray(raw)&&Object.getPrototypeOf(raw)===Object.prototype&&Reflect.ownKeys(raw).length===keys.length&&keys.every(key=>Object.hasOwn(raw,key))&&Reflect.ownKeys(raw).every(key=>typeof key==='string'&&keys.includes(key));}
function tuple(raw){return(raw.expectedEventId===null||id(raw.expectedEventId))&&Number.isSafeInteger(raw.expectedSelection)&&raw.expectedSelection>=0;}
function apiStatus(value){if(value?.ok===true)return 200;switch(value?.code){case'INVALID_REQUEST':return 400;case'STALE_SELECTION':case'STALE_CANDIDATE':case'BUSY':case'WINDOW_ACTIVE':case'CANDIDATE_CLOSED':case'NOT_READY':case'OUTPUT_STARTING':case'CONTROL_INHIBITED':case'EVENT_NOT_DEAD':case'OUTPUT_NOT_STOPPED':case'ON_AIR':case'OUTPUT_EMPTY':case'ITEM_NOT_IN_GAME':case'DELAY_ON':case'WEATHER_CLOSED':case'WEATHER_NO_PAGE':case'WEATHER_SIGN_IN':case'WEATHER_PICTURE_OLD':case'REHEARSAL_GAME_NEAR':case'SWITCHER_NOT_LISTED':return 409;case'SWITCHER_EMPTY':case'SWITCHER_FULL':case'SWITCHER_NUMBER':case'SWITCHER_TWICE':case'SWITCHER_ITEM':return 422;case'CATALOG_INVALID':case'PREPARE_FAILED':case'LINEUP_EMPTY':return 422;default:return 503;}}
function sourceApiStatus(value){if(value?.ok===true)return 200;switch(value?.code){case'CATALOG_QUERY_INVALID':case'APPROVAL_REQUEST_INVALID':case'APPROVAL_WINDOW_INVALID':case'SOURCE_SELECTION_INVALID':return 400;case'CATALOG_EVENT_MISSING':return 404;
 case'CATALOG_REVISION_STALE':case'CATALOG_UNAVAILABLE':case'CATALOG_REFRESH_SUPERSEDED':case'BUSY':case'APPROVAL_INSPECTION_STALE':case'APPROVAL_SELECTION_INELIGIBLE':case'APPROVAL_CONFLICT':return 409;default:return 503;}}
// Source browsing bodies. The service validates queries itself; these checks
// only keep the HTTP schema exact before anything reaches it.
const REVISION=/^[a-f0-9]{64}$/;
const MATCHUP_CODES=new Set(['MATCHUP_SCHOOL_UNKNOWN','OUTPUTS_IN_USE','GRAPHIC_REFUSED','GRAPHIC_NOT_MATCHUP']);
const GRAPHIC_CODES=new Set(['GRAPHIC_NOT_READY','GRAPHIC_FIELD_UNKNOWN','GRAPHIC_TEXT_REFUSED','GRAPHIC_NEEDS_STANDINGS']);
function page(raw){return typeof raw.revision==='string'&&REVISION.test(raw.revision)&&Number.isSafeInteger(raw.offset)&&raw.offset>=0&&Number.isSafeInteger(raw.limit)&&raw.limit>=1&&raw.limit<=64;}
function eventKey(value){return typeof value==='string'&&value.length>=1&&value.length<=128&&!/[\x00-\x1f\x7f]/.test(value);}
// Confirmation bodies (item 4c): five short strings, an inspection revision,
// and a window of two instants plus warm-up minutes. The service and the
// store apply the real tuple and window rules.
function identityTuple(value){return Array.isArray(value)&&value.length===5&&value.every((v,i)=>Object.hasOwn(value,i)&&typeof v==='string'&&v.length<=200&&!/[\x00-\x1f\x7f]/.test(v));}
function windowBody(value){return body(value,['start','end','prewarmMinutes'])&&['start','end'].every(k=>typeof value[k]==='string'&&value[k].length<=40)&&Number.isSafeInteger(value.prewarmMinutes)&&value.prewarmMinutes>=0&&value.prewarmMinutes<=60;}
// Q-056: the report writer of a source service started with `source.reports`.
const KEY_ID=/^k[0-9]{1,4}$/;
// ADR: docs/adr/engine-update-now.md
const UPDATE_NOW_WAIT_MS=20000;
const UPDATE_CODE=/^[A-Z][A-Z0-9_]{2,63}$/;
const UPDATE_VERSION=/^(0|[1-9][0-9]{0,8})\.(0|[1-9][0-9]{0,8})\.(0|[1-9][0-9]{0,8})$/;
function updateAnswer(value){
 const code=typeof value?.code==='string'&&UPDATE_CODE.test(value.code)?value.code:'UPDATE_LOOK_FAILED';
 return{code,offered:typeof value?.offered==='string'&&UPDATE_VERSION.test(value.offered)?value.offered:null};
}
function updateNowBody(raw){return body(raw,['confirmed'])&&typeof raw.confirmed==='boolean';}
function reportWriter(source){const writer=source&&source.reports&&source.reports.writer;return writer&&typeof writer.pair==='function'&&typeof writer.status==='function'?writer:null;}
// Q-061: a paired PC may still write nothing (the leaf is not named by an installation id,
// the folder is gone, the disk is full). `problem` is the writer's fixed code for that, or
// null: never a path. REPORT_NOT_PAIRED from before a pairing is not a problem once paired.
const REPORT_CODE=/^REPORT_[A-Z0-9_]{1,40}$/;
function reportProblem(value){
 if(value?.installationValid===false)return 'REPORT_INSTALLATION_INVALID';
 const code=value?.code;return typeof code==='string'&&REPORT_CODE.test(code)&&code!=='REPORT_NOT_PAIRED'?code:null;
}
function pairingState(value){const paired=value?.paired===true&&typeof value.keyId==='string'&&KEY_ID.test(value.keyId);return{setUp:true,paired,keyId:paired?value.keyId:null,problem:paired?reportProblem(value):null};}
const SERVICE_KEYS=['refreshCatalog','catalogState','catalogEventsPage','catalogSelectionsPage','reviewSelection','confirmSelection','revokeSelection','status','close'];
/** Trusted Node adapter: injected manager or source service is never accepted through environment/profile/HTTP. */
// Plain names only: a slash, a backslash or dots written with a % could name another file.
const TEST_FILE=/^\/piraiders\/media\/test-[a-f0-9]{64}(?:\/(?!\.{1,2}(?:[/?]|$))(?:[^/?\\%#]|%(?!2[5ef]|5c)[a-f0-9]{2})+)+(?:\?|$)/i;
function createGameDayWeb({manager,sourceService,runtimeFactory,sourceAcceptance,remoteAddresses,port,appRoot,machineFile,configFile,networkInterfaces=()=>os.networkInterfaces(),startLook=startRunningLook,startOpener=createOutputOpener,startsWithWindows=autostartReport,firewall={report:firewallReport,change:firewallChange},updateNowWaitMs=UPDATE_NOW_WAIT_MS,weather=null,weatherOptions={},livePictures=null,outputLog=()=>{}}={}){
 if(!Number.isSafeInteger(port)||port<1||port>65535||typeof appRoot!=='string'||!path.isAbsolute(appRoot)||(manager&&sourceService)||
  (!manager&&!sourceService&&(typeof machineFile!=='string'||machineFile.length>4096||/[\x00-\x1f\x7f]/.test(machineFile)||!path.isAbsolute(machineFile))))throw failure('APP_CONFIG_INVALID');
 if(manager&&!['snapshot','listEvents','prepare','activate','discardCandidate','endDeadEvent','dispatch','close'].every(key=>typeof manager[key]==='function'))throw failure('APP_CONFIG_INVALID');
 if(sourceService&&!SERVICE_KEYS.every(key=>typeof sourceService[key]==='function'))throw failure('APP_CONFIG_INVALID');
 // runtimeFactory is a trusted Node seam for a loaded machine's
 // playback (tests); it is never read from a profile, the environment or HTTP.
 if(runtimeFactory!==undefined&&(typeof runtimeFactory!=='function'||manager||sourceService))throw failure('APP_CONFIG_INVALID');
 // Q-126: the same kind of trusted Node seam for a loaded source machine's
 // acceptance pass (its clock and timers, tests only); the service checks it.
 if(sourceAcceptance!==undefined&&(!sourceAcceptance||typeof sourceAcceptance!=='object'||manager||sourceService))throw failure('APP_CONFIG_INVALID');
 // Q-136: this PC's network addresses for the remote Game Day line (a trusted Node seam for tests).
 if(typeof networkInterfaces!=='function'||typeof startLook!=='function'||typeof startOpener!=='function'||typeof startsWithWindows!=='function'||typeof firewall?.report!=='function'||typeof firewall?.change!=='function'||!Number.isSafeInteger(updateNowWaitMs)||updateNowWaitMs<1)throw failure('APP_CONFIG_INVALID');
 // Q-042: which other computers may open Game Day. A loaded machine names them
 // in its machine file (remoteGameDay); remoteAddresses is the same trusted
 // Node seam for an injected backend (tests), never read from HTTP.
 let remoteList=null;
 if(remoteAddresses!==undefined){
  if(!manager&&!sourceService)throw failure('APP_CONFIG_INVALID');
  try{remoteList=normalizeRemoteGameDay({allowedAddresses:remoteAddresses}).allowedAddresses;}catch{throw failure('APP_CONFIG_INVALID');}
 }else if(manager||sourceService)remoteList=Object.freeze([]);
 const startupSecret=process.env.PIRAIDERS_APP_STARTUP_SECRET;
 if(startupSecret!==undefined&&!TOKEN.test(startupSecret))throw failure('APP_CONFIG_INVALID');
 const startupKey=startupSecret===undefined?null:Buffer.from(startupSecret,'hex');
 const origin=new URL('http://127.0.0.1:'+port).origin,host=new URL(origin).host;
 // One owned backend per web adapter: a playback manager for a local-folder
 // machine; for a source machine the source catalog service and, since item
 // 4d, a manager whose catalog is that service's approved selections. An
 // injected service alone (tests) has no manager: its playback routes answer
 // SOURCE_PLAYBACK_NOT_READY. The manager closes first; the service (and its
 // provider) only once every runtime has closed, so a failed close is retried.
 const backend=(managerValue,sourceValue)=>Object.freeze({manager:managerValue||null,source:sourceValue||null,
  close:!sourceValue?()=>managerValue.close():!managerValue?()=>{sourceValue.close();return{ok:true};}:
   ()=>Promise.resolve(managerValue.close()).then(value=>{if(value?.ok!==false)sourceValue.close();return value;})});
 // Q-165: his moves between outputs, beside the per-game runtime folders (an event id has no dot).
 const movesFor=machine=>createOutputMoves({file:path.join(machine.runtimeRoot,'output-moves.json')});
 // Issue #311: the switcher's buttons. A change counts at once, also for the game on now. Who may press them counts from
 // the next time a game's outputs turn on: the listener of the game that is on keeps its address.
 let rossTalk=null,table=null,savedMap=null,saving=false;
 const switcherFor=machine=>({table:()=>table,listenerFor:({press,heard})=>new SwitcherListener({...machine.rossTalk,host:rossTalk.host,allowedSenders:[...rossTalk.allowedSenders]},{table:()=>table,press,heard})});
 // The weather delay: one browser and one set of words for every output (docs/adr/weather-delay.md).
 const withNotice=base=>(profile,options)=>base(profile,{...options,readNotice:()=>weather?weather.notice():null,
  onPage:(code,fields)=>outputLog(code,{output:(ndiNames?.indexOf(profile.output?.name)??-1)+1,...fields})});
 // Made-up media for a rehearsal on any day, beside whatever games this PC has (docs/adr/game-outputs.md).
 let rehearsal=null,video=null;
 function sourceBackend(machine){
  let games=null;
  // After each pass the graphics games brought are kept for rehearsals too: a game's own go when it is over.
  const service=createExchangeSourceService(machine,{playing:()=>{const now=games?.snapshot();return Boolean(now?.active||now?.candidate||now?.operation);},
   gamePlays:()=>{const now=games?.snapshot();return Boolean(now?.active&&!now.active.rehearsal||now?.candidate||now?.operation);},graphicsRead:async read=>{const playing=await games?.refreshGraphics?.(read);void rehearsal.matchup.keep();return playing;},spxFolder:()=>global.config?.general?.dataroot,...(sourceAcceptance===undefined?{}:{acceptance:sourceAcceptance})});
  try{
   const play=withNotice(runtimeFactory||createPreparedEventRuntime);
   games=createGameDayManager({catalog:rehearsal.catalog(service.playbackCatalog),runtimeFactory:rehearsal.runtimeFactory(service.preparedRuntimeFactory(play),play,async code=>await service.courier?.readLogo(code)??null),
    sourceRoot:machine.mediaRoot,privateRoots:[machine.runtimeRoot,machine.catalogDirectory,machine.source.approvalDirectory],
    ...rehearsal.admission(service.admission),threeOutputs:true,outputMoves:movesFor(machine),switcher:switcherFor(machine)});
   return backend(games,service);
  }catch(error){service.close();throw error;}
 }
 let owned=manager||sourceService?backend(manager,sourceService):null,closed=false,closePromise=null,updateLook=null;
 // Q-166: a loaded machine's outputs turn on by themselves in each game's window.
 let outputMode=null,opener=null,record=null;
 function openOutputs(machine,localCatalog){
  outputMode=createOutputMode({file:path.join(machine.runtimeRoot,'output-mode.json')});
  const source=owned.source;
  record=createPlayRecord({folder:path.join(machine.runtimeRoot,'played'),playing:()=>owned.manager.playing()});
  opener=startOpener({manager:owned.manager,mode:outputMode,catalog:source?source.playbackCatalog:localCatalog,
   ...(source?{revision:()=>source.playbackRevision()}:{})});
 }
 // Q-020: which Caspar the loaded machine runs, with which renderer, and for
 // the bundled software renderer whether its mirror was made. Path-free.
 let casparState=null,machineRemote=null,ndiNames=null;
 const ready=owned?Promise.resolve(owned):loadGameDayMachineConfig(machineFile,{appRoot,nodeExecutable:process.execPath}).then(async machine=>{
  machineRemote=machine.remoteGameDay.allowedAddresses;
  rossTalk=machine.rossTalk;savedMap=rossTalk.commandMap;table=switcherTable(savedMap);
  try{ndiNames=machine.output.type==='ndi'?outputNdiNames(machine.output.name):null;}catch{ndiNames=null;}
  if(typeof configFile!=='string'||!path.isAbsolute(configFile))throw failure('APP_CONFIG_INVALID');
  // CWD/configfileref and __dirname can name the same file through Windows8.3
  // or directory aliases. Compare observed canonical paths without rewriting it.
  const [expectedConfig,actualConfig]=await Promise.all([fs.realpath(path.join(appRoot,machine.spxConfigFile)),fs.realpath(configFile)]);
  const normalize=value=>process.platform==='win32'?value.toLowerCase():value;
  if(normalize(expectedConfig)!==normalize(actualConfig))throw failure('APP_CONFIG_INVALID');
  // The software renderer runs a mirror of the bundled Caspar with Mesa beside
  // it, made here once per bundle. If it cannot be made, SPX and the page
  // still run; a preparation is then refused (MESA_RUNTIME_MISSING).
  const report=casparReport(machine);
  if(report.from==='bundle'&&report.renderer==='software'){
   try{await ensureSoftwareCaspar(machine.appRoot);casparState=Object.freeze({...report,layout:'ready',code:null});}
   catch{casparState=Object.freeze({...report,layout:'failed',code:'SOFTWARE_LAYOUT_FAILED'});}
  }else casparState=Object.freeze({...report,layout:'not-needed',code:null});
  const followed=machine.source?await followMachine(machine).catch(()=>machine):machine,localCatalog=machine.source?null:createLocalEventCatalog(machine);
  // Unpacking a graphic must never take time from an output, nor change what a rehearsal is about to play.
  const busy=()=>{const now=owned?.manager.snapshot();return !!now&&(now.preparing||!!now.active||now.candidate?.eventId===REHEARSAL_ID);};
  const matchup=machine.source?createRehearsalMatchup({root:path.join(followed.cacheRoot,'rehearsal-graphics'),source:()=>owned?.source??null,busy}):null;
  rehearsal=createRehearsalMedia(followed,{matchup});video=machine.output.type;const play=withNotice(runtimeFactory||createPreparedEventRuntime);
  owned=machine.source?sourceBackend(followed):backend(createGameDayManager({catalog:rehearsal.catalog(localCatalog),runtimeFactory:rehearsal.runtimeFactory(play,play),sourceRoot:machine.mediaRoot,privateRoots:[machine.cacheRoot,machine.runtimeRoot,machine.catalogDirectory],threeOutputs:true,outputMoves:movesFor(machine),switcher:switcherFor(machine)}),null);
  if(!closed)openOutputs(followed,localCatalog);
  if(!closed&&!livePictures&&ndiNames)livePictures=createLivePictures({program:livePicturesProgram(appRoot),ndiDirectory:machine.output.runtimeDirectory,names:ndiNames});
  if(!closed&&!weather)weather=createWeatherDelay({folder:followed.runtimeRoot,...weatherOptions});
  if(!closed&&owned.source){
   try{updateLook=startLook({appRoot,machine,source:owned.source,manager:owned.manager,beforeExit:()=>close()});}catch{updateLook=null;}
  }
  if(closed){
   let stopping;try{stopping=owned.close();}catch{stopping=Promise.reject(failure('CLOSE_FAILED'));}
   void Promise.resolve(stopping).then(value=>{if(value?.ok===false)closePromise=null;},()=>{closePromise=null;});return null;
  }return owned;
 }).catch(()=>null);
 // A remote peer waits for the machine file; a file that did not load allows none.
 const remoteReady=remoteList?Promise.resolve(remoteList):ready.then(value=>value&&machineRemote?machineRemote:Object.freeze([]));
 void remoteReady.then(list=>{remoteList=list;});
 // Q-038: the Host check (a DNS-rebinding guard) stays exact. A browser that
 // opened the page itself by another name (`localhost`) gets one fixed HTML
 // page naming the one address that works; nothing from the request is echoed.
 // API routes, assets, mutations and non-browser reads keep the JSON answer.
 const hostRefusalPage='<!doctype html><html lang="en"><head><meta charset="utf-8"><title>Game Day: open this address</title></head><body>'+
  '<h1>Open Game Day at this address</h1><p>Game Day answers only at <a href="'+origin+'/game-day">'+origin+'/game-day</a>. On this PC, the PiRaiders icon by the clock opens it too: right-click it and choose Open Game Day. '+
  'Any other name for this PC is refused, so that another website cannot reach Game Day through your browser.</p></body></html>';
 function browserPage(req){
  const raw=(req.originalUrl||req.url||'').split('?')[0],accept=req.headers.accept;
  return req.method==='GET'&&/^\/game-day(?:\/(?:library|health|settings))?\/?$/.test(raw)&&countHeader(req,'accept')===1&&typeof accept==='string'&&/(?:^|,)\s*text\/html\s*(?:[;,]|$)/i.test(accept);
 }
 function sendHostRefusal(res){if(!res.destroyed&&!res.writableEnded)res.status(403).type('text/html; charset=utf-8').send(hostRefusalPage);}
 function sendPage(res,html){if(!res.destroyed&&!res.writableEnded)res.status(403).type('text/html; charset=utf-8').send(html);}
 const remoteTitle='<!doctype html><html lang="en"><head><meta charset="utf-8"><title>Game Day from another computer</title></head><body>';
 // Q-042: a refused computer is told only its own address (from the
 // connection, never from a header) and where the stadium PC lists it.
 function notListedPage(peer){
  return remoteTitle+'<h1>This computer is not allowed to open Game Day</h1><p>Game Day answers other computers only when the stadium PC lists them. '+
   'To allow this computer, add its address <code>'+peer+'</code> to <code>remoteGameDay.allowedAddresses</code> in the machine file on the stadium PC, then restart PiRaiders there.</p></body></html>';
 }
 function remoteHostPage(remoteHost){
  return remoteTitle+'<h1>Open Game Day at this address</h1><p>From another computer, Game Day answers only at <a href="http://'+remoteHost+'/game-day">http://'+remoteHost+'/game-day</a>. '+
   'Any other name for the stadium PC is refused, so that another website cannot reach Game Day through your browser.</p></body></html>';
 }
 const loginPolicyPage=remoteTitle+'<h1>Game Day from another computer needs the SPX login</h1><p>On the stadium PC, open SPX and choose to use a username and password. '+
  'Then sign in here with that same SPX login. There is no other account.</p></body></html>';
 function guard(req,res,next){
  const target=inspect(req);if(!target.protected)return spxGuard(req,res,next);req[MARK]=true;headers(res);
  const peer=peerAddress(req.socket);
  if(isLoopbackPeer(peer)){
   if(countHeader(req,'host')!==1||req.headers.host!==host)return browserPage(req)?sendHostRefusal(res):send(res,403,'LOCAL_ONLY');
   return checked(req,res,next,target,origin);
  }
  if(remoteList)return remote(req,res,next,target,peer,remoteList);
  void remoteReady.then(list=>remote(req,res,next,target,peer,list),()=>send(res,403,'LOCAL_ONLY'));
 }
 // Q-042: another computer, only when listed; its Host is the stadium PC's own
 // address the connection arrived on (numeric, so DNS rebinding cannot name it).
 function remote(req,res,next,target,peer,list){
  if(!peer||!list.includes(peer))return browserPage(req)&&peer?sendPage(res,notListedPage(peer)):send(res,403,'LOCAL_ONLY');
  const remoteHost=hostOnArrival(req.socket,port);
  if(!remoteHost)return send(res,403,'LOCAL_ONLY');
  if(countHeader(req,'host')!==1||req.headers.host!==remoteHost)return browserPage(req)?sendPage(res,remoteHostPage(remoteHost)):send(res,403,'LOCAL_ONLY');
  req[REMOTE]=true;
  return checked(req,res,next,target,'http://'+remoteHost);
 }
 function checked(req,res,next,target,origin){
  if(countHeader(req,'origin')>1||(req.headers.origin!==undefined&&req.headers.origin!==origin))return send(res,403,'ORIGIN_DENIED');
  const mutation=!['GET','HEAD'].includes(req.method);
  if(mutation&&(countHeader(req,'origin')!==1||req.headers.origin!==origin))return send(res,403,'ORIGIN_DENIED');
  for(const name of ['sec-fetch-site','sec-fetch-mode','sec-fetch-dest'])if(countHeader(req,name)>1)return send(res,403,'FETCH_DENIED');
  if(!metadata(req,mutation))return send(res,403,'FETCH_DENIED');
  if(req.method==='OPTIONS')return send(res,405,'METHOD_NOT_ALLOWED');
  if(!target.valid)return send(res,400,'INVALID_REQUEST');
  return next();
 }
 // Q-043: SPX itself (dashboard, routes, statics, Socket.IO) in Game Day mode.
 // The stadium PC (loopback, or a peer that is the address it connected to)
 // keeps upstream SPX behaviour, except for a page of another website in its
 // browser (docs/adr/spx-requests.md). Another computer must be listed, the SPX
 // login must be set, its Host must be the stadium PC's own arrival address
 // and port, and a sent Origin or Sec-Fetch-Site must be this same origin.
 // Then SPX's own login decides (spxLogin, after the session middleware).
 function wantsHtml(req){const accept=req.headers.accept;return req.method==='GET'&&countHeader(req,'accept')===1&&typeof accept==='string'&&/(?:^|,)\s*text\/html\s*(?:[;,]|$)/i.test(accept);}
 function loginSet(){const general=global.config?.general||{};return !!general.username&&!!general.password;}
 const testFile=req=>TEST_FILE.test(req.originalUrl)&&req.method==='GET'&&[undefined,'null'].includes(req.headers.origin);
 function spxDecision(req,list){
  const peer=peerAddress(req.socket);
  if(isLoopbackPeer(peer)||isSamePc(req.socket)){
   const code=testFile(req)?null:foreignRefusal(req,{interfaces:networkInterfaces});
   return code?{status:403,code,page:null}:{local:true};
  }
  if(!peer||!list.includes(peer))return{status:403,code:'LOCAL_ONLY',page:peer?notListedPage(peer):null};
  if(!loginSet())return{status:403,code:'AUTH_POLICY_REQUIRED',page:loginPolicyPage};
  const remoteHost=hostOnArrival(req.socket,port);
  if(!remoteHost)return{status:403,code:'LOCAL_ONLY',page:null};
  if(countHeader(req,'host')!==1||req.headers.host!==remoteHost)return{status:403,code:'LOCAL_ONLY',page:remoteHostPage(remoteHost)};
  // A graphic's test play runs in a frame with no origin, so its own files are asked for from "null", with no
  // cookie. Their address was made for that one play and can't be guessed.
  const test=testFile(req);
  if(countHeader(req,'origin')>1||(req.headers.origin!==undefined&&!test&&req.headers.origin!=='http://'+remoteHost))return{status:403,code:'ORIGIN_DENIED',page:null};
  const site=test?undefined:req.headers['sec-fetch-site'];
  if(countHeader(req,'sec-fetch-site')>1||(site!==undefined&&!['none','same-origin'].includes(site)))return{status:403,code:'FETCH_DENIED',page:null};
  return{remote:true};
 }
 function spxRefuse(req,res,decision){
  if(res.destroyed||res.writableEnded)return;res.set('Cache-Control','no-store');
  if(decision.page&&wantsHtml(req))return sendPage(res,decision.page);send(res,decision.status,decision.code);
 }
 function spxApply(req,res,next,list){const decision=spxDecision(req,list);if(decision.local)return next();if(!decision.remote)return spxRefuse(req,res,decision);req[SPX_REMOTE]=true;next();}
 function spxGuard(req,res,next){
  if(remoteList||isLoopbackPeer(peerAddress(req.socket))||isSamePc(req.socket))return spxApply(req,res,next,remoteList);
  void remoteReady.then(list=>spxApply(req,res,next,list),()=>send(res,403,'LOCAL_ONLY'));
 }
 // After the session middleware: a listed computer reaches SPX only signed in
 // with the one SPX login; before that only the login page, the login form
 // (POST /, checked by SPX) and logout. Statics are served before this step.
 function spxLogin(req,res,next){
  if(req[MARK]||!req[SPX_REMOTE])return next();
  if(!loginSet())return spxRefuse(req,res,{status:403,code:'AUTH_POLICY_REQUIRED',page:loginPolicyPage});
  if(req.session?.user===global.config.general.username||testFile(req))return next();
  const open=(['GET','HEAD'].includes(req.method)&&req.path==='/login')||(req.method==='POST'&&req.path==='/')||(req.method==='GET'&&req.path==='/logout');
  if(open)return next();
  res.set('Cache-Control','no-store');
  if(wantsHtml(req))return res.redirect('/login');
  send(res,401,'AUTH_REQUIRED');
 }
 // Socket.IO's engine middleware: every engine request (handshake, polling
 // with a session id, WebSocket upgrade) from another computer passes the same
 // decision and the SPX login, read through the given session middleware.
 function socketGate(sessionMiddleware){
  if(typeof sessionMiddleware!=='function')throw failure('APP_CONFIG_INVALID');
  const refused=()=>failure('SOCKET_REFUSED');
  function decide(req,res,next,list){
   const decision=spxDecision(req,list);if(decision.local)return next();if(!decision.remote)return next(refused());
   sessionMiddleware(req,res,error=>{if(error||!loginSet()||req.session?.user!==global.config.general.username)return next(refused());next();});
  }
  return function(req,res,next){
   if(remoteList||isLoopbackPeer(peerAddress(req.socket))||isSamePc(req.socket))return decide(req,res,next,remoteList);
   void remoteReady.then(list=>decide(req,res,next,list),()=>next(refused()));
  };
 }
 const router=express.Router(),testPlay=createGraphicTestPlay();
 router.use(testPlay.handle);
 router.use(createSpxGraphicFiles(async sha=>(await ready)?.source?.graphicPackage?.(sha)??null));
 router.all('/game-day/internal/startup-identity',async(req,res,next)=>{
  if(!req[MARK])return next('router');
  if(req[REMOTE])return send(res,403,'LOCAL_ONLY');
  if(!startupKey)return send(res,404,'NOT_FOUND');
  let local;try{local=canonicalAddress(req.socket.localAddress);}catch{}
  if(local!=='127.0.0.1')return send(res,403,'LOCAL_ONLY');
  if(req.method!=='GET')return send(res,405,'METHOD_NOT_ALLOWED');
  const probe=req.headers['x-piraiders-startup-probe'];
  if(countHeader(req,'x-piraiders-startup-probe')!==1||typeof probe!=='string'||!/^[a-f0-9]{32}$/.test(probe))return send(res,400,'INVALID_PROBE');
  const value=await ready;if(closed||!value)return send(res,503,closed?'CLOSED':'APP_CONFIG_INVALID');
  res.json({app:'piraiders',proof:createHmac('sha256',startupKey).update(probe,'ascii').digest('hex')});
 });
 // Q-122: the tray's one state (ready, working, needs you) with its fixed
 // reason code, and whether a game is on (Quit asks first then). Only from
 // this PC over 127.0.0.1, like the startup identity: never another computer,
 // never through a relay on another interface. No login, no session, no path.
 router.all('/game-day/internal/tray-state',async(req,res,next)=>{
  if(!req[MARK])return next('router');
  if(req[REMOTE])return send(res,403,'LOCAL_ONLY');
  let local;try{local=canonicalAddress(req.socket.localAddress);}catch{}
  if(local!=='127.0.0.1')return send(res,403,'LOCAL_ONLY');
  if(req.method!=='GET')return send(res,405,'METHOD_NOT_ALLOWED');
  const value=await ready;if(closed||!value)return send(res,503,closed?'CLOSED':'APP_CONFIG_INVALID');
  let diagnostics=null;
  try{diagnostics={...(await diagnose({source:value.source,manager:value.manager})),caspar:casparState};}catch{diagnostics=null;}
  const tray=trayOf(value.source,value.manager,diagnostics);
  if(res.destroyed||res.writableEnded)return;
  res.json({ok:true,tray,update:updateWords()});
 });
 router.all('/game-day/internal/alive',async(req,res,next)=>{
  if(!req[MARK])return next('router');
  if(req[REMOTE])return send(res,403,'LOCAL_ONLY');
  let local;try{local=canonicalAddress(req.socket.localAddress);}catch{}
  if(local!=='127.0.0.1')return send(res,403,'LOCAL_ONLY');
  if(req.method!=='GET')return send(res,405,'METHOD_NOT_ALLOWED');
  const value=await ready;if(closed||!value)return send(res,503,closed?'CLOSED':'APP_CONFIG_INVALID');
  if(res.destroyed||res.writableEnded)return;
  res.json({ok:true});
 });
 router.all('/game-day/internal/update-now',(req,res,next)=>{
  if(!req[MARK])return next('router');
  if(req[REMOTE])return send(res,403,'LOCAL_ONLY');
  let local;try{local=canonicalAddress(req.socket.localAddress);}catch{}
  if(local!=='127.0.0.1')return send(res,403,'LOCAL_ONLY');
  if(req.method!=='POST')return send(res,405,'METHOD_NOT_ALLOWED');
  if(!req.is('application/json'))return send(res,415,'JSON_REQUIRED');
  next();
 },express.json({limit:256,strict:true,inflate:false}),async(req,res)=>{
  if(!updateNowBody(req.body))return send(res,400,'INVALID_REQUEST');
  const value=await ready;if(closed||!value)return send(res,503,closed?'CLOSED':'APP_CONFIG_INVALID');
  answerUpdateNow(res,req.body.confirmed);
 });
 function answerUpdateNow(res,confirmed){
  const look=updateLook;
  if(!look||typeof look.updateNow!=='function')return send(res,409,'UPDATE_NOT_RUNNING');
  let timer;
  const waiting=new Promise(resolve=>{timer=setTimeout(()=>resolve({code:'UPDATE_NOW_WAITING'}),updateNowWaitMs);if(typeof timer?.unref==='function')timer.unref();});
  void Promise.race([Promise.resolve().then(()=>look.updateNow({confirmed})),waiting]).then(value=>{
   if(!res.destroyed&&!res.writableEnded)res.json({ok:true,update:updateAnswer(value)});
  },()=>send(res,503,'UPDATE_LOOK_FAILED')).finally(()=>clearTimeout(timer));
 }
 // The tray's one state over Diagnostics (or null when it could not be read),
 // this PC's loading, the catalog's windows and the manager's snapshot. Q-124:
 // the Diagnostics route carries the same answer, so Diagnose leads with it.
 function updateWords(){
  if(!updateLook)return null;
  try{return updateView(updateLook.status());}catch{return null;}
 }
 function trayOf(source,manager,diagnostics){
  let loading=null,playback=null,inWindow=false;
  if(source&&typeof source.loadingState==='function'){try{loading=source.loadingState();}catch{loading={games:null};}}
  if(source&&typeof source.gameOn==='function'){try{inWindow=source.gameOn()===true;}catch{inWindow=false;}}
  if(manager){try{playback=manager.snapshot();}catch{playback=null;}}
  return trayState({app:'ready',diagnostics,loading,playback,inWindow,outputs:opener?opener.state():null});
 }
 router.use((req,res,next)=>{if(!req[MARK])return next('router');if(!req.session)return send(res,500,'SESSION_UNAVAILABLE');next();});
 // Q-042: another computer always needs the one SPX login (username and password set).
 function remotePolicy(req){const general=global.config?.general||{};return req[REMOTE]===true&&(!general.username||!general.password);}
 function auth(req,res,next){
  if(remotePolicy(req))return send(res,403,'AUTH_POLICY_REQUIRED');
  const general=global.config?.general||{},user=general.username||'';
  if(!user){req.session.user='default';return next();}
  if(!general.password)return send(res,403,'AUTH_POLICY_REQUIRED');
  if(req.session.user===user)return next();return send(res,401,'AUTH_REQUIRED');
 }
 function pageAuth(req,res,next){
  if(remotePolicy(req))return sendPage(res,loginPolicyPage);
  const general=global.config?.general||{},user=general.username||'';
  if(!user){req.session.user='default';return next();}
  if(!general.password)return res.redirect('/');
  if(req.session.user===user)return next();return res.redirect('/login');
 }
 async function backendReady(req,res,next){const value=await ready;if(closed||!value)return send(res,503,closed?'CLOSED':'APP_CONFIG_INVALID');req.gameDayBackend=value;next();}
 function managerReady(req,res,next){if(!req.gameDayBackend.manager)return send(res,503,'SOURCE_PLAYBACK_NOT_READY');req.gameDayManager=req.gameDayBackend.manager;next();}
 function sourceReady(req,res,next){if(!req.gameDayBackend.source)return send(res,404,'NOT_FOUND');req.gameDaySource=req.gameDayBackend.source;next();}
 const available=[backendReady,managerReady];
 function csrf(req,res,next){
  const expected=req.session.piraidersGameDayCsrf,value=req.headers['x-piraiders-csrf'];
  if(countHeader(req,'x-piraiders-csrf')!==1||typeof expected!=='string'||!TOKEN.test(expected)||typeof value!=='string'||!TOKEN.test(value)||!timingSafeEqual(Buffer.from(value),Buffer.from(expected)))return send(res,403,'CSRF_DENIED');
  next();
 }
 // A source machine gets the page too (its CSRF token guards the source
 // routes), marked sourceMode; its selection screen is backlog item 4b.
 // Q-136: the line Launch printed on its console (the address to open from a
 // listed computer, or why remote Game Day is off), on this PC's own page only:
 // the icon runs the app with no console. Read when the page opens; never logged.
 async function remoteLineHere(req){
  if(req[REMOTE]===true)return null;
  let list;try{list=await remoteReady;}catch{list=Object.freeze([]);}
  let interfaces;try{interfaces=networkInterfaces();}catch{interfaces={};}
  try{return remoteGameDayLine({allowedAddresses:list,loginSet:loginSet(),port,interfaces});}catch{return null;}
 }
 for(const[url,[view,tab]]of Object.entries(PAGES))router.get(url,pageAuth,backendReady,(req,res)=>{
  if(typeof req.session.piraidersGameDayCsrf!=='string'||!TOKEN.test(req.session.piraidersGameDayCsrf))req.session.piraidersGameDayCsrf=randomBytes(32).toString('hex');
  const csrfToken=req.session.piraidersGameDayCsrf;
  void remoteLineHere(req).then(remoteLine=>{
   if(res.destroyed||res.writableEnded)return;
   // A graphic's test play is a frame of this PC's own.
   if(url==='/game-day/library')res.set('Content-Security-Policy',CSP+"; frame-src 'self'; media-src 'self'");
   res.render(view,{layout:false,piraidersGameDay:true,[tab]:true,csrfToken,sourceMode:!!req.gameDayBackend.source,pairHere:req[REMOTE]!==true,updateHere:req[REMOTE]!==true&&!!updateLook,remoteLine});
  });
 });
 for(const [url,[file,type]]of Object.entries(ASSETS))router.get(url,auth,backendReady,(req,res)=>{
  res.type(type).sendFile(path.join(appRoot,file),{cacheControl:false,dotfiles:'deny'},error=>{if(error&&!res.headersSent)send(res,404,'NOT_FOUND');});
 });
 router.get('/game-day/api/state',auth,available,(req,res)=>{try{res.json({ok:true,state:req.gameDayManager.snapshot()});}catch{send(res,500,'STATE_UNAVAILABLE');}});
 router.get('/game-day/api/events',auth,available,(req,res)=>{void Promise.resolve().then(()=>req.gameDayManager.listEvents()).then(value=>{if(!res.destroyed&&!res.writableEnded)res.status(apiStatus(value)).json(value);},()=>send(res,503,'CATALOG_INVALID'));});
 // Source browsing (backlog item 4a). Status is a plain read; refresh and the
 // page reads are POSTs behind the same Origin/CSRF checks as every mutation
 // because the guard refuses query strings. Only approve and revoke (item 4c)
 // write, and only the approval store; nothing here prepares, writes the
 // source or touches playback; every answer is path-free.
 router.get('/game-day/api/source/status',auth,backendReady,sourceReady,(req,res)=>{
  try{res.json({ok:true,ready:false,status:req.gameDaySource.status(),catalog:req.gameDaySource.catalogState()});}catch{send(res,500,'STATE_UNAVAILABLE');}
 });
 // Q-096: what this PC has loaded by itself, per game: Ready, Loading, Waiting
 // or Could not load, with fixed codes. A plain path-free read; it starts nothing.
 router.get('/game-day/api/source/loading',auth,backendReady,sourceReady,(req,res)=>{
  const source=req.gameDaySource;
  if(typeof source.loadingState!=='function')return send(res,404,'NOT_FOUND');
  try{res.json({ok:true,ready:false,loading:source.loadingState()});}catch{send(res,500,'STATE_UNAVAILABLE');}
 });
 // Q-056: pairing with the Scheduler's reports (contract 8.2). Only whether this PC is
 // paired and the key number (k<n>); never the code, the key or a path. A machine
 // without `source.reports` answers not set up.
 router.get('/game-day/api/source/reports',auth,backendReady,sourceReady,(req,res)=>{
  const writer=reportWriter(req.gameDaySource);
  if(!writer)return res.json({ok:true,reports:{setUp:false,paired:false,keyId:null,problem:null}});
  void Promise.resolve().then(()=>writer.status()).then(value=>{if(!res.destroyed&&!res.writableEnded)res.json({ok:true,reports:pairingState(value)});},()=>send(res,500,'STATE_UNAVAILABLE'));
 });
 // The Library: what is on this PC, by name and number only, and its pictures for a test
 // play in this browser. Two plain reads: nothing here reaches an output.
 router.get('/game-day/api/library',auth,backendReady,(req,res)=>{
  const source=req.gameDayBackend.source;
  if(typeof source?.mediaLibrary!=='function')return res.json({ok:true,library:{media:[],more:0}});
  void source.mediaLibrary().then(library=>{if(!res.destroyed&&!res.writableEnded)res.json({ok:true,library});},()=>send(res,503,'STATE_UNAVAILABLE'));
 });
 // Clear out old files: what may leave this PC. Only he takes one off, and only at this PC.
 router.get('/game-day/api/clear-out',auth,backendReady,(req,res)=>{
  const source=req.gameDayBackend.source;
  if(typeof source?.clearOut?.list!=='function')return send(res,409,'CLEAR_OUT_NO_SCHEDULE');
  void source.clearOut.list().then(clearOut=>{if(!res.destroyed&&!res.writableEnded)res.json({ok:true,clearOut:{...clearOut,here:!req[REMOTE]}});},()=>send(res,503,'STATE_UNAVAILABLE'));
 });
 router.get('/game-day/library/:media/:picture',auth,backendReady,(req,res)=>{
  const source=req.gameDayBackend.source,{media,picture}=req.params;
  if(typeof source?.mediaPicture!=='function'||!/^media-[a-f0-9]{40}$/.test(media)||!/^[1-9][0-9]{0,2}$/.test(picture))return send(res,404,'NOT_FOUND');
  void source.mediaPicture(media,Number(picture)-1).then(({bytes,type})=>{if(!res.destroyed&&!res.writableEnded)res.type(type).send(bytes);},()=>send(res,404,'NOT_FOUND'));
 });
 // A graphic's own preview picture.
 router.get('/game-day/graphic/:graphic',auth,backendReady,(req,res)=>{
  const source=req.gameDayBackend.source,found=/^graphic-([a-f0-9]{64})$/.exec(req.params.graphic);
  if(typeof source?.graphicPicture!=='function'||!found)return send(res,404,'NOT_FOUND');
  void source.graphicPicture(found[1]).then(value=>value??rehearsal?.matchup?.picture(found[1])).then(value=>{if(res.destroyed||res.writableEnded)return;if(!value)return send(res,404,'NOT_FOUND');res.type('png').send(value.bytes);},()=>send(res,404,'NOT_FOUND'));
 });
 // A video of the Library, for its test play. The browser asks for a stretch of it at a time.
 router.get('/game-day/video/:video',auth,backendReady,(req,res)=>{
  const source=req.gameDayBackend.source,found=/^video-([a-f0-9]{64})$/.exec(req.params.video),video=found&&typeof source?.videoFile==='function'?source.videoFile(found[1]):null;
  if(!video)return send(res,404,'NOT_FOUND');
  res.type(video.type==='mov'?'video/quicktime':'video/mp4').sendFile(video.file,{dotfiles:'allow',cacheControl:false},error=>{if(error&&!res.headersSent&&!res.destroyed)send(res,404,'NOT_FOUND');});
 });
 // Its real package, in a frame on the Library's screen only.
 router.get('/game-day/api/graphic-test/:graphic',auth,backendReady,(req,res)=>{
  const source=req.gameDayBackend.source,found=/^graphic-([a-f0-9]{64})$/.exec(req.params.graphic),graphic=found&&typeof source?.graphicPackage==='function'?source.graphicPackage(found[1]):null;
  if(!graphic)return send(res,404,'NOT_FOUND');
  res.json({ok:true,frame:testPlay.start(graphic)});
 });
 // What played in each game (docs/adr/game-outputs.md): the games with a record, then one of them.
 router.get('/game-day/api/played',auth,backendReady,(req,res)=>{
  if(!record)return res.json({ok:true,games:[]});
  void record.list().then(games=>{if(!res.destroyed&&!res.writableEnded)res.json({ok:true,games});},()=>send(res,503,'PLAY_RECORD_UNREADABLE'));
 });
 router.get('/game-day/api/played/:game',auth,backendReady,(req,res)=>{
  if(!record||!id(req.params.game))return send(res,404,'NOT_FOUND');
  void record.read(req.params.game).then(played=>played?!res.destroyed&&!res.writableEnded&&res.json({ok:true,played}):send(res,404,'NOT_FOUND'),()=>send(res,503,'PLAY_RECORD_UNREADABLE'));
 });
 // One game's media for Game Day: each item by name, the output it plays on now or, moved
 // since, at the next start (null: on none), and whether this PC has it. Never a key or a path.
 router.get('/game-day/api/lineup/:game',auth,available,(req,res)=>{
  const game=req.params.game,manager=req.gameDayManager,source=req.gameDayBackend.source;
  if(!id(game)||typeof manager.arranged!=='function')return send(res,404,'NOT_FOUND');
  void Promise.resolve().then(async()=>{
   const known=await rehearsal?.lineup(game)??await(source?source.gameLineup(game):localLineup(manager,game));
   if(!known)return send(res,404,'NOT_FOUND');
   const sent=new Map(known.items.map(item=>[item.id,item.output])),items=(await manager.arranged(game,known.items)).map(item=>({...item,moved:item.output!==sent.get(item.id)}));
   if(!res.destroyed&&!res.writableEnded)res.json({ok:true,lineup:{name:known.name,date:known.date,items,graphics:known.graphics??null}});
  }).catch(()=>send(res,503,'STATE_UNAVAILABLE'));
 });
 // A PC that plays its own events: each one is a game with one item.
 async function localLineup(manager,game){
  const listed=await manager.listEvents(),row=listed?.ok===true?listed.events.find(value=>value.eventId===game&&value.status==='available'):null;
  return row?{name:row.displayName,date:null,items:[{id:game,name:row.displayName,output:1,media:null,pictures:null,state:'READY',code:null}]}:null;
 }
 // The preview: a picture of what an output of the game on now holds, by its place. The last
 // part names the pictures it holds, so after a reload an old address answers nothing.
 router.get('/game-day/output/:number/:picture/:deck',auth,available,(req,res)=>{
  const {number,picture,deck}=req.params,manager=req.gameDayManager;
  const shown=/^[1-3]$/.test(number)&&/^[1-9][0-9]{0,4}$/.test(picture)&&/^[a-f0-9]{16}$/.test(deck)&&typeof manager.slide==='function'?manager.slide(Number(number),Number(picture)-1,deck):null;
  if(!shown)return send(res,404,'NOT_FOUND');
  void readExchangePicture(shown.prepared,shown.index).then(({bytes,type})=>{if(!res.destroyed&&!res.writableEnded)res.type(type).send(bytes);},()=>send(res,404,'NOT_FOUND'));
 });
 // What NDI is sending from each output now, for the numbers of the pictures the page has (docs/adr/live-pictures.md).
 router.get('/game-day/live/:seen',auth,backendReady,(req,res)=>{
  if(!/^\d{1,10}-\d{1,10}-\d{1,10}$/.test(req.params.seen))return send(res,404,'NOT_FOUND');
  const looked=livePictures?livePictures.look(req.params.seen.split('-').map(Number)):Promise.resolve({here:false,live:[],pictures:[]});
  void looked.then(value=>{if(!res.destroyed&&!res.writableEnded)res.type('application/octet-stream').send(packPictures(value));},()=>send(res,503,'STATE_UNAVAILABLE'));
 });
 // The weather delay (docs/adr/weather-delay.md): its state, the picture he agrees to, and the whole page to draw the
 // crop on. The whole page may show more than a board should, so it is for this PC's own screen only.
 function weatherReady(req,res,next){if(!weather)return send(res,409,'WEATHER_UNAVAILABLE');next();}
 router.get('/game-day/api/weather',auth,backendReady,weatherReady,(req,res)=>{
  void weather.ready().then(()=>{if(!res.destroyed&&!res.writableEnded)res.json({ok:true,weather:{...weather.state(),here:req[REMOTE]!==true}});},()=>send(res,503,'STATE_UNAVAILABLE'));
 });
 router.get('/game-day/weather/picture/:picture',auth,backendReady,weatherReady,(req,res)=>{
  const bytes=/^[a-f0-9]{16}$/.test(req.params.picture)?weather.picture(req.params.picture):null;
  if(!bytes)return send(res,404,'NOT_FOUND');res.type('png').send(bytes);
 });
 router.get('/game-day/weather/page/:look',auth,backendReady,weatherReady,(req,res)=>{
  if(req[REMOTE])return send(res,403,'WEATHER_LOCAL_ONLY');
  if(!/^[0-9]{1,15}$/.test(req.params.look))return send(res,404,'NOT_FOUND');
  void weather.whole().then(bytes=>{if(!res.destroyed&&!res.writableEnded)res.type('png').send(bytes);},()=>send(res,503,'WEATHER_NOT_READ'));
 });
 // Diagnostics (5c-1): six distinct states, a plain path-free read on every
 // machine; never "on air". The manager may be absent (an injected service).
 router.get('/game-day/api/diagnostics',auth,backendReady,(req,res)=>{
  const {source,manager}=req.gameDayBackend;
  void diagnose({source,manager}).then(value=>{
   const diagnostics={...value,caspar:casparState};
   // Q-124: the tray's state beside the six, so Diagnose says in plain words what the icon says.
   if(!res.destroyed&&!res.writableEnded)res.json({ok:true,diagnostics:{...diagnostics,tray:trayOf(source,manager,diagnostics),update:updateWords()}});
  },()=>send(res,500,'STATE_UNAVAILABLE'));
 });
 // Q-166: how the outputs turn on (null before a mode is read) and why they are on or not, as one fixed code.
 // Beside them the rehearsal media, and whether this PC sends video at all ('ndi') or was set up without it ('none').
 router.get('/game-day/api/outputs',auth,backendReady,(req,res)=>{
  if(!opener)return send(res,409,'OUTPUT_MODE_UNAVAILABLE');
  void outputMode.load().then(()=>{if(!res.destroyed&&!res.writableEnded)res.json({ok:true,outputs:opener.state(),rehearsal:rehearsal?.descriptor??null,video});},()=>send(res,503,'STATE_UNAVAILABLE'));
 });
 // The two schools a rehearsal's graphics show, and those to choose from: names, codes and whether the logo is here.
 router.get('/game-day/api/matchup',auth,backendReady,(req,res)=>{
  if(!rehearsal?.matchup)return res.json({ok:true,matchup:null});
  void rehearsal.matchup.state().then(matchup=>{if(!res.destroyed&&!res.writableEnded)res.json({ok:true,matchup});},()=>send(res,503,'STATE_UNAVAILABLE'));
 });
 // A graphic of his own for rehearsals. Its script runs in the output's page, so only this PC may bring one.
 router.post('/game-day/api/matchup-graphic',auth,backendReady,csrf,(req,res,next)=>req[REMOTE]?send(res,403,'GRAPHIC_LOCAL_ONLY'):!rehearsal?.matchup?send(res,409,'NOT_READY'):!req.is('application/zip')?send(res,415,'INVALID_REQUEST'):next(),
  express.raw({type:'application/zip',limit:41943040,inflate:false}),(error,req,res,next)=>error?.type==='entity.too.large'?send(res,413,'GRAPHIC_TOO_LARGE'):next(error),(req,res)=>{
   if(!Buffer.isBuffer(req.body))return send(res,400,'INVALID_REQUEST');
   void rehearsal.matchup.add(req.body).then(({name,newer})=>{if(!res.destroyed&&!res.writableEnded)res.json({ok:true,name,newer});},error=>send(res,MATCHUP_CODES.has(error?.code)?422:503,MATCHUP_CODES.has(error?.code)?error.code:'GRAPHIC_NOT_SAVED'));
  });
 // Settings: what this PC is called in the Scheduler, its three NDI names, and whether it starts with Windows. Never a path.
 router.get('/game-day/api/this-pc',auth,backendReady,(req,res)=>{
  let playbackSystems=[];try{playbackSystems=req.gameDayBackend.source?.catalogState().catalog?.playbackSystems??[];}catch{}
  void Promise.resolve().then(()=>startsWithWindows({appRoot})).catch(()=>null).then(value=>{
   if(!res.destroyed&&!res.writableEnded)res.json({ok:true,pc:{playbackSystems,ndiNames,startsWithWindows:typeof value?.state==='string'?value.state:'unknown',switcherButtons:table?buttonsOf(table):null}});
  });
 });
 // Whether Windows Firewall lets the outputs, the switcher and a listed computer through, as one fixed word, read once at a time.
 // A page waits 5 seconds for an answer, so a slow Windows gets `reading` and the page asks again.
 // `asking`: Windows' administrator question is open on this PC. `said`: why the last one changed nothing.
 const wall={read:null,at:-Infinity,state:'unknown',asking:false,said:null};
 const wallRead=()=>wall.asking||performance.now()-wall.at<3000?Promise.resolve():wall.read??=Promise.resolve().then(()=>firewall.report({appRoot,machineFile})).catch(()=>null).then(value=>{wall.state=FIREWALL_STATES.includes(value?.state)?value.state:'unknown';wall.at=performance.now();wall.read=null;});
 router.get('/game-day/api/firewall',auth,backendReady,(req,res)=>{
  let timer;const late=new Promise(resolve=>{timer=setTimeout(resolve,3500,true);});
  void Promise.race([wallRead().then(()=>false),late]).then(reading=>{clearTimeout(timer);if(!res.destroyed&&!res.writableEnded)res.json({ok:true,firewall:{state:wall.state,here:!req[REMOTE],reading,asking:wall.asking,said:wall.said}});});
 });
 const anyBody=express.json({limit:4096,strict:true,inflate:false}),longBody=express.json({limit:65536,strict:true,inflate:false});
 // Issue #311: which switcher button does what, and where the switcher sends to.
 const switcherView=req=>({table,port:rossTalk.port,addresses:switcherAddresses(rossTalk.host,networkInterfaces()),thisPcOnly:['127.0.0.1','::1'].includes(rossTalk.host),here:!req[REMOTE],senders:req[REMOTE]?[]:senderList(rossTalk)});
 router.get('/game-day/api/switcher',auth,backendReady,(req,res)=>{
  if(!table)return send(res,409,'SWITCHER_UNAVAILABLE');
  try{res.json({ok:true,switcher:switcherView(req)});}catch{send(res,500,'STATE_UNAVAILABLE');}
 });
 router.use('/game-day/api',(req,res,next)=>{
  if(req.method!=='POST')return send(res,405,'METHOD_NOT_ALLOWED');
  if(!req.is('application/json'))return send(res,415,'JSON_REQUIRED');next();
 },auth,backendReady,csrf,(req,res,next)=>(['/graphic','/move','/switcher','/clear-out'].includes(req.path)?longBody:anyBody)(req,res,next));
 const sourceRoutes=[['refresh',[],()=>true,source=>source.refreshCatalog()],
  ['events',['revision','offset','limit'],page,(source,raw)=>source.catalogEventsPage({revision:raw.revision,offset:raw.offset,limit:raw.limit})],
  ['selections',['revision','eventKey','offset','limit'],raw=>page(raw)&&eventKey(raw.eventKey),(source,raw)=>source.catalogSelectionsPage({revision:raw.revision,eventKey:raw.eventKey,offset:raw.offset,limit:raw.limit})],
  // PC confirmation (item 4c): review reads the source metadata and the
  // approval store; approve and revoke write the store, nothing else.
  ['review',['identityTuple'],raw=>identityTuple(raw.identityTuple),(source,raw)=>source.reviewSelection([...raw.identityTuple])],
  ['approve',['identityTuple','inspectionRevision','productionWindow'],raw=>identityTuple(raw.identityTuple)&&typeof raw.inspectionRevision==='string'&&REVISION.test(raw.inspectionRevision)&&windowBody(raw.productionWindow),
   (source,raw)=>source.confirmSelection({identityTuple:[...raw.identityTuple],inspectionRevision:raw.inspectionRevision,productionWindow:{start:raw.productionWindow.start,end:raw.productionWindow.end,prewarmMinutes:raw.productionWindow.prewarmMinutes}})],
  ['revoke',['identityTuple'],raw=>identityTuple(raw.identityTuple),(source,raw)=>source.revokeSelection({identityTuple:[...raw.identityTuple]})]];
 for(const[name,keys,valid,invoke]of sourceRoutes)router.post('/game-day/api/source/'+name,sourceReady,(req,res)=>{
  if(!body(req.body,keys)||!valid(req.body))return send(res,400,'INVALID_REQUEST');
  void Promise.resolve().then(()=>invoke(req.gameDaySource,req.body)).then(value=>{if(!res.destroyed&&!res.writableEnded)res.status(sourceApiStatus(value)).json(value);},()=>send(res,503,'SOURCE_SERVICE_FAILED'));
 });
 // Q-056: the pairing code is typed once. It goes to the writer and nowhere else: not
 // in the answer, a log or the session. Re-pairing replaces the key (k<n+1>).
 // Q-063: remote Game Day is plain HTTP and the code is the report-signing key, so a
 // listed remote computer never pairs (after its login, CSRF and Origin checks).
 router.post('/game-day/api/source/reports/pair',sourceReady,(req,res)=>{
  const raw=req.body;
  if(req[REMOTE]){if(raw&&typeof raw==='object'&&typeof raw.code==='string')raw.code='';return send(res,403,'REPORT_PAIR_LOCAL_ONLY');}
  // One code carries its key number (exchange-pairing-code.cjs); only a code from an older Scheduler comes with keyId.
  const withKey=body(raw,['keyId','code']);
  if(!withKey&&!body(raw,['code'])||withKey&&(typeof raw.keyId!=='string'||!KEY_ID.test(raw.keyId))||typeof raw.code!=='string'||raw.code.length>256||/[\x00-\x1f\x7f]/.test(raw.code))return send(res,400,'INVALID_REQUEST');
  const writer=reportWriter(req.gameDaySource);
  if(!writer)return send(res,409,'REPORT_NOT_SET_UP');
  const read=readPairingCode(raw.code,withKey?raw.keyId:null);raw.code='';
  if(!read.ok)return send(res,400,read.code);
  const request={keyId:read.keyId,code:read.code};
  void Promise.resolve().then(()=>writer.pair(request)).then(value=>{
   if(res.destroyed||res.writableEnded)return;
   // Q-061: the answer also says whether this PC can write reports now (an invalid leaf
   // shows at once; a failed write shows once the writer has tried).
   if(value?.ok===true&&value.keyId===request.keyId){
    const paired={setUp:true,paired:true,keyId:value.keyId};
    return void Promise.resolve().then(()=>writer.status()).then(state=>({...paired,problem:reportProblem(state)}),()=>({...paired,problem:null}))
     .then(reports=>{if(!res.destroyed&&!res.writableEnded)res.json({ok:true,reports});});
   }
   const code=typeof value?.code==='string'&&REPORT_CODE.test(value.code)?value.code:'REPORT_PAIRING_FAILED';
   send(res,code==='REPORT_PAIRING_CODE_INVALID'?400:code==='REPORT_PAIRING_CODE_OTHER'?409:503,code);
  },()=>send(res,503,'REPORT_PAIRING_FAILED')).finally(()=>{request.code='';});
 });
 router.post('/game-day/api/update-now',(req,res)=>{
  if(req[REMOTE])return send(res,403,'UPDATE_NOW_LOCAL_ONLY');
  if(!updateNowBody(req.body))return send(res,400,'INVALID_REQUEST');
  answerUpdateNow(res,req.body.confirmed);
 });
 // Windows' own administrator question then opens on this PC's screen, so only from this PC and never while a game is on.
 router.post('/game-day/api/firewall-allow',(req,res)=>{
  if(req[REMOTE])return send(res,403,'FIREWALL_LOCAL_ONLY');
  if(!body(req.body,[]))return send(res,400,'INVALID_REQUEST');
  let on=true;try{on=Boolean(req.gameDayBackend.manager?.snapshot().active);}catch{}
  if(on)return send(res,409,'FIREWALL_GAME_ON');
  if(wall.asking)return send(res,409,'FIREWALL_ASKING');
  wall.asking=true;wall.said=null;
  void Promise.resolve().then(()=>firewall.change({action:'on',appRoot,machineFile})).catch(()=>null).then(value=>{
   wall.asking=false;wall.at=-Infinity;wall.said=value?.change==='added'?null:value?.change==='declined'?'FIREWALL_DECLINED':'FIREWALL_FAILED';
  });
  res.json({ok:true});
 });
 router.post('/game-day/api/clear-out',(req,res)=>{
  const source=req.gameDayBackend.source,raw=req.body;
  if(req[REMOTE])return send(res,403,'CLEAR_OUT_LOCAL_ONLY');
  if(!body(raw,['files'])||!Array.isArray(raw.files)||!raw.files.length||raw.files.length>300||new Set(raw.files).size!==raw.files.length||!raw.files.every(file=>typeof file==='string'&&/^old-[a-f0-9]{40}$/.test(file)))return send(res,400,'INVALID_REQUEST');
  if(typeof source?.clearOut?.clear!=='function')return send(res,409,'CLEAR_OUT_NO_SCHEDULE');
  const code=source.clearOut.clear(raw.files);
  if(code)return send(res,409,code);
  res.json({ok:true});
 });
 router.post('/game-day/api/output-mode',(req,res)=>{
  if(!body(req.body,['mode'])||!OUTPUT_MODES.includes(req.body.mode))return send(res,400,'INVALID_REQUEST');
  if(!opener)return send(res,409,'OUTPUT_MODE_UNAVAILABLE');
  void outputMode.set(req.body.mode).then(value=>{
   if(value.ok)void opener.check();
   if(!res.destroyed&&!res.writableEnded)res.status(value.ok?200:503).json(value);
  },()=>send(res,503,'OUTPUT_MODE_NOT_SAVED'));
 });
 router.post('/game-day/api/switcher',(req,res)=>{
  if(!body(req.body,['table']))return send(res,400,'INVALID_REQUEST');
  if(!table)return send(res,409,'SWITCHER_UNAVAILABLE');
  const {rows,code}=checkRows(req.body.table,rossTalk);
  if(!rows)return send(res,apiStatus({code}),code);
  if(saving)return send(res,409,'BUSY');
  saving=true;
  void saveSwitcherTable({machineFile,rows,known:savedMap}).then(refused=>{
   saving=false;if(refused)return send(res,refused==='SWITCHER_FILE_CHANGED'?409:503,refused);
   table=rows;savedMap=commandMapOf(rows);
   if(!res.destroyed&&!res.writableEnded)res.json({ok:true,switcher:switcherView(req)});
  }).catch(()=>send(res,500,'STATE_UNAVAILABLE'));
 });
 // It opens this PC to another device, so only from this PC, like Windows Firewall.
 router.post('/game-day/api/switcher-senders',(req,res)=>{
  if(req[REMOTE])return send(res,403,'SWITCHER_LOCAL_ONLY');
  if(!body(req.body,['senders']))return send(res,400,'INVALID_REQUEST');
  if(!table)return send(res,409,'SWITCHER_UNAVAILABLE');
  let own=[];try{own=Object.values(networkInterfaces()||{}).flat().map(value=>value?.address);}catch{}
  const change=sendersChange(req.body.senders,rossTalk,own);
  if(!change)return send(res,422,'SWITCHER_ADDRESS');
  if(saving)return send(res,409,'BUSY');
  saving=true;
  void saveSwitcherSenders({machineFile,change,known:rossTalk}).then(refused=>{
   saving=false;if(refused)return refused==='SWITCHER_FILE_CHANGED'?send(res,409,refused):send(res,503,'SWITCHER_ADDRESS_NOT_SAVED');
   rossTalk={...rossTalk,...change};wall.at=-Infinity;
   if(!res.destroyed&&!res.writableEnded)res.json({ok:true,switcher:switcherView(req)});
  }).catch(()=>send(res,500,'STATE_UNAVAILABLE'));
 });
 // Q-165: his move of one item to another output, or (null) off them all, for this game only.
 // `order` (issue #343): that output's items from first to last, with this one in its new place.
 router.post('/game-day/api/move',managerReady,(req,res)=>{
  const raw=req.body;
  const ordered=!!raw&&typeof raw==='object'&&Object.hasOwn(raw,'order');
  if(!body(raw,['eventId','itemId','output',...(ordered?['order']:[])])||!id(raw.eventId)||!id(raw.itemId)||(raw.output!==null&&!OUTPUT_NUMBERS.includes(raw.output))||
   (ordered&&(raw.output===null||!Array.isArray(raw.order)||raw.order.length>228||!raw.order.every(id)||!raw.order.includes(raw.itemId))))return send(res,400,'INVALID_REQUEST');
  void Promise.resolve().then(()=>req.gameDayManager.moveItem({eventId:raw.eventId,itemId:raw.itemId,output:raw.output,...(ordered?{order:raw.order}:{})})).then(value=>{if(!res.destroyed&&!res.writableEnded)res.status(apiStatus(value)).json(value);},()=>send(res,503,'MOVE_NOT_SAVED'));
 });
 // Issue #312: what he typed into one graphic. Kept for this game on this PC, and on the output now when it is showing.
 router.post('/game-day/api/graphic',managerReady,sourceReady,(req,res)=>{
  const raw=req.body,source=req.gameDaySource,manager=req.gameDayManager;
  if(!body(raw,['eventId','itemId','values'])||!id(raw.eventId)||!id(raw.itemId)||!raw.values||typeof raw.values!=='object'||Array.isArray(raw.values)||Object.keys(raw.values).length>200||
   typeof source.typeGraphic!=='function'||typeof manager.updateGraphic!=='function')return send(res,400,'INVALID_REQUEST');
  void Promise.resolve().then(()=>source.typeGraphic(raw.eventId,raw.itemId,raw.values)).then(async data=>{
   const value=await manager.updateGraphic(raw.eventId,raw.itemId,data);
   if(!res.destroyed&&!res.writableEnded)res.status(apiStatus(value)).json(value);
  }).catch(error=>send(res,GRAPHIC_CODES.has(error?.code)?422:503,GRAPHIC_CODES.has(error?.code)?error.code:'GRAPHIC_NOT_SAVED'));
 });
 // Two schools for a rehearsal's graphics: at their next Play, and at once on the one that is on. The Scheduler is told nothing.
 router.post('/game-day/api/matchup',managerReady,(req,res)=>{
  const raw=req.body,manager=req.gameDayManager,code=value=>typeof value==='string'&&/^[A-Z0-9]{1,12}$/.test(value);
  if(!body(raw,['home','away'])||!code(raw.home)||!code(raw.away)||!rehearsal?.matchup)return send(res,400,'INVALID_REQUEST');
  void rehearsal.matchup.choose(raw.home,raw.away).then(async rows=>{
   let value={ok:true};for(const {id:item,data} of rows){const one=await manager.updateGraphic(REHEARSAL_ID,item,data);if(one.ok!==true)value=one;}
   if(!res.destroyed&&!res.writableEnded)res.status(apiStatus(value)).json(value);
  }).catch(error=>send(res,MATCHUP_CODES.has(error?.code)?422:503,MATCHUP_CODES.has(error?.code)?error.code:'STATE_UNAVAILABLE'));
 });
 // His own window, the crop and the words. The window opens on this PC's screen, so only this PC may ask for it.
 const weatherRoutes=[['window',[],true,()=>weather.show()],['use',[],true,()=>weather.use()],['crop',['x','y','width','height'],true,raw=>weather.setCrop(raw)],['words',['title','message'],false,raw=>weather.setWords(raw)]];
 for(const[name,keys,here,invoke]of weatherRoutes)router.post('/game-day/api/weather-'+name,weatherReady,(req,res)=>{
  if(here&&req[REMOTE])return send(res,403,'WEATHER_LOCAL_ONLY');
  if(!body(req.body,keys))return send(res,400,'INVALID_REQUEST');
  void Promise.resolve().then(()=>invoke(req.body)).then(()=>{if(!res.destroyed&&!res.writableEnded)res.json({ok:true});},error=>{const code=/^(?:WEATHER_[A-Z_]+|INVALID_REQUEST)$/.test(error?.code)?error.code:'WEATHER_NOT_READ';send(res,apiStatus({code}),code);});
 });
 const mutations=[['switcher-try',['gpi','output','action','expectedEventId','expectedSelection'],raw=>(raw.output==='item'?itemName(raw.item)&&raw.action==='launch':!Object.hasOwn(raw,'item'))&&Number.isSafeInteger(raw.gpi)&&raw.gpi>=0&&raw.gpi<=65535&&[...OUTPUT_NUMBERS,'all','item'].includes(raw.output)&&ACTIONS.has(raw.action),(value,raw)=>value.tryButton({expectedEventId:raw.expectedEventId,expectedSelection:raw.expectedSelection},{gpi:raw.gpi,output:raw.output,action:raw.action,...(raw.item===undefined?{}:{item:raw.item})}),['item']],
  ['prepare',['eventId','expectedEventId','expectedSelection'],raw=>id(raw.eventId), (value,raw)=>value.prepare(raw.eventId,{expectedEventId:raw.expectedEventId,expectedSelection:raw.expectedSelection})],
  ['activate',['candidateId','expectedEventId','expectedSelection'],raw=>typeof raw.candidateId==='string'&&/^[a-f0-9]{48}$/.test(raw.candidateId),(value,raw)=>value.activate(raw)],
  ['discard',['candidateId','expectedEventId','expectedSelection'],raw=>typeof raw.candidateId==='string'&&/^[a-f0-9]{48}$/.test(raw.candidateId),(value,raw)=>value.discardCandidate(raw)],
  // Q-009: end an active event whose renderer is past its restart limit; the manager refuses any other.
  ['end-dead',['expectedEventId','expectedSelection'],()=>true,(value,raw)=>value.endDeadEvent({expectedEventId:raw.expectedEventId,expectedSelection:raw.expectedSelection})],
  // Q-171: a game can run on several outputs. A command may name one; Stop without a number blacks them all.
  ['command',['action','expectedEventId','expectedSelection'],raw=>typeof raw.action==='string'&&ACTIONS.has(raw.action)&&(raw.output===undefined||OUTPUT_NUMBERS.includes(raw.output))&&(raw.item===undefined||raw.action==='launch'&&raw.output!==undefined&&id(raw.item)),(value,raw)=>{
   const expected={expectedEventId:raw.expectedEventId,expectedSelection:raw.expectedSelection};
   if(raw.item!==undefined)return value.dispatch(raw.action,expected,raw.output,raw.item);
   if(raw.output!==undefined)return value.dispatch(raw.action,expected,raw.output);
   return raw.action==='stop'?value.stopEverything(expected):value.dispatch(raw.action,expected);
  },['output','item']],
  // Issue #310: builds the game on now again with his moves; refused while anything is on an output.
  ['use-moves',['expectedEventId','expectedSelection'],()=>true,(value,raw)=>value.rebuildActive({expectedEventId:raw.expectedEventId,expectedSelection:raw.expectedSelection})],
  // Issue #331: starts one stopped output of the game on now again; the others play on.
  ['restart-output',['output','expectedEventId','expectedSelection'],raw=>OUTPUT_NUMBERS.includes(raw.output),(value,raw)=>value.restartOutput({expectedEventId:raw.expectedEventId,expectedSelection:raw.expectedSelection},raw.output)],
  // Issue #333: his press puts the test pattern on one black output; a Stop takes it off.
  ['test-pattern',['output','expectedEventId','expectedSelection'],raw=>OUTPUT_NUMBERS.includes(raw.output),(value,raw)=>value.testPattern({expectedEventId:raw.expectedEventId,expectedSelection:raw.expectedSelection},raw.output)],
  // The weather delay notice. `picture` is the one he saw: without it, or when it is too old, no part of the page goes on a board.
  ['weather-show',['output','picture','expectedEventId','expectedSelection'],raw=>(raw.output==='all'||OUTPUT_NUMBERS.includes(raw.output))&&(raw.picture===null||typeof raw.picture==='string'&&/^[a-f0-9]{16}$/.test(raw.picture)),(value,raw)=>{
   if(!weather)return{ok:false,code:'WEATHER_UNAVAILABLE'};
   if(raw.picture===null)weather.forget();else if(!weather.agree(raw.picture))return{ok:false,code:'WEATHER_PICTURE_OLD'};
   return value.weatherDelay({expectedEventId:raw.expectedEventId,expectedSelection:raw.expectedSelection},raw.output);
  }],
  // Turns the outputs on outside a game's window for a short time, and off again.
  ['rehearse',['eventId','expectedEventId','expectedSelection'],raw=>id(raw.eventId),(value,raw)=>opener?opener.rehearse(raw.eventId,{expectedEventId:raw.expectedEventId,expectedSelection:raw.expectedSelection}):{ok:false,code:'OUTPUT_MODE_UNAVAILABLE'}],
  ['end-rehearsal',['expectedEventId','expectedSelection'],()=>true,(value,raw)=>value.endRehearsal({expectedEventId:raw.expectedEventId,expectedSelection:raw.expectedSelection})],
  // Q-126: one press starts a media (Game Day with nothing to prepare).
  ['start',['eventId','expectedEventId','expectedSelection'],raw=>id(raw.eventId),startEvent]];
 // Prepare, then activate the candidate this press made, with the selection the
 // preparation answered (a preparation never changes the active event). An
 // activation refused before it started leaves that candidate prepared: it is
 // discarded, so nothing waits prepared for a press the page no longer offers.
 // A candidate someone else made meanwhile is never touched. An activation that
 // throws instead of refusing is cleaned up the same way, then still fails (503).
 async function startEvent(value,raw){
  const prepared=await value.prepare(raw.eventId,{expectedEventId:raw.expectedEventId,expectedSelection:raw.expectedSelection});
  if(prepared?.ok!==true||typeof prepared.candidateId!=='string'||!Number.isSafeInteger(prepared.expectedSelection))return prepared?.ok===true?{ok:false,code:'PREPARE_FAILED'}:prepared;
  const candidateId=prepared.candidateId;
  let activated;
  try{activated=await value.activate({candidateId,expectedEventId:raw.expectedEventId,expectedSelection:prepared.expectedSelection});}
  catch(error){await discardOwn(value,candidateId);throw error;}
  if(activated?.ok===true)return activated;
  await discardOwn(value,candidateId);
  return activated;
 }
 async function discardOwn(value,candidateId){
  try{
   const state=value.snapshot();
   if(state?.candidate?.candidateId===candidateId)await value.discardCandidate({candidateId,expectedEventId:state.expectedEventId,expectedSelection:state.expectedSelection});
  }catch{}
 }
 for(const[name,keys,valid,invoke,optional=[]]of mutations)router.post('/game-day/api/'+name,managerReady,(req,res)=>{
  if(!body(req.body,[...keys,...optional.filter(key=>Object.hasOwn(req.body??{},key))])||!tuple(req.body)||!valid(req.body))return send(res,400,'INVALID_REQUEST');
  void Promise.resolve().then(()=>invoke(req.gameDayManager,req.body)).then(value=>{if(!res.destroyed&&!res.writableEnded)res.status(apiStatus(value)).json(value);},()=>send(res,503,'OPERATION_FAILED'));
 });
 router.use((req,res)=>send(res,404,'NOT_FOUND'));
 router.use((error,req,res,next)=>{if(!res.headersSent)send(res,error?.type==='entity.too.large'?413:error?.type==='encoding.unsupported'||error?.type==='charset.unsupported'?415:400,'INVALID_JSON');});
 function close(){
  if(closePromise)return closePromise;closed=true;if(opener)opener.close();if(updateLook){const look=updateLook;updateLook=null;void Promise.resolve().then(()=>look.close()).catch(()=>{});}let resolve;const pending=new Promise(done=>{resolve=done;});closePromise=pending;
  // Its last look is taken before the outputs close, and closing them never waits for the disk.
  const kept=record?record.close().catch(()=>{}):null;void weather?.close().catch(()=>{});
  // An update replaces its program, so it is over before this is.
  const looked=livePictures?livePictures.close():null;
  let stopping;try{stopping=owned?owned.close():{ok:true};}catch{stopping=Promise.reject(failure('CLOSE_FAILED'));}
  void Promise.resolve(stopping).then(async value=>{await kept;await looked;if(value?.ok===false)closePromise=null;resolve(value);},()=>{closePromise=null;resolve({ok:false,code:'CLOSE_FAILED'});});return pending;
 }
 // School logos for the renderer page. The caller mounts it after `spxLogin`, so SPX's own access rules apply.
 const logos=createLogoHandler(async code=>{const value=await ready,courier=value?.source?.courier;return courier&&typeof courier.readLogo==='function'?courier.readLogo(code):null;});
 return Object.freeze({guard,logos,router,spxLogin,socketGate,matches:req=>req[MARK]===true||inspect(req).protected,updateState:()=>updateLook?updateLook.status():null,close});
}
module.exports={createGameDayWeb,UPDATE_NOW_WAIT_MS};
