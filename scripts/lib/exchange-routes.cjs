'use strict';
// BE-006 item 5a part 2: the route steps of the Windows exchange activation
// proof, kept apart from the Windows script so Linux tests run the very same
// steps against the real web adapter. Since Q-032 the bench test walks them
// too (scripts/lib/bench-test.cjs), so they live here and ship in the ZIP.
//
// `client` is {get(url), post(url, body)} returning {status, value}; the
// Windows proof implements it with fetch inside the real Game Day page (its
// session cookie and CSRF token), the Linux test with plain HTTP. Every answer
// is checked to be path-free by the caller; this module only walks the
// routes in operator order and stops at the first refusal with a fixed code.
const {GAME_DAY_PREWARM_MINUTES}=require('./game-day-acceptance.cjs');
function fail(code,extra){throw Object.assign(Error(code),{code},extra);}
const FIXED=/^[A-Z][A-Z0-9_]{0,63}$/;
// The refused answer's HTTP status and its own fixed code travel with the
// error (never its text), so a CI failure line names why a route refused.
function ok(result,code){
  if(!result||result.status!==200||!result.value||result.value.ok===false){
    const answerCode=result&&result.value&&typeof result.value.code==='string'&&FIXED.test(result.value.code)?result.value.code:null;
    fail(code,{routeStatus:result&&Number.isInteger(result.status)?result.status:null,answerCode});
  }
  return result.value;
}
// Only the fixed-vocabulary parts of the source status answer (codes, flags,
// numbers), for a failure line. Anything else is dropped.
function sourceStatusCodes(value){
  const s=value&&value.status&&typeof value.status==='object'?value.status:value;
  if(!s||typeof s!=='object')return null;
  const code=v=>typeof v==='string'&&FIXED.test(v)?v:null,flag=v=>typeof v==='boolean'?v:null,count=v=>Number.isSafeInteger(v)?v:null;
  const c=s.catalog||{},p=s.provider||{},a=s.approvals||{};
  return{closed:flag(s.closed),catalog:{available:flag(c.available),code:code(c.code)},provider:{busy:flag(p.busy),closed:flag(p.closed)},
    approvals:{read:flag(a.read),revision:count(a.revision),code:code(a.code),rolledBack:flag(a.rolledBack),closed:flag(a.closed)}};
}

// Q-127: the synthetic game's broadcast window, as the Scheduler sends it
// (America/Chicago, whole seconds, its own offset). Its warm-up (the
// acceptance pass's 15 minutes) begins leadMs after nowMs, so the pass
// accepts the game and its media loads before then: from the warm-up on no
// acceptance of that game is written. It lasts durationMs.
const PREWARM_MS=GAME_DAY_PREWARM_MINUTES*60000,MAX_WINDOW_MS=24*60*60000;
function chicago(ms){
  const p=Object.fromEntries(new Intl.DateTimeFormat('en-US',{timeZone:'America/Chicago',hourCycle:'h23',year:'numeric',month:'2-digit',day:'2-digit',
    hour:'2-digit',minute:'2-digit',second:'2-digit'}).formatToParts(new Date(ms)).map(x=>[x.type,x.value]));
  const local=p.year+'-'+p.month+'-'+p.day+'T'+p.hour+':'+p.minute+':'+p.second,offset=Math.round((Date.parse(local+'Z')-ms)/60000);
  if(offset!==-300&&offset!==-360)fail('WINDOW_OPTIONS_INVALID');
  return local+(offset===-300?'-05:00':'-06:00');
}
function gameWindow(nowMs,{leadMs=90000,durationMs=30*60000}={}){
  if(!Number.isSafeInteger(nowMs)||!Number.isSafeInteger(leadMs)||!Number.isSafeInteger(durationMs)||leadMs<0||durationMs<1000||durationMs>MAX_WINDOW_MS)fail('WINDOW_OPTIONS_INVALID');
  const startMs=Math.ceil((nowMs+PREWARM_MS+leadMs)/1000)*1000,endMs=startMs+Math.floor(durationMs/1000)*1000;
  return Object.freeze({startsAt:chicago(startMs),endsAt:chicago(endMs),startMs,endMs,warmUpAtMs:startMs-PREWARM_MS});
}

async function expectation(client,extra){
  const state=ok(await client.get('/game-day/api/state'),'STATE_FAILED').state;
  return{expectedEventId:state.expectedEventId,expectedSelection:state.expectedSelection,...extra};
}

// The Game Day page refreshes the source catalog once by itself when it
// opens in source mode. A second refresh while that one runs is refused
// (superseded or busy), so the proof waits until the page's own refresh has
// settled, read from the source status (codes and flags only).
async function pageRefreshSettled(client,{timeoutMs=30000,intervalMs=200,now=Date.now,sleep=ms=>new Promise(r=>setTimeout(r,ms))}={}){
  const end=now()+timeoutMs;let last=null;
  while(now()<end){
    const r=await client.get('/game-day/api/source/status');
    last=r&&r.status===200?sourceStatusCodes(r.value):null;
    if(last&&last.provider.busy===false&&(last.catalog.available===true||(last.catalog.code!==null&&last.catalog.code!=='CATALOG_NOT_READ')))return last;
    await sleep(intervalMs);
  }
  fail('PAGE_SOURCE_REFRESH_NOT_SETTLED',{answerCode:last&&last.catalog.code});
}

// Q-127: one refresh of the source catalog (the bench has no page to send it);
// every refresh that reads the catalog runs the acceptance pass.
async function refreshSource(client){
  if(!client||typeof client.post!=='function')fail('ROUTE_OPTIONS_INVALID');
  ok(await client.post('/game-day/api/source/refresh',{}),'SOURCE_REFRESH_FAILED');
}

// Q-127: the media the acceptance pass accepted and loaded by itself, read
// from the loading state (ids, states and fixed codes only) until this
// selection is Ready; answers its media id, the one the start route takes.
// Held in its game (accepted too late: its warm-up began first), waiting,
// failed or finished each stop at once with a fixed code; no review, approve
// or prepare is ever sent.
const MEDIA_ID=/^sel-[a-f0-9]{40}$/;
async function mediaLoaded(client,{selectionId,timeoutMs=120000,intervalMs=250,now=Date.now,sleep=ms=>new Promise(r=>setTimeout(r,ms))}={}){
  if(!client||typeof client.get!=='function'||typeof selectionId!=='string'||!selectionId)fail('ROUTE_OPTIONS_INVALID');
  const end=now()+timeoutMs;let last=null;
  for(;;){
    const loading=ok(await client.get('/game-day/api/source/loading'),'SOURCE_LOADING_FAILED').loading;
    const listed=loading&&Array.isArray(loading.selections)?loading.selections.filter(x=>x&&x.selectionId===selectionId):[];
    if(listed.length>1)fail('MEDIA_LISTED_TWICE');
    const item=listed[0]||null,code=item&&typeof item.code==='string'&&FIXED.test(item.code)?item.code:null;last=code;
    if(item&&item.state==='READY'){if(typeof item.mediaId!=='string'||!MEDIA_ID.test(item.mediaId))fail('MEDIA_ID_MISSING');return item.mediaId;}
    if(item&&['WAITING','FAILED','FINISHED'].includes(item.state))fail('MEDIA_NOT_LOADED',{answerCode:code});
    if(code==='HELD_IN_GAME'||code==='LOAD_PAUSED')fail('MEDIA_HELD_IN_GAME',{answerCode:code});
    if(now()>=end)fail(item?'MEDIA_LOAD_TIMEOUT':'MEDIA_NOT_LISTED',{answerCode:last});
    await sleep(intervalMs);
  }
}
// Q-127: waits until the game's warm-up has begun (and marginMs more), the
// first moment its renderer may start. Answers how long it waited.
async function warmUpBegun(warmUpAtMs,{marginMs=1000,now=Date.now,sleep=ms=>new Promise(r=>setTimeout(r,ms))}={}){
  if(!Number.isSafeInteger(warmUpAtMs)||!Number.isSafeInteger(marginMs)||marginMs<0)fail('ROUTE_OPTIONS_INVALID');
  const from=now();
  while(now()<warmUpAtMs+marginMs)await sleep(Math.min(5000,Math.max(1,warmUpAtMs+marginMs-now())));
  return Math.max(0,Math.round(now()-from));
}
// Q-127 (Q-126's route): one press starts a media, prepared and activated.
async function startMedia(client,eventId){
  if(!client||typeof client.post!=='function'||typeof eventId!=='string'||!eventId)fail('ROUTE_OPTIONS_INVALID');
  // Q-166: the app turns the game on by itself in its window, so it can be on
  // already, or its own start can win while this press is on its way.
  if(await isActive(client,eventId))return{ok:true};
  const pressed=await client.post('/game-day/api/start',await expectation(client,{eventId}));
  if(pressed?.status===409&&['BUSY','STALE_SELECTION','STALE_CANDIDATE','WINDOW_ACTIVE'].includes(pressed.value?.code)&&await turnedOn(client,eventId,OWN_START_MS))return{ok:true};
  return ok(pressed,'START_FAILED');
}
const OWN_START_MS=60000;
async function isActive(client,eventId){
  const state=ok(await client.get('/game-day/api/state'),'STATE_FAILED').state;
  return state.active?.eventId===eventId&&!state.operation;
}
async function turnedOn(client,eventId,timeoutMs,{intervalMs=250}={}){
  for(const end=Date.now()+timeoutMs;;){
    if(await isActive(client,eventId))return true;
    if(Date.now()>=end)return false;
    await new Promise(r=>setTimeout(r,intervalMs));
  }
}
// The proof's whole walk: loaded by itself, then one start once the warm-up
// begins; with `byItself` nothing is pressed and the app must turn it on.
async function loadAndStart(client,{selectionId,window,timeoutMs,byItself=false,now=Date.now,sleep}={}){
  if(!window||!Number.isSafeInteger(window.warmUpAtMs))fail('ROUTE_OPTIONS_INVALID');
  // Ready means accepted and loaded before the warm-up: from then on both are held.
  const eventId=await mediaLoaded(client,{selectionId,timeoutMs,now,...(sleep?{sleep}:{})});
  const waitedMs=await warmUpBegun(window.warmUpAtMs,{now,...(sleep?{sleep}:{})});
  if(!byItself)await startMedia(client,eventId);
  else if(!await turnedOn(client,eventId,OWN_START_MS))fail('OUTPUTS_NOT_ON_BY_THEMSELVES');
  return{eventId,waitedMs};
}

// The cached start (5b-4): with the exchange folder gone there is no source
// catalog and nothing loads, only the confirmed media this PC holds (the list
// reads the confirmations alone): its one media, started by the start route;
// the service decides whether it may start from the cache.
async function startListed(client){
  if(!client||typeof client.get!=='function'||typeof client.post!=='function')fail('ROUTE_OPTIONS_INVALID');
  const listed=ok(await client.get('/game-day/api/events'),'MEDIA_LIST_FAILED').events;
  if(!Array.isArray(listed)||listed.length!==1||typeof listed[0].eventId!=='string')fail('MEDIA_NOT_LISTED');
  await startMedia(client,listed[0].eventId);
  return{eventId:listed[0].eventId};
}

async function command(client,action){
  return ok(await client.post('/game-day/api/command',await expectation(client,{action})),'COMMAND_FAILED');
}

// True when any answer's text names one of the private paths (raw or JSON-escaped).
function namesPrivatePath(texts,paths){
  return texts.some(text=>typeof text==='string'&&paths.some(p=>typeof p==='string'&&p.length>0&&(text.includes(p)||text.includes(JSON.stringify(p).slice(1,-1)))));
}

module.exports={gameWindow,refreshSource,mediaLoaded,warmUpBegun,startMedia,loadAndStart,startListed,command,namesPrivatePath,sourceStatusCodes,pageRefreshSettled};
