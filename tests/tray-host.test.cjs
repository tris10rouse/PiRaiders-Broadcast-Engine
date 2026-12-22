'use strict';
// Q-134 (part 3a of Q-123, Q-086): the icon by the clock. The tray program
// (native/windows/Tray.cs) is Windows-only and is proved on hosted Windows by
// the bench job (scripts/tray-proof.cjs); here: the app's side of the tray's
// pipe, the tray program's fixed choices read from its source, and the
// proof's steps over stand-ins. Nothing here is a Windows claim.
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),fsp=require('node:fs/promises'),path=require('node:path'),os=require('node:os');
const {EventEmitter}=require('node:events');
const {spawn,execFileSync}=require('node:child_process');
const {bindStdinEnd}=require('../scripts/lib/shutdown-signals.cjs');
const {appArguments,main}=require('../scripts/piraiders-app.cjs');
const ROOT=path.resolve(__dirname,'..');
const read=relative=>fs.readFileSync(path.join(ROOT,relative),'utf8').replace(/\r\n/g,'\n');

test('--with-tray is accepted once and only says the app closes with the tray\'s pipe',()=>{
  assert.deepEqual({...appArguments(['--no-browser','--with-tray'])},{file:null,browser:false,atSignIn:false,withTray:true});
  assert.deepEqual({...appArguments([])},{file:null,browser:true,atSignIn:false,withTray:false});
  assert.throws(()=>appArguments(['--with-tray','--with-tray']),{code:'APP_OPTIONS_INVALID'});
});

test('a bound entry closes what it owns when its stdin ends, once; with no stdin nothing is bound',()=>{
  const stdin=Object.assign(new EventEmitter(),{resumed:0,unrefs:0,resume(){this.resumed++;return this;},unref(){this.unrefs++;return this;}}),target=Object.assign(new EventEmitter(),{stdin});
  let calls=0;
  assert.equal(bindStdinEnd(target,()=>{calls++;}),true);
  assert.equal(stdin.resumed,1,'the pipe is read, so its end is seen');
  assert.equal(stdin.unrefs,1,'the pipe never keeps the entry alive');
  stdin.emit('data',Buffer.from('anything'));assert.equal(calls,0,'bytes on the pipe are ignored');
  stdin.emit('end');stdin.emit('close');stdin.emit('error',Error('x'));
  assert.equal(calls,1);
  assert.equal(bindStdinEnd(new EventEmitter(),()=>{}),false);
  assert.throws(()=>bindStdinEnd(target,null));
});

function standIn(){
  return class extends EventEmitter{
    constructor(settings){super();this.settings=settings;this.closed=0;standIn.last=this;}
    async start(){return{browserOpened:false};}
    async close(){this.closed++;}
  };
}
const settings={url:'http://127.0.0.1:5656/game-day',port:5656,remote:{allowedAddresses:[],loginSet:false}};
const quiet={log(){},error(){}};
function fakeProcess(){
  const stdin=Object.assign(new EventEmitter(),{resume(){return this;}});
  return Object.assign(new EventEmitter(),{stdin});
}

test('the app entry started by the tray (--with-tray) closes when the tray\'s pipe ends; without it the pipe is not read',async t=>{
  const appRoot=fs.mkdtempSync(path.join(os.tmpdir(),'tray-app-'));t.after(()=>fs.rmSync(appRoot,{recursive:true,force:true}));
  const tray=fakeProcess();
  await main({argv:['--no-browser','--with-tray'],appRoot,process:tray,out:quiet,load:async()=>settings,Launcher:standIn(),interfaces:()=>({}),jobHost(){}});
  const app=standIn.last;assert.equal(app.closed,0);
  tray.stdin.emit('end');await new Promise(resolve=>setImmediate(resolve));
  assert.equal(app.closed,1);
  const plain=fakeProcess();
  await main({argv:['--no-browser'],appRoot,process:plain,out:quiet,load:async()=>settings,Launcher:standIn(),interfaces:()=>({}),jobHost(){}});
  assert.equal(plain.stdin.listenerCount('end'),0);
  plain.stdin.emit('end');await new Promise(resolve=>setImmediate(resolve));
  assert.equal(standIn.last.closed,0);
});

test('a real entry bound to its stdin closes when its parent closes the pipe, and when its parent is killed',async t=>{
  const dir=await fsp.mkdtemp(path.join(os.tmpdir(),'PiRaiders tray pipe '));t.after(()=>fsp.rm(dir,{recursive:true,force:true}));
  const child=path.join(dir,'child.cjs');
  await fsp.writeFile(child,`const {bindStdinEnd}=require(${JSON.stringify(path.join(ROOT,'scripts','lib','shutdown-signals.cjs'))});
const keep=setInterval(()=>{},1000);
bindStdinEnd(process,()=>{require('node:fs').writeFileSync(process.argv[2],'closed');clearInterval(keep);});
process.stdout.write('ready\\n');`);
  const run=async marker=>{const c=spawn(process.execPath,[child,marker],{stdio:['pipe','pipe','ignore']});await new Promise(resolve=>c.stdout.once('data',resolve));return c;};
  const ended=c=>new Promise(resolve=>{if(c.exitCode!==null)resolve(c.exitCode);else c.once('exit',code=>resolve(code));});
  const first=await run(path.join(dir,'first'));first.stdin.end();
  assert.equal(await ended(first),0,'nothing else keeps it running');
  assert.equal(await fsp.readFile(path.join(dir,'first'),'utf8'),'closed');
  // A middle process holds the pipe and is killed: the pipe ends with it.
  const middle=path.join(dir,'middle.cjs');
  await fsp.writeFile(middle,`const c=require('node:child_process').spawn(process.execPath,[${JSON.stringify(child)},${JSON.stringify(path.join(dir,'second'))}],{stdio:['pipe','pipe','ignore']});
c.stdout.once('data',()=>process.stdout.write(String(c.pid)+'\\n'));setInterval(()=>{},1000);`);
  const m=spawn(process.execPath,[middle],{stdio:['ignore','pipe','ignore']});
  const pid=await new Promise(resolve=>m.stdout.once('data',d=>resolve(Number(String(d).trim()))));
  m.kill('SIGKILL');
  const alive=p=>{try{process.kill(p,0);return true;}catch{return false;}};
  const end=Date.now()+10000;while(alive(pid)&&Date.now()<end)await new Promise(r=>setTimeout(r,50));
  assert.equal(alive(pid),false);
  // On hosted Windows (#248, the first push) the child ended after the hard
  // kill without its shutdown having run, as with the parent channel
  // (tests/bench-test.test.cjs): there the tray's kill-on-close job is what
  // ends the app's processes when the tray itself ends.
  if(process.platform!=='win32')assert.equal(await fsp.readFile(path.join(dir,'second'),'utf8'),'closed','it closed through its shutdown');
  // The real app entry binds it beside the shutdown signals, only with --with-tray.
  assert.match(read('scripts/piraiders-app.cjs'),/if \(launchArgs\.withTray\) bindStdinEnd\(process, shutdown\);/);
});

// #248 review: the app also shuts itself down (a fault) while the tray still
// holds the pipe open. It must then exit, so the tray's watcher sees it end and
// starts it again; a read pipe that kept it alive would leave it running idle.
test('a real entry bound to its stdin exits after closing itself while its parent still holds the pipe',async t=>{
  const dir=await fsp.mkdtemp(path.join(os.tmpdir(),'PiRaiders tray self '));t.after(()=>fsp.rm(dir,{recursive:true,force:true}));
  const child=path.join(dir,'child.cjs');
  await fsp.writeFile(child,`const {bindStdinEnd}=require(${JSON.stringify(path.join(ROOT,'scripts','lib','shutdown-signals.cjs'))});
const keep=setInterval(()=>{},1000);
bindStdinEnd(process,()=>{});
process.stdout.write('ready\\n');
setTimeout(()=>clearInterval(keep),50);`);
  const c=spawn(process.execPath,[child],{stdio:['pipe','pipe','ignore']});t.after(()=>{if(c.exitCode===null&&c.signalCode===null)c.kill('SIGKILL');});
  await new Promise(resolve=>c.stdout.once('data',resolve));
  const code=await new Promise(resolve=>{const timer=setTimeout(()=>resolve('still running'),10000);c.once('exit',value=>{clearTimeout(timer);resolve(value);});});
  assert.equal(code,0,'it ended with the pipe still open');
  assert.equal(c.stdin.writableEnded,false,'the parent never ended the pipe');
});

test('the tray program: window-less, starts the app with no window and with --with-tray, the courier\'s waits, fixed menu',()=>{
  const source=read('native/windows/Tray.cs'),build=read('scripts/build-tray.cjs');
  assert.match(build,/'\/target:winexe'/,'a Windows program, not a console program');
  assert.match(build,/System\.Windows\.Forms\.dll/);
  assert.match(source,/CreateNoWindow = true/);
  assert.match(source,/"--no-browser"/);assert.match(source,/"--with-tray"/);
  assert.match(source,/\{ 1000, 2000, 5000, 10000, 30000, 60000 \}/,'the courier\'s growing waits');
  assert.match(source,/RanLongEnoughMs = 60000/);
  assert.match(source,/KillOnJobClose = 0x00002000/);
  assert.match(source,/\/game-day\/internal\/tray-state/);
  assert.match(source,/\.Proxy = null/,'the local route is never sent through a proxy');
  for(const item of ['"Open Game Day"','"Diagnose"','"Update now"','"Restart"','"Quit"'])assert.ok(source.includes(item),item);
  assert.match(source,/"#diagnostics-section"/);
  assert.doesNotMatch(source,/Console\./,'prints nothing');
  // Its one window of its own is Q-124's question, shown only from the menu's Quit.
  assert.equal(source.match(/MessageBox\.Show\(/g).length,1);
  assert.equal(source.match(/\bAsk\(/g).length,3,'defined once, called by Quit and by Update now');
  // Shipped in the ZIP beside the job host, built from tracked source.
  const bundle=read('scripts/lib/windows-bundle.cjs');
  assert.match(bundle,/'native\/windows\/Tray\.cs', 'scripts\/build-tray\.cjs'/);
  assert.match(bundle,/copyFile\(root, 'build\/windows\/PiRaiders\.Tray\.exe', bundle, 'app\/build\/windows\/PiRaiders\.Tray\.exe'\);/);
  // A published release carries it as one of the compiled helpers (searched, never refused as unexpected).
  assert.ok(require('../scripts/lib/release-privacy.cjs').COMPILED.has('app/build/windows/PiRaiders.Tray.exe'));
});

// Q-124: Quit from the menu while a game is on asks first; No changes nothing.
// The tray program is Windows-only: its fixed choices are read from its source.
function method(source,name){
  const start=source.indexOf('    private '+(name==='Ask'?'static DialogResult ':'void ')+name+'(');
  assert.ok(start>=0,name);const end=source.indexOf('\n    }\n',start);assert.ok(end>start,name);
  return source.slice(start,end+6);
}
test('Q-124: the menu\'s Quit asks "A game is on. Quit PiRaiders anyway?" while a game is on; No returns before anything stops',()=>{
  const source=read('native/windows/Tray.cs');
  assert.match(source,/internal const string QuitQuestion = "A game is on\. Quit PiRaiders anyway\?";/);
  assert.match(source,/menu\.Items\.Add\("Quit", null, delegate \{ AskQuit\(\); \}\);/,'the menu item asks; it does not quit straight away');
  const ask=method(source,'AskQuit');
  // Only while a game is on; anything but Yes returns before Quit, so the app keeps running.
  assert.match(ask,/if \(gameOn\)\n\s+\{[\s\S]*answer = Ask\(QuitQuestion\);[\s\S]*if \(answer != DialogResult\.Yes\) return;\n\s+\}\n\s+Quit\(\);\n\s+\}$/);
  assert.equal(ask.match(/Quit\(\);/g).length,1,'one Quit, after the question');
  assert.doesNotMatch(ask,/Stop\(|Finish\(|quitting = true/,'the question changes nothing before Yes');
  assert.match(ask,/if \(quitting \|\| asking\) return;/,'one question at a time');
  // No is the default button: Enter or a stray click on the default does not quit.
  assert.match(method(source,'Ask'),/MessageBox\.Show\(owner, question, "PiRaiders", MessageBoxButtons\.YesNo, MessageBoxIcon\.Warning, MessageBoxDefaultButton\.Button2\)/);
  // gameOn comes from the tray-state answer the icon already reads, and is kept only from a whole answer.
  assert.match(source,/new Regex\("\\"gameOn\\":\(true\|false\)\[,\}\]"\)/);
  assert.match(source,/if \(!state\.Success \|\| !on\.Success\) return null;\n\s+gameOn = on\.Groups\[1\]\.Value == "true";/);
  assert.match(source,/else \{ polled = state; gameOn = on; updateLine = line; updateMode = mode; pollFailures = 0; \}/);
  // A second start's --quit and Windows signing out never ask (nobody to answer).
  assert.match(source,/if \(which == 3\) Post\(delegate \{ Quit\(\); \}\);/);
  assert.match(source,/SessionEnding \+= delegate \{ Post\(delegate \{ Quit\(\); \}\); \};/);
  // The words the tray asks with are the route's: gameOn is the tray state's own field.
  const {trayState}=require('../scripts/lib/tray-state.cjs');
  assert.equal(trayState({app:'ready',diagnostics:null,inWindow:true}).gameOn,true);
  assert.equal(trayState({app:'ready',diagnostics:null}).gameOn,false);
});

test('Q-157: the menu\'s Update now presses the look over 127.0.0.1, asks only near a game, and a yes presses again with confirmed',()=>{
  const source=read('native/windows/Tray.cs');
  assert.match(source,/menu\.Items\.Add\("Update now", null, delegate \{ UpdateNow\(false\); \}\);/);
  assert.match(source,/internal const string UpdateQuestion = "A game starts within 2 hours\. Update PiRaiders now anyway\?";/);
  const press=method(source,'UpdateNow');
  assert.match(press,/if \(quitting \|\| stopping \|\| asking \|\| updating\) return;/,'one press at a time, never while closing');
  assert.match(press,/Background\(delegate/,'the press never blocks the menu');
  const answered=method(source,'Updated');
  assert.match(answered,/if \(code == "UPDATE_ASK_GAME_SOON" && !confirmed\)\n\s+\{[\s\S]*answer = Ask\(UpdateQuestion\);[\s\S]*if \(answer == DialogResult\.Yes\) UpdateNow\(true\);\n\s+return;\n\s+\}/);
  assert.equal(answered.match(/UpdateNow\(true\)/g).length,1,'only a Yes presses again with confirmed');
  const post=source.slice(source.indexOf('    private static string PressUpdate('),source.indexOf('    private static string ReadCode('));
  assert.match(post,/"\/game-day\/internal\/update-now"/);
  assert.match(post,/string origin = "http:\/\/127\.0\.0\.1:" \+ address\.Port;/);
  assert.match(post,/request\.Headers\["Origin"\] = origin;/,'the route refuses a POST without its exact Origin');
  assert.match(post,/request\.Proxy = null;/);
  assert.match(post,/confirmed \? "\{\\"confirmed\\":true\}" : "\{\\"confirmed\\":false\}"/);
  assert.match(source,/private const int UpdateWaitMs = 30000;/);
  const {UPDATE_NOW_WAIT_MS}=require('../scripts/lib/game-day-web.cjs');
  assert.ok(UPDATE_NOW_WAIT_MS<30000,'the route answers before the tray stops waiting');
});

test('Q-157: the tray tells the same words for each answer as Settings › Updates does',()=>{
  const tray=read('native/windows/Tray.cs'),W=require('../static/js/piraiders-words.js');
  const cases=Object.fromEntries([...tray.matchAll(/case "([A-Z_]+)": return "([^"]+)";/g)].map(m=>[m[1],m[2]]));
  assert.ok(Object.keys(cases).length>=8);
  // Each answer the tray words reads the same on the page. The page also words the codes
  // the tray shows as they are (tests/piraiders-words.test.cjs covers every one).
  for(const[code,text]of Object.entries(cases))if(code!=='APP_STARTING')assert.equal(W.UPDATE[code],text,code);
  assert.deepEqual(Object.keys(cases).filter(code=>!(code in W.UPDATE)),['APP_STARTING'],'the page has no starting state: it answers only once running');
  assert.match(tray,/case "UPDATE_INSTALLING": return "Updating to " \+ \(offered \?\? "the new version"\) \+ "\. PiRaiders restarts by itself when it is ready\.";/);
  assert.equal(W.update('UPDATE_INSTALLING','1.4.3'),'Updating to 1.4.3. PiRaiders restarts by itself when it is ready.');
  assert.equal(W.update('UPDATE_INSTALLING'),'Updating to the new version. PiRaiders restarts by itself when it is ready.');
  assert.match(tray,/default: return "No update now \(" \+ code \+ "\)\.";/);
  assert.doesNotMatch(W.update('UPDATE_SOMETHING_NEW'),/UPDATE_|[A-Z]{2,}_/,'a code the page does not know shows a sentence, never the code');
  assert.match(tray,/case null: return "PiRaiders did not answer\. Try again in a minute\.";/);
  assert.match(read('static/js/piraiders-settings.js'),/upd\.message = 'PiRaiders did not answer\. Try again in a minute\.';/);
  assert.match(read('views/view-settings.handlebars'),/<p id="update-ask-text" tabindex="-1">A game starts within 2 hours\. Update PiRaiders now anyway\?<\/p>/,'the page asks the tray\'s question');
});

test('Q-158: the menu\'s top lines are the route\'s update words, read by the tray\'s own pattern; none when the app does not answer',()=>{
  const tray=read('native/windows/Tray.cs');
  const pattern=tray.match(/Regex UpdateField = new Regex\("((?:[^"\\]|\\.)*)"\);/)[1].replace(/\\(.)/g,'$1');
  const field=new RegExp(pattern);
  const {updateView}=require('../scripts/lib/engine-update-words.cjs');
  const body=view=>JSON.stringify({ok:true,tray:{state:'ready',code:'READY',gameOn:false},update:view});
  const fast=updateView({code:'UPDATE_NONE',installed:'1.4.2',mode:'fast',refused:[]});
  assert.deepEqual(field.exec(body(fast)).slice(1),['Version 1.4.2 · up to date','Updates: Fast (testing)']);
  const back=updateView({code:'UPDATE_WAIT_WENT_BACK',installed:'1.4.2',offered:'1.4.3',wentBack:{from:'1.4.3',to:'1.4.2',code:'UPDATE_DID_NOT_START'}});
  assert.deepEqual(field.exec(body(back)).slice(1),['Went back to 1.4.2: the update did not start',undefined]);
  assert.equal(field.exec(body(null)),null,'no look: no line');
  assert.match(tray,/versionItem\.Enabled = false;\n\s+modeItem\.Enabled = false;\n\s+menu\.Items\.Add\(versionItem\);\n\s+menu\.Items\.Add\(modeItem\);\n\s+menu\.Items\.Add\(versionLine\);\n\s+ShowUpdate\(\);\n\s+menu\.Items\.Add\("Open Game Day"/,'two lines that cannot be clicked, above Open Game Day');
  assert.match(tray,/iconTimer\.Tick \+= delegate \{ Show\(State\(\)\); ShowUpdate\(\); \};/);
  const show=method(tray,'ShowUpdate');
  assert.match(show,/string line = pollFailures >= 3 \? null : updateLine;/,'not answering three times: the lines go');
  assert.match(show,/versionItem\.Visible = line != null;/);assert.match(show,/modeItem\.Visible = mode != null;/);
  assert.match(tray,/else \{ polled = state; gameOn = on; updateLine = line; updateMode = mode; pollFailures = 0; \}/);
});

test('the actual tray program compiles as a Windows program on Windows',{skip:process.platform!=='win32'?'Requires the Windows Framework compiler':false,timeout:60000},t=>{
  const {compileTray}=require('../scripts/build-tray.cjs');
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'PiRaiders tray '));t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
  const file=path.join(dir,'PiRaiders.Tray.exe');
  compileTray(file);
  // The PE optional header's subsystem: 2 is a Windows program (no console).
  const bytes=fs.readFileSync(file),pe=bytes.readUInt32LE(0x3c);
  assert.equal(bytes.readUInt16LE(pe+24+68),2);
  void execFileSync;
});

// A stand-in world for the tray proof: a tray program, its app (a node.exe
// child with two processes under it), the window check and a clock.
const {proveTray,TRAY_STEPS}=require('../scripts/tray-proof.cjs');
function world(faults={}){
  let clock=0,next=200,trayAlive=false,quitResolve;const live=new Map();
  const w={killed:[],ops:null};
  const add=(pid,parent,image)=>{live.set(pid,{pid,parent,image,creation:String(1000+pid)});return live.get(pid);};
  const startApp=()=>{const l=add(next++,100,'node.exe');add(next++,l.pid,'piraiders.jobhost.exe');add(next++,next-2,'node.exe');w.app=l;};
  const dropApp=keep=>{for(const p of [...live.values()])if(p.pid!==100&&p.pid!==300&&!(keep&&keep.includes(p.pid)))live.delete(p.pid);w.app=null;};
  w.ops={
    control:async()=>({consoleWindows:faults.blind?0:1}),
    start:async()=>{trayAlive=true;add(100,1,'piraiders.tray.exe');startApp();return{pid:100,exited:new Promise(resolve=>{quitResolve=resolve;})};},
    run:async args=>{
      if(!trayAlive)return 4;
      if(args[0]==='--no-browser'){if(faults.secondApp)add(next++,100,'node.exe');return 3;}
      if(args[0]==='--restart'){dropApp();startApp();if('afterRestart' in faults)w.armed=true;w.restarted=true;w.incomplete=0;return 3;}
      if(args[0]==='--quit'){const left=faults.quitLeaves?[...live.values()].find(p=>p.image==='piraiders.jobhost.exe').pid:null;dropApp(left?[left]:null);live.delete(100);live.delete(300);trayAlive=false;quitResolve(0);return 3;}
      return 2;
    },
    trayState:async()=>w.app?'ready':null,
    tree:async pid=>{w.treeCalls=(w.treeCalls||0)+1;if(faults.incompleteCalls&&faults.incompleteCalls.includes(w.treeCalls)){(w.incompleteSeen=w.incompleteSeen||[]).push(w.treeCalls);throw Object.assign(Error('PROCESS_IDENTITY_UNVERIFIED'),{incomplete:true});}if(w.armed){w.armed=false;throw faults.afterRestart;}if(w.restarted&&w.incomplete<(faults.incomplete||0)){w.incomplete++;throw Object.assign(Error('PROCESS_IDENTITY_UNVERIFIED'),{incomplete:true});}const out=[];const walk=p=>{const n=live.get(p);if(!n)return;out.push(n);for(const c of live.values())if(c.parent===p)walk(c.pid);};walk(pid);return out;},
    windows:async pid=>({console:live.get(pid)?.console||(faults.consoleOf&&live.get(pid)?.image===faults.consoleOf)?1:0,consoleVisible:0,visible:0}),
    left:async list=>list.filter(p=>live.has(p.pid)&&live.get(p.pid).creation===p.creation).length,
    kill:async pid=>{w.killed.push(pid);if(pid===100||pid===300){live.clear();trayAlive=false;return;}if(w.app&&pid===w.app.pid){dropApp();if(!faults.noRestart)startApp();}},
    portFree:async()=>!w.app,
    // Q-135: Launch-PiRaiders.cmd starts the tray (pid 300) and ends; again while it runs, it only asks it.
    launch:async()=>{w.launches=(w.launches||0)+1;if(faults.entryExit!==undefined)return faults.entryExit;
      if(!trayAlive&&!faults.entryStartsNothing){trayAlive=true;add(300,1,'piraiders.tray.exe');const l=add(next++,300,'node.exe');add(next++,l.pid,'piraiders.jobhost.exe');w.app=l;
        quitResolve=()=>{};if(faults.entryConsole)live.get(l.pid).console=1;}
      else if(trayAlive&&faults.secondTray)add(301,1,'piraiders.tray.exe');
      return 0;},
    trays:async()=>[...live.values()].filter(p=>p.image==='piraiders.tray.exe').map(p=>({pid:p.pid,creation:p.creation})),
    shortcut:async()=>({before:'old',change:faults.oldAsked?'declined':'replaced',after:faults.oldAsked?'old':'on',asked:!!faults.oldAsked,target:faults.shortcutTarget||'tray',arguments:'--at-sign-in'}),
    now:()=>clock,
    sleep:async ms=>{clock+=ms;}
  };
  return w;
}

test('the tray proof passes a tray that starts the app with no window, restarts a killed app and quits clean',async()=>{
  const w=world(),record=await proveTray(w.ops);
  assert.deepEqual(record.steps.map(s=>s.step),[...TRAY_STEPS]);
  assert.equal(record.steps.find(s=>s.step==='NO_WINDOW').processes,4);
  // Q-135: started by Launch-PiRaiders.cmd (twice: one tray, one app), and the old shortcut replaced.
  assert.equal(w.launches,2);
  assert.deepEqual(record.steps.find(s=>s.step==='SHORTCUT'),{step:'SHORTCUT',ms:0,before:'old',change:'replaced',after:'on'});
  assert.match(JSON.stringify(record),/^[^\\/]*$/,'no path in the record');
});

test('the tray proof fails on a blind window check, a console window, a second app, an app not restarted, a process left at Quit',async()=>{
  const cases=[[{blind:true},'WINDOW_CHECK_BLIND','CONTROL'],[{consoleOf:'node.exe'},'CONSOLE_WINDOW_SHOWN','NO_WINDOW'],
    [{secondApp:true},'SECOND_APP_STARTED','SECOND_START'],[{noRestart:true},'APP_NOT_RESTARTED','KILLED'],[{quitLeaves:true},'QUIT_LEFT_PROCESSES','QUIT']];
  for(const [faults,code,step] of cases){
    const w=world(faults);
    await assert.rejects(proveTray(w.ops,{bounds:{answer:5000,gone:5000}}),error=>error.code===code&&error.failedStep===step,code);
    if(step!=='CONTROL'&&step!=='QUIT')assert.ok(w.killed.includes(100),code+': the tray program is ended after a failure');
  }
});

// Q-140: #252's merge commit, Windows bench job: RESTART failed with code
// UNEXPECTED and nothing else, because an op threw an error with no code. Now
// the failure names the op and the kind of error in fixed words, never the
// message (it could hold a path).
test('an op that throws inside the tray proof is named, with the step and the kind of error, never its message',async()=>{
  const cases=[[Error('C:\\private\\path no code'),'OP_FAILED','ERROR'],[new SyntaxError('Unexpected end of JSON input'),'OP_FAILED','SYNTAX_ERROR'],
    [Object.assign(Error('busy C:\\private'),{code:'EBUSY'}),'EBUSY','ERROR'],['not an error','OP_FAILED','OTHER']];
  for(const [thrown,code,kind] of cases){
    const w=world({afterRestart:thrown});
    await assert.rejects(proveTray(w.ops,{bounds:{answer:5000,gone:5000}}),error=>{
      assert.equal(error.code,code);assert.equal(error.failedStep,'RESTART');assert.equal(error.failedOp,'TREE');assert.equal(error.errorKind,kind);
      assert.deepEqual(error.steps.map(s=>s.step),['CONTROL','START','ANSWERS','NO_WINDOW','SECOND_START','KILLED']);
      return true;
    });
    assert.ok(w.killed.includes(100),'the tray program is ended after a failure');
  }
});

// Q-140: the bench job's failure line carries the op, the kind and, for the
// process table's own identity checks (an error with no code, e.g. a process
// under the tray read with no image while it exits), its fixed reason.
test('the bench failure line names the tray op, the kind and the process identity reason, and no message',async()=>{
  const {failureLine}=require('../scripts/smoke-windows-bench.cjs');
  const {descendants}=require('../scripts/windows-process-evidence.cjs');
  let identityError;
  try{descendants([{ProcessId:100,ParentProcessId:1,ExecutablePath:'C:\\x\\tray.exe',CreationUtcTicks:'1000'},{ProcessId:200,ParentProcessId:100,ExecutablePath:null,CreationUtcTicks:'2000'}],100);}catch(error){identityError=error;}
  assert.ok(identityError&&!identityError.code,'the identity check throws with no code');
  const w=world({afterRestart:identityError});
  let failure;await proveTray(w.ops,{bounds:{answer:5000,gone:5000}}).catch(error=>{failure=error;});
  const line=failureLine(failure);
  assert.equal(line.event,'windows-bench-test-proof-failed');
  assert.equal(line.code,'OP_FAILED');assert.equal(line.failedStep,'RESTART');assert.equal(line.failedOp,'TREE');assert.equal(line.errorKind,'ERROR');
  assert.equal(line.processIdentityReason,'IMAGE_MISSING');
  assert.deepEqual(line.traySteps,['CONTROL','START','ANSWERS','NO_WINDOW','SECOND_START','KILLED']);
  const pathError=Object.assign(Error('C:\\private\\x'),{failedOp:'C:\\private',errorKind:'lower',code:'EBUSY'});
  const text=JSON.stringify(failureLine(pathError));
  assert.doesNotMatch(text,/private|PROCESS_IDENTITY/);
  assert.equal(failureLine(pathError).code,'EBUSY');assert.equal(failureLine(pathError).failedOp,null);
  assert.equal(failureLine(pathError).errorKind,null,'a kind that is not a fixed code is left out');
  const pathReason=failureLine(pathError,()=>'C:\\private\\x');
  assert.equal(pathReason.processIdentityReason,null,'a reason that is not a fixed code is left out');
  assert.doesNotMatch(JSON.stringify(pathReason),/private/);
  assert.equal(failureLine(pathError,()=>'IMAGE_MISSING').processIdentityReason,'IMAGE_MISSING');
  assert.equal(failureLine(Error('C:\\private')).code,'UNEXPECTED','an error with no code is UNEXPECTED');
  assert.equal(failureLine(Object.assign(Error('x'),{code:'not fixed'})).code,'UNEXPECTED','a code that is not fixed is UNEXPECTED');
});

test('Q-140: a tree read with a process under the tray not yet whole is read again; still not whole after the bound, TREE_INCOMPLETE',async()=>{
  const w=world({incomplete:3}),record=await proveTray(w.ops,{bounds:{answer:5000,gone:5000}});
  assert.deepEqual(record.steps.map(s=>s.step),[...TRAY_STEPS]);
  assert.equal(w.incomplete,3);
  const stuck=world({incomplete:Infinity});
  await assert.rejects(proveTray(stuck.ops,{bounds:{answer:20000,gone:3000}}),error=>{
    assert.equal(error.code,'TREE_INCOMPLETE');assert.equal(error.failedStep,'RESTART');assert.equal(error.failedOp,'TREE');
    assert.deepEqual(error.steps.map(s=>s.step),['CONTROL','START','ANSWERS','NO_WINDOW','SECOND_START','KILLED']);
    return true;
  });
  assert.equal(stuck.incomplete,4,'bounded by gone, the read at the bound included and none after it');
  assert.ok(stuck.killed.includes(100),'the tray program is ended after a failure');
});

test('Q-140: a process not yet whole at any one tree read of any step is read again, and the proof passes',async()=>{
  const plain=world();await proveTray(plain.ops);
  const reads=plain.treeCalls;
  assert.ok(reads>=10,'every step reads the tree');
  for(let call=1;call<=reads;call++){
    const w=world({incompleteCalls:[call]});
    const record=await proveTray(w.ops,{bounds:{answer:5000,gone:5000}}).catch(error=>assert.fail('read '+call+' of '+reads+': '+error.code+' at '+error.failedStep));
    assert.deepEqual(record.steps.map(s=>s.step),[...TRAY_STEPS],'read '+call);
    assert.deepEqual(w.incompleteSeen,[call]);
    assert.equal(w.treeCalls,reads+1,'read '+call+' was read once more');
  }
});

test('Q-140: the Windows tray ops read the tree through trayTree over the process table',async t=>{
  const evidence=require('../scripts/windows-process-evidence.cjs'),file=require.resolve('../scripts/smoke-windows-tray.cjs');
  const tray={ProcessId:100,ParentProcessId:1,ExecutablePath:'C:\\x\\PiRaiders.Tray.exe',CreationUtcTicks:'1000'};
  const app={ProcessId:200,ParentProcessId:100,ExecutablePath:'C:\\x\\node.exe',CreationUtcTicks:'2000'};
  let rows=[tray,app];
  const original=evidence.processTable,cached=require.cache[file];
  evidence.processTable=()=>rows;delete require.cache[file];
  let fresh;
  try{fresh=require(file);}finally{evidence.processTable=original;delete require.cache[file];if(cached)require.cache[file]=cached;}
  const {tree}=fresh.windowsTrayOps({root:path.join(os.tmpdir(),'no such root'),port:1});
  assert.deepEqual((await tree(100)).map(p=>[p.pid,p.parent,p.image,p.creation]),[[100,1,'piraiders.tray.exe','1000'],[200,100,'node.exe','2000']]);
  rows=[tray,{...app,ExecutablePath:null}];
  await assert.rejects(tree(100),error=>error.incomplete===true&&!error.code);
  rows=[tray,{...app,CreationUtcTicks:null}];
  await assert.rejects(tree(100),error=>error.incomplete===true);
});

test('Q-140: the Windows tree marks only a row missing its image or creation time as not yet whole',()=>{
  const {trayTree}=require('../scripts/smoke-windows-tray.cjs');
  const tray={ProcessId:100,ParentProcessId:1,ExecutablePath:'C:\\x\\PiRaiders.Tray.exe',CreationUtcTicks:'1000'};
  const app={ProcessId:200,ParentProcessId:100,ExecutablePath:'C:\\x\\node.exe',CreationUtcTicks:'2000'};
  assert.deepEqual(trayTree([tray,app],100).map(p=>[p.pid,p.parent,p.image,p.creation]),[[100,1,'piraiders.tray.exe','1000'],[200,100,'node.exe','2000']]);
  for(const row of [{...app,ExecutablePath:null},{...app,ExecutablePath:''},{...app,CreationUtcTicks:null}])
    assert.throws(()=>trayTree([tray,row],100),error=>error.incomplete===true&&!error.code);
  for(const rows of [[tray,{...app,ExecutablePath:'relative.exe'}],[tray,app,{...app}],[app]])
    assert.throws(()=>trayTree(rows,100),error=>error.incomplete===undefined);
});

// Q-135: the entry starts the tray and ends; the Startup shortcut runs the tray.
test('the tray proof fails an entry that does not start the tray, shows a console, starts a second one, or a shortcut that is not the tray\'s',async()=>{
  const cases=[[{entryExit:2},'LAUNCHER_EXIT','LAUNCHER'],[{entryStartsNothing:true},'LAUNCHER_NO_TRAY','LAUNCHER'],[{entryConsole:true},'CONSOLE_WINDOW_SHOWN','LAUNCHER'],
    [{secondTray:true},'SECOND_TRAY_STARTED','LAUNCHER'],[{oldAsked:true},'OLD_SHORTCUT_ASKED','SHORTCUT'],[{shortcutTarget:'other'},'SHORTCUT_NOT_TRAY','SHORTCUT']];
  for(const [faults,code,step] of cases){
    const w=world(faults);
    await assert.rejects(proveTray(w.ops,{bounds:{answer:5000,gone:5000}}),error=>error.code===code&&error.failedStep===step,code);
    if(faults.entryConsole||faults.secondTray)assert.ok(w.killed.includes(300),code+': the tray the entry started is ended after a failure');
  }
});

// Q-135, #250's bench job: Setup read the replaced shortcut as on, but the
// proof's own check compared the paths as written and failed SHORTCUT_NOT_TRAY,
// because the shell reads a short (8.3) folder name back in full. Another
// spelling of the same folder (here a link) is the same folder.
test('the shortcut proof reads another spelling of this extraction as the tray; another folder or a wrong program is other',async t=>{
  const {shortcutTarget}=require('../scripts/smoke-windows-tray.cjs');
  const parent=await fsp.mkdtemp(path.join(os.tmpdir(),'piraiders-shortcut-proof-'));t.after(()=>fsp.rm(parent,{recursive:true,force:true}));
  const root=path.join(parent,'Extracted 鷹 !'),alias=path.join(parent,'Alias'),other=path.join(parent,'Other');
  const tray=path.join(root,'app','build','windows','PiRaiders.Tray.exe');
  for(const dir of [path.dirname(tray),path.join(other,'app','build','windows')])await fsp.mkdir(dir,{recursive:true});
  await fsp.writeFile(tray,'');await fsp.writeFile(path.join(other,'app','build','windows','PiRaiders.Tray.exe'),'');await fsp.writeFile(path.join(root,'Launch-PiRaiders.cmd'),'');
  await fsp.symlink(root,alias,process.platform==='win32'?'junction':'dir');
  const viaAlias={target:path.join(alias,'app','build','windows','PiRaiders.Tray.exe'),directory:alias};
  assert.equal(await shortcutTarget({target:tray,directory:root},{tray,root}),'tray');
  assert.equal(await shortcutTarget(viaAlias,{tray,root}),'tray');
  assert.equal(await shortcutTarget({target:tray,directory:root+path.sep},{tray,root}),'tray');
  assert.equal(await shortcutTarget({target:path.join(other,'app','build','windows','PiRaiders.Tray.exe'),directory:other},{tray,root}),'other');
  assert.equal(await shortcutTarget({target:path.join(root,'Launch-PiRaiders.cmd'),directory:root},{tray,root}),'other');
  assert.equal(await shortcutTarget({target:tray,directory:other},{tray,root}),'other');
  assert.equal(await shortcutTarget(null,{tray,root}),'other');
});

// Q-139: the bench job's EBUSY came with no tray step (traySteps null): from
// outside proveTray, where nothing named the part that threw. Now each part
// names its step, itself and the system call, never the message or a path.
test('an error outside the tray proof names its step, its part and the system call, never a path',async()=>{
  const {smokeWindowsTray}=require('../scripts/smoke-windows-tray.cjs');
  const {failureLine}=require('../scripts/smoke-windows-bench.cjs');
  const busy=(syscall)=>Object.assign(Error('EBUSY: resource busy or locked, '+syscall+' \'C:\\private\\x\''),{code:'EBUSY',errno:-4082,syscall,path:'C:\\private\\x'});
  const base={root:path.join(os.tmpdir(),'no such root'),port:1,evidence:path.join(os.tmpdir(),'no such evidence')};
  const passed={event:'windows-tray-proof-passed',steps:[]};
  const deps={platform:'win32',build:()=>'built',copyFile:async()=>{},writeFile:async()=>{},prove:async()=>passed,ops:()=>({})};
  const cases=[[{copyFile:async()=>{throw busy('copyfile');}},'TRAY_PREPARE','MACHINE_FILE_COPY','copyfile'],
    [{build:()=>{throw Object.assign(Error('spawnSync C:\\private\\csc.exe EBUSY'),{code:'EBUSY',syscall:'spawnSync C:\\private\\csc.exe'});}},'TRAY_PREPARE','CONSOLE_PROOF_BUILD','spawn_sync'],
    [{writeFile:async()=>{throw busy('open');}},'TRAY_EVIDENCE','TRAY_RECORD_WRITE','open']];
  for(const [over,step,op,syscall] of cases){
    let failure;await smokeWindowsTray(base,{...deps,...over}).catch(error=>{failure=error;});
    assert.ok(failure,op+' fails the tray proof');
    const line=failureLine(failure);
    assert.equal(line.code,'EBUSY');assert.equal(line.failedStep,step);assert.equal(line.failedOp,op);assert.equal(line.errorKind,'ERROR');
    assert.equal(line.syscall,syscall);assert.equal(line.traySteps,null);assert.equal(line.cleanup,null);
    assert.doesNotMatch(JSON.stringify(line),/private|csc/);
  }
  // A failure inside the proof keeps the proof's own step and op.
  const inner=Object.assign(Error('x'),{code:'EBUSY',failedStep:'SHORTCUT',failedOp:'SHORTCUT',errorKind:'ERROR',syscall:'rmdir',steps:[{step:'CONTROL'}]});
  let failure;await smokeWindowsTray(base,{...deps,prove:async()=>{throw inner;}}).catch(error=>{failure=error;});
  const line=failureLine(failure);
  assert.equal(line.failedStep,'SHORTCUT');assert.equal(line.failedOp,'SHORTCUT');assert.equal(line.syscall,'rmdir');assert.deepEqual(line.traySteps,['CONTROL']);
  assert.equal(await smokeWindowsTray(base,deps).then(r=>r.event),'windows-tray-proof-passed');
});

// Q-139: the work folder's removal ran after the failure and its own EBUSY
// replaced it, so the line could not say which came first. Now the failure
// keeps its code and carries the removal's as `cleanup`.
test('removing the bench work folder never hides the failure before it; alone, its error is the failure',()=>{
  const {removeWork,failureLine}=require('../scripts/smoke-windows-bench.cjs');
  const busy=()=>{throw Object.assign(Error('EBUSY C:\\private\\work'),{code:'EBUSY',syscall:'rmdir',path:'C:\\private\\work'});};
  const first=Object.assign(Error('first'),{code:'EBUSY',failedStep:'TRAY_PREPARE',failedOp:'MACHINE_FILE_COPY',syscall:'copyfile'});
  assert.doesNotThrow(()=>removeWork('work',first,busy));
  const line=failureLine(first);
  assert.equal(line.failedOp,'MACHINE_FILE_COPY');assert.equal(line.syscall,'copyfile');assert.deepEqual(line.cleanup,{code:'EBUSY',syscall:'rmdir'});
  assert.throws(()=>removeWork('work',null,busy),error=>{
    const l=failureLine(error);
    assert.equal(l.code,'EBUSY');assert.equal(l.failedStep,'CLEANUP');assert.equal(l.failedOp,'WORK_FOLDER_REMOVE');assert.equal(l.syscall,'rmdir');assert.equal(l.cleanup,null);
    assert.doesNotMatch(JSON.stringify(l),/private/);
    return true;
  });
  assert.doesNotThrow(()=>removeWork('work','a thrown string',busy),'a failure that is not an object is never replaced by the removal');
  let removed=null;removeWork('work',null,(p,o)=>{removed={p,o};});
  assert.deepEqual(removed,{p:'work',o:{recursive:true,force:true,maxRetries:10,retryDelay:100}});
  assert.equal(failureLine(Object.assign(Error('x'),{syscall:'C:\\private'})).syscall,null,'a call that is not a fixed word is left out');
});
