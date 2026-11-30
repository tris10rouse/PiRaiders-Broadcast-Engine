#!/usr/bin/env node
'use strict';
// BE-006 item 5f part 3: on hosted Windows, the CI-built ZIP extracted under
// a path with spaces, Unicode and `!`, then its real root entries
// Setup-PiRaiders.cmd (twice, then a wrong argument) and
// Diagnose-PiRaiders.cmd in source mode over a synthetic exchange folder,
// with Verify-PiRaiders.cmd before and after (Q-013); before them (Q-039)
// Verify, Launch, Setup and Diagnose in the double-click form wait for a key
// and in every other form do not (scripts/entry-window-proof.cjs)
// (steps in scripts/bundle-entries-proof.cjs). The entries run with the
// bundled Node only: no Node, NODE_PATH, NODE_OPTIONS or npm on the path.
//
//   node scripts/smoke-windows-entries.cjs <zip> <evidence folder>
//
// Writes <evidence>/windows-bundle-entries.json (fixed words and codes only)
// and audits the folder with the evidence privacy check before the upload.
// CI evidence only: no stadium PC, Caspar, NDI or board is involved.
const fs=require('node:fs'),fsp=require('node:fs/promises'),os=require('node:os'),path=require('node:path');
const {execFileSync,execFile,spawn}=require('node:child_process');
const {verifyManifest}=require('./lib/windows-bundle.cjs');
const {proveBundleEntries}=require('./bundle-entries-proof.cjs');
const {proveEntryWindows,FORMS,CASES}=require('./entry-window-proof.cjs');
const {auditEvidence,removeViolations}=require('./proof-evidence-privacy.cjs');

const ENTRIES=new Set(['Setup-PiRaiders.cmd','Diagnose-PiRaiders.cmd','Verify-PiRaiders.cmd','Test-PiRaiders.cmd']);
const ARGUMENT=/^--[a-z-]{1,32}$/;

// The environment the entries get: the system folders only on the path.
function plainEnvironment(){
  const env={...process.env};
  for(const key of Object.keys(env))if(/^path$/i.test(key)||/^node_(?:options|path)$/i.test(key)||/^npm_/i.test(key))delete env[key];
  env.Path=[path.join(process.env.SystemRoot,'System32'),process.env.SystemRoot].join(';');
  return env;
}
// Runs one root entry through PowerShell; its path and argument enter only
// as environment data, never as script text. Q-033: the bench test's entry
// runs longer than the others (timeoutMs).
function entryRunner(root,powershell,cwd,{timeoutMs=120000}={}){
  const base=plainEnvironment();
  return(name,args)=>new Promise((resolve,reject)=>{
    if(!ENTRIES.has(name)||!Array.isArray(args)||args.length>1||args.some(a=>!ARGUMENT.test(a)))return reject(Object.assign(Error('ENTRY_CALL_INVALID'),{code:'ENTRY_CALL_INVALID'}));
    const env={...base,PIRAIDERS_ENTRY:path.join(root,name),PIRAIDERS_ENTRY_ARG:args[0]||''};
    const command=args.length?'& $env:PIRAIDERS_ENTRY $env:PIRAIDERS_ENTRY_ARG; exit $LASTEXITCODE':'& $env:PIRAIDERS_ENTRY; exit $LASTEXITCODE';
    execFile(powershell,['-NoLogo','-NoProfile','-NonInteractive','-Command',command],{cwd,env,windowsHide:true,shell:false,timeout:timeoutMs,maxBuffer:65536,encoding:'utf8'},(error,stdout)=>{
      if(error&&(error.killed||typeof error.code!=='number'))return reject(Object.assign(Error('ENTRY_FAILED'),{code:'ENTRY_FAILED'}));
      resolve({exitCode:error?error.code:0,stdout});
    });
  });
}

// Q-039: one root entry, no arguments, started in one form of
// scripts/entry-window-proof.cjs. CI and PIRAIDERS_NO_PAUSE are unset (the
// no-pause form sets the latter), so the entry's own detection decides.
// stdin is the null device: a wrong wait ends at once and shows as the
// sentence. The console form types two lines into a cmd.exe console.
const WINDOW_ENTRIES=new Set([...CASES.map(c=>c.name),'Test-PiRaiders.cmd']);
function formRunner(root,powershell,cwd,{timeoutMs=120000}={}){
  const base=plainEnvironment();
  for(const key of Object.keys(base))if(/^(?:ci|piraiders_no_pause)$/i.test(key))delete base[key];
  const cmd=path.join(process.env.SystemRoot,'System32','cmd.exe');
  return(form,name)=>new Promise((resolve,reject)=>{
    if(!FORMS.includes(form)||!WINDOW_ENTRIES.has(name))return reject(Object.assign(Error('ENTRY_CALL_INVALID'),{code:'ENTRY_CALL_INVALID'}));
    const entry=path.join(root,name),env={...base,PIRAIDERS_ENTRY:entry};
    let file=cmd,args,verbatim=true,input=null;
    if(form==='double-click'||form==='double-click-no-pause'){args=['/c','""'+entry+'" "'];if(form==='double-click-no-pause')env.PIRAIDERS_NO_PAUSE='1';}
    else if(form==='node-shell')args=['/d','/s','/c','""'+entry+'""'];
    else if(form==='console'){args=['/d','/q'];input='"%PIRAIDERS_ENTRY%"\r\nexit %ERRORLEVEL%\r\n';}
    else{file=powershell;verbatim=false;args=['-NoLogo','-NoProfile','-NonInteractive','-Command','& $env:PIRAIDERS_ENTRY; exit $LASTEXITCODE'];}
    const child=spawn(file,args,{cwd,env,windowsHide:true,shell:false,windowsVerbatimArguments:verbatim,stdio:[input===null?'ignore':'pipe','pipe','ignore']});
    let stdout='',settled=false;
    const timer=setTimeout(()=>{child.kill();done(Object.assign(Error('ENTRY_FAILED'),{code:'ENTRY_FAILED',form}));},timeoutMs);
    const done=(error,value)=>{if(settled)return;settled=true;clearTimeout(timer);error?reject(error):resolve(value);};
    child.stdout.setEncoding('utf8');
    child.stdout.on('data',chunk=>{if(stdout.length<65536)stdout+=chunk;});
    child.on('error',()=>done(Object.assign(Error('ENTRY_FAILED'),{code:'ENTRY_FAILED',form})));
    child.on('close',code=>done(null,{exitCode:code,stdout}));
    if(input!==null){child.stdin.on('error',()=>{});child.stdin.end(input);}
  });
}

async function smokeWindowsEntries(archive,evidence){
  if(process.platform!=='win32'||process.arch!=='x64')throw Error('Windows x64 is required for the bundle entries proof');
  const work=fs.mkdtempSync(path.join(os.tmpdir(),'PiRaiders entries 鷹 ! ')),extraction=path.join(work,'Extracted package');
  const root=path.join(extraction,'PiRaiders-Development'),proofWork=path.join(work,'proof work');
  const powershell=path.join(process.env.SystemRoot,'System32','WindowsPowerShell','v1.0','powershell.exe');
  try{
    fs.mkdirSync(extraction);fs.mkdirSync(proofWork);
    execFileSync(powershell,['-NoLogo','-NoProfile','-NonInteractive','-Command',
      'Add-Type -AssemblyName System.IO.Compression.FileSystem; [System.IO.Compression.ZipFile]::ExtractToDirectory($env:PIRAIDERS_SMOKE_ARCHIVE, $env:PIRAIDERS_SMOKE_EXTRACT)'],{
      env:{...process.env,PIRAIDERS_SMOKE_ARCHIVE:path.resolve(archive),PIRAIDERS_SMOKE_EXTRACT:extraction},stdio:'inherit',windowsHide:true,timeout:900000});
    const manifest=verifyManifest(root);
    // Q-039 first, on the fresh extraction: it writes nothing.
    const windows=await proveEntryWindows({runForm:formRunner(root,powershell,work)});
    const result=await proveBundleEntries({root,work:proofWork,runEntry:entryRunner(root,powershell,work),graphicsRanRequired:true});
    const record={...result,entryWindows:windows,sourceCommit:/^[0-9a-f]{40}$/.test(manifest.commitSHA)?manifest.commitSHA:null,manifestVerified:true,
      pathSpacesUnicodeBang:true,bundledNodeOnly:true,claims:'hosted Windows CI only; no stadium PC, Caspar, NDI or board'};
    await fsp.mkdir(evidence,{recursive:true});
    await fsp.writeFile(path.join(evidence,'windows-bundle-entries.json'),JSON.stringify(record,null,2)+'\n',{flag:'wx'});
    const privatePaths=[work,extraction,root,proofWork,path.join(proofWork,'proof','exchange'),path.join(root,'app')];
    for(const p of [...privatePaths])try{const real=fs.realpathSync.native(p);if(!privatePaths.includes(real))privatePaths.push(real);}catch{}
    const audit=await auditEvidence(evidence,privatePaths);
    if(audit.violations.length){await removeViolations(evidence,audit.violations);throw Object.assign(Error('EVIDENCE_NOT_PRIVATE'),{code:'EVIDENCE_NOT_PRIVATE',violations:audit.violations});}
    console.log(JSON.stringify(record));
    return record;
  }finally{fs.rmSync(work,{recursive:true,force:true,maxRetries:10,retryDelay:100});}
}

if(require.main===module){
  const [archive='build/windows/PiRaiders-Development-win-x64.zip',evidence='build/windows-entries-evidence']=process.argv.slice(2);
  smokeWindowsEntries(path.resolve(archive),path.resolve(evidence)).catch(error=>{
    // Codes and the fixed fields only; never a message that could hold a path.
    const fixed=typeof error.code==='string'&&/^[A-Z][A-Z0-9_]{0,63}$/.test(error.code)?error.code:'UNEXPECTED',kind=typeof error.name==='string'&&/^[A-Za-z]{1,32}$/.test(error.name)?error.name:null;
    console.error(JSON.stringify({event:'windows-bundle-entries-proof-failed',code:fixed,kind,answerCode:error.answerCode??null,exitCode:Number.isInteger(error.exitCode)?error.exitCode:null,
      state:typeof error.state==='string'?error.state:null,
      entry:typeof error.entry==='string'&&/^[A-Z][A-Za-z]{1,15}-PiRaiders\.cmd$/.test(error.entry)?error.entry:null,form:typeof error.form==='string'&&/^[a-z-]{1,32}$/.test(error.form)?error.form:null,fixed:error.fixed??null,violations:error.violations??null}));
    process.exitCode=1;
  });
}
module.exports={smokeWindowsEntries,plainEnvironment,entryRunner,formRunner};
