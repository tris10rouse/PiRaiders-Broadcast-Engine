'use strict';
const {OUTPUT_NUMBERS,outputLineups,createOutputSet,deckTag}=require('./output-set.cjs');
function failure(code){return Object.assign(Error(code),{code});}
function code(value,fallback){return typeof value?.code==='string'&&/^[A-Z][A-Z0-9_]{0,63}$/.test(value.code)?value.code:fallback;}
function shaped(runtime){return !!runtime&&['start','snapshot','dispatch','close'].every(key=>typeof runtime[key]==='function');}

// Names are the same to him whatever their capitals and spaces are.
const plainName=value=>value.normalize('NFC').replace(/\s+/g,' ').trim().toLowerCase();

// One admission token per button of a runtime's lineup, in its order.
function runtimeTokens(runtime,count){
  const tokens=typeof runtime?.candidateAdmissionTokens==='function'?runtime.candidateAdmissionTokens():[runtime.candidateAdmissionToken()];
  if(!Array.isArray(tokens)||tokens.length!==count)throw failure('ADMISSION_UNAVAILABLE');
  return tokens;
}
// ADR: docs/adr/game-outputs.md
// `listenerFor` makes the game's one switcher listener (issue #311): it hears from the start until the
// game's window ends (`listenMs`: how long that still is), as each output's own listener did.
async function createGameOutputs({entries,ndiNames,build,listenerFor,listenMs=()=>Infinity,namesNow=()=>null}={}){
  if(typeof build!=='function')throw failure('OUTPUT_SET_INVALID');
  const lineups=outputLineups(entries);
  const outputs=OUTPUT_NUMBERS.filter(n=>lineups[n].length>0);
  if(!outputs.length)throw failure('LINEUP_EMPTY');
  const primary=outputs[0],latest=new Map(),prebuilt=new Map(),unstarted=new Set();
  const set=createOutputSet({ndiNames,outputs,runtimeFor:async n=>{
    if(prebuilt.has(n)){const runtime=prebuilt.get(n);prebuilt.delete(n);latest.set(n,runtime);return runtime;}
    const runtime=await build(n,lineups[n]);if(shaped(runtime))latest.set(n,runtime);return runtime;
  }});
  try{
    for(const n of outputs){
      const runtime=await build(n,lineups[n]);
      if(!shaped(runtime)){try{await runtime?.close?.();}catch{}throw failure('RUNTIME_INVALID');}
      prebuilt.set(n,runtime);latest.set(n,runtime);
    }
  }catch(error){await Promise.allSettled([...prebuilt.values()].map(runtime=>Promise.resolve().then(()=>runtime.close())));throw error;}
  let closed=false,restarting=null,restartingOutput=null,listener=null,listenTimer=null,silent=false;
  function part(n){try{const value=latest.get(n).snapshot();return value&&typeof value==='object'?value:null;}catch{return null;}}
  // Its renderer passed the restart limit, or an earlier restart here did not start: nothing brings it back by itself.
  function gaveUp(n,value){return unstarted.has(n)||(value?.restartsExhausted===true&&value.ready!==true&&value.preparing===false);}
  function snapshot(){
    const parts=outputs.map(part);
    if(parts.some(value=>!value||typeof value.preparing!=='boolean'))throw failure('STATE_UNAVAILABLE');
    // The game is dead only when no output can play again (Q-009 ends a dead game): one
    // that gave up says so in its own row, and never offers to end the ones still playing.
    // An output whose restart did not start has a closed runtime, which says nothing about the game.
    const first=parts.find((value,at)=>!unstarted.has(outputs[at]))||parts[0];
    return Object.freeze({...first,ready:parts.every(value=>value.ready===true),preparing:parts.some(value=>value.preparing),
      restartsExhausted:parts.every((value,at)=>value.restartsExhausted===true||unstarted.has(outputs[at])),
      outputs:Object.freeze(set.snapshot().outputs.map(row=>Object.freeze({...row,gaveUp:outputs.includes(row.number)&&gaveUp(row.number,parts[outputs.indexOf(row.number)])}))),
      lineup:Object.freeze(outputs.flatMap((n,at)=>lineups[n].map((entry,index)=>Object.freeze({id:entry.id,output:n,count:parts[at].counts?.[index]??null}))))});
  }
  function slide(n,index,deck){
    const now=part(n);
    if(closed||!now||typeof now.deckId!=='string'||deckTag(now.deckId)!==deck||typeof latest.get(n).slide!=='function')return null;
    return latest.get(n).slide(index);
  }
  async function start(){
    if(closed)throw failure('CLOSED');
    if(listenerFor){try{await listen();}catch{throw failure(closed?'CLOSED':'SWITCHER_LISTEN_FAILED');}if(closed)throw failure('CLOSED');untilWindowEnds();}
    const results=await set.start();
    const failed=results.find(value=>!value.ok);
    if(failed)throw failure(failed.code||'OUTPUT_START_FAILED');
  }
  // A Stop goes past the presses that still wait here, so each of those is dropped when its turn comes.
  const stops=new Map(OUTPUT_NUMBERS.map(n=>[n,0]));
  function queued(n,action,part){const at=stops.get(n);return set.dispatch(n,action,part,()=>stops.get(n)===at);}
  async function stopOne(n){
    stops.set(n,stops.get(n)+1);
    if(!outputs.includes(n))return Object.freeze({ok:true});
    try{const value=await latest.get(n).dispatch('stop');return value&&value.ok===true?Object.freeze({ok:true}):Object.freeze({ok:false,code:code(value,'COMMAND_FAILED')});}
    catch{return Object.freeze({ok:false,code:'DISPATCH_FAILED'});}
  }
  function dispatchOutput(n,action,part){
    if(!OUTPUT_NUMBERS.includes(n))return Promise.resolve(Object.freeze({ok:false,code:'OUTPUT_INVALID'}));
    if(closed)return Promise.resolve(Object.freeze({ok:false,code:'CLOSED'}));
    return action==='stop'?stopOne(n):queued(n,action,part);
  }
  // Issue #333: the test pattern of one output, only in place of its black. Stop and Play take it off.
  async function testPattern(n){
    if(closed)return Object.freeze({ok:false,code:'CLOSED'});
    if(!outputs.includes(n))return Object.freeze({ok:false,code:'OUTPUT_EMPTY'});
    const row=()=>set.snapshot().outputs.find(value=>value.number===n);
    if(['showing','delay'].includes(row().state))return Object.freeze({ok:false,code:'ON_AIR'});
    if(!row().sending)return Object.freeze({ok:false,code:'NOT_READY'});
    const value=await queued(n,'pattern',n);
    // A Play that was on its way first keeps the output.
    return value?.ok!==true&&['showing','delay'].includes(row().state)?Object.freeze({ok:false,code:'ON_AIR'}):value;
  }
  // The weather delay notice on one output, over whatever is on. Only Stop takes it off. ADR: docs/adr/weather-delay.md
  async function weatherDelay(n){
    if(closed)return Object.freeze({ok:false,code:'CLOSED'});
    if(!outputs.includes(n))return Object.freeze({ok:false,code:'OUTPUT_EMPTY'});
    // One whose page comes back takes it as soon as that page is there.
    const row=set.snapshot().outputs.find(value=>value.number===n);
    if(!row.sending&&!row.returning)return Object.freeze({ok:false,code:'NOT_READY'});
    return queued(n,'delay');
  }
  function testing(){return set.snapshot().outputs.some(value=>value.state==='pattern'||value.state==='delay');}
  // A listener that breaks later is made once more; the outputs play on either way.
  async function listen(again=true){
    const made=listenerFor({press});listener=made;
    made.once('fault',()=>{if(!closed&&!silent&&again)void Promise.resolve(made.close()).catch(()=>{}).then(()=>closed||silent?null:listen(false)).catch(()=>{});});
    await made.start();
  }
  function untilWindowEnds(){
    const left=listenMs();
    if(closed||!Number.isFinite(left))return;
    if(left<=0){silent=true;void Promise.resolve(listener?.close()).catch(()=>{});return;}
    listenTimer=setTimeout(untilWindowEnds,Math.min(left,3600000));listenTimer.unref?.();
  }
  // A switcher button goes straight to its output's own bridge, as it did when that heard it itself:
  // in order there, with Stop first, and never behind the page's presses.
  function press({output,action,item}){
    if(closed)return Promise.resolve(Object.freeze({ok:false,code:'CLOSED'}));
    if(output==='all')return stopAll();
    let part;
    if(output==='item'){
      // Wherever the item is in this game. The same name twice: the first one, on the lowest output.
      let now=null;try{now=namesNow();}catch{}
      const wanted=plainName(item),is=entry=>{const name=now?.get(entry.id)??entry.name;return typeof name==='string'&&plainName(name)===wanted;};
      output=outputs.find(n=>lineups[n].some(is));
      if(output===undefined)return Promise.resolve(Object.freeze({ok:false,code:'ITEM_NOT_IN_GAME'}));
      action='launch';part=lineups[output].findIndex(is);
    }
    if(!outputs.includes(output))return Promise.resolve(Object.freeze({ok:false,code:'OUTPUT_EMPTY'}));
    if(action==='stop')stops.set(output,stops.get(output)+1);
    // At once, never a moment later: a Stop everything sent right behind it must not overtake it.
    try{return Promise.resolve(part===undefined?latest.get(output).dispatch(action):latest.get(output).dispatch(action,part));}catch{return Promise.resolve(Object.freeze({ok:false,code:'DISPATCH_FAILED'}));}
  }
  async function stopAll(){
    const results=await Promise.all(OUTPUT_NUMBERS.map(async n=>({number:n,...(await stopOne(n))})));
    return Object.freeze({ok:results.every(value=>value.ok),outputs:Object.freeze(results.map(value=>Object.freeze(value)))});
  }
  // The ids of the entries on an output that is showing right now (Q-165 refuses moving one).
  // A runtime names the entry it shows. Every entry in the lineup counts as on air when
  // that is not known: a faulted output (its picture is unknown), one whose page comes back and one still drawing,
  // whose place changes only once a fade has finished.
  function onAir(){
    return Object.freeze(set.snapshot().outputs.filter(value=>value.state==='showing'||value.state==='faulted'||value.returning===true||(value.sending&&part(value.number)?.rendering===true))
      .flatMap(value=>{
        const lineup=lineups[value.number],now=part(value.number),shown=value.state==='showing'&&now?.rendering===false?lineup[now.entry]:undefined;
        return (shown?[shown]:lineup).map(entry=>entry.id);
      }).filter(id=>typeof id==='string'));
  }
  // The item each output sends right now, by the name the page shows.
  function showing(){
    return set.snapshot().outputs.filter(row=>row.state==='showing'&&row.sending).flatMap(row=>{
      const entry=lineups[row.number][part(row.number)?.entry];return entry?[Object.freeze({output:row.number,id:entry.id,name:entry.name||'An item without a name'})]:[];
    });
  }
  function updateGraphic(item,data){
    const n=outputs.find(number=>lineups[number].some(entry=>entry.id===item&&entry.graphic));
    if(closed||n===undefined)return Promise.resolve(Object.freeze({ok:false,code:closed?'CLOSED':'NOT_READY'}));
    // While the output is built again its manager holds the values and tells the new runtime.
    // The same for one that did not start: its next start is built with them.
    if((restarting&&restartingOutput===n)||unstarted.has(n))return Promise.resolve(Object.freeze({ok:true}));
    return latest.get(n).updateGraphic(item,data);
  }
  // Issue #331: one output that gave up, built and started again; the others are never touched.
  // The new runtime is built and admitted first, so a refusal leaves everything as it was.
  // `rebuild` makes it when what it is built from has changed since the game was prepared.
  function restart(n,admit,rebuild=build){
    const refused=value=>Promise.resolve(Object.freeze({ok:false,code:value}));
    if(closed)return refused('CLOSED');
    if(!outputs.includes(n))return refused('OUTPUT_EMPTY');
    if(restarting)return refused('BUSY');
    if(!gaveUp(n,part(n)))return refused('OUTPUT_NOT_STOPPED');
    restartingOutput=n;restarting=(async()=>{
      let runtime=null;
      const drop=async value=>{prebuilt.delete(n);try{await runtime?.close?.();}catch{return Object.freeze({ok:false,code:'CLOSE_FAILED'});}return Object.freeze({ok:false,code:value});};
      try{runtime=await rebuild(n,lineups[n]);if(!shaped(runtime))return drop('RUNTIME_INVALID');}
      catch{return Object.freeze({ok:false,code:'PREPARE_FAILED'});}
      let admitted=false;try{admitted=await admit(runtime)===true;}catch{}
      if(closed)return drop('CLOSED');
      if(!admitted)return drop('ADMISSION_DENIED');
      prebuilt.set(n,runtime);
      const value=await set.restart(n).catch(()=>({ok:false,code:'CLOSED'}));
      // Still waiting here: the old one did not close, so the new one never got its place.
      if(prebuilt.has(n))return drop(value.code);
      if(value.ok)unstarted.delete(n);else unstarted.add(n);
      return Object.freeze(value.ok?{ok:true}:{ok:false,code:value.code==='CLOSED'||value.code==='CLOSE_FAILED'?value.code:'START_FAILED'});
    })().finally(()=>{restarting=null;});
    return restarting;
  }
  async function close(){
    closed=true;clearTimeout(listenTimer);
    const leftovers=[...prebuilt.entries()].map(([n,runtime])=>Promise.resolve().then(()=>runtime.close()).then(()=>{prebuilt.delete(n);}));
    const [shut,...rest]=await Promise.allSettled([set.close(),...(listener?[listener.close()]:[]),...leftovers,...(restarting?[restarting]:[])]);
    if(shut.status!=='fulfilled'||!shut.value.every(value=>value.ok)||rest.some(value=>value.status!=='fulfilled'))throw failure('CLOSE_FAILED');
  }
  function admissionTokens(n){return runtimeTokens(latest.get(n),lineups[n].filter(entry=>!entry.graphic).length);}
  const hears=()=>!closed&&listener?.snapshot().state==='listening';
  return Object.freeze({press,hears,start,snapshot,dispatch:action=>dispatchOutput(primary,action),dispatchOutput,testPattern,weatherDelay,testing,slide,stopAll,onAir,showing,updateGraphic,restart,close,primary,admissionTokens});
}
module.exports={createGameOutputs,runtimeTokens};
