#!/usr/bin/env node
'use strict';
// Q-033 (part of Q-024): on hosted Windows, the CI-built ZIP extracted under
// a path with spaces, Unicode and `!`, then its real root entry
// Test-PiRaiders.cmd: once with a wrong argument (exit 2), then twice
// without, each run required to print PASS (steps and checks in
// scripts/bench-cmd-proof.cjs); the second as a double-click starts it, so it
// must also end on "Press any key to close this window." (Q-039). The entry runs with the bundled Node only:
// no Node, NODE_PATH, NODE_OPTIONS or npm on the path.
//
//   node scripts/smoke-windows-bench.cjs <zip> <evidence folder>
//
// Writes <evidence>/windows-bench-test.json (fixed words, codes and timings)
// and the last run's summary lines in bench-summary.json (fixed codes, counts
// and timings by construction), and audits the folder with the evidence privacy check
// before the upload. A failed run keeps its summary too. Hosted Windows CI
// evidence only: the bench test runs the ZIP's own app, CasparCG and NDI
// sender with demo data; nothing receives the NDI picture, and no stadium
// PC, board or on-air claim follows.
// Q-134: after the bench passes, the tray program on the same extraction
// (scripts/smoke-windows-tray.cjs, evidence windows-tray.json).
const fs=require('node:fs'),fsp=require('node:fs/promises'),os=require('node:os'),path=require('node:path');
const {execFileSync}=require('node:child_process');
const {verifyManifest}=require('./lib/windows-bundle.cjs');
const {entryRunner,formRunner}=require('./smoke-windows-entries.cjs');
const {splitPause}=require('./entry-window-proof.cjs');
const {proveBenchCommand}=require('./bench-cmd-proof.cjs');
const {auditEvidence,removeViolations}=require('./proof-evidence-privacy.cjs');
const {smokeWindowsTray,stageError,fixedSyscall}=require('./smoke-windows-tray.cjs');
const {identityReason}=require('./windows-process-evidence.cjs');
const {BENCH_PORTS}=require('./lib/bench-test.cjs');

// One run's bound: the bench's own bounds (app start 60 s, renderer 120 s,
// slides, close) plus Verify, Setup and Diagnose, with a margin.
const RUN_TIMEOUT_MS=600000;

// Q-039: the second run without arguments starts as a double-click does
// (Explorer's command line, CI unset, stdin the null device) and must end on
// the wait's sentence; the sentence is taken off before the bench's checks.
// The wrong argument and the first run go through `plain` as before.
function doubleClickSecondRun(plain,runForm){
  let runs=0;
  return async(name,args)=>{
    if(args.length||++runs!==2)return plain(name,args);
    const r=await runForm('double-click',name),out=splitPause(r.stdout);
    if(!out.paused||out.stray)throw Object.assign(Error('ENTRY_DID_NOT_WAIT'),{code:'ENTRY_DID_NOT_WAIT',run:2,exitCode:Number.isInteger(r.exitCode)?r.exitCode:null});
    return{exitCode:r.exitCode,stdout:out.lines.join('\r\n')+'\r\n'};
  };
}

// The bench summary as evidence: its lines in bench-summary.json (the
// evidence privacy check allows .json and .png names only). Missing: nothing.
async function writeSummaryEvidence(summaryFile,evidence){
  let text;try{text=await fsp.readFile(summaryFile,'utf8');}catch{return null;}
  const file=path.join(evidence,'bench-summary.json');
  await fsp.writeFile(file,JSON.stringify({event:'windows-bench-summary',lines:text.split('\n').filter(Boolean)},null,2)+'\n',{flag:'wx'});
  return file;
}

// Q-139: removing the work folder never hides the failure before it: that
// failure keeps its own code and carries the removal's code and system call
// as `cleanup`; with no failure before it, the removal's error is the failure
// (step CLEANUP, op WORK_FOLDER_REMOVE). `rm` is replaced in Linux tests only.
function removeWork(work,failure,rm=fs.rmSync){
  try{rm(work,{recursive:true,force:true,maxRetries:10,retryDelay:100});}
  catch(error){
    if(!failure)throw stageError('CLEANUP','WORK_FOLDER_REMOVE',error);
    // A thrown string or number has no field to carry it: the earlier failure stands as it is.
    if(typeof failure!=='object')return;
    failure.cleanup={code:typeof error.code==='string'&&/^[A-Z][A-Z0-9_]{0,63}$/.test(error.code)?error.code:'UNEXPECTED',syscall:fixedSyscall(error.syscall)};
  }
}

async function smokeWindowsBench(archive,evidence){
  if(process.platform!=='win32'||process.arch!=='x64')throw Error('Windows x64 is required for the bench test proof');
  const work=fs.mkdtempSync(path.join(os.tmpdir(),'PiRaiders bench 鷹 ! ')),extraction=path.join(work,'Extracted package');
  const root=path.join(extraction,'PiRaiders-Development');
  const powershell=path.join(process.env.SystemRoot,'System32','WindowsPowerShell','v1.0','powershell.exe');
  await fsp.mkdir(evidence,{recursive:true});
  let thrown=null;
  try{
    fs.mkdirSync(extraction);
    execFileSync(powershell,['-NoLogo','-NoProfile','-NonInteractive','-Command',
      'Add-Type -AssemblyName System.IO.Compression.FileSystem; [System.IO.Compression.ZipFile]::ExtractToDirectory($env:PIRAIDERS_SMOKE_ARCHIVE, $env:PIRAIDERS_SMOKE_EXTRACT)'],{
      env:{...process.env,PIRAIDERS_SMOKE_ARCHIVE:path.resolve(archive),PIRAIDERS_SMOKE_EXTRACT:extraction},stdio:'inherit',windowsHide:true,timeout:900000});
    const manifest=verifyManifest(root);
    let record,failure=null;
    const runEntry=doubleClickSecondRun(entryRunner(root,powershell,work,{timeoutMs:RUN_TIMEOUT_MS}),formRunner(root,powershell,work,{timeoutMs:RUN_TIMEOUT_MS}));
    try{record=await proveBenchCommand({root,runEntry});}
    catch(error){failure=error;}
    // The summary the operator would send back, kept as evidence (pass or fail).
    await writeSummaryEvidence(path.join(root,'app','bench-test','bench-summary.txt'),evidence);
    if(!failure){
      record={...record,secondRunDoubleClickWaited:true,sourceCommit:/^[0-9a-f]{40}$/.test(manifest.commitSHA)?manifest.commitSHA:null,manifestVerified:true,
        pathSpacesUnicodeBang:true,bundledNodeOnly:true,claims:'hosted Windows CI only; demo data; no stadium PC, board, receiver or on-air claim'};
      await fsp.writeFile(path.join(evidence,'windows-bench-test.json'),JSON.stringify(record,null,2)+'\n',{flag:'wx'});
      // Q-134: then the tray program on the same extraction, the bench's demo
      // machine file as the operator's (scripts/smoke-windows-tray.cjs).
      try{const tray=await smokeWindowsTray({root,port:BENCH_PORTS.spx,evidence});console.log(JSON.stringify(tray));}
      catch(error){failure=error;}
    }
    const privatePaths=[work,extraction,root,path.join(root,'app'),path.join(root,'app','bench-test')];
    for(const p of [...privatePaths])try{const real=fs.realpathSync.native(p);if(!privatePaths.includes(real))privatePaths.push(real);}catch{}
    const audit=await auditEvidence(evidence,privatePaths);
    if(audit.violations.length){await removeViolations(evidence,audit.violations);throw Object.assign(Error('EVIDENCE_NOT_PRIVATE'),{code:'EVIDENCE_NOT_PRIVATE',violations:audit.violations});}
    // The summary is fixed codes, counts and timings, audited above: shown in the log.
    try{for(const line of JSON.parse(await fsp.readFile(path.join(evidence,'bench-summary.json'),'utf8')).lines)console.log(line);}catch{}
    if(failure)throw failure;
    console.log(JSON.stringify(record));
    return record;
  }catch(error){thrown=error;throw error;}
  finally{removeWork(work,thrown);}
}

// Codes and the fixed fields only; never a message that could hold a path.
// Q-139: the system call that answered (syscall, e.g. copyfile) and, when
// removing the work folder failed after another failure, its code and call.
// Q-140: the tray op that threw (failedOp), its kind (errorKind) and, for the
// process table's identity checks, their fixed reason (reasonOf is the
// process table's own reader; a test passes another to prove the filter).
function failureLine(error,reasonOf=identityReason){
  const fixed=v=>typeof v==='string'&&/^[A-Z][A-Z0-9_]{0,63}$/.test(v)?v:null;
  return{event:'windows-bench-test-proof-failed',code:fixed(error.code)||'UNEXPECTED',failedStep:fixed(error.failedStep),failedCode:fixed(error.failedCode),
    failedOp:fixed(error.failedOp),errorKind:fixed(error.errorKind),syscall:fixedSyscall(error.syscall),
    cleanup:error.cleanup&&typeof error.cleanup==='object'?{code:fixed(error.cleanup.code),syscall:fixedSyscall(error.cleanup.syscall)}:null,processIdentityReason:fixed(reasonOf(error)),
    exitCode:Number.isInteger(error.exitCode)?error.exitCode:null,stepIndex:Number.isInteger(error.stepIndex)?error.stepIndex:null,
    stepCount:Number.isInteger(error.stepCount)?error.stepCount:null,run:Number.isInteger(error.run)?error.run:null,
    count:Number.isSafeInteger(error.count)?error.count:null,
    state:typeof error.state==='string'&&/^[a-z-]{1,16}$/.test(error.state)?error.state:null,
    traySteps:Array.isArray(error.steps)?error.steps.map(s=>fixed(s.step)).filter(Boolean):null,
    extraIn:error.extraIn&&typeof error.extraIn==='object'?Object.fromEntries(['extraApp','extraAppLog','extraSoftwareMirror','extraOther'].map(k=>[k,Number.isSafeInteger(error.extraIn[k])?error.extraIn[k]:null])):null,
    violations:error.violations??null};
}

if(require.main===module){
  const [archive='build/windows/PiRaiders-Development-win-x64.zip',evidence='build/windows-bench-evidence']=process.argv.slice(2);
  smokeWindowsBench(path.resolve(archive),path.resolve(evidence)).catch(error=>{
    console.error(JSON.stringify(failureLine(error)));
    process.exitCode=1;
  });
}
module.exports={smokeWindowsBench,writeSummaryEvidence,doubleClickSecondRun,failureLine,removeWork};
