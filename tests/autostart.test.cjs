'use strict';
// Q-059: start PiRaiders when the stadium PC's user signs in. Linux tests use
// a fake Startup folder (a real temporary folder) and a stand-in shortcut
// shell; the Windows test writes, reads back, opens and removes a real
// PiRaiders.lnk through the shell's own IShellLinkW in a temporary profile
// folder (never the runner's own Startup folder). Signing in to the stadium
// PC and the shortcut starting there are a manual gate.
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs/promises'),path=require('node:path'),os=require('node:os'),crypto=require('node:crypto');
const {execFile}=require('node:child_process');
const auto=require('../scripts/lib/autostart.cjs');
const {loadGameDayMachineConfig}=require('../scripts/lib/game-day-catalog.cjs');
const {setupSourceMachine}=require('../scripts/lib/exchange-setup.cjs');
const {exchangeDocuments}=require('../scripts/exchange-activation-fixture.cjs');
const setupCommand=require('../scripts/piraiders-setup.cjs'),diagnoseCommand=require('../scripts/piraiders-diagnose.cjs');

async function tempRoot(t,name='PiRaiders autostart 鷹 ! '){const parent=await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(),name)));
  t.after(()=>fs.rm(parent,{recursive:true,force:true,maxRetries:10,retryDelay:100}));return parent;}
// An extracted-folder shape (its tray program under app/, its launcher beside
// app/) and a fake Startup folder. `launcher` is what the shortcut runs (Q-135:
// the tray program); `oldLauncher` what it ran before.
async function shape(t,{launcher=true}={}){
  const parent=await tempRoot(t),root=path.join(parent,'Extracted 鷹 ! folder'),appRoot=path.join(root,'app'),startupDir=path.join(parent,'profile','Start Menu','Programs','Startup');
  const tray=path.join(appRoot,'build','windows','PiRaiders.Tray.exe');
  await fs.mkdir(path.dirname(tray),{recursive:true});await fs.mkdir(startupDir,{recursive:true});
  await fs.writeFile(path.join(root,'Launch-PiRaiders.cmd'),'@echo off\r\n');
  if(launcher)await fs.writeFile(tray,'MZ');
  return{parent,root,appRoot,startupDir,shortcut:path.join(startupDir,'PiRaiders.lnk'),launcher:tray,oldLauncher:path.join(root,'Launch-PiRaiders.cmd')};
}
// Stand-in shell: the shortcut file holds its fields as JSON.
function fakeShell(calls=[]){
  return{calls,read:async file=>{calls.push(['read',file]);return JSON.parse(await fs.readFile(file,'utf8'));},
    write:async(file,link)=>{calls.push(['write',file,{...link}]);await fs.writeFile(file,JSON.stringify({...link,arguments:auto.ARGUMENTS,windowStyle:7}));return link;}};
}
function options(s,extra={}){const notices=[];return{notices,opts:{appRoot:s.appRoot,startupDir:s.startupDir,shell:fakeShell(),notice:line=>notices.push(line),...extra}};}
function noPaths(value,s){const text=typeof value==='string'?value:JSON.stringify(value);for(const p of [s.parent,s.root,s.startupDir,'鷹'])assert.equal(text.includes(p),false,'no path in '+text);}

test('the question, the shortcut name and where the Startup folder is',()=>{
  assert.equal(auto.PROMPT,'Start PiRaiders when you sign in to this PC? (Y/N) ');
  assert.equal(auto.SHORTCUT,'PiRaiders.lnk');assert.equal(auto.WINDOW_MINIMIZED,7);
  assert.deepEqual([...auto.STATES],['on','off','old','moved','unknown']);
  assert.equal(auto.startupFolder({platform:'win32',env:{APPDATA:'C:\\Users\\op\\AppData\\Roaming'}}),'C:\\Users\\op\\AppData\\Roaming\\Microsoft\\Windows\\Start Menu\\Programs\\Startup');
  for(const APPDATA of [undefined,'','relative\\x','\\\\server\\share\\x'])assert.equal(auto.startupFolder({platform:'win32',env:{APPDATA}}),null,String(APPDATA));
  assert.equal(auto.startupFolder({platform:'linux',env:{APPDATA:'C:\\x'}}),null);
  const app=path.resolve(path.sep,'bundle dir','app');
  // Q-135: the shortcut runs the tray program, in the extracted root; before, the launcher.
  assert.deepEqual({...auto.launcherFor(app)},{target:path.resolve(path.sep,'bundle dir','app','build','windows','PiRaiders.Tray.exe'),directory:path.resolve(path.sep,'bundle dir')});
  assert.deepEqual({...auto.oldLauncherFor(app)},{target:path.resolve(path.sep,'bundle dir','Launch-PiRaiders.cmd'),directory:path.resolve(path.sep,'bundle dir')});
  assert.throws(()=>auto.launcherFor('relative/app'),{code:'AUTOSTART_OPTIONS_INVALID'});
  // The script is fixed text: the paths come only from the environment.
  assert.match(auto.SCRIPT,/\$env:PIRAIDERS_SHORTCUT_FILE/);assert.match(auto.SCRIPT,/IShellLinkW/);assert.ok(auto.SCRIPT.includes('SetShowCmd(7)'));assert.equal(auto.ARGUMENTS,'--at-sign-in');assert.ok(auto.SCRIPT.includes('SetArguments("--at-sign-in")'));
  assert.equal(Buffer.from(auto.ENCODED,'base64').toString('utf16le'),auto.SCRIPT,'sent as -EncodedCommand of the same text');
  assert.ok(auto.ENCODED.length<30000,'fits a Windows command line');
  for(const line of [auto.ON_LINE,auto.OFF_LINE,auto.OLD_LINE,auto.FAILED_LINE,auto.UNAVAILABLE_LINE])assert.doesNotMatch(line,/[A-Za-z]:\\|\/tmp|Users/);
  assert.match(auto.ON_LINE,/Task Manager > Startup apps/);assert.match(auto.ON_LINE,/--autostart off/);
});

test('off, then --autostart on adds the shortcut to this folder\'s tray program, Diagnose reads on, and off removes it',async t=>{
  const s=await shape(t),{notices,opts}=options(s);
  assert.deepEqual({...await auto.autostartReport(opts)},{state:'off'});
  const on=await auto.autostartSetup({...opts,request:'on',ask:()=>assert.fail('never asked with --autostart')});
  assert.deepEqual({...on},{state:'on',change:'added'});
  const written=opts.shell.calls.find(c=>c[0]==='write');
  assert.deepEqual(written,['write',s.shortcut,{target:s.launcher,directory:s.root}]);
  assert.deepEqual({...await auto.autostartReport(opts)},{state:'on'});
  // On already: no question, nothing written again.
  const writes=opts.shell.calls.filter(c=>c[0]==='write').length;
  assert.deepEqual({...await auto.autostartSetup({...opts,ask:()=>assert.fail('not asked when on')})},{state:'on',change:'unchanged'});
  assert.deepEqual({...await auto.autostartSetup({...opts,request:'on'})},{state:'on',change:'unchanged'});
  assert.equal(opts.shell.calls.filter(c=>c[0]==='write').length,writes);
  const off=await auto.autostartSetup({...opts,request:'off'});
  assert.deepEqual({...off},{state:'off',change:'removed'});
  await assert.rejects(fs.lstat(s.shortcut),{code:'ENOENT'});
  assert.deepEqual({...await auto.autostartSetup({...opts,request:'off'})},{state:'off',change:'unchanged'});
  assert.deepEqual(notices,[auto.ON_LINE,auto.ON_LINE,auto.OFF_LINE,auto.OFF_LINE]);
  noPaths(notices,s);
});

test('Setup asks once on an interactive console: Y adds, N or no answer leaves it off, --pin-offline never asks',async t=>{
  const s=await shape(t);
  let asked=0;
  const no=options(s).opts;
  assert.deepEqual({...await auto.autostartSetup({...no,ask:async()=>{asked++;return false;}})},{state:'off',change:'declined'});
  assert.deepEqual({...await auto.autostartSetup({...no,ask:async()=>{asked++;return null;}})},{state:'off',change:'not-asked'},'not a terminal or no answer');
  assert.deepEqual({...await auto.autostartSetup({...no,ask:async()=>{throw Error('closed');}})},{state:'off',change:'not-asked'});
  assert.deepEqual({...await auto.autostartSetup({...no,interactive:false,ask:()=>assert.fail('never asked with --pin-offline')})},{state:'off',change:'not-asked'});
  assert.equal(asked,2);
  await assert.rejects(fs.lstat(s.shortcut),{code:'ENOENT'});
  const yes=await auto.autostartSetup({...no,ask:async()=>true});
  assert.deepEqual({...yes},{state:'on',change:'added'});
  assert.deepEqual({...await auto.autostartReport(no)},{state:'on'});
});

test('a shortcut to another folder\'s launcher is moved; Y or --autostart on replaces it, off removes it',async t=>{
  const s=await shape(t),{opts}=options(s);
  const older=path.join(s.parent,'Older extraction');
  await fs.writeFile(s.shortcut,JSON.stringify({target:path.join(older,'Launch-PiRaiders.cmd'),directory:older}));
  assert.deepEqual({...await auto.autostartReport(opts)},{state:'moved'});
  // Same launcher, another working folder: moved too.
  await fs.writeFile(s.shortcut,JSON.stringify({target:s.launcher,directory:older}));
  assert.deepEqual({...await auto.autostartReport(opts)},{state:'moved'});
  // This folder's tray program or old launcher, with the sign-in argument, but another working folder: moved, never on or old.
  for(const target of [s.launcher,s.oldLauncher]){
    await fs.writeFile(s.shortcut,JSON.stringify({target,directory:older,arguments:auto.ARGUMENTS}));
    assert.deepEqual({...await auto.autostartReport(opts)},{state:'moved'},target===s.launcher?'tray':'old launcher');
  }
  assert.deepEqual({...await auto.autostartSetup({...opts,ask:async()=>false})},{state:'moved',change:'declined'});
  assert.deepEqual({...await auto.autostartSetup({...opts,ask:async()=>true})},{state:'on',change:'replaced'});
  await fs.writeFile(s.shortcut,JSON.stringify({target:path.join(older,'Launch-PiRaiders.cmd'),directory:older}));
  assert.deepEqual({...await auto.autostartSetup({...opts,request:'on'})},{state:'on',change:'replaced'});
  await fs.writeFile(s.shortcut,JSON.stringify({target:path.join(older,'Launch-PiRaiders.cmd'),directory:older}));
  assert.deepEqual({...await auto.autostartSetup({...opts,request:'off'})},{state:'off',change:'removed'});
  // A trailing separator is the same folder.
  await fs.writeFile(s.shortcut,JSON.stringify({target:s.launcher,directory:s.root+path.sep,arguments:auto.ARGUMENTS}));
  assert.deepEqual({...await auto.autostartReport(opts)},{state:'on'});
  // This folder's launcher without the sign-in argument (or with another one) is replaced too.
  for(const args of ['','--no-browser']){
    await fs.writeFile(s.shortcut,JSON.stringify({target:s.launcher,directory:s.root,arguments:args}));
    assert.deepEqual({...await auto.autostartReport(opts)},{state:'moved'},JSON.stringify(args));
  }
  assert.deepEqual({...await auto.autostartSetup({...opts,request:'on'})},{state:'on',change:'replaced'});
});

// Q-135: the shortcut Setup wrote before the icon ran this folder's
// Launch-PiRaiders.cmd (a console window at sign-in). It reads as old, and
// Setup replaces it without asking again: the operator said yes once.
test('this folder\'s old shortcut to Launch-PiRaiders.cmd is old: Setup replaces it with the tray without asking, and says so',async t=>{
  const s=await shape(t),{notices,opts}=options(s);
  for(const args of [auto.ARGUMENTS,'','--no-browser']){
    await fs.writeFile(s.shortcut,JSON.stringify({target:s.oldLauncher,directory:s.root,arguments:args}));
    assert.deepEqual({...await auto.autostartReport(opts)},{state:'old'},JSON.stringify(args));
  }
  // Another folder's launcher is still moved, not old.
  await fs.writeFile(s.shortcut,JSON.stringify({target:path.join(s.parent,'older','Launch-PiRaiders.cmd'),directory:path.join(s.parent,'older'),arguments:auto.ARGUMENTS}));
  assert.deepEqual({...await auto.autostartReport(opts)},{state:'moved'});
  // --pin-offline (not interactive) never changes it.
  await fs.writeFile(s.shortcut,JSON.stringify({target:s.oldLauncher,directory:s.root,arguments:auto.ARGUMENTS}));
  assert.deepEqual({...await auto.autostartSetup({...opts,interactive:false,ask:()=>assert.fail('never asked')})},{state:'old',change:'not-asked'});
  assert.equal(opts.shell.calls.some(c=>c[0]==='write'),false);
  // Plain Setup on a console: replaced, never asked.
  assert.deepEqual({...await auto.autostartSetup({...opts,ask:()=>assert.fail('not asked again')})},{state:'on',change:'replaced'});
  assert.deepEqual(opts.shell.calls.filter(c=>c[0]==='write').at(-1),['write',s.shortcut,{target:s.launcher,directory:s.root}]);
  assert.deepEqual({...await auto.autostartReport(opts)},{state:'on'});
  // --autostart on replaces it the same way; off removes it.
  await fs.writeFile(s.shortcut,JSON.stringify({target:s.oldLauncher,directory:s.root,arguments:auto.ARGUMENTS}));
  assert.deepEqual({...await auto.autostartSetup({...opts,request:'on'})},{state:'on',change:'replaced'});
  await fs.writeFile(s.shortcut,JSON.stringify({target:s.oldLauncher,directory:s.root,arguments:auto.ARGUMENTS}));
  assert.deepEqual({...await auto.autostartSetup({...opts,request:'off'})},{state:'off',change:'removed'});
  assert.deepEqual(notices,[auto.OLD_LINE,auto.OLD_LINE,auto.OFF_LINE]);
  assert.match(auto.OLD_LINE,/icon by the clock/);assert.match(auto.OLD_LINE,/Launch-PiRaiders\.cmd/);
  noPaths(notices,s);
  // A failed replacement says the shortcut could not be changed.
  const r=await shape(t),bad=options(r);
  await fs.writeFile(r.shortcut,JSON.stringify({target:r.oldLauncher,directory:r.root,arguments:auto.ARGUMENTS}));
  const refusing={...bad.opts.shell,write:async()=>{throw Object.assign(Error('AUTOSTART_SHELL_FAILED'),{code:'AUTOSTART_SHELL_FAILED'});}};
  assert.deepEqual({...await auto.autostartSetup({...bad.opts,shell:refusing})},{state:'old',change:'failed'});
  assert.deepEqual(bad.notices,[auto.FAILED_LINE]);
});
test('Setup and Diagnose over a machine file report this folder\'s old shortcut',async t=>{
  const m=await machine(t);
  await fs.writeFile(m.shortcut,JSON.stringify({target:m.oldLauncher,directory:m.root,arguments:auto.ARGUMENTS}));
  const d=await diagnoseCommand.main(['--machine',m.file],{appRoot:m.appRoot,nodeExecutable:process.execPath,autostart:{startupDir:m.startupDir,shell:fakeShell()}});
  assert.deepEqual({...d.answer.autostart},{state:'old'});
  const notices=[];
  const r=await setupCommand.main(['--machine',m.file],{appRoot:m.appRoot,nodeExecutable:process.execPath,notice:()=>{},
    autostart:{startupDir:m.startupDir,shell:fakeShell(),notice:l=>notices.push(l),ask:()=>assert.fail('not asked again')}});
  assert.equal(r.exitCode,0);assert.deepEqual({...r.answer.autostart},{state:'on',change:'replaced'});
  assert.deepEqual(notices,[auto.OLD_LINE]);
});

// Q-135, the bench job's first run: the extraction under a short (8.3) folder
// name, which the shell expands when it reads the shortcut back, read as moved.
// Another spelling of the same folder (here a link) is the same folder.
test('a shortcut read back with another spelling of this folder is still this folder\'s: on, or old',async t=>{
  const s=await shape(t),alias=path.join(s.parent,'Alias 鷹 !');
  await fs.symlink(s.root,alias,process.platform==='win32'?'junction':'dir');
  const {opts}=options(s,{appRoot:path.join(alias,'app')});
  await fs.writeFile(s.shortcut,JSON.stringify({target:s.launcher,directory:s.root,arguments:auto.ARGUMENTS}));
  assert.deepEqual({...await auto.autostartReport(opts)},{state:'on'});
  await fs.writeFile(s.shortcut,JSON.stringify({target:s.oldLauncher,directory:s.root,arguments:auto.ARGUMENTS}));
  assert.deepEqual({...await auto.autostartReport(opts)},{state:'old'});
  // And the other way round: written through the alias, read from the folder itself.
  const plain=options(s).opts;
  await fs.writeFile(s.shortcut,JSON.stringify({target:path.join(alias,'Launch-PiRaiders.cmd'),directory:alias,arguments:auto.ARGUMENTS}));
  assert.deepEqual({...await auto.autostartReport(plain)},{state:'old'});
  // A folder that is gone is compared as written: never on.
  await fs.writeFile(s.shortcut,JSON.stringify({target:path.join(s.parent,'gone','app','build','windows','PiRaiders.Tray.exe'),directory:path.join(s.parent,'gone'),arguments:auto.ARGUMENTS}));
  assert.deepEqual({...await auto.autostartReport(plain)},{state:'moved'});
});

test('what cannot be read or changed is unknown or failed, never on, and nothing else is touched',async t=>{
  // No Startup folder (not Windows): unknown; asking is skipped; --autostart on fails.
  {
    const s=await shape(t),notices=[];
    const opts={appRoot:s.appRoot,platform:'linux',shell:fakeShell(),notice:l=>notices.push(l)};
    assert.deepEqual({...await auto.autostartReport(opts)},{state:'unknown'});
    assert.deepEqual({...await auto.autostartSetup({...opts,ask:()=>assert.fail('not asked')})},{state:'unknown',change:'not-asked'});
    assert.deepEqual({...await auto.autostartSetup({...opts,request:'on'})},{state:'unknown',change:'failed'});
    assert.deepEqual(notices,[auto.UNAVAILABLE_LINE]);
  }
  // The tray program is not in this folder: nothing written, failed.
  {
    const s=await shape(t,{launcher:false}),{notices,opts}=options(s);
    assert.deepEqual({...await auto.autostartSetup({...opts,request:'on'})},{state:'off',change:'failed'});
    await assert.rejects(fs.lstat(s.shortcut),{code:'ENOENT'});assert.deepEqual(notices,[auto.FAILED_LINE]);
  }
  // The shell refuses to write, or writes something else: failed, never on.
  {
    const s=await shape(t),{notices,opts}=options(s);
    const refusing={...opts.shell,write:async()=>{throw Object.assign(Error('AUTOSTART_SHELL_FAILED'),{code:'AUTOSTART_SHELL_FAILED'});}};
    assert.deepEqual({...await auto.autostartSetup({...opts,shell:refusing,request:'on'})},{state:'off',change:'failed'});
    const wrong={...opts.shell,write:async file=>{await fs.writeFile(file,JSON.stringify({target:'C:\\elsewhere\\x.cmd',directory:'C:\\elsewhere'}));}};
    assert.deepEqual({...await auto.autostartSetup({...opts,shell:wrong,request:'on'})},{state:'moved',change:'failed'});
    assert.deepEqual(notices,[auto.FAILED_LINE,auto.FAILED_LINE]);
  }
  // A shortcut the shell cannot read: unknown; not asked; on overwrites it, off removes it.
  {
    const s=await shape(t),{opts}=options(s);
    await fs.writeFile(s.shortcut,'not a shortcut');
    assert.deepEqual({...await auto.autostartReport(opts)},{state:'unknown'});
    assert.deepEqual({...await auto.autostartSetup({...opts,ask:()=>assert.fail('not asked')})},{state:'unknown',change:'not-asked'});
    assert.deepEqual({...await auto.autostartSetup({...opts,request:'on'})},{state:'on',change:'replaced'});
    await fs.writeFile(s.shortcut,'not a shortcut');
    assert.deepEqual({...await auto.autostartSetup({...opts,request:'off'})},{state:'off',change:'removed'});
  }
  // A folder named PiRaiders.lnk is never removed or written through.
  {
    const s=await shape(t),{opts}=options(s);
    await fs.mkdir(s.shortcut);await fs.writeFile(path.join(s.shortcut,'keep'),'x');
    assert.deepEqual({...await auto.autostartReport(opts)},{state:'unknown'});
    assert.deepEqual({...await auto.autostartSetup({...opts,request:'on'})},{state:'unknown',change:'failed'});
    assert.deepEqual({...await auto.autostartSetup({...opts,request:'off'})},{state:'unknown',change:'failed'});
    assert.equal(await fs.readFile(path.join(s.shortcut,'keep'),'utf8'),'x');
    assert.equal(opts.shell.calls.some(c=>c[0]==='write'),false);
  }
  await assert.rejects(auto.autostartSetup({appRoot:path.resolve('/x/app'),request:'maybe'}),{code:'AUTOSTART_OPTIONS_INVALID'});
});

// The Setup and Diagnose commands over a real source machine file.
async function machine(t){
  const s=await shape(t),exchange=path.join(s.parent,'exchange'),docs=exchangeDocuments();
  await fs.mkdir(path.join(s.appRoot,'config'),{recursive:true});await fs.writeFile(path.join(s.appRoot,'config','spx.json'),JSON.stringify({general:{port:1}}));
  for(const [relative,bytes] of docs.files){const file=path.join(exchange,...relative.split('/'));await fs.mkdir(path.dirname(file),{recursive:true});await fs.writeFile(file,bytes);}
  for(const dir of ['cache','runtime','catalog'])await fs.mkdir(path.join(s.parent,dir));
  const raw={schemaVersion:1,spxConfigFile:'config/spx.json',catalogDirectory:path.join(s.parent,'catalog'),mediaRoot:exchange,cacheRoot:path.join(s.parent,'cache'),runtimeRoot:path.join(s.parent,'runtime'),
    caspar:{executable:path.join(s.appRoot,'components','casparcg.exe'),cwd:path.join(s.appRoot,'components')},output:{type:'none'},
    rossTalk:{host:'127.0.0.1',port:7788,allowedSenders:['127.0.0.1'],commandMap:{1:'launch',8:'stop'}},
    source:{providerId:'autostart-test',journalDirectory:path.join(s.parent,'private','journal'),journalStoreId:crypto.randomUUID(),
      approvalDirectory:path.join(s.parent,'private','approvals'),approvalStoreId:crypto.randomUUID(),expectedCanonicalRoot:exchange,binding:{...docs.binding}}};
  const file=path.join(s.parent,'machine.json');await fs.writeFile(file,JSON.stringify(raw));
  return{...s,file};
}
test('Setup takes --autostart on|off, prints autostart with fixed words only, and a failed change exits 1',async t=>{
  const m=await machine(t),notices=[];
  const autostart={startupDir:m.startupDir,shell:fakeShell(),notice:l=>notices.push(l),ask:async()=>null};
  const base={appRoot:m.appRoot,nodeExecutable:process.execPath,autostart,notice:()=>{}};
  for(const argv of [['--machine',m.file,'--autostart'],['--machine',m.file,'--autostart','yes'],['--machine',m.file,'--autostart','ON'],
    ['--machine',m.file,'--pin-offline','--autostart','on'],['--machine',m.file,'--autostart','on','--pin-offline'],['--machine',m.file,'--autostart','on','extra']]){
    const r=await setupCommand.main(argv,base);assert.equal(r.exitCode,2,argv.join(' '));assert.equal(r.answer.code,'SETUP_USAGE');}
  await assert.rejects(fs.lstat(m.shortcut),{code:'ENOENT'});
  const plain=await setupCommand.main(['--machine',m.file],base);
  assert.equal(plain.exitCode,0);assert.deepEqual({...plain.answer.autostart},{state:'off',change:'not-asked'});
  const on=await setupCommand.main(['--machine',m.file,'--autostart','on'],base);
  assert.equal(on.exitCode,0);assert.equal(on.answer.ok,true);assert.deepEqual({...on.answer.autostart},{state:'on',change:'added'});
  noPaths(on.answer,m);
  const d=await diagnoseCommand.main(['--machine',m.file],{appRoot:m.appRoot,nodeExecutable:process.execPath,autostart:{startupDir:m.startupDir,shell:fakeShell()}});
  assert.deepEqual({...d.answer.autostart},{state:'on'});
  const pin=await setupCommand.main(['--machine',m.file,'--pin-offline'],{...base,autostart:{...autostart,ask:()=>assert.fail('never asked')}});
  assert.deepEqual({...pin.answer.autostart},{state:'on',change:'unchanged'});
  const off=await setupCommand.main(['--machine',m.file,'--autostart','off'],base);
  assert.equal(off.exitCode,0);assert.deepEqual({...off.answer.autostart},{state:'off',change:'removed'});
  await fs.rm(m.launcher);
  const failed=await setupCommand.main(['--machine',m.file,'--autostart','on'],base);
  assert.equal(failed.exitCode,1);assert.equal(failed.answer.ok,true,'the stores were set up');assert.deepEqual({...failed.answer.autostart},{state:'off',change:'failed'});
  noPaths(notices,m);
});
test('Setup --pin-offline never asks, even on an interactive console with the shortcut off',async t=>{
  const m=await machine(t);let asked=0;
  const autostart={startupDir:m.startupDir,shell:fakeShell(),notice:()=>{},ask:async()=>{asked++;return true;}};
  const base={appRoot:m.appRoot,nodeExecutable:process.execPath,autostart,notice:()=>{}};
  const pin=await setupCommand.main(['--machine',m.file,'--pin-offline'],base);
  assert.equal(asked,0,'--pin-offline never asks');assert.deepEqual({...pin.answer.autostart},{state:'off',change:'not-asked'});
  await assert.rejects(fs.lstat(m.shortcut),{code:'ENOENT'});
  // The same console without --pin-offline is asked, once.
  const plain=await setupCommand.main(['--machine',m.file],base);
  assert.equal(asked,1);assert.deepEqual({...plain.answer.autostart},{state:'on',change:'added'});
});
test('Diagnose only reads: it never writes, asks or removes the shortcut',async t=>{
  const m=await machine(t);
  assert.equal((await setupSourceMachine(await loadGameDayMachineConfig(m.file,{appRoot:m.appRoot,nodeExecutable:process.execPath}))).ok,true);
  const older=path.join(m.parent,'older');await fs.writeFile(m.shortcut,JSON.stringify({target:path.join(older,'Launch-PiRaiders.cmd'),directory:older}));
  const before=await fs.readFile(m.shortcut,'utf8'),shell=fakeShell();
  const d=await diagnoseCommand.main(['--machine',m.file],{appRoot:m.appRoot,nodeExecutable:process.execPath,autostart:{startupDir:m.startupDir,shell}});
  assert.equal(d.exitCode,0);assert.deepEqual({...d.answer.autostart},{state:'moved'});
  assert.equal(await fs.readFile(m.shortcut,'utf8'),before);assert.equal(shell.calls.some(c=>c[0]==='write'),false);
  noPaths(d.answer,m);
});

// The real shell link object, in a temporary profile folder with a space, Unicode
// outside the ANSI code page and '!' in every path; never the runner's own.
const ps=(command,env)=>new Promise((resolve,reject)=>execFile(path.join(process.env.SystemRoot,'System32','WindowsPowerShell','v1.0','powershell.exe'),
  ['-NoLogo','-NoProfile','-NonInteractive','-Command',command],{env:{...process.env,...env},windowsHide:true,timeout:60000},(error,stdout)=>error?reject(error):resolve(stdout)));
test('on Windows: a real PiRaiders.lnk is written, read back, opened by the shell, replaced and removed in a temporary profile',{skip:process.platform!=='win32'&&'Windows only'},async t=>{
  const parent=await tempRoot(t,'PiRaiders autostart Ω 鷹 ! '),appData=path.join(parent,'Profile Ω ! x','AppData','Roaming');
  const root=path.join(parent,'Extracted Ω 鷹 ! folder'),appRoot=path.join(root,'app'),marker=path.join(root,'ran.txt');
  const tray=path.join(appRoot,'build','windows','PiRaiders.Tray.exe');
  await fs.mkdir(path.dirname(tray),{recursive:true});
  // Stand-ins: a tray program file (the shortcut is written and read, not run;
  // the real one is run by the bench job's tray proof) and the old launcher,
  // which writes a marker beside itself, so the old shortcut is seen to run it.
  await fs.writeFile(tray,'MZ');
  await fs.writeFile(path.join(root,'Launch-PiRaiders.cmd'),'@echo off\r\necho ran> "%~dp0ran.txt"\r\n');
  const startupDir=auto.startupFolder({platform:'win32',env:{APPDATA:appData}}),shortcut=path.join(startupDir,'PiRaiders.lnk');
  assert.ok(startupDir.startsWith(parent));
  const opts={appRoot,startupDir,notice:()=>{}};
  assert.deepEqual({...await auto.autostartReport(opts)},{state:'off'});
  // The shell itself first, so a refusal shows PowerShell's own error here.
  await fs.mkdir(startupDir,{recursive:true});
  // The shortcut Setup wrote before Q-135, through the real shell: opened as the
  // Startup folder is at sign-in, it runs the launcher; Diagnose reads it as old.
  try{await auto.windowsShortcutShell().write(shortcut,auto.oldLauncherFor(appRoot));}
  catch(error){assert.fail('shortcut shell refused: '+(error.detail||error.code));}
  await ps('Start-Process -FilePath $env:PIRAIDERS_TEST_LINK',{PIRAIDERS_TEST_LINK:shortcut});
  let ran=false;for(let i=0;i<200&&!ran;i++){try{ran=(await fs.readFile(marker,'utf8')).trim()==='ran';}catch{}if(!ran)await new Promise(r=>setTimeout(r,100));}
  assert.equal(ran,true,'the old shortcut started this folder\'s launcher');
  assert.deepEqual({...await auto.autostartReport(opts)},{state:'old'});
  // Setup replaces it without asking; read back, it runs the tray program.
  assert.deepEqual({...await auto.autostartSetup({...opts,ask:()=>assert.fail('not asked again')})},{state:'on',change:'replaced'});
  assert.ok((await fs.lstat(shortcut)).isFile());
  const link=await auto.windowsShortcutShell().read(shortcut);
  assert.equal(link.target.toLowerCase(),tray.toLowerCase(),'the tray program; Unicode, spaces and ! survive');
  assert.equal(link.directory.toLowerCase(),root.toLowerCase());assert.equal(link.arguments,'--at-sign-in','the tray is told it starts at sign-in');assert.equal(link.windowStyle,7,'minimized');
  await fs.rm(shortcut);
  assert.deepEqual({...await auto.autostartSetup({...opts,request:'on'})},{state:'on',change:'added'});
  // Another extraction's Setup sees moved, and replaces it.
  const other=path.join(parent,'Second ! extraction 鷹'),otherApp=path.join(other,'app');
  await fs.mkdir(path.join(otherApp,'build','windows'),{recursive:true});await fs.writeFile(path.join(otherApp,'build','windows','PiRaiders.Tray.exe'),'MZ');
  assert.deepEqual({...await auto.autostartReport({...opts,appRoot:otherApp})},{state:'moved'});
  assert.deepEqual({...await auto.autostartSetup({...opts,appRoot:otherApp,request:'on'})},{state:'on',change:'replaced'});
  assert.deepEqual({...await auto.autostartReport(opts)},{state:'moved'});
  assert.deepEqual({...await auto.autostartSetup({...opts,request:'off'})},{state:'off',change:'removed'});
  await assert.rejects(fs.lstat(shortcut),{code:'ENOENT'});
  // The runner's own Startup folder was never touched.
  const own=auto.startupFolder();
  if(own)await assert.rejects(fs.lstat(path.join(own,'PiRaiders.lnk')),{code:'ENOENT'});
});
