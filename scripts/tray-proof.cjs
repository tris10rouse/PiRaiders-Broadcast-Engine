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
//   now() -> ms, sleep(ms)
const TRAY_STEPS=Object.freeze(['CONTROL','START','ANSWERS','NO_WINDOW','SECOND_START','KILLED','RESTART','QUIT','NOT_RUNNING']);
const ASKED_EXIT=3,NOT_RUNNING_EXIT=4;
const BOUNDS=Object.freeze({answer:120000,gone:30000,quit:60000,poll:1000});
const STATES=new Set(['ready','working','needs-you']);

function fail(code,extra){throw Object.assign(Error(code),{code},extra);}

async function proveTray(ops,{bounds:given={}}={}){
  const need=['control','start','run','trayState','tree','windows','left','kill','portFree','now','sleep'];
  if(!ops||need.some(name=>typeof ops[name]!=='function'))fail('PROOF_OPTIONS_INVALID');
  const bounds={...BOUNDS,...given},steps=[];let tray=null,step=null,started;
  const until=async(check,code,ms)=>{
    const end=ops.now()+ms;let last;
    for(;;){last=await check();if(last)return last;if(ops.now()>=end)fail(code);await ops.sleep(bounds.poll);}
  };
  // The app is the tray's node.exe child; one at a time.
  const launchers=list=>list.filter(p=>p.parent===tray.pid&&p.image==='node.exe');
  const launcher=async()=>{const list=launchers(await ops.tree(tray.pid));return list.length===1?list[0]:null;};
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
    const tree=await ops.tree(tray.pid);
    let consoleWindows=0,visible=0;
    for(const p of tree){const w=await ops.windows(p.pid);consoleWindows+=w.console;visible+=w.visible;}
    if(consoleWindows)fail('CONSOLE_WINDOW_SHOWN',{count:consoleWindows});
    if(visible)fail('WINDOW_SHOWN',{count:visible});
    done({processes:tree.length,consoleWindows,visible});

    begin('SECOND_START');
    const second=await ops.run(['--no-browser']);
    if(second!==ASKED_EXIT)fail('SECOND_START_UNEXPECTED',{exitCode:second});
    const after=launchers(await ops.tree(tray.pid));
    if(after.length!==1||after[0].pid!==app.pid||after[0].creation!==app.creation)fail('SECOND_APP_STARTED');
    done({exitCode:second});

    begin('KILLED');
    let oldTree=(await ops.tree(tray.pid)).filter(p=>p.pid!==tray.pid);
    await ops.kill(app.pid);
    app=await replaced(app,oldTree,'APP_NOT_RESTARTED');
    done({processes:oldTree.length});

    begin('RESTART');
    oldTree=(await ops.tree(tray.pid)).filter(p=>p.pid!==tray.pid);
    const restart=await ops.run(['--restart']);
    if(restart!==ASKED_EXIT)fail('RESTART_UNEXPECTED',{exitCode:restart});
    app=await replaced(app,oldTree,'APP_NOT_RESTARTED');
    done({processes:oldTree.length});

    begin('QUIT');
    const all=await ops.tree(tray.pid);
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
    return Object.freeze({event:'windows-tray-proof-passed',steps});
  }catch(error){
    if(!error.code)error.code='UNEXPECTED';
    error.failedStep=step;error.steps=steps;
    throw error;
  }finally{
    if(tray&&!tray.ended){try{await ops.kill(tray.pid);}catch{}}
  }
}

module.exports={proveTray,TRAY_STEPS,TRAY_BOUNDS:BOUNDS,ASKED_EXIT,NOT_RUNNING_EXIT};
