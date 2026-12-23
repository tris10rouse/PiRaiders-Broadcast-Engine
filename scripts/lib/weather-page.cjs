'use strict';
// The cropped live view of the weather service's own page, in a browser window he signs in to himself.
// The Engine never reads, keeps or logs that sign-in. ADR: docs/adr/weather-delay.md
const crypto=require('node:crypto');
const {openBrowser,findBrowser}=require('./browser-pipe.cjs');
const {lookInPage,createTicking,sameView}=require('./weather-look.cjs');
const VIEW=Object.freeze({width:1280,height:1600});
const TIMES=Object.freeze({everyMs:600,freshMs:3000,holdMs:8000,wantedMs:10000,pingMs:4000,heardMs:12000,reloadMs:120000,retryMs:60000,agreeMs:10000});
// The last picture stays for a moment while these last; every other reason covers it at once.
const BRIEF=new Set(['WEATHER_STARTING','WEATHER_NO_COUNTDOWN','WEATHER_STUCK']);
function failure(code){return Object.assign(Error(code),{code});}
function cropOf(value){
  if(!value||typeof value!=='object'||!['x','y','width','height'].every(key=>Number.isSafeInteger(value[key])))return null;
  const {x,y,width,height}=value;
  return x>=0&&y>=0&&width>=40&&height>=20&&x+width<=VIEW.width&&y+height<=VIEW.height?Object.freeze({x,y,width,height}):null;
}
function addressOf(value){try{const url=new URL(value);return ['https:','http:'].includes(url.protocol)&&(url.protocol==='https:'||url.hostname==='127.0.0.1')?url.origin+url.pathname:null;}catch{return null;}}
// `saved()` gives {address,crop}; `keep(changes)` writes them.
function createWeatherPage({profile,saved,keep,home,browser=findBrowser,args=[],times={},clock=Date.now,open=openBrowser}){
  const T={...TIMES,...times},ticking=createTicking();
  // phase: closed (no window), hands (his window: nothing is attached to it), live.
  let phase='closed',owned=null,session=null,world=null,frameId=null,why='WEATHER_CLOSED',opening=null;
  let frame=null,recent=[],agreed=null,wanted=0,timer=null,busy=false,loadedAt=0,heardAt=0,pingAt=0,loading=false,stuck=0,ended=false,run=0,born=null,before=null;
  const send=(method,params,ms)=>owned.send(method,params,session,ms);
  function drop(code){run++;clearTimeout(timer);timer=null;session=null;world=null;why=code;ticking.clear();loading=false;}
  async function window(){
    if(owned&&!owned.isClosed())return owned;
    if(opening)return opening;
    const executable=browser();if(!executable)throw failure('WEATHER_NO_BROWSER');
    opening=(async()=>{
      const made=open({executable,profile,address:saved().address||home,args});
      made.on('closed',()=>{if(owned===made){owned=null;phase='closed';drop('WEATHER_CLOSED');}});
      made.on('event',value=>{if(value.method==='Page.loadEventFired'&&value.sessionId===session)world=null;});
      owned=made;await made.send('Browser.getVersion',{},undefined,15000);return made;
    })().catch(()=>{const made=owned;owned=null;phase='closed';void made?.close();throw failure('WEATHER_NOT_OPENED');}).finally(()=>{opening=null;});
    return opening;
  }
  /** His own window: nothing is attached while he signs in, so nothing he types passes through the Engine. */
  async function show(){
    const made=await window(),was=session;
    if(was){drop('WEATHER_HANDS');phase='hands';await made.send('Target.detachFromTarget',{sessionId:was}).catch(()=>{});}
    phase='hands';why='WEATHER_HANDS';
    const page=(await made.send('Target.getTargets')).targetInfos.find(value=>value.type==='page');
    if(page)await made.send('Target.activateTarget',{targetId:page.targetId}).catch(()=>{});
    else await made.send('Target.createTarget',{url:saved().address||home});
  }
  async function use(){
    if(phase==='closed'||!owned)throw failure('WEATHER_CLOSED');
    if(phase==='live')return;
    const mine=run,pages=(await owned.send('Target.getTargets')).targetInfos.filter(value=>value.type==='page'&&addressOf(value.url));
    let found=null;
    for(const page of pages){
      const {sessionId}=await owned.send('Target.attachToTarget',{targetId:page.targetId,flatten:true});
      const shown=await owned.send('Runtime.evaluate',{expression:'document.visibilityState',returnByValue:true},sessionId).then(value=>value.result.value==='visible',()=>false);
      if(shown&&!found)found={sessionId,address:addressOf(page.url)};else await owned.send('Target.detachFromTarget',{sessionId}).catch(()=>{});
    }
    if(!found||mine!==run)throw failure('WEATHER_NO_PAGE');
    session=found.sessionId;
    try{
      // A page that is just loading is asked again.
      let seen=null;for(let tries=0;!seen;tries++)try{seen=await look();}catch(error){if(tries>=5||owned?.isClosed()!==false)throw error;await new Promise(resolve=>setTimeout(resolve,500));}
      if(seen.password)throw failure('WEATHER_SIGN_IN');born=seen.born;
      await send('Page.enable');await send('Emulation.setDeviceMetricsOverride',{...VIEW,deviceScaleFactor:2,mobile:false});
      await send('Emulation.setFocusEmulationEnabled',{enabled:true}).catch(()=>{});
      await send('Network.setBypassServiceWorker',{bypass:true}).catch(()=>{});
      // A stray click or key in the window must not change what the board shows.
      await send('Input.setIgnoreInputEvents',{ignore:true});
      await keep({address:found.address});
    }catch(error){
      const gone=session;drop(error.code==='WEATHER_SIGN_IN'?'WEATHER_SIGN_IN':'WEATHER_HANDS');await owned?.send('Target.detachFromTarget',{sessionId:gone}).catch(()=>{});
      throw error.code==='WEATHER_SIGN_IN'?error:failure('WEATHER_NOT_READ');
    }
    phase='live';why='WEATHER_STARTING';frame=null;recent=[];loadedAt=0;stuck=0;want();
  }
  async function reload(){
    loading=true;before=born;ticking.clear();world=null;loadedAt=clock();heardAt=0;pingAt=0;
    await send('Page.reload',{ignoreCache:true});
  }
  async function evaluate(expression,awaitPromise=false,ms){
    if(world===null){
      frameId=(await send('Page.getFrameTree')).frameTree.frame.id;
      world=(await send('Page.createIsolatedWorld',{frameId,worldName:'piraiders'})).executionContextId;
    }
    try{const value=await send('Runtime.evaluate',{contextId:world,expression,returnByValue:true,awaitPromise},ms);if(value.exceptionDetails)throw failure('PAGE_FAILED');return value.result.value;}
    catch(error){world=null;throw error;}
  }
  const look=()=>evaluate('('+lookInPage+')('+JSON.stringify(saved().crop||{x:0,y:0,...VIEW})+')');
  // Any answer of the service's own address will do; nothing of his goes with the question.
  function ping(mine){
    pingAt=clock();
    void evaluate("fetch(location.origin+'/favicon.ico?piraiders='+Date.now(),{cache:'no-store',credentials:'omit',redirect:'manual',signal:AbortSignal.timeout(3500)}).then(()=>true,()=>false)",true,5000)
      .then(ok=>{if(ok===true&&mine===run)heardAt=clock();},()=>{});
  }
  const shot=clip=>send('Page.captureScreenshot',{format:'png',clip:{...clip,scale:1},captureBeyondViewport:false}).then(value=>Buffer.from(value.data,'base64'));
  function refusal(seen,ticks,at){
    const {address,crop}=saved();
    if(seen.password)return 'WEATHER_SIGN_IN';
    if(!seen.address.startsWith('http'))return 'WEATHER_NO_ANSWER';
    if(seen.address!==address)return 'WEATHER_MOVED';
    if(!crop)return 'WEATHER_NO_CROP';
    // The page from before the reload is still there, so its data is not proven new: the reload may have failed.
    if(before!==null&&seen.born===before)return at-loadedAt>T.holdMs?'WEATHER_NO_ANSWER':'WEATHER_STARTING';
    if(!seen.online||(heardAt?at-heardAt>T.heardMs:at-loadedAt>T.heardMs))return 'WEATHER_NO_ANSWER';
    if(!heardAt)return 'WEATHER_STARTING';
    if(!ticks.length)return loading?'WEATHER_STARTING':'WEATHER_NO_COUNTDOWN';
    return ticks.length>1?'WEATHER_SEVERAL':null;
  }
  async function once(mine){
    let at=clock();
    if(!loadedAt||at-loadedAt>(before!==null&&born===before?Math.min(T.reloadMs,T.retryMs):T.reloadMs))await reload();
    if(loading&&at-loadedAt>T.holdMs)loading=false;
    if(at-pingAt>=T.pingMs)ping(mine);
    const first=await look();if(mine!==run)return;born=first.born;
    if(first.scrolled)await evaluate('scrollTo(0,0)');
    at=clock();let ticks=ticking.see(first.timers,at);
    let code=refusal(first,ticks,at);
    if(!code){
      const crop=saved().crop,bytes=await shot(crop),after=await look();if(mine!==run)return;born=after.born;
      at=clock();ticks=ticking.see(after.timers,at);code=refusal(after,ticks,at);
      // The countdown stood in the page right before and right after the picture was taken, so it is in the picture.
      if(!code&&after.born===first.born&&crop===saved().crop){loading=false;frame=Object.freeze({id:crypto.randomBytes(8).toString('hex'),at,bytes,look:Object.freeze({timer:ticks[0],grid:after.grid,allClear:after.allClear})});
        recent=[...recent.filter(value=>at-value.at<=T.agreeMs),Object.freeze({id:frame.id,at,look:frame.look})];}
    }
    why=code;stuck=0;
  }
  function want(){
    wanted=clock();
    if(phase!=='live'||timer||busy||ended)return;
    const mine=run;
    const turn=async()=>{
      timer=null;busy=true;
      try{await once(mine);}catch{if(mine===run){why='WEATHER_STUCK';if(++stuck%5===0)loadedAt=0;}}
      busy=false;
      if(ended||phase!=='live')return;
      if(mine!==run)return want();
      if(clock()-wanted<T.wantedMs)timer=setTimeout(turn,T.everyMs);else{why='WEATHER_STARTING';ticking.clear();}
    };
    timer=setTimeout(turn,0);
  }
  /** The newest picture for the crew's own preview; `boards` says whether an output would show it now. */
  function state(){
    want();const at=clock(),fresh=!!frame&&phase==='live'&&at-frame.at<=T.freshMs;
    return Object.freeze({phase,code:phase==='live'?(fresh?null:why||'WEATHER_STARTING'):why,frame:fresh?frame.id:null,crop:saved().crop||null,boards:!!board(),view:VIEW});
  }
  function picture(id){return frame&&frame.id===id?frame.bytes:null;}
  /** The crew saw this picture and wants it on a board. Anything the page shows later has to look like it. */
  function agree(id){
    const saw=phase==='live'?recent.find(value=>value.id===id&&clock()-value.at<=T.agreeMs):null;
    if(!saw)return false;agreed=saw.look;return true;
  }
  function board(){
    if(!frame||!agreed||phase!=='live')return null;
    const age=clock()-frame.at;
    // A countdown that flashes is missing for a moment, so the last picture with one stays for that long.
    if(age>(loading?T.holdMs:T.freshMs)||(why&&!BRIEF.has(why))||!sameView(frame.look,agreed,saved().crop))return null;
    return frame;
  }
  /** What an output shows now: a picture, or null for the words that cover it. */
  function current(){want();return board();}
  /** The whole view, to draw the crop on. A page that is just loading is asked again. */
  async function whole(){
    for(let tries=0;tries<5;tries++){
      if(phase!=='live')throw failure('WEATHER_CLOSED');
      want();try{return await shot({x:0,y:0,...VIEW});}catch{await new Promise(resolve=>setTimeout(resolve,500));}
    }
    throw failure('WEATHER_NOT_READ');
  }
  async function setCrop(value){
    const crop=cropOf(value);if(!crop)throw failure('INVALID_REQUEST');
    await keep({crop});frame=null;recent=[];agreed=null;ticking.clear();want();
  }
  async function close(){ended=true;const made=owned;drop('WEATHER_CLOSED');phase='closed';await made?.close();}
  return Object.freeze({show,use,state,picture,agree,forget:()=>{agreed=null;},current,whole,setCrop,close});
}
module.exports={createWeatherPage,cropOf,addressOf,VIEW};
