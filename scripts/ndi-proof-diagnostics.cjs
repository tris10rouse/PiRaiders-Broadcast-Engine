'use strict';
// Disposable proof diagnostics: fixed categories only, never native arguments,
// paths, stderr, assertion value diffs or private presentation capabilities.
const assert=require('node:assert/strict');
function fixedFailure(error){
  const message=error instanceof assert.AssertionError?error.message.split('\n',1)[0]:error?.message;
  return typeof message==='string'&&/^[A-Z_][A-Z_0-9]{0,79}$/.test(message)?message:'ASSERTION_OR_COMPONENT_FAILED';
}
function systemFailure(error){
  return ['ETIMEDOUT','ENOENT','EACCES','EPERM','EINVAL','ENOBUFS'].includes(error?.code)?error.code:null;
}
// Fixed vocabulary for an uncoded failure: what kind of thing failed, never its
// message, command, path or output. A child killed at its timeout (execFile)
// carries no errno code, only killed:true; execFileSync reports ETIMEDOUT.
function failureKind(error){
  if(!error||(typeof error!=='object'&&typeof error!=='function'))return 'NON_ERROR';
  if(error instanceof assert.AssertionError)return 'ASSERTION';
  if(error.killed===true)return 'CHILD_KILLED';
  const system=systemFailure(error);if(system)return system;
  if(Number.isSafeInteger(error.status)||Number.isSafeInteger(error.code))return 'CHILD_EXIT';
  if(error instanceof SyntaxError)return 'PARSE';
  if(error instanceof TypeError||error instanceof RangeError||error instanceof ReferenceError)return 'PROGRAM';
  return 'OTHER';
}
// Q-040: a rejected answer's first line reduced to its kind and fixed code. A
// RossTalk refusal is `ERR <sequence> <CODE>`; a Caspar answer starts with a
// three-digit status. Nothing else of the line (paths, URLs, echoed text) is kept.
function answerSummary(line){
  if(typeof line!=='string')return{kind:'OTHER'};
  const err=/^ERR (\d{1,15}) (\S{1,200})$/.exec(line);
  if(err)return{kind:'ERR',sequence:Number(err[1]),code:/^[A-Z_][A-Z_0-9]{0,63}$/.test(err[2])?err[2]:null};
  const status=/^([1-5]\d\d)(?: |$)/.exec(line);if(status)return{kind:'STATUS',status:Number(status[1])};
  if(line.startsWith('OK '))return{kind:'OK'};
  return{kind:'OTHER'};
}
// Q-040: the RossTalk session's state at a failure, as fixed words, booleans and
// counts. Ids, epochs, deck names and slide paths are never copied.
function sessionDiagnostic(snapshot){
  if(!snapshot||typeof snapshot!=='object')return null;
  const word=v=>v===null||v===undefined?null:typeof v==='string'&&/^[A-Za-z][A-Za-z0-9_]{0,63}$/.test(v)?v:'UNRECOGNIZED';
  const count=v=>Number.isSafeInteger(v)&&v>=0?v:null,flag=v=>typeof v==='boolean'?v:null;
  const pick=(value,shape)=>{const out={},from=value&&typeof value==='object'?value:{};for(const [key,kind]of Object.entries(shape))out[key]=kind(from[key]);return out;};
  const p=snapshot.presentation&&typeof snapshot.presentation==='object'?snapshot.presentation:{};
  return{state:word(snapshot.state),lastError:word(snapshot.lastError),
    transport:pick(snapshot.transport,{state:word,faulted:flag,connections:count,queued:count,inFlight:flag,accepted:count,completed:count,rejected:count,failed:count,timedOut:count,cancelled:count}),
    controller:pick(p.controller,{state:word,mode:word,index:count,queued:count,busy:flag}),
    renderer:pick(p.renderer,{connected:flag,ready:flag,presentation:word,pending:count,lastError:word}),
    reload:pick(p.reload,{state:word,lastError:word})};
}
// Read inside a catch block: a snapshot that throws must never replace the
// proof's own failure or drop its diagnostic line.
function sessionDiagnosticOf(session){
  if(!session||typeof session.snapshot!=='function')return null;
  try{return sessionDiagnostic(session.snapshot());}catch{return{unreadable:true};}
}
// Q-050: the prepared-event runtime's state at a failure. Event, deck and
// source names are never copied; only fixed words, booleans and counts.
function preparedRuntimeDiagnostic(snapshot){
  if(!snapshot||typeof snapshot!=='object')return null;
  const word=v=>v===null||v===undefined?null:typeof v==='string'&&/^[A-Za-z][A-Za-z0-9_]{0,63}$/.test(v)?v:'UNRECOGNIZED';
  const count=v=>Number.isSafeInteger(v)&&v>=0?v:null,flag=v=>typeof v==='boolean'?v:null;
  return{state:word(snapshot.state),lastError:word(snapshot.lastError),windowAllowed:flag(snapshot.windowAllowed),generation:count(snapshot.generation),ready:flag(snapshot.ready),
    slideCount:count(snapshot.slideCount),mode:word(snapshot.mode),index:count(snapshot.index),output:word(snapshot.output),preparing:flag(snapshot.preparing),closed:flag(snapshot.closed),restartsExhausted:flag(snapshot.restartsExhausted)};
}
function preparedRuntimeDiagnosticOf(runtime){
  if(!runtime||typeof runtime.snapshot!=='function')return null;
  try{return preparedRuntimeDiagnostic(runtime.snapshot());}catch{return{unreadable:true};}
}
module.exports={fixedFailure,systemFailure,failureKind,answerSummary,sessionDiagnostic,sessionDiagnosticOf,preparedRuntimeDiagnostic,preparedRuntimeDiagnosticOf};
