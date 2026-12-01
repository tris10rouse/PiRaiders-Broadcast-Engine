'use strict';
// Q-050: the prepared-event proof's failure line names the RossTalk command that
// failed, the answer it got (kind and fixed code only) and the runtime's state as
// fixed words, booleans and counts. Ids, deck names and source names never appear.
const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
test('prepared runtime diagnostic keeps fixed words, booleans and counts only (Q-050)',()=>{
  const {preparedRuntimeDiagnostic,preparedRuntimeDiagnosticOf}=require('../scripts/ndi-proof-diagnostics.cjs');
  assert.equal(preparedRuntimeDiagnostic(null),null);assert.equal(preparedRuntimeDiagnostic(undefined),null);
  const snapshot={eventId:'private-event-id',state:'ready',lastError:'HANDLER_FAILED',windowAllowed:true,generation:3,ready:true,deckId:'private-deck-id',slideCount:2,
    sourceName:'PRIVATE SOURCE NAME',mode:'manual',index:null,output:'ndi',preparing:false,closed:false,restartsExhausted:false};
  assert.deepEqual(preparedRuntimeDiagnostic(snapshot),{state:'ready',lastError:'HANDLER_FAILED',windowAllowed:true,generation:3,ready:true,slideCount:2,mode:'manual',index:null,output:'ndi',preparing:false,closed:false,restartsExhausted:false});
  assert.doesNotMatch(JSON.stringify(preparedRuntimeDiagnostic(snapshot)),/private|PRIVATE/);
  const hostile=preparedRuntimeDiagnostic({state:'C:\\private path',lastError:'x'.repeat(65),generation:-1,slideCount:1.5,ready:'yes',mode:'http://private',index:'1'});
  assert.equal(hostile.state,'UNRECOGNIZED');assert.equal(hostile.lastError,'UNRECOGNIZED');assert.equal(hostile.generation,null);assert.equal(hostile.slideCount,null);
  assert.equal(hostile.ready,null);assert.equal(hostile.mode,'UNRECOGNIZED');assert.equal(hostile.index,null);assert.doesNotMatch(JSON.stringify(hostile),/private|http/);
  assert.equal(preparedRuntimeDiagnosticOf(undefined),null);assert.equal(preparedRuntimeDiagnosticOf({}),null);
  assert.deepEqual(preparedRuntimeDiagnosticOf({snapshot:()=>{throw Error('PRIVATE C:\\x');}}),{unreadable:true});
  assert.equal(preparedRuntimeDiagnosticOf({snapshot:()=>snapshot}).generation,3);
});
test('prepared-event proof failure line names the last command, the rejected answer, the runtime state and the injected kills (Q-050)',()=>{
  const source=fs.readFileSync(path.join(__dirname,'..','scripts','smoke-prepared-event-windows.cjs'),'utf8');
  const line=source.slice(source.indexOf("event:'prepared-event-proof-fixed-failure'")).split('\n',1)[0];
  assert.match(line,/lastCommand,rejectedAnswer:error\?\.rejectedAnswer\|\|null,runtime:preparedRuntimeDiagnosticOf\(runtime\),injectedKills/);
  // Every RossTalk command in the proof goes through the labelled sender.
  const body=source.slice(source.indexOf('async function main()'));
  assert.equal((body.match(/\bawait command\(/g)||[]).length,1,'only send() calls command()');
  const labels=[...body.matchAll(/\bsend\('([^']*)'/g)].map(m=>m[1]);
  assert.equal(labels.length,9);assert.equal(new Set(labels).size,labels.length,'labels unique');for(const label of labels)assert.match(label,/^[A-Z][A-Z0-9_]{0,31}$/);
  assert.ok(labels.includes('GPI_1_RESTART_LAUNCH'));
  // The deliberate taskkill /F is counted, so its native exit code 1 is not read as a crash.
  assert.match(body,/injectedKills\+\+;execFileSync\('taskkill\.exe'/);
});
test('prepared-event listings: captures repeat only a timed-out query, every listing names its step, a timeout gets a fixed code (Q-058)',()=>{
  const {captureListing,observeListing}=require('../scripts/smoke-prepared-event-windows.cjs');
  const timeout=()=>Object.assign(Error('spawnSync powershell.exe ETIMEDOUT C:\\private'),{code:'ETIMEDOUT'});
  const counts=()=>({captureQueries:0,captureTimeouts:0,maxCaptureMs:0,observeQueries:0,observeTimeouts:0,step:null});
  const rows=[{ProcessId:1}];let calls=0,seen=counts();
  // A capture repeats a timed-out query (at most 3 attempts) and counts each.
  assert.equal(captureListing(seen,'OFFLINE_CRASH_ROOT',{read:()=>{calls++;if(calls===1)throw timeout();return rows;}}),rows);
  assert.equal(calls,2);assert.equal(seen.captureQueries,2);assert.equal(seen.captureTimeouts,1);assert.equal(seen.step,'OFFLINE_CRASH_ROOT');
  // Three timeouts: the error is the fixed code, never the system's own words.
  calls=0;seen=counts();
  assert.throws(()=>captureListing(seen,'WINDOW_END_TREE',{read:()=>{calls++;throw timeout();}}),error=>error.message==='PROCESS_LISTING_TIMEOUT'&&!/private|powershell/.test(error.message));
  assert.equal(calls,3);assert.equal(seen.captureTimeouts,3);assert.equal(seen.step,'WINDOW_END_TREE');
  // Any other failure is not repeated and keeps its own error.
  const other=Error('TABLE_INVALID');calls=0;seen=counts();
  assert.throws(()=>captureListing(seen,'OFFLINE_CRASH_ROOT',{read:()=>{calls++;throw other;}}),error=>error===other);assert.equal(calls,1);
  // A deadline-bound observation is never repeated, but a timeout still gets the fixed code and its step.
  calls=0;seen=counts();
  assert.throws(()=>observeListing(seen,'TREE_OBSERVE',{read:()=>{calls++;throw timeout();}}),error=>error.message==='PROCESS_LISTING_TIMEOUT');
  assert.equal(calls,1);assert.equal(seen.observeQueries,1);assert.equal(seen.observeTimeouts,1);assert.equal(seen.step,'TREE_OBSERVE');
  assert.equal(observeListing(seen,'TREE_OBSERVE',{read:()=>rows}),rows);assert.equal(seen.observeQueries,2);
  assert.throws(()=>captureListing(seen,'not a fixed step',{read:()=>rows}),/LISTING_STEP_INVALID/);
});
test('prepared-event proof reads every process listing through the labelled helpers and prints their counts (Q-058)',()=>{
  const source=fs.readFileSync(path.join(__dirname,'..','scripts','smoke-prepared-event-windows.cjs'),'utf8');
  const body=source.slice(source.indexOf('async function main()'));
  assert.doesNotMatch(body,/\btable\(\)/,'no cold single listing left in the proof');
  assert.match(body,/captureListing\(processEnumeration,'OFFLINE_CRASH_ROOT'\)/);
  assert.match(body,/observeListing\(processEnumeration,'WINDOW_END_TREE'\)/);
  assert.match(body,/observeListing\(processEnumeration,'TREE_OBSERVE'\)/);
  const line=source.slice(source.indexOf("event:'prepared-event-proof-fixed-failure'")).split('\n',1)[0];
  assert.match(line,/processEnumeration/);
  assert.match(source,/report=\{event:'prepared-event-private-ndi-windows-proof-passed'[^\n]*processEnumeration/);
});
