'use strict';
const fs=require('node:fs/promises');
const path=require('node:path');
const {normalizePreparedEventProfile}=require('./prepared-event-profile.cjs');
const {isExchangePreparedMedia,admitExchangeCandidate,EXCHANGE_SOURCE_BUDGETS}=require('./exchange-source-provider.cjs');
const {preparedCasparConfig}=require('./prepared-caspar-config.cjs');
const {stageSnapshot,loadSnapshot}=require('./media-snapshot.cjs');
const {lineupId,isItemPart}=require('./lineup-media.cjs');
const {isGraphicPart,withData}=require('./graphics-media.cjs');
const {isVideoPart}=require('./videos-media.cjs');
const {createVideoPlayer}=require('./caspar-video.cjs');
const {sharedWindow}=require('./game-lineups.cjs');
const {createRossTalkSession}=require('./rosstalk-session.cjs');
const {LauncherRuntime}=require('./launcher-runtime.cjs');
const {rehearsalWindow}=require('./production-window.cjs');
const {spawnSupervisedProcess,createNativeWindowPolicy,WINDOW_EXPIRED_EXIT_CODE}=require('./windows-job-process.cjs');
const {casparRendererEnvironment,preflightRenderer}=require('./caspar-renderer.cjs');
const {CasparConsole}=require('./caspar-console.cjs');
const {playerGone,removeFolder,removeLater}=require('./event-folder.cjs');
function safeRoot(value){return typeof value==='string'&&value.length<=4096&&!/[\x00-\x1f\x7f]/.test(value)&&path.isAbsolute(value);}
function safePrivateRoots(value){return Array.isArray(value)&&Object.getPrototypeOf(value)===Array.prototype&&value.length<=3&&Reflect.ownKeys(value).length===value.length+1&&Array.from({length:value.length},(_,index)=>Object.getOwnPropertyDescriptor(value,String(index))).every(item=>item&&Object.hasOwn(item,'value')&&item.enumerable&&safeRoot(item.value));}
const NDI_DLL='Processing.NDI.Lib.x64.dll',MAX_LOST_PAGES=3,LOST_TOGETHER_MS=5*60*1000;
function failure(code){return Object.assign(Error(code),{code});}
function same(a,b){return process.platform==='win32'?a.toLowerCase()===b.toLowerCase():a===b;}
function within(parent,child){const a=process.platform==='win32'?parent.toLowerCase():parent,b=process.platform==='win32'?child.toLowerCase():child;return a===b||(!path.relative(a,b).startsWith('..'+path.sep)&&path.relative(a,b)!=='..'&&!path.isAbsolute(path.relative(a,b)));}
async function canonical(file){let cursor=file;const tail=[];for(;;){try{return path.join(await fs.realpath(cursor),...tail.reverse());}catch(error){if(error.code!=='ENOENT')throw error;const parent=path.dirname(cursor);if(parent===cursor)throw error;tail.push(path.basename(cursor));cursor=parent;}}}
async function paths(profile,{source=profile.provider==='local-manual'&&profile.media.startup.mode==='source',manageSpx=true,sourceRoot,privateRoots=[]}={}){
  // Cached startup must not touch an absent/unmounted Drive source at all.
  const roots=await Promise.all([...(source?[profile.media.sourceDir]:[]),profile.media.cacheDir,profile.caspar.runtimeDir].map(canonical));
  for(let i=0;i<roots.length;i++)for(let j=i+1;j<roots.length;j++)if(within(roots[i],roots[j])||within(roots[j],roots[i]))throw failure('PROFILE_PATHS');
  if(source&&sourceRoot!==undefined){
    const boundary=await fs.realpath(sourceRoot);
    if(!(await fs.stat(boundary)).isDirectory()||!within(boundary,roots[0]))throw failure('PROFILE_PATHS');
    for(const privateRoot of [...roots.slice(1),...await Promise.all(privateRoots.map(canonical))])if(within(boundary,privateRoot)||within(privateRoot,boundary))throw failure('PROFILE_PATHS');
  }
  for(const file of [...(manageSpx?[profile.spx.executable]:[]),profile.caspar.executable])if(!(await fs.stat(file)).isFile())throw failure('PROFILE_PATHS');
  for(const dir of [...(manageSpx?[profile.spx.cwd]:[]),profile.caspar.cwd])if(!(await fs.stat(dir)).isDirectory())throw failure('PROFILE_PATHS');
  if(manageSpx&&same(await fs.realpath(profile.spx.executable),await fs.realpath(profile.caspar.executable)))throw failure('PROFILE_PATHS');
  await preflightRenderer(profile.caspar);
  if(profile.output.type==='ndi'){try{if(!(await fs.stat(path.join(profile.output.runtimeDirectory,NDI_DLL))).isFile())throw failure('NDI_RUNTIME_MISSING');}catch{throw failure('NDI_RUNTIME_MISSING');}}
  if(profile.provider==='local-manual'&&profile.media.startup.mode==='cached'){
    const selected=await fs.realpath(profile.media.startup.snapshotDir),cache=await fs.realpath(profile.media.cacheDir);
    if(same(selected,cache)||!within(cache,selected))throw failure('PROFILE_PATHS');
  }
}
// A lineup's profiles differ from the output's own only in which button (or, from this PC, which folder) and startup
// they name and in the window each was approved for, which holds the output's.
function lineupProfiles(profile,raw){
  if(!Array.isArray(raw)||raw.length<2||raw.length>128)throw failure('EVENT_OPTIONS_INVALID');
  const items=raw.map(normalizePreparedEventProfile),like=value=>JSON.stringify({...value,productionWindow:null,media:{...value.media,identityTuple:null,sourceDir:null,startup:null}});
  if(items.some(item=>like(item)!==like(profile))||JSON.stringify(sharedWindow(items.map(item=>item.productionWindow)))!==JSON.stringify(sharedWindow([profile.productionWindow])))throw failure('EVENT_OPTIONS_INVALID');
  return items;
}
/** Trusted Node options carry ownership/source policy and OS/test boundaries; never profile data.
 * manageSpx:false leaves SPX ownership and filesystem validation to the caller.
 * Real activation is Windows-only unless an explicit synthetic spawner is supplied.
 */
async function createPreparedEventRuntime(raw,{spawnProcess,windowPolicy=createNativeWindowPolicy,consoleFactory=child=>new CasparConsole(child),clock=Date.now,schedule=setTimeout,cancel=clearTimeout,supervisorOptions={},stage=stageSnapshot,load=loadSnapshot,sessionFactory=createRossTalkSession,manageSpx=true,ownSwitcher=true,sourceRoot,privateRoots=[],canPrepare=()=>true,preparedMedia,lineup,graphics=[],places,readLogo,readNotice,onPage,senderWindow,playerGoneMs,folderMs,laterMs}={}){
  if(typeof manageSpx!=='boolean'||typeof ownSwitcher!=='boolean'||typeof canPrepare!=='function'||(sourceRoot!==undefined&&!safeRoot(sourceRoot))||!safePrivateRoots(privateRoots)||(privateRoots.length&&sourceRoot===undefined))throw failure('EVENT_OPTIONS_INVALID');
  if(!Array.isArray(graphics)||graphics.length>200||!graphics.every(isItemPart)||(readLogo!==undefined&&typeof readLogo!=='function')||(readNotice!==undefined&&typeof readNotice!=='function')||(onPage!==undefined&&typeof onPage!=='function'))throw failure('EVENT_OPTIONS_INVALID');
  privateRoots=Object.freeze(privateRoots.map(value=>path.resolve(value)));
  let profile,initial,directory,nativeWindowPolicy,exchange=false,profiles,media=[];
  // Each folder of a lineup of this PC's own is checked as the only one was.
  const everyPath=async options=>{for(const own of exchange?[profile]:profiles)await paths(own,options);};
  try{
    profile=normalizePreparedEventProfile(raw);
    exchange=profile.provider==='exchange-v1';
    // `graphics` holds the videos too: each is one place of the lineup.
    // An output with only graphics has no media of its own: no driver, and nothing of its to approve.
    const bare=exchange&&graphics.length>0&&preparedMedia===null;
    profiles=bare?[]:lineup===undefined?[profile]:lineupProfiles(profile,lineup);
    if(exchange){
      const drivers=bare?[]:lineup===undefined?[preparedMedia]:preparedMedia;
      if(!Array.isArray(drivers)||drivers.length!==profiles.length||drivers.some((driver,index)=>!isExchangePreparedMedia(driver,profiles[index])))throw failure('EVENT_OPTIONS_INVALID');
      media=[...drivers];
    }else if(preparedMedia!==undefined)throw failure('EVENT_OPTIONS_INVALID');
    if(places!==undefined&&(!Array.isArray(places)||places.length!==profiles.length+graphics.length||[...places].sort((a,b)=>a-b).some((at,index)=>at!==index)))throw failure('EVENT_OPTIONS_INVALID');
    if(process.platform!=='win32'&&typeof spawnProcess!=='function')throw failure('WINDOWS_REQUIRED');
    try{await everyPath({manageSpx,sourceRoot,privateRoots});}catch(error){throw failure(['NDI_RUNTIME_MISSING','MESA_RUNTIME_MISSING'].includes(error.code)?error.code:'PROFILE_PATHS');}
    // Capture native UTC/boot deadline once; sender restarts never resample it.
    // A rehearsal (docs/adr/game-outputs.md) sends in its own short time, not in the game's window. The approvals stay the game's.
    senderWindow=senderWindow===undefined?profile.productionWindow:rehearsalWindow(senderWindow);
    if(!spawnProcess||windowPolicy!==createNativeWindowPolicy)nativeWindowPolicy=await windowPolicy(senderWindow);
    initial=[];
    if(exchange)for(const driver of media)initial.push(await driver.initial({privateRoots}));
    else for(const {media:own} of profiles)initial.push(own.startup.mode==='cached'?await load(own.startup.snapshotDir):await stage({sourceDir:own.sourceDir,cacheDir:own.cacheDir}));
    await fs.mkdir(profile.caspar.runtimeDir,{recursive:true});
    directory=await fs.mkdtemp(path.join(profile.caspar.runtimeDir,'event-'));
    for(const child of ['media','log','data','template'])await fs.mkdir(path.join(directory,child));
    // CasparCG opens a video itself, by a plain name in its own media folder. A link costs no time and no room; the copy is
    // for a cache on another drive.
    for(const file of new Map(graphics.filter(isVideoPart).map(spec=>[spec.name,spec.file]))){
      const to=path.join(directory,'media',file[0]);
      try{await fs.link(file[1],to);}catch{await fs.copyFile(file[1],to,require('node:fs').constants.COPYFILE_EXCL);}
    }
    // Issue #353: 3D in Caspar's browser only where a graphic may need it and the graphics card draws. An output with
    // pictures only, and a PC on the software renderer, stay as they were. ADR: docs/adr/graphics.md
    const html3d=graphics.some(isGraphicPart)&&profile.caspar.rendererProfile===undefined;
    await fs.writeFile(path.join(directory,'caspar.config'),preparedCasparConfig(profile,directory,{relativePaths:true,html3d}),{flag:'wx'});
    // Q-021: CasparCG 2.5.1 loads the NDI DLL from its start folder (this
    // directory, a wide path) first and only then from NDI_RUNTIME_DIR_V6,
    // which it reads as narrow text and so loses a folder name outside the
    // PC's ANSI code page. A copy here works for either renderer.
    if(profile.output.type==='ndi'){
      const library=path.join(directory,NDI_DLL);await fs.copyFile(path.join(profile.output.runtimeDirectory,NDI_DLL),library,require('node:fs').constants.COPYFILE_EXCL);
      // A copy of a read-only file is read-only too, and closing tells by writing to it whether the player is gone.
      await fs.chmod(library,0o600);
    }
  }catch(error){if(directory)await fs.rm(directory,{recursive:true,force:true}).catch(()=>{});throw failure(['PROFILE_INVALID','PROFILE_PATHS','NDI_RUNTIME_MISSING','MESA_RUNTIME_MISSING','WINDOWS_REQUIRED','EVENT_OPTIONS_INVALID'].includes(error.code)?error.code:'EVENT_PREPARE_FAILED');}
  const spawn=spawnProcess||((exe,args,options,privateInput)=>spawnSupervisedProcess(exe,args,options,{forwardStdin:privateInput,...(privateInput?{productionWindow:nativeWindowPolicy}:{})}));
  let launcher,windowExpired=false,closed=false,started=false,startPromise,closePromise,state='prepared',lastError=null,stamp=0,current=null,standby=null;
  // Q-009: the supervisor gave up on the renderer (restart limit) for this event; only a new event clears it.
  let restartsExhausted=false;
  // One verified snapshot per button of the lineup, in order.
  // The graphics follow the media, each one place of the deck, unless `places` says where each entry stands.
  let parts=graphics.map(spec=>({deck:{id:spec.deckId,slides:[null]},snapshotDir:spec}));
  const whole=snapshots=>{const all=[...snapshots,...parts];return places?places.map(at=>all[at]):all;};
  const keyOf=dirs=>JSON.stringify([dirs].flat().map(value=>isItemPart(value)?value.deckId:value));
  const deckIdOf=snapshots=>snapshots.length===1?snapshots[0].deck.id:lineupId(snapshots.map(value=>value.deck.id));
  const dirsOf=snapshots=>snapshots.length===1?snapshots[0].snapshotDir:snapshots.map(value=>value.snapshotDir);
  const slidesOf=snapshots=>snapshots.reduce((sum,value)=>sum+value.deck.slides.length,0);
  function entryAt(index){
    if(!Number.isSafeInteger(index)||index<0)return null;
    let end=0;const all=whole(accepted);for(let entry=0;entry<all.length;entry++){end+=all[entry].deck.slides.length;if(index<end)return entry;}
    return null;
  }
  // A button whose pictures did not change needs no new proof; a changed one needs its own.
  function committable(dirs){
    if(!candidate||keyOf(dirsOf(whole(candidate)))!==keyOf(dirs))return false;
    const changed=candidate.map((value,index)=>value.deck.id!==accepted[index].deck.id);
    return changed.includes(true)&&changed.every((value,index)=>!value||media[index].canCommitPreparedSnapshot(candidate[index],accepted[index])===true);
  }
  let accepted=initial,lastMode=profile.playback.mode,flight=null,candidate=null;
  const retiring=new Set(),creating=new Set();let retirementFailed=false;
  function syncAccepted(gen){
    if(!gen?.session)return;
    const value=gen.session.snapshot().presentation.controller;
    if(value?.mode==='auto'||value?.mode==='manual')lastMode=value.mode;
    if(candidate&&value?.deckId===deckIdOf(whole(candidate))){accepted=candidate;candidate=null;}
  }
  function active(gen){return !closed&&current===gen&&gen.stamp===stamp&&launcher?.allowed()===true;}
  function gate(gen){syncAccepted(gen);return active(gen)&&gen.ready&&gen.session?.snapshot().presentation.renderer.ready===true;}
  function track(promise){const p=Promise.resolve(promise);retiring.add(p);void p.catch(()=>{retirementFailed=true;lastError='SESSION_CLOSE_FAILED';}).finally(()=>retiring.delete(p));return p;}
  // Kept across a renderer that starts again: its session, and what it heard, are new.
  let lastButton=null;
  function noteButton(gen){try{lastButton=gen?.session?.snapshot().lastButton||lastButton;}catch{}return lastButton;}
  function retire(terminate=false){
    noteButton(current);stamp++;
    const gen=current;current=null;
    if(flight)flight.abort.abort();
    if(gen){
      try{syncAccepted(gen);}catch{lastError='STATE_UNAVAILABLE';}gen.ready=false;
      if(gen.session){try{track(gen.session.close());}catch{track(Promise.reject(failure('SESSION_CLOSE_FAILED')));}}
      // Native stop owns normal teardown; do not race taskkill with an early
      // EOF. Fault/bootstrap paths explicitly end the private lifetime pipe.
      if(terminate)try{gen.console.close();}catch{try{gen.child.stdin?.end();}catch{}lastError='CONSOLE_CLOSE_FAILED';}
    }
    if(standby){const pending=standby;standby=null;try{track(pending.session.close());}catch{track(Promise.reject(failure('SESSION_CLOSE_FAILED')));}}
    if(!closed)state=windowExpired?'expired':'waiting';
  }
  async function prepare(gen,{signal}){
    syncAccepted(gen);
    if(!active(gen)||signal.aborted)throw failure('EVENT_CANCELLED');
    if(flight)throw failure('BUSY');
    let permitted=false;
    try{const value=canPrepare();if(value&&typeof value.then==='function')Promise.resolve(value).catch(()=>{});permitted=value===true;}catch{}
    if(!permitted)throw failure('BUSY');
    if(!active(gen)||signal.aborted)throw failure('EVENT_CANCELLED');
    const job={abort:new AbortController()};flight=job;
    const abort=()=>job.abort.abort();signal.addEventListener('abort',abort,{once:true});
    try{
      await everyPath({source:!exchange,manageSpx,sourceRoot,privateRoots});
      if(!active(gen)||signal.aborted||job.abort.signal.aborted)throw failure('EVENT_CANCELLED');
      const next=[],before=accepted;
      if(exchange){
        // A button that cannot be reloaded keeps its accepted pictures, so it never holds
        // back the others. With nothing else changed, the reload is refused with its cause.
        let refused=null;
        for(const [index,driver] of media.entries()){
          try{next.push(await driver.resolveReload({signal:job.abort.signal,acceptedSnapshot:before[index]}));}
          catch(error){if(job.abort.signal.aborted||!active(gen))throw error;refused??=error;next.push(before[index]);}
        }
        if(refused&&next.every((value,index)=>value.deck.id===before[index].deck.id))throw refused;
      }
      else for(const {media:own} of profiles)next.push(await stage({sourceDir:own.sourceDir,cacheDir:own.cacheDir,signal:job.abort.signal}));
      if(!active(gen)||signal.aborted||job.abort.signal.aborted)throw failure('EVENT_CANCELLED');
      candidate=next;return dirsOf(whole(next));
    }finally{signal.removeEventListener('abort',abort);if(flight===job)flight=null;}
  }
  // Caspar takes one command at a time. Each generation asks its own, in turn.
  function asker(client){let last=Promise.resolve();return(command,options)=>{const next=last.then(()=>client.request(command,options));last=next.catch(()=>{});return next;};}
  // The session may be there before its renderer is: a video can only be asked for once it is.
  const playerOf=gen=>createVideoPlayer({ask:(command,options)=>gen.ask?gen.ask(command,options):Promise.reject(failure('NOT_READY'))});
  function session(gen){
    const pending=(async()=>{
      let value=null;value=await sessionFactory({...(exchange?{resolverTimeoutMs:EXCHANGE_SOURCE_BUDGETS.resolverTimeoutMs}:{}),presentation:{snapshotDir:dirsOf(whole(accepted)),...(readLogo?{readLogo}:{}),...(readNotice?{readNotice}:{}),...(onPage?{onPage}:{}),onLost:()=>pageLost(value),player:playerOf(gen),port:profile.presentation.port,...(exchange?{prepareTimeoutMs:EXCHANGE_SOURCE_BUDGETS.prepareTimeoutMs}:{}),controllerOptions:{...profile.playback,mode:lastMode}},rossTalk:profile.rossTalk,canControl:()=>gate(gen),...(exchange?{canCommitPreparedSnapshot:committable}:{}),resolvePreparedSnapshot:args=>prepare(gen,args)},ownSwitcher?{}:{listen:false});
      try{
        if(closed||(!gen.initial&&!active(gen)))throw failure('EVENT_CANCELLED');
        await value.start();
        if(closed||(!gen.initial&&!active(gen)))throw failure('EVENT_CANCELLED');
        return value;
      }catch(error){await value.close();throw failure(closed||error.code==='EVENT_CANCELLED'?'EVENT_CANCELLED':'EVENT_LISTEN_FAILED');}
    })();
    creating.add(pending);void pending.then(()=>creating.delete(pending),()=>creating.delete(pending));
    return pending;
  }
  // Issue #353: the output's page stopped answering while its Caspar still runs. A new page takes its place, and
  // the host puts the picture that was on back there; one that is lost again and again gets a new Caspar instead, which the supervisor counts.
  function pageLost(session){
    const gen=current;if(!gen||!session||gen.session!==session||!gen.ready||!active(gen))return;
    // A rare one in a long game is no reason for a new Caspar, which starts black.
    const at=performance.now();gen.ready=false;state='starting';gen.lost=at-(gen.lostAt??at)<LOST_TOGETHER_MS?(gen.lost||0)+1:1;gen.lostAt=at;
    if(gen.lost>MAX_LOST_PAGES){lastError='EVENT_BOOTSTRAP_FAILED';retire(true);}else void bootstrap(gen);
  }
  async function bootstrap(gen){
    try{
      if(!gen.session){await Promise.all([...retiring]);if(retirementFailed)throw failure('SESSION_CLOSE_FAILED');if(!active(gen))throw failure('EVENT_CANCELLED');gen.session=await session(gen);tellGraphics(gen.session);}
      if(!active(gen)){await gen.session.close();return;}
      await gen.ask('VERSION',{status:201});
      if(!active(gen))throw failure('EVENT_CANCELLED');
      await gen.ask('PLAY 1-10 [HTML] "'+gen.session.getProgramURL()+'"');
      const deadline=Date.now()+15000;
      while(active(gen)&&!gen.session.snapshot().presentation.renderer.ready&&Date.now()<deadline)await new Promise(resolve=>setTimeout(resolve,25));
      if(!active(gen)||!gen.session.snapshot().presentation.renderer.ready)throw failure('EVENT_RENDERER_FAILED');
      gen.ready=true;state='ready';lastError=null;
    }catch{
      if(current===gen){lastError='EVENT_BOOTSTRAP_FAILED';retire(true);}
      // Retired meanwhile. What retired it ends its Caspar: closing the console here too made the containment host leave on
      // its own, with its fault code, while the stop was still asking for it. End before the output was ready then failed.
      else if(gen.session)await gen.session.close().catch(()=>{});
    }
  }
  function ownedSpawn(exe,args,options){
    const privateInput=exe===profile.caspar.executable;
    const child=spawn(exe,args,{...options,env:privateInput?casparRendererEnvironment({...process.env,...(profile.output.type==='ndi'?{NDI_RUNTIME_DIR_V6:profile.output.runtimeDirectory}:{})},profile.caspar.rendererProfile):{...process.env}},privateInput);
    if(privateInput){
      // Native expiry is terminal for this prepared event even if a backward
      // wall-clock adjustment would otherwise authorize a supervisor restart.
      child.once('exit',code=>{if(code===WINDOW_EXPIRED_EXIT_CODE&&!closed){windowExpired=true;lastError='PRODUCTION_WINDOW_EXPIRED';retire();state='expired';void launcher.reconcile().catch(()=>{lastError='EVENT_CLOSE_FAILED';});}});
      let client;try{client=consoleFactory(child);if(!client||!['request','close','on'].every(key=>typeof client[key]==='function'))throw failure('EVENT_CONSOLE_FAILED');}catch{try{child.stdin?.end();}catch{}throw failure('EVENT_CONSOLE_FAILED');}
      const gen=standby||{session:null};standby=null;Object.assign(gen,{stamp:++stamp,initial:false,child,console:client,ask:asker(client),ready:false});current=gen;state='starting';
      client.on('fault',()=>{if(current===gen){lastError='CONSOLE_FAULT';retire(true);}});
      void bootstrap(gen);
    }
    return child;
  }
  // Q-166: two CasparCGs whose browsers use one data folder can't both run: the
  // second exits (CEF's default folder) or hangs (the same relative name, though
  // in another folder). So each gets its own name, inside its own start folder.
  const browserData='--user-data-dir=browser-'+path.basename(directory);
  // Caspar's narrow argv/locale-based XML input must not receive Unicode
  // event paths. Native CreateProcessW sets the actual private directory as
  // cwd; the ASCII basename and relative config paths resolve there. Component
  // loading still uses the unchanged real executable and absolute NDI env.
  launcher=new LauncherRuntime({productionWindow:senderWindow,services:[{name:'spx',command:profile.spx.executable,args:profile.spx.args,cwd:profile.spx.cwd},{name:'casparcg',command:profile.caspar.executable,args:['caspar.config','--log-severity=disable','--disable-logging',browserData],cwd:directory}]},{clock:()=>windowExpired?NaN:clock(),schedule,cancel,manageSpx,supervisorOptions:{...supervisorOptions,spawnProcess:ownedSpawn},onSenderRetiring:()=>{retire();}});
  launcher.on('fault',value=>{
    if(!windowExpired&&(value?.name==='spx'||!current?.ready))lastError='SERVICE_FAULT';
    if(!closed&&value?.name==='casparcg'&&value?.error==='Restart limit exceeded')restartsExhausted=true;
  });
  function snapshot(){syncAccepted(current);const owned=current?.session?.snapshot(),p=owned?.presentation;return Object.freeze({eventId:profile.eventId,state,lastError:lastError||owned?.lastError||null,windowAllowed:launcher.allowed(),generation:stamp,ready:!!current&&gate(current),deckId:deckIdOf(whole(accepted)),slideCount:slidesOf(whole(accepted)),sourceName:profile.output.type==='ndi'?profile.output.name:null,mode:p?.controller?.mode||lastMode,index:p?.controller?.index??null,pattern:p?.controller?.state==='pattern',delay:p?.controller?.state==='delay',entry:entryAt(p?.controller?.index),counts:Object.freeze(whole(accepted).map(value=>value.deck.slides.length)),rendering:p?.controller?.busy===true,output:profile.output.type,preparing:flight!==null,closed,restartsExhausted:restartsExhausted&&!current,lastButton:noteButton(current),...(returning()?{returning:true}:{})});}
  function close(){
    if(closePromise)return closePromise;
    let resolveClose,rejectClose;
    const reserved=new Promise((resolve,reject)=>{resolveClose=resolve;rejectClose=reject;});closePromise=reserved;
    closed=true;state='closing';retire();for(const driver of media)driver.close();
    // Never wait for resolver/render/black completion before requesting stop.
    const ndi=profile.output.type==='ndi',gone=()=>playerGone(path.join(directory,NDI_DLL),{ms:playerGoneMs});
    // A stop can go unconfirmed only because Windows keeps the ended player longer than the stop waits. Once the player
    // is gone the stop is asked for again, as a second End would; that one has to be confirmed.
    const stopping=launcher.close().catch(async error=>{if(!ndi||!await gone())throw error;return launcher.close();});
    void Promise.allSettled([stopping,...retiring,...[...creating].map(p=>p.then(value=>value.close(),error=>{if(error.code!=='EVENT_CANCELLED')throw error;}))]).then(async results=>{
      if(retirementFailed||results.some(r=>r.status==='rejected'))throw failure('EVENT_CLOSE_FAILED');
      // Windows ends a killed renderer some seconds after the kill returns, and its NDI library (copied here) stays
      // locked until then. One that is not gone is a fault; a folder it only left behind is not, and goes later.
      if(ndi&&!await gone())throw failure('EVENT_CLOSE_FAILED');
      // Without NDI nothing tells the two apart, so there the folder itself still has to go.
      try{await removeFolder(directory,folderMs??(ndi?1500:15000));}catch(error){if(!ndi)throw error;removeLater(directory,laterMs);}
      state='closed';
    }).then(resolveClose,()=>{lastError='EVENT_CLOSE_FAILED';closePromise=null;rejectClose(failure(lastError));});
    return reserved;
  }
  function start(){
    if(closed)return Promise.reject(failure('EVENT_CLOSED'));
    if(startPromise)return startPromise;
    if(media.some((driver,index)=>!admitExchangeCandidate(driver.admissionToken(),profiles[index])))return Promise.reject(failure('EVENT_ADMISSION_DENIED'));
    startPromise=(async()=>{
      const initialGen={stamp:0,initial:true,session:null,ready:false};
      try{initialGen.session=await session(initialGen);tellGraphics(initialGen.session);if(closed){await initialGen.session.close();throw failure('EVENT_CLOSED');}standby=initialGen;started=true;await launcher.start();if(!current)state=windowExpired?'expired':'waiting';}
      catch{lastError='EVENT_START_FAILED';await close().catch(()=>{});throw failure(lastError);}
    })();return startPromise;
  }
  // In its window, and its page is not there yet or is coming back by itself. A session that broke does not come back.
  function starting(){return !!startPromise&&!restartsExhausted&&launcher.allowed()&&!(current&&(gate(current)||current.session?.snapshot().state==='faulted'));}
  // Its page was lost, and what was on comes back with the new one.
  const returning=()=>!!current?.lostAt&&!current.ready&&active(current);
  // A weather delay pressed just then waits for the page: without it the picture would come back and stay. A Stop ends the wait.
  let stopsAsked=0;
  async function delayOnReturn(at=stopsAsked){
    while(returning())await new Promise(resolve=>setTimeout(resolve,25));
    return at===stopsAsked?dispatch('delay'):Object.freeze({ok:false,code:'CANCELLED'});
  }
  // Capture only the currently owned generation; admission, cancellation and
  // Stop priority remain with the same bridge used by actual TCP senders.
  function dispatch(action,part){
    if(closed)return Promise.resolve(Object.freeze({ok:false,code:'CLOSED'}));
    if(action==='stop')stopsAsked++;
    if(action==='delay'&&returning())return delayOnReturn();
    // Too early is no fault of the output: nothing is kept for later, and no error stays behind. Stop always goes on.
    if(action!=='stop'&&starting())return Promise.resolve(Object.freeze({ok:false,code:'OUTPUT_STARTING'}));
    const owned=current?.session;
    if(!owned)return Promise.resolve(Object.freeze({ok:false,code:'CONTROL_INHIBITED'}));
    if(action!=='delay')return owned.dispatch(action,part);
    // Lost while this one was on its way, also behind another press.
    const at=stopsAsked;return Promise.resolve(owned.dispatch('delay')).then(value=>value?.ok!==true&&returning()&&at===stopsAsked?delayOnReturn(at):value);
  }
  // What a graphic's fields hold now: kept for a renderer that starts again, and on the output now when it is on.
  function updateGraphic(item,data){
    const at=parts.findIndex(part=>isGraphicPart(part.snapshotDir)&&part.snapshotDir.item===item);
    if(closed||at<0)return Promise.resolve(Object.freeze({ok:false,code:closed?'CLOSED':'NOT_READY'}));
    parts=parts.map((part,index)=>index===at?{...part,snapshotDir:withData(part.snapshotDir,data)}:part);
    // Before the window opens the session is there already and waits for its renderer.
    const owned=current?current.session:standby?.session;
    return owned?owned.updateGraphic(item,data):Promise.resolve(Object.freeze({ok:true}));
  }
  // A session just made was given the values from when it was begun: these are the ones now.
  function tellGraphics(owned){for(const {snapshotDir:spec} of parts)if(isGraphicPart(spec))void Promise.resolve(owned.updateGraphic(spec.item,spec.data)).catch(()=>{});}
  // The picture at one place of what this output plays, for the page's preview: the accepted copy, never the source.
  function slide(index){
    const entry=entryAt(index);const all=whole(accepted);if(entry===null||!accepted.includes(all[entry]))return null;
    return{prepared:all[entry],index:index-all.slice(0,entry).reduce((sum,value)=>sum+value.deck.slides.length,0)};
  }
  return Object.freeze({start,snapshot,dispatch,slide,updateGraphic,close,...(exchange?{candidateAdmissionToken:()=>media[0]?.admissionToken()??null,candidateAdmissionTokens:()=>media.map(driver=>driver.admissionToken())}:{} )});
}
module.exports={createPreparedEventRuntime};
