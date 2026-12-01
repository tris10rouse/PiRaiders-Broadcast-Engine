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
