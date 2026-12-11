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
  const stdin=Object.assign(new EventEmitter(),{resumed:0,resume(){this.resumed++;return this;}}),target=Object.assign(new EventEmitter(),{stdin});
  let calls=0;
  assert.equal(bindStdinEnd(target,()=>{calls++;}),true);
  assert.equal(stdin.resumed,1,'the pipe is read, so its end is seen');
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
  assert.equal(await fsp.readFile(path.join(dir,'second'),'utf8'),'closed','it closed through its shutdown');
  // The real app entry binds it beside the shutdown signals, only with --with-tray.
  assert.match(read('scripts/piraiders-app.cjs'),/if \(launchArgs\.withTray\) bindStdinEnd\(process, shutdown\);/);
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
  for(const item of ['"Open Game Day"','"Diagnose"','"Restart"','"Quit"'])assert.ok(source.includes(item),item);
  assert.match(source,/"#diagnostics-section"/);
  assert.doesNotMatch(source,/Console\.|MessageBox/,'prints nothing and shows no window of its own');
  // Shipped in the ZIP beside the job host, built from tracked source.
  const bundle=read('scripts/lib/windows-bundle.cjs');
  assert.match(bundle,/'native\/windows\/Tray\.cs', 'scripts\/build-tray\.cjs'/);
  assert.match(bundle,/copyFile\(root, 'build\/windows\/PiRaiders\.Tray\.exe', bundle, 'app\/build\/windows\/PiRaiders\.Tray\.exe'\);/);
  // A published release carries it as one of the compiled helpers (searched, never refused as unexpected).
  assert.ok(require('../scripts/lib/release-privacy.cjs').COMPILED.has('app/build/windows/PiRaiders.Tray.exe'));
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
