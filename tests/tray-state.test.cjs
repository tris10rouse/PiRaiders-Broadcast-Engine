'use strict';
// Q-122 (part 2 of Q-086): the tray's one state, ready, working or needs you,
// with one fixed reason code, from what the app already knows. Every state
// the Diagnostics model answers is made by the real diagnose() over stand-in
// inputs, then turned into the tray's state. All values are synthetic.
const test=require('node:test'),assert=require('node:assert/strict');
const {diagnose,DIAGNOSTIC_STATES}=require('../scripts/lib/game-day-diagnostics.cjs');
const {trayState,gameIsOn,TRAY_STATES,TRAY_CODES,TRAY_NEEDS_YOU_CODES,TRAY_WORKING_CODES}=require('../scripts/lib/tray-state.cjs');

function source({root=null,catalog={available:true,catalog:{catalogSequence:7,setAside:[]}},approvals={read:true,code:null,closed:false},catalogCode=null}={}){
  return{rootState:async()=>typeof root==='function'?root():({code:root}),catalogState:()=>catalog,
    status:()=>({catalog:{available:catalog.available,code:catalogCode},approvals,preparation:{code:null}})};
}
function runtime(extra){return{state:'ready',ready:true,output:'ndi',lastError:null,preparing:false,restartsExhausted:false,...extra};}
function manager(snapshot){return{snapshot:()=>({candidate:null,active:null,preparing:false,operation:null,...snapshot})};}
const readyCaspar={from:'bundle',renderer:'gpu',layout:'not-needed',code:null};
async function tray({src=source(),mgr=manager(),caspar=readyCaspar,loading=null,inWindow=false,app='ready'}={}){
  const diagnostics={...(await diagnose({source:src,manager:mgr})),caspar};
  let playback=null;try{playback=mgr?mgr.snapshot():null;}catch{}
  return trayState({app,diagnostics,loading,playback,inWindow});
}
const pick=value=>[value.state,value.code];

test('everything fine is ready, on a source machine and on a local machine',async()=>{
  assert.deepEqual({...(await tray())},{state:'ready',code:'READY',gameOn:false});
  assert.deepEqual(pick(await tray({src:null})),['ready','READY']);
  assert.deepEqual([...Object.values(TRAY_STATES)],['ready','working','needs-you']);
  assert.equal(new Set(TRAY_CODES).size,TRAY_CODES.length,'each code names one reason');
  for(const code of TRAY_CODES)assert.match(code,/^[A-Z][A-Z0-9_]{1,63}$/);
});

test('a game that should be on and is not needs him; off by his own choice does not',async()=>{
  const diagnostics={...(await diagnose({source:source(),manager:manager()})),caspar:readyCaspar};
  const at=(code,{playback=null,inWindow=true,left=[]}={})=>pick(trayState({app:'ready',diagnostics,playback,inWindow,outputs:{mode:'automatic',code,left}}));
  assert.deepEqual(at('SEVERAL_TO_CHOOSE'),['needs-you','GAME_TO_CHOOSE']);
  assert.deepEqual(at('SEVERAL_TO_CHOOSE',{inWindow:false}),['needs-you','GAME_TO_CHOOSE'],'a PC with its own events knows no window');
  for(const code of ['START_FAILED','SWITCHER_LISTEN_FAILED','OUTPUT_MODE_UNREADABLE'])assert.deepEqual(at(code),['needs-you','GAME_NOT_STARTED'],code);
  assert.deepEqual(at('START_FAILED',{inWindow:false}),['ready','READY'],'no game is waiting for it');
  assert.deepEqual(at('PREPARE_FAILED',{inWindow:false,left:['alpha']}),['needs-you','GAME_NOT_STARTED'],'a PC with its own events: its game is');
  for(const code of ['ON','REHEARSAL','WAITING','MANUAL','LEFT_TO_OPERATOR','BUSY','LINEUP_EMPTY'])assert.deepEqual(at(code),['ready','READY'],code);
  assert.deepEqual(at('SEVERAL_TO_CHOOSE',{playback:{active:{cleanup:'open',runtime:runtime({windowAllowed:true})}}}),['ready','READY'],'he chose one a moment ago');
  assert.deepEqual(pick(trayState({app:'ready',diagnostics,outputs:{}})),['needs-you','STATE_UNKNOWN']);
});

test('every state of the Diagnostics model has its tray state',async()=>{
  // Each row: the inputs, the Diagnostics state they make, the tray's answer.
  const cases=[
    ['exchangeFolder','not-used',{src:null},['ready','READY']],
    ['exchangeFolder','reachable',{},['ready','READY']],
    ['exchangeFolder','unreachable',{src:source({root:'SOURCE_UNAVAILABLE'})},['needs-you','EXCHANGE_FOLDER_UNREACHABLE']],
    ['exchangeFolder','mismatch',{src:source({root:'SOURCE_ROOT_MISMATCH'})},['needs-you','EXCHANGE_FOLDER_MISMATCH']],
    ['exchangeFolder','unknown',{src:source({root:()=>{throw Error('synthetic');}})},['needs-you','STATE_UNKNOWN']],
    ['catalogSequence','not-used',{src:null},['ready','READY']],
    ['catalogSequence','read',{},['ready','READY']],
    ['catalogSequence','read',{src:source({catalog:{available:true,catalog:{catalogSequence:7,setAside:[{eventKey:'EV-A',code:'EVENT_BOARD_MISMATCH'}]}}})},['needs-you','CATALOG_EVENTS_SET_ASIDE']],
    ['catalogSequence','unavailable',{src:source({catalog:{available:false,catalog:null},catalogCode:'CATALOG_NOT_READ'})},['working','CATALOG_NOT_READ']],
    ['catalogSequence','unavailable',{src:source({catalog:{available:false,catalog:null},catalogCode:'SOURCE_UNAVAILABLE'})},['needs-you','CATALOG_UNAVAILABLE']],
    ['catalogSequence','unknown',{src:{...source(),catalogState:()=>{throw Error('synthetic');}}},['needs-you','STATE_UNKNOWN']],
    ['approvals','not-used',{src:null},['ready','READY']],
    ['approvals','readable',{},['ready','READY']],
    ['approvals','not-read',{src:source({approvals:{read:false,code:'APPROVAL_NOT_READ',closed:false}})},['working','APPROVALS_NOT_READ']],
    ['approvals','unreadable',{src:source({approvals:{read:false,code:'APPROVAL_STORE_CORRUPT',closed:false}})},['needs-you','APPROVALS_UNREADABLE']],
    ['approvals','unknown',{src:source({approvals:{read:false,code:null,closed:true}})},['needs-you','STATE_UNKNOWN']],
    ['prepared','none',{},['ready','READY']],
    ['prepared','none',{mgr:manager({lastError:'ADMISSION_DENIED'})},['needs-you','PREPARATION_REFUSED']],
    ['prepared','prepared',{mgr:manager({candidate:{cleanup:'open'}})},['ready','READY']],
    ['prepared','preparing',{mgr:manager({preparing:true})},['working','PREPARING']],
    ['prepared','cleanup',{mgr:manager({candidate:{cleanup:'closing'}})},['working','CLEANING_UP']],
    ['prepared','cleanup',{mgr:manager({candidate:{cleanup:'failed'}})},['needs-you','CLEANUP_FAILED']],
    ['prepared','unknown',{mgr:null},['needs-you','STATE_UNKNOWN']],
    ['renderer','not-active',{},['ready','READY']],
    ['renderer','acknowledged',{mgr:manager({active:{cleanup:'open',runtime:runtime()}})},['ready','READY']],
    ['renderer','waiting',{mgr:manager({active:{cleanup:'open',runtime:runtime({state:'waiting',ready:false,output:'none'})}})},['working','RENDERER_WAITING']],
    ['renderer','unknown',{mgr:manager({active:{cleanup:'open',runtime:runtime({state:'unknown',ready:false})}})},['needs-you','STATE_UNKNOWN']],
    ['ndiSender','not-running',{},['ready','READY']],
    ['ndiSender','not-configured',{mgr:manager({active:{cleanup:'open',runtime:runtime({output:'none'})}})},['ready','READY']],
    ['ndiSender','running',{mgr:manager({active:{cleanup:'open',runtime:runtime()}})},['ready','READY']],
    ['ndiSender','starting',{mgr:manager({active:{cleanup:'open',runtime:runtime({state:'starting',ready:false})}})},['working','NDI_SENDER_STARTING']],
    ['ndiSender','unknown',{mgr:manager({active:{cleanup:'open',runtime:runtime({output:'other'})}})},['needs-you','STATE_UNKNOWN']]];
  const seen=new Map(DIAGNOSTIC_STATES.map(name=>[name,new Set()]));
  for(const[name,state,input,expected]of cases){
    const src=input.src===undefined?source():input.src,mgr=input.mgr===undefined?manager():input.mgr;
    const made=await diagnose({source:src,manager:mgr});
    assert.equal(made.states[name].state,state,name+' '+state+' is made by its inputs');
    seen.get(name).add(state);
    assert.deepEqual(pick(await tray({...input,src,mgr})),expected,name+' '+state);
  }
  // The states each Diagnostics function answers (game-day-diagnostics.cjs), all covered.
  const model={exchangeFolder:['not-used','reachable','unreachable','mismatch','unknown'],catalogSequence:['not-used','read','unavailable','unknown'],
    approvals:['not-used','readable','not-read','unreadable','unknown'],prepared:['none','prepared','preparing','cleanup','unknown'],
    renderer:['not-active','acknowledged','waiting','unknown'],ndiSender:['not-running','not-configured','running','starting','unknown']};
  assert.deepEqual([...seen.keys()],Object.keys(model));
  for(const[name,states]of Object.entries(model))assert.deepEqual([...seen.get(name)].sort(),[...states].sort(),name);
  // The bundled software renderer whose mirror could not be made.
  assert.deepEqual(pick(await tray({caspar:{...readyCaspar,renderer:'software',layout:'failed',code:'SOFTWARE_LAYOUT_FAILED'}})),['needs-you','SOFTWARE_RENDERER_FAILED']);
  assert.deepEqual(pick(await tray({caspar:{...readyCaspar,renderer:'software',layout:'ready'}})),['ready','READY']);
  assert.deepEqual(pick(await tray({caspar:null})),['ready','READY'],'an injected backend has no Caspar line');
  assert.deepEqual(pick(await tray({caspar:{...readyCaspar,layout:'later'}})),['needs-you','STATE_UNKNOWN']);
});

test('a state the rules do not know is never ready',async()=>{
  const base=await diagnose({source:source(),manager:manager()});
  for(const name of DIAGNOSTIC_STATES){
    const states={...base.states,[name]:{state:'something-new',code:null}};
    assert.deepEqual(pick(trayState({app:'ready',diagnostics:{...base,states}})),['needs-you','STATE_UNKNOWN'],name);
    const missing={...base.states};delete missing[name];
    assert.deepEqual(pick(trayState({app:'ready',diagnostics:{...base,states:missing}})),['needs-you','STATE_UNKNOWN'],name+' missing');
  }
  assert.deepEqual(pick(trayState({app:'ready',diagnostics:null})),['needs-you','DIAGNOSTICS_UNAVAILABLE']);
  assert.deepEqual(pick(trayState({app:'ready',diagnostics:{states:null}})),['needs-you','DIAGNOSTICS_UNAVAILABLE']);
  assert.deepEqual(pick(trayState()),['needs-you','APP_STATE_UNKNOWN']);
});

test('the app\'s own state comes first',async()=>{
  const diagnostics=await diagnose({source:source({root:'SOURCE_UNAVAILABLE'}),manager:manager()});
  const expected={idle:['working','APP_STARTING'],starting:['working','APP_STARTING'],restarting:['working','APP_RESTARTING'],
    closing:['working','APP_CLOSING'],closed:['working','APP_CLOSING'],faulted:['needs-you','APP_STOPPED'],toString:['needs-you','APP_STATE_UNKNOWN'],other:['needs-you','APP_STATE_UNKNOWN']};
  for(const[app,answer]of Object.entries(expected))assert.deepEqual(pick(trayState({app,diagnostics})),answer,app);
  assert.deepEqual(pick(trayState({app:'starting'})),['working','APP_STARTING'],'no Diagnostics while the app starts');
  assert.deepEqual(pick(trayState({app:'ready',diagnostics})),['needs-you','EXCHANGE_FOLDER_UNREACHABLE']);
});

test('this PC\'s media loading: ready, loading, could not load, waiting for the Scheduler',async()=>{
  const games=(...states)=>states.map((state,i)=>({eventKey:'EV-'+i,state,code:null,counts:{}}));
  const loading=(list,extra={})=>({code:null,at:null,loading:false,games:list,selections:[],...extra});
  assert.deepEqual(pick(await tray({loading:loading(games('READY','WAITING','NO_MEDIA','FINISHED'))})),['ready','READY'],'waiting for the Scheduler is not this PC\'s problem');
  assert.deepEqual(pick(await tray({loading:loading(games('READY','LOADING'))})),['working','MEDIA_LOADING']);
  assert.deepEqual(pick(await tray({loading:loading(games('READY'),{loading:true})})),['working','MEDIA_LOADING']);
  assert.deepEqual(pick(await tray({loading:loading(games('LOADING','COULD_NOT_LOAD'))})),['needs-you','MEDIA_COULD_NOT_LOAD']);
  assert.deepEqual(pick(await tray({loading:loading([],{code:'LOADING_NOT_RUN'})})),['working','MEDIA_LOADING']);
  assert.deepEqual(pick(await tray({loading:loading([],{code:'LOADING_OFF'})})),['ready','READY']);
  assert.deepEqual(pick(await tray({loading:loading(games('READY'),{code:'LOAD_PAUSED'})})),['ready','READY'],'loads wait during a game');
  const paused=[{eventKey:'EV-NOW',state:'READY',code:null},{eventKey:'EV-LATER',state:'LOADING',code:'LOAD_PAUSED'}];
  assert.deepEqual(pick(await tray({loading:loading(paused,{code:'LOAD_PAUSED'}),inWindow:true})),['ready','READY'],'a later game paused during a game is not working all game long');
  assert.deepEqual(pick(await tray({loading:loading([{eventKey:'EV-NOW',state:'LOADING',code:'HELD_IN_GAME'}])})),['ready','READY'],'nor is a change that waits for the end of its own game');
  assert.deepEqual(pick(await tray({loading:loading(games('READY'),{code:'SOURCE_UNAVAILABLE'})})),['needs-you','LOADING_FAILED']);
  assert.deepEqual(pick(await tray({loading:loading(games('SOMETHING_NEW'))})),['needs-you','STATE_UNKNOWN']);
  assert.deepEqual(pick(await tray({loading:{games:null}})),['needs-you','STATE_UNKNOWN']);
});

test('one reason: the first needs-you, else the first working, in a fixed order',async()=>{
  const both=await tray({src:source({root:'SOURCE_UNAVAILABLE',approvals:{read:false,code:'APPROVAL_STORE_CORRUPT',closed:false}}),mgr:manager({preparing:true}),
    loading:{code:null,loading:true,games:[{state:'COULD_NOT_LOAD'}]}});
  assert.deepEqual(pick(both),['needs-you','EXCHANGE_FOLDER_UNREACHABLE']);
  const working=await tray({src:source({approvals:{read:false,code:'APPROVAL_NOT_READ',closed:false}}),mgr:manager({preparing:true}),loading:{code:null,loading:true,games:[]}});
  assert.deepEqual(pick(working),['working','APPROVALS_NOT_READ']);
  for(const code of TRAY_NEEDS_YOU_CODES)assert.equal(TRAY_WORKING_CODES.includes(code),false,code);
});

test('a dead event (renderer past its restart limit) needs you; a game on is told for Quit',async()=>{
  const dead=manager({active:{cleanup:'open',runtime:runtime({state:'waiting',ready:false,restartsExhausted:true,preparing:false})}});
  const answer=await tray({mgr:dead});
  assert.deepEqual({...answer},{state:'needs-you',code:'RENDERER_STOPPED',gameOn:true});
  // One output of several gave up while the others play on: never "Nothing needs you".
  const outputs=gaveUp=>manager({active:{cleanup:'open',runtime:{...runtime(),outputs:[{number:1,empty:false,gaveUp:false},{number:2,empty:false,gaveUp},{number:3,empty:true,gaveUp:false}]}}});
  assert.deepEqual(pick(await tray({mgr:outputs(true)})),['needs-you','OUTPUT_STOPPED']);
  assert.deepEqual(pick(await tray({mgr:outputs(false)})),pick(await tray({mgr:manager({active:{cleanup:'open',runtime:runtime()}})})));
  const live=manager({active:{cleanup:'open',runtime:runtime()}});
  assert.equal((await tray({mgr:live})).gameOn,true,'an active event is a game on');
  assert.equal((await tray({inWindow:true})).gameOn,true,'a game in its window is a game on');
  assert.equal((await tray()).gameOn,false);
  assert.equal((await tray({mgr:manager({active:{cleanup:'closing',runtime:runtime()}})})).gameOn,false,'an event closing is not');
  assert.equal(trayState({app:'restarting',inWindow:true}).gameOn,true,'told while the app restarts too');
  assert.equal(gameIsOn(),false);assert.equal(gameIsOn({inWindow:'yes'}),false);
});

test('the answer holds only the state, one fixed code and whether a game is on',async()=>{
  const answer=await tray({src:source({root:()=>{throw Error('C:\\private\\folder');}})});
  assert.deepEqual(Object.keys(answer),['state','code','gameOn']);
  assert.equal(Object.isFrozen(answer),true);
  assert.ok(TRAY_CODES.includes(answer.code));
  assert.doesNotMatch(JSON.stringify(answer),/private/);
});
