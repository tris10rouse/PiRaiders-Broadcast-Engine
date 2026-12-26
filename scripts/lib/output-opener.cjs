'use strict';
// Turns a game's outputs on by itself when its window opens (its warm-up), and
// ends the game once its window is well over. The window itself is enforced
// below this, by each output's own runtime. ADR: docs/adr/game-outputs.md
const {normalizeWindow,senderAllowed}=require('./production-window.cjs');
const POLL_MS=5000,END_GRACE_MS=5*60000,RETRY_MS=5000,RETRY_MAX_MS=60000,REREAD_MS=15000,REREAD_KNOWN_MS=5*60000,UNREAD_WAIT_MS=60000,REHEARSAL_MS=30*60000,REHEARSAL_MIN_MS=5*60000;
// A refusal that only says someone else was first: his prepared game is still good.
const OVERTAKEN=new Set(['BUSY','STALE_SELECTION','STALE_CANDIDATE','CLOSED']);
const CODE=/^[A-Z][A-Z0-9_]{0,63}$/;
function failure(code){return Object.assign(Error(code),{code});}
function codeOf(value,fallback){return typeof value?.code==='string'&&CODE.test(value.code)?value.code:fallback;}
function keyOf(eventId,window){return eventId+' '+window.startMs+' '+window.endMs;}
// `revision` answers what the catalog's windows depend on (or null when unknown):
// while it stays the same they are not read again.
function createOutputOpener({manager,catalog,mode,revision=()=>null,clock=Date.now,setTimer=setTimeout,clearTimer=clearTimeout,pollMs=POLL_MS}={}){
  if(!manager||!['snapshot','prepare','activate','discardCandidate','endFinishedEvent'].every(key=>typeof manager[key]==='function')||
    !catalog||typeof catalog.list!=='function'||typeof catalog.read!=='function'||!mode||typeof mode.load!=='function'||typeof mode.current!=='function'||
    [revision,clock,setTimer,clearTimer].some(value=>typeof value!=='function')||!Number.isSafeInteger(pollMs)||pollMs<1)throw failure('OUTPUT_OPENER_OPTIONS_INVALID');
  const opened=new Set();
  let closed=false,timer=null,running=null,code='WAITING',left=[],waiting=[],readable=[],known=null,retry=null,unread=new Map();
  function knownRevision(){try{return revision()??null;}catch{return null;}}
  async function windows(now,failing){
    const at=knownRevision();
    if(known&&known.revision===at&&now>=known.at&&now-known.at<(at===null?REREAD_MS:REREAD_KNOWN_MS))return readable=known.list;
    const events=await catalog.list(),before=knownRevision(),list=[];let complete=true,wait=false;
    for(const event of events){
      if(closed)return [];
      if(event?.status!=='available')continue;
      try{const entry=await catalog.read(event.eventId);list.push({eventId:event.eventId,window:normalizeWindow(entry.profile.productionWindow)});}
      catch{
        // It may be in its window too, and turning on another one can't be undone
        // until that ends. Each such event is waited for a minute, not all game.
        complete=false;const since=Math.min(failing.get(event.eventId)??now,now);
        unread.set(event.eventId,since);if(now-since<UNREAD_WAIT_MS)wait=true;
      }
    }
    known=complete&&knownRevision()===before?{list,revision:before,at:now}:null;
    readable=list;return wait?null:list;
  }
  function expectedOf(state,extra){return{expectedEventId:state.expectedEventId,expectedSelection:state.expectedSelection,...extra};}
  function failed(key,why){
    const now=clock();
    const tries=retry?.key===key?retry.tries+1:1;
    retry={key,why,tries,at:now,wait:Math.min(RETRY_MAX_MS,RETRY_MS*2**Math.min(tries-1,8))};
    known=null;return why;
  }
  async function discardOwn(candidateId){
    const state=manager.snapshot();
    if(state.candidate?.candidateId===candidateId)await manager.discardCandidate(expectedOf(state,{candidateId}));
  }
  async function open(due,state,now){
    const key=keyOf(due.eventId,due.window);
    if(retry?.key===key&&now>=retry.at&&now-retry.at<retry.wait)return retry.why;
    const held=state.candidate,same=held?.eventId===due.eventId&&held.cleanup==='open'&&keyOf(held.eventId,normalizeWindow(held.productionWindow))===key;
    let candidateId=same?held.candidateId:null;
    if(!same){
      const prepared=await manager.prepare(due.eventId,expectedOf(state));
      if(prepared?.ok!==true)return failed(key,codeOf(prepared,'PREPARE_FAILED'));
      candidateId=prepared.candidateId;
    }
    // The preparation can take a while: his switch to manual, a changed window
    // or the window's end since then all win.
    const next=manager.snapshot(),candidate=next.candidate,at=clock();
    const fresh=candidate?.candidateId===candidateId?normalizeWindow(candidate.productionWindow):null;
    if(!fresh)return 'BUSY';
    if(closed||mode.current()!=='automatic'||!senderAllowed(fresh,at)){
      known=null;if(!same)await discardOwn(candidateId);
      return 'WAITING';
    }
    const activated=await manager.activate(expectedOf(next,{candidateId}));
    if(activated?.ok!==true){
      const why=codeOf(activated,'START_FAILED');
      if(!same||!OVERTAKEN.has(why))await discardOwn(candidateId);
      return failed(key,why);
    }
    opened.add(keyOf(due.eventId,fresh));retry=null;
    return 'ON';
  }
  async function look(){
    // Only an event that failed in the look just before keeps its waiting time.
    const failing=unread;unread=new Map();waiting=[];
    const chosen=await mode.load(),off=chosen===null?'OUTPUT_MODE_UNREADABLE':chosen!=='automatic'?'MANUAL':null;
    let state=manager.snapshot();
    if(closed||state.closed)return 'CLOSED';
    if(state.operation||state.preparing)return 'BUSY';
    const now=clock();
    if(!Number.isFinite(now))return 'CLOCK_INVALID';
    if(state.active){
      const window=normalizeWindow(state.active.productionWindow);
      if(state.active.rehearsal===true){
        // The real game always wins, also in manual: then he can start it.
        const over=now>=window.endMs;if(!over)await windows(now,failing);
        // One that can't be read never hides that another one's time has come.
        if(!over&&!readable.some(value=>senderAllowed(value.window,clock())))return 'REHEARSAL';
        const ended=await manager.endRehearsal(expectedOf(state)),why=codeOf(ended,'CLOSE_FAILED');
        return ended?.ok===true?off??'WAITING':OVERTAKEN.has(why)?'BUSY':why;
      }
      if(senderAllowed(window,now)){opened.add(keyOf(state.active.eventId,window));return off??'ON';}
      // A finished game left open would hold back updates and the next game's media.
      if(now>=window.endMs+END_GRACE_MS){
        const ended=await manager.endFinishedEvent(expectedOf(state));
        return ended?.ok===true?off??'WAITING':codeOf(ended,'CLOSE_FAILED');
      }
    }
    if(off)return off;
    const listed=await windows(now,failing);
    if(!listed)return 'CATALOG_UNREADABLE';
    let due=listed.filter(value=>senderAllowed(value.window,now));
    if(!due.length)return 'WAITING';
    // A game that went off while its new lineup was set up: he did not end it, so it comes back.
    const lost=due.filter(value=>value.eventId===state.lost);
    if(lost.length){due=lost;for(const value of lost)opened.delete(keyOf(value.eventId,value.window));}
    // The games in their window now, for the page to say which ones wait for him.
    const leave=why=>{waiting=due.map(value=>value.eventId);return why;};
    // Turned on once in this window already (he ended it since): it is his from here.
    // Another game that came on since is not: it was never turned on, so he is asked.
    if(due.every(value=>opened.has(keyOf(value.eventId,value.window))))return leave('LEFT_TO_OPERATOR');
    // Nothing can be swapped inside a window, so a wrong guess would hold his
    // choice back all game: with several games to choose from he starts one.
    if(due.length>1)return leave('SEVERAL_TO_CHOOSE');
    state=manager.snapshot();
    if(closed||state.closed)return 'CLOSED';
    if(state.operation||state.preparing)return 'BUSY';
    const why=await open(due[0],state,now);
    // Its time has come and it is not on: the tray icon says so.
    return why==='ON'||why==='WAITING'||OVERTAKEN.has(why)?why:leave(why);
  }
  // A rehearsal: his press turns the outputs on outside every game's window, black as always, for half an hour.
  // It ends before the warm-up of the next game, whatever game he rehearses with.
  async function rehearse(eventId,expected){
    const refused=value=>Object.freeze({ok:false,code:value});
    await running;
    if(closed)return refused('CLOSED');
    if(manager.snapshot().active)return refused('REHEARSAL_GAME_NEAR');
    let begins=Infinity;
    // Neither does a list that can't be read: the rehearsal media needs none.
    for(const event of await Promise.resolve().then(()=>catalog.list()).catch(()=>[])){
      if(event?.status!=='available')continue;
      // One that can't be read never holds it back: once its window is known, look() ends the rehearsal.
      try{const window=normalizeWindow((await catalog.read(event.eventId)).profile.productionWindow);if(clock()<window.endMs)begins=Math.min(begins,window.startMs-window.prewarmMs);}catch{}
    }
    const now=clock(),end=Math.min(now+REHEARSAL_MS,begins);
    if(!Number.isFinite(now))return refused('CLOCK_INVALID');
    if(end-now<REHEARSAL_MIN_MS)return refused('REHEARSAL_GAME_NEAR');
    const prepared=await manager.prepare(eventId,expected,{start:new Date(now).toISOString(),end:new Date(end).toISOString()});
    if(prepared?.ok!==true)return prepared;
    const activated=await manager.activate({candidateId:prepared.candidateId,expectedEventId:expected.expectedEventId,expectedSelection:prepared.expectedSelection});
    if(activated?.ok!==true)await discardOwn(prepared.candidateId);
    return activated;
  }
  function check(){
    if(closed)return Promise.resolve(code);
    if(!running)running=look().catch(error=>codeOf(error,'OUTPUT_OPENER_FAILED')).then(value=>{code=value;left=waiting;running=null;return value;});
    return running;
  }
  function arm(){
    if(closed)return;
    timer=setTimer(()=>{timer=null;void check().then(arm);},pollMs);
    if(typeof timer?.unref==='function')timer.unref();
  }
  arm();
  return Object.freeze({check,rehearse,state:()=>Object.freeze({mode:mode.current(),code,left:Object.freeze([...left])}),
    close(){closed=true;if(timer!==null){clearTimer(timer);timer=null;}}});
}
module.exports={createOutputOpener,OUTPUT_POLL_MS:POLL_MS,OUTPUT_END_GRACE_MS:END_GRACE_MS};
