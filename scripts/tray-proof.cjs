'use strict';
// Q-134 (part 3a of Q-123): the steps the Windows bench job runs on the
// extracted ZIP's tray program (app\build\windows\PiRaiders.Tray.exe), kept
// apart from the Windows side (scripts/smoke-windows-tray.cjs) so Linux tests
// run the same checks over stand-ins. Hosted Windows CI only: not the stadium
// PC, not a signed-in desktop an operator sees.
//
// Steps, in order, each a fixed code when it fails:
//   CONTROL       the window check sees a real (hidden) console window of a
//                 process started for it, so a zero below means something
//                 (WINDOW_CHECK_BLIND otherwise)
//   START         the tray program started with --no-browser
//   ANSWERS       the app answers its tray state (GET /game-day/internal/tray-state)
//   NO_WINDOW     no process the tray started has a console window or a
//                 visible window, the tray program included
//   SECOND_START  a second start (--no-browser) ends with 3 and starts no
//                 second app
//   KILLED        the app's process is killed: a new one starts by itself and
//                 answers, and nothing of the killed one is left
//   RESTART       --restart (what the menu's Restart does): a new app answers,
//                 nothing of the old one is left
//   QUIT          --quit (what the menu's Quit does): the tray program ends
//                 with 0, nothing it started is left, the app's port is free
//   NOT_RUNNING   --quit again ends with 4: nothing runs
//   LAUNCHER      (Q-135) Launch-PiRaiders.cmd --no-browser ends at once with
//                 0, having started the tray program; the app answers; nothing
//                 the tray started has a console window; the entry again ends
//                 with 0 and starts no second tray or app; --quit leaves
//                 nothing and frees the port
//   SHORTCUT      (Q-135) in a temporary Startup folder, a shortcut to this
//                 folder's Launch-PiRaiders.cmd (as Setup wrote it before the
//                 icon) reads as old; Setup replaces it without asking; read
//                 back through the shell, it runs the tray program with
//                 --at-sign-in
// Only fixed words, codes, counts and milliseconds are kept.
//
// `ops` (all async unless said):
//   control()            -> {consoleWindows}: the check's own positive control
//   start(args)          -> {pid, exited: Promise<exit code>}: the tray program
//   run(args)            -> exit code of a second start (bounded)
//   trayState()          -> 'ready' | 'working' | 'needs-you' | null (no answer)
//   tree(pid)            -> [{pid, parent, image, creation}] the process and its
//                           descendants; image is the file name in lower case
//   windows(pid)         -> {console, consoleVisible, visible} for one process
//   left(tree)           -> how many of those processes still run
//   kill(pid)            ends one process
//   portFree()           -> whether the app's port is free
//   launch(args)         -> exit code of Launch-PiRaiders.cmd (bounded)
//   trays()              -> [{pid, creation}] this extraction's running tray programs
//   shortcut()           -> {before, change, after, asked, target ('tray' or
//                           'other'), arguments}: the old shortcut replaced by Setup
//   now() -> ms, sleep(ms)
const TRAY_STEPS=Object.freeze(['CONTROL','START','ANSWERS','NO_WINDOW','SECOND_START','KILLED','RESTART','QUIT','NOT_RUNNING','LAUNCHER','SHORTCUT']);
const ASKED_EXIT=3,NOT_RUNNING_EXIT=4;
const BOUNDS=Object.freeze({answer:120000,gone:30000,quit:60000,poll:1000,launch:15000});
const STATES=new Set(['ready','working','needs-you']);

function fail(code,extra){throw Object.assign(Error(code),{code},extra);}

// Q-140: an error from an op names the op (failedOp, e.g. TREE) and its kind
// (errorKind, e.g. SYNTAX_ERROR) in fixed words, never its message (it could
// hold a path); one with no code gets OP_FAILED instead of UNEXPECTED.
const KINDS=new Set(['Error','TypeError','RangeError','SyntaxError','ReferenceError','AggregateError']);
const fixedName=name=>name.replace(/([a-z0-9])([A-Z])/g,'$1_$2').toUpperCase();
function opError(name,thrown){
  const error=thrown instanceof Error?thrown:Error('OP_FAILED');
  if(error.failedOp===undefined){
    error.failedOp=fixedName(name);
    error.errorKind=thrown instanceof Error&&KINDS.has(thrown.name)?fixedName(thrown.name):'OTHER';
  }
  if(!error.code)error.code='OP_FAILED';
  return error;
}
function namedOps(ops,names){
  return Object.fromEntries(names.map(name=>[name,(...args)=>{
    let result;
    try{result=ops[name](...args);}catch(error){throw opError(name,error);}
    return result&&typeof result.then==='function'?result.then(value=>value,error=>{throw opError(name,error);}):result;
  }]));
}

async function proveTray(ops,{bounds:given={}}={}){
  const need=['control','start','run','trayState','tree','windows','left','kill','portFree','launch','trays','shortcut','now','sleep'];
  if(!ops||need.some(name=>typeof ops[name]!=='function'))fail('PROOF_OPTIONS_INVALID');
  ops=namedOps(ops,need);
  const bounds={...BOUNDS,...given},steps=[];let tray=null,step=null,started;
  // ADR: docs/adr/tray-proof-tree.md
  const readTree=async pid=>{
    const end=ops.now()+bounds.gone;
    for(;;){
      try{return await ops.tree(pid);}catch(error){if(!error||error.incomplete!==true)throw error;if(ops.now()>=end){error.code='TREE_INCOMPLETE';throw error;}}
      await ops.sleep(bounds.poll);
    }
  };
  const until=async(check,code,ms)=>{
    const end=ops.now()+ms;let last;
    for(;;){last=await check();if(last)return last;if(ops.now()>=end)fail(code);await ops.sleep(bounds.poll);}
  };
  // The app is the tray's node.exe child; one at a time.
  const launchers=list=>list.filter(p=>p.parent===tray.pid&&p.image==='node.exe');
  // Every process in a tree with a console window or a visible window.
  const shown=async list=>{let consoleWindows=0,visible=0;for(const p of list){const w=await ops.windows(p.pid);consoleWindows+=w.console;visible+=w.visible;}return{consoleWindows,visible};};
  const launcher=async()=>{const list=launchers(await readTree(tray.pid));return list.length===1?list[0]:null;};
  const answers=async()=>{const state=await ops.trayState();return STATES.has(state)?state:null;};
  const begin=name=>{step=name;started=ops.now();};
  const done=(counts={})=>{steps.push({step,ms:Math.max(0,Math.round(ops.now()-started)),...counts});};
  // A new app (another process than `old`) answers and nothing of `old`'s tree is left.
  const replaced=async(old,oldTree,code)=>{
    const next=await until(async()=>{const l=await launcher();return l&&(l.pid!==old.pid||l.creation!==old.creation)?l:null;},code,bounds.answer);
    await until(answers,code,bounds.answer);
    await until(async()=>await ops.left(oldTree)===0,'OLD_APP_LEFT',bounds.gone);
    return next;
  };
  try{
    begin('CONTROL');
    const control=await ops.control();
    if(!control||!(control.consoleWindows>=1))fail('WINDOW_CHECK_BLIND');
    done({consoleWindows:control.consoleWindows});

    begin('START');
    tray=await ops.start(['--no-browser']);
    if(!tray||!Number.isSafeInteger(tray.pid)||!tray.exited)fail('TRAY_NOT_STARTED');
    done();

    begin('ANSWERS');
    const first=await until(answers,'APP_DID_NOT_ANSWER',bounds.answer);
    let app=await until(launcher,'APP_NOT_FOUND',bounds.answer);
    done({state:first});

    begin('NO_WINDOW');
    const tree=await readTree(tray.pid);
    const {consoleWindows,visible}=await shown(tree);
    if(consoleWindows)fail('CONSOLE_WINDOW_SHOWN',{count:consoleWindows});
    if(visible)fail('WINDOW_SHOWN',{count:visible});
    done({processes:tree.length,consoleWindows,visible});

    begin('SECOND_START');
    const second=await ops.run(['--no-browser']);
    if(second!==ASKED_EXIT)fail('SECOND_START_UNEXPECTED',{exitCode:second});
    const after=launchers(await readTree(tray.pid));
    if(after.length!==1||after[0].pid!==app.pid||after[0].creation!==app.creation)fail('SECOND_APP_STARTED');
    done({exitCode:second});

    begin('KILLED');
    let oldTree=(await readTree(tray.pid)).filter(p=>p.pid!==tray.pid);
    await ops.kill(app.pid);
    app=await replaced(app,oldTree,'APP_NOT_RESTARTED');
    done({processes:oldTree.length});

    begin('RESTART');
    oldTree=(await readTree(tray.pid)).filter(p=>p.pid!==tray.pid);
    const restart=await ops.run(['--restart']);
    if(restart!==ASKED_EXIT)fail('RESTART_UNEXPECTED',{exitCode:restart});
    app=await replaced(app,oldTree,'APP_NOT_RESTARTED');
    done({processes:oldTree.length});

    begin('QUIT');
    const all=await readTree(tray.pid);
    const quit=await ops.run(['--quit']);
    if(quit!==ASKED_EXIT)fail('QUIT_UNEXPECTED',{exitCode:quit});
    let timer;
    const exitCode=await Promise.race([tray.exited,new Promise(resolve=>{timer=setTimeout(()=>resolve(null),bounds.quit);})]);
    clearTimeout(timer);
    if(exitCode===null)fail('TRAY_DID_NOT_QUIT');
    if(exitCode!==0)fail('TRAY_QUIT_EXIT',{exitCode});
    tray.ended=true;
    await until(async()=>await ops.left(all)===0,'QUIT_LEFT_PROCESSES',bounds.gone);
    if(!(await ops.portFree()))fail('APP_PORT_STILL_BUSY');
    done({processes:all.length});

    begin('NOT_RUNNING');
    const again=await ops.run(['--quit']);
    if(again!==NOT_RUNNING_EXIT)fail('NOT_RUNNING_UNEXPECTED',{exitCode:again});
    done();

    // Q-135: the entry starts the tray program and ends at once.
    begin('LAUNCHER');
    const entered=ops.now(),entry=await ops.launch(['--no-browser']),entryMs=Math.round(ops.now()-entered);
    if(entry!==0)fail('LAUNCHER_EXIT',{exitCode:entry});
    if(entryMs>bounds.launch)fail('LAUNCHER_DID_NOT_END',{ms:entryMs});
    const found=await until(async()=>{const list=await ops.trays();return list.length===1?list[0]:null;},'LAUNCHER_NO_TRAY',bounds.answer);
    tray={pid:found.pid,exited:null};
    await until(answers,'APP_DID_NOT_ANSWER',bounds.answer);
    app=await until(launcher,'APP_NOT_FOUND',bounds.answer);
    const entryTree=await readTree(tray.pid),entryShown=await shown(entryTree);
    if(entryShown.consoleWindows)fail('CONSOLE_WINDOW_SHOWN',{count:entryShown.consoleWindows});
    if(entryShown.visible)fail('WINDOW_SHOWN',{count:entryShown.visible});
    const reentry=await ops.launch(['--no-browser']);
    if(reentry!==0)fail('LAUNCHER_EXIT',{exitCode:reentry});
    await ops.sleep(bounds.poll*2);
    const traysAfter=await ops.trays(),appsAfter=launchers(await readTree(tray.pid));
    if(traysAfter.length!==1||traysAfter[0].pid!==found.pid)fail('SECOND_TRAY_STARTED');
    if(appsAfter.length!==1||appsAfter[0].pid!==app.pid||appsAfter[0].creation!==app.creation)fail('SECOND_APP_STARTED');
    const entryAll=await readTree(tray.pid);
    const entryQuit=await ops.run(['--quit']);
    if(entryQuit!==ASKED_EXIT)fail('QUIT_UNEXPECTED',{exitCode:entryQuit});
    await until(async()=>(await ops.trays()).length===0&&await ops.left(entryAll)===0,'QUIT_LEFT_PROCESSES',bounds.gone);
    tray.ended=true;
    if(!(await ops.portFree()))fail('APP_PORT_STILL_BUSY');
    done({entryMs,processes:entryTree.length,consoleWindows:entryShown.consoleWindows,visible:entryShown.visible});

    begin('SHORTCUT');
    const link=await ops.shortcut();
    if(!link||link.before!=='old')fail('OLD_SHORTCUT_NOT_SEEN',{state:link&&typeof link.before==='string'?link.before:null});
    if(link.asked)fail('OLD_SHORTCUT_ASKED');
    if(link.change!=='replaced'||link.after!=='on')fail('OLD_SHORTCUT_NOT_REPLACED');
    if(link.target!=='tray'||link.arguments!=='--at-sign-in')fail('SHORTCUT_NOT_TRAY');
    done({before:link.before,change:link.change,after:link.after});
    return Object.freeze({event:'windows-tray-proof-passed',steps});
  }catch(error){
    if(!error.code)error.code='UNEXPECTED';
    error.failedStep=step;error.steps=steps;
    throw error;
  }finally{
    if(tray&&!tray.ended){try{await ops.kill(tray.pid);}catch{}}
    // A tray the entry started that the proof never took up (LAUNCHER failed early).
    if(step==='LAUNCHER'){try{for(const t of await ops.trays())await ops.kill(t.pid);}catch{}}
  }
}

module.exports={proveTray,TRAY_STEPS,TRAY_BOUNDS:BOUNDS,ASKED_EXIT,NOT_RUNNING_EXIT};
