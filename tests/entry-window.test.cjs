'use strict';
// Q-039: a double-clicked root .cmd entry waits for a key before its window
// closes; from a console, PowerShell, CI, Node or another script it never
// waits. Linux checks only: the entries' text (the detection block, every
// way out through the one end), the CRLF checkout rule, the documents, and
// the Windows proofs' checks over stand-in answers. The .cmd files run on
// hosted Windows (scripts/smoke-windows-entries.cjs, smoke-windows-bench.cjs).
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),os=require('node:os');
const {execFileSync}=require('node:child_process');
const proof=require('../scripts/entry-window-proof.cjs');
const {doubleClickSecondRun}=require('../scripts/smoke-windows-bench.cjs');

const ROOT=path.join(__dirname,'..');
const ENTRIES=['Launch-PiRaiders.cmd','Setup-PiRaiders.cmd','Diagnose-PiRaiders.cmd','Verify-PiRaiders.cmd','Test-PiRaiders.cmd'];
const read=relative=>fs.readFileSync(path.join(ROOT,relative),'utf8');
const entryLines=name=>read('packaging/windows/'+name).split(/\r?\n/);

const HEAD=[
  '@echo off',
  'setlocal EnableExtensions DisableDelayedExpansion',
  'set "PIRAIDERS_BUNDLE_ROOT=%~dp0"',
  'set "PIRAIDERS_BUNDLE_EXIT=0"',
  'rem Q-039: started by a double-click, the entry waits for a key at its end.',
  'set "PIRAIDERS_ENTRY_NAME=%~nx0"',
  'set "PIRAIDERS_OWN_WINDOW="',
  'if not defined PIRAIDERS_NO_PAUSE if not defined CI call :piraiders_own_window'
];
const END=[
  ':piraiders_end',
  'if defined PIRAIDERS_OWN_WINDOW (',
  '  echo.',
  '  echo Press any key to close this window.',
  '  pause >nul',
  ')',
  'exit /b %PIRAIDERS_BUNDLE_EXIT%',
  '',
  'rem Explorer starts a double-clicked entry in its own window as',
  'rem cmd.exe /c ""ENTRY" " (the path of ENTRY, then quote, space, quote).',
  'rem A console, PowerShell, Node, CI or another script never starts it so.',
  ':piraiders_own_window',
  'setlocal EnableDelayedExpansion',
  'set "PIRAIDERS_LINE=!CMDCMDLINE!"',
  'set PIRAIDERS_TAIL=" "',
  'set "PIRAIDERS_SEEN="',
  'if /i not "!PIRAIDERS_LINE:%PIRAIDERS_ENTRY_NAME%=!"=="!PIRAIDERS_LINE!" if "!PIRAIDERS_LINE:~-3!"=="!PIRAIDERS_TAIL!" set "PIRAIDERS_SEEN=1"',
  'endlocal & set "PIRAIDERS_OWN_WINDOW=%PIRAIDERS_SEEN%"',
  'exit /b 0',
  ''
];

test('every root entry starts with the same detection call, guarded by PIRAIDERS_NO_PAUSE and CI',()=>{
  for(const name of ENTRIES)assert.deepEqual(entryLines(name).slice(0,HEAD.length),HEAD,name);
});

test('every root entry ends with the same wait and the same detection: its own name in Explorer\'s command line, ending quote, space, quote',()=>{
  for(const name of ENTRIES)assert.deepEqual(entryLines(name).slice(-END.length),END,name);
  assert.equal(proof.PAUSE_LINE,'Press any key to close this window.');
});

test('every way out of an entry goes through the one end: no other exit, each refusal sets exit 2 and goes there',()=>{
  for(const name of ENTRIES){
    const lines=entryLines(name),body=lines.slice(HEAD.length,-END.length);
    assert.deepEqual(lines.filter(l=>/\bexit\b/i.test(l)&&!/^rem /.test(l)),['exit /b %PIRAIDERS_BUNDLE_EXIT%','exit /b 0'],name);
    assert.equal(lines.filter(l=>/^:/.test(l)).length,2,name);
    assert.doesNotMatch(body.join('\n'),/\bpause\b|CMDCMDLINE/i,name);
    // Each refusal block: its sentences, then exit 2, then the end.
    const refusals=[];
    body.forEach((line,i)=>{if(/^  echo /.test(line)){let j=i;while(/^  echo /.test(body[j]))j++;if(!refusals.includes(j))refusals.push(j);}});
    assert.ok(refusals.length>=2,name);
    for(const j of refusals)assert.deepEqual(body.slice(j,j+3),['  set "PIRAIDERS_BUNDLE_EXIT=2"','  goto piraiders_end',')'],name+' at '+j);
    assert.equal(body.filter(l=>l==='  goto piraiders_end').length,refusals.length+(body.some(l=>l.startsWith('pushd '))?1:0),name);
    // The one Node run's exit code is the entry's exit code.
    const run=body.findIndex(l=>/^"%PIRAIDERS_BUNDLE_ROOT%runtime\\node\.exe" /.test(l));
    assert.ok(run>0,name);
    assert.equal(body[run+1],'set "PIRAIDERS_BUNDLE_EXIT=%ERRORLEVEL%"',name);
    if(body.some(l=>l.startsWith('pushd ')))assert.deepEqual(body.slice(-1),['popd'],name);
    else assert.equal(run,body.length-2,name);
  }
});

test('the entries are checked out with CRLF line ends (cmd.exe finds labels reliably only so)',()=>{
  for(const name of ENTRIES){
    const relative='packaging/windows/'+name;
    assert.match(execFileSync('git',['check-attr','eol','--',relative],{cwd:ROOT,encoding:'utf8'}),/: eol: crlf\n$/,relative);
  }
});

test('OPERATOR-CHECKLIST.md and README-WINDOWS.md say a double-click is fine and that it waits for a key',()=>{
  for(const relative of ['packaging/windows/OPERATOR-CHECKLIST.md','packaging/windows/README-WINDOWS.md']){
    const text=read(relative);
    const line=text.split(/\r?\n/).find(l=>l.startsWith('Double-click is fine:'));
    assert.ok(line,relative);
    for(const words of [/Press any key to close this window\./,/PASS/,/FAIL/,/refus/,/console/,/PowerShell/,/never waits/,/exit code/,/environment variable PIRAIDERS_NO_PAUSE/])assert.match(line,words,relative+' '+words);
    // Right after the quick test's paragraph, so the owner reads it first.
    const paragraphs=text.split(/\r?\n\r?\n/);
    assert.equal(paragraphs[paragraphs.findIndex(p=>p.startsWith('Quick test: run `Test-PiRaiders.cmd`'))+1],line,relative);
  }
  // Closing Launch: after a double-click Ctrl+C leaves the window to a key.
  assert.match(read('packaging/windows/OPERATOR-CHECKLIST.md'),/Terminate batch job \(Y\/N\)\?/);
});

// Stand-in answers for the Windows proof's checks. Verify's is the real
// command's answer on a complete extraction (Windows job 141561757394 failed
// on a stand-in that was not).
const verifyCommand=require('../scripts/piraiders-verify-bundle.cjs'),bundle=require('../scripts/lib/windows-bundle.cjs');
function verifiedAnswer(){
  const root=fs.mkdtempSync(path.join(os.tmpdir(),'PiRaiders window '));
  try{
    for(const [relative,text] of [['Verify-PiRaiders.cmd','@echo off\r\n'],['app/server.js','1\n'],['runtime/node.exe','MZ']]){
      const file=path.join(root,...relative.split('/'));fs.mkdirSync(path.dirname(file),{recursive:true});fs.writeFileSync(file,text);
    }
    fs.writeFileSync(path.join(root,'BUILD-MANIFEST.json'),JSON.stringify(bundle.createManifest(root,{commitSHA:'a'.repeat(40),spxVersion:'1.3.0',node:{version:'v22.0.0',platform:'win32',arch:'x64'}}))+'\n');
    const r=verifyCommand.main([],{root});
    assert.equal(r.exitCode,0);
    return JSON.stringify(r.answer);
  }finally{fs.rmSync(root,{recursive:true,force:true});}
}
const VERIFIED=verifiedAnswer();
test('the proof\'s Verify line is the real command\'s answer, and not a differing one',()=>{
  assert.match(VERIFIED,proof.CASES[0].line);
  assert.doesNotMatch(JSON.stringify({ok:false,code:'BUNDLE_DIFFERS',differences:['extra']}),proof.CASES[0].line);
});
// Q-077: the proof's Setup line is the real command's answer on a fresh
// extraction with no exchange folder to find and no console to answer.
test('the proof\'s Setup line is the real setup command\'s answer on a fresh extraction',async()=>{
  const setup=require('../scripts/piraiders-setup.cjs');
  const root=fs.mkdtempSync(path.join(os.tmpdir(),'PiRaiders window setup '));
  try{
    const app=path.join(root,'app');fs.mkdirSync(path.join(app,'config'),{recursive:true});
    for(const name of ['piraiders-app.source.example.json','spx-app.example.json'])fs.copyFileSync(path.join(__dirname,'..','packaging','windows',name),path.join(app,'config',name));
    const r=await setup.main(['--machine',path.join(app,'config','piraiders-app.json')],{appRoot:app,nodeExecutable:process.execPath,notice:()=>{},machineFile:{driveRoots:[path.join(root,'C')]}});
    assert.equal(r.exitCode,proof.CASES.find(c=>c.name==='Setup-PiRaiders.cmd').exitCode);
    assert.equal(JSON.stringify(r.answer),proof.SETUP_NOT_FOUND);
    assert.deepEqual(fs.readdirSync(path.join(app,'config')).sort(),['piraiders-app.source.example.json','spx-app.example.json']);
  }finally{fs.rmSync(root,{recursive:true,force:true});}
});
// Stand-in answers for the Windows proof's checks.
function standIn({waitIn=['double-click'],exitOf=()=>null,extra=()=>''}={}){
  const calls=[];
  const runForm=async(form,name)=>{
    calls.push([form,name]);
    const c=proof.CASES.find(x=>x.name===name);
    const body=name==='Verify-PiRaiders.cmd'?VERIFIED+'\r\n':name==='Setup-PiRaiders.cmd'?proof.SETUP_NOT_FOUND+'\r\n':(name==='Launch-PiRaiders.cmd'?proof.CONFIG_MISSING+'\r\nCopy app\\config\\piraiders-app.example.json and configure the local workstation.\r\n':proof.CONFIG_MISSING+'\r\n');
    // A typed console: cmd's banner and its own text on the entry's lines.
    const banner=form==='console'?'Microsoft Windows [Version 10.0]\r\n\r\nC:\\x>':'';
    return{exitCode:exitOf(form,name)??c.exitCode,stdout:banner+body+extra(form,name)+(waitIn.includes(form)?'\r\n'+proof.PAUSE_LINE+'\r\n':'')};
  };
  return{runForm,calls};
}

test('the Windows proof passes when only the double-click form waits, every form keeps its exit code and output',async()=>{
  const {runForm,calls}=standIn();
  const r=await proof.proveEntryWindows({runForm});
  assert.equal(r.result,'PASS');
  assert.equal(r.ciUnset,true);
  assert.deepEqual(r.entries.map(e=>[e.entry,e.exitCode]),[['Verify-PiRaiders.cmd',0],['Launch-PiRaiders.cmd',2],['Setup-PiRaiders.cmd',1],['Diagnose-PiRaiders.cmd',2]]);
  assert.equal(calls.length,proof.CASES.length*proof.FORMS.length);
  assert.deepEqual(proof.FORMS,['double-click','double-click-no-pause','powershell','node-shell','console']);
  assert.doesNotMatch(JSON.stringify(r),/[A-Za-z]:\\|\/home\/|\/tmp\//);
});

test('the Windows proof refuses a double-click that does not wait, and a wait anywhere else',async()=>{
  await assert.rejects(proof.proveEntryWindows(standIn({waitIn:[]})),{code:'ENTRY_DID_NOT_WAIT',entry:'Verify-PiRaiders.cmd',form:'double-click'});
  for(const form of ['double-click-no-pause','powershell','node-shell','console'])
    await assert.rejects(proof.proveEntryWindows(standIn({waitIn:['double-click',form]})),{code:'ENTRY_WAITED',entry:'Verify-PiRaiders.cmd',form});
});

test('the Windows proof refuses a changed exit code, missing or different output, and the sentence not at the end',async()=>{
  await assert.rejects(proof.proveEntryWindows(standIn({exitOf:(form,name)=>form==='double-click'&&name==='Launch-PiRaiders.cmd'?0:null})),{code:'ENTRY_EXIT_UNEXPECTED',entry:'Launch-PiRaiders.cmd',form:'double-click'});
  await assert.rejects(proof.proveEntryWindows(standIn({exitOf:(form)=>form==='powershell'?1:null})),{code:'ENTRY_EXIT_UNEXPECTED',form:'powershell'});
  await assert.rejects(proof.proveEntryWindows(standIn({extra:(form)=>form==='node-shell'?'something else\r\n':''})),{code:'ENTRY_OUTPUT_DIFFERS',form:'node-shell'});
  await assert.rejects(proof.proveEntryWindows(standIn({extra:(form)=>form==='powershell'?proof.PAUSE_LINE+'\r\nmore\r\n':''})),{code:'ENTRY_PAUSE_LINE_MISPLACED',form:'powershell'});
  await assert.rejects(proof.proveEntryWindows(standIn({extra:(form)=>form==='console'?proof.PAUSE_LINE+'\r\nmore\r\n':''})),{code:'ENTRY_WAITED',form:'console'});
  await assert.rejects(proof.proveEntryWindows({runForm:async(form,name)=>({exitCode:proof.CASES.find(c=>c.name===name).exitCode,stdout:form==='console'?'\r\n':VERIFIED+'\r\n'+(form==='double-click'?proof.PAUSE_LINE+'\r\n':'')})}),{code:'ENTRY_OUTPUT_UNEXPECTED',entry:'Verify-PiRaiders.cmd',form:'console'});
  await assert.rejects(proof.proveEntryWindows({runForm:async(form,name)=>({exitCode:proof.CASES.find(c=>c.name===name).exitCode,stdout:'\r\n'})}),{code:'ENTRY_OUTPUT_UNEXPECTED',entry:'Verify-PiRaiders.cmd'});
  await assert.rejects(proof.proveEntryWindows({}),{code:'PROOF_OPTIONS_INVALID'});
});

test('the bench job\'s second run is the double-click form, must wait, and the bench checks see its lines without the sentence',async()=>{
  const plainCalls=[],formCalls=[];
  const plain=async(name,args)=>{plainCalls.push(args.length);return{exitCode:args.length?2:0,stdout:'first\r\nPASS  x\r\n'};};
  const runForm=async(form,name)=>{formCalls.push([form,name]);return{exitCode:0,stdout:'first\r\nPASS  x\r\n\r\n'+proof.PAUSE_LINE+'\r\n'};};
  const run=doubleClickSecondRun(plain,runForm);
  assert.equal((await run('Test-PiRaiders.cmd',['--no-such-option'])).exitCode,2);
  assert.equal((await run('Test-PiRaiders.cmd',[])).stdout,'first\r\nPASS  x\r\n');
  assert.deepEqual(await run('Test-PiRaiders.cmd',[]),{exitCode:0,stdout:'first\r\nPASS  x\r\n'});
  assert.deepEqual(plainCalls,[1,0]);
  assert.deepEqual(formCalls,[['double-click','Test-PiRaiders.cmd']]);
  const noWait=doubleClickSecondRun(plain,async()=>({exitCode:0,stdout:'first\r\nPASS  x\r\n'}));
  await noWait('Test-PiRaiders.cmd',[]);
  await assert.rejects(noWait('Test-PiRaiders.cmd',[]),{code:'ENTRY_DID_NOT_WAIT',run:2});
});
