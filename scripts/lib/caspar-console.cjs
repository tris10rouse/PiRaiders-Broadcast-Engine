'use strict';
const {EventEmitter}=require('node:events');
const {performance}=require('node:perf_hooks');

// One private owned-process generation. Native stdout/stderr are consumed here,
// never forwarded to logs: Caspar's command echoes can contain private URLs.
class CasparConsole extends EventEmitter{
  constructor(child,{timeoutMs=10000,maxLineBytes=16384,maxReplyBytes=256*1024,clock=()=>performance.now()}={}){
    super();
    if(typeof clock!=='function'||!child?.stdin?.write||!child?.stdin?.end||!child?.stdout?.on||!child?.stderr?.on||!child?.on||!Number.isInteger(timeoutMs)||timeoutMs<1||timeoutMs>60000||!Number.isInteger(maxLineBytes)||maxLineBytes<128||maxLineBytes>65536||!Number.isInteger(maxReplyBytes)||maxReplyBytes<maxLineBytes||maxReplyBytes>1024*1024)throw Error('CONSOLE_OPTIONS');
    Object.assign(this,{child,timeoutMs,maxLineBytes,maxReplyBytes,clock});this.pending=null;this.closed=false;this.sequence=0;this.answered=0;this.buffer=Buffer.alloc(0);
    // Counts and times only (Q-048): what a failure line may say about this console.
    this.lastOutputAt=null;this.faultEvidence=null;
    child.stdout.on('data',bytes=>this.consume(bytes));
    child.stderr.on('data',()=>{});
    child.stdout.on('error',()=>this.fail('CONSOLE_OUTPUT'));
    child.stderr.on('error',()=>this.fail('CONSOLE_OUTPUT'));
    child.stdin.on('error',()=>this.fail('CONSOLE_INPUT'));
    child.on('error',()=>this.fail('CONSOLE_PROCESS'));
    child.on('close',()=>this.fail('CONSOLE_CLOSED'));
    child.stdout.on('end',()=>this.fail('CONSOLE_OUTPUT_CLOSED'));
  }
  // With `refusable` a 4xx or 5xx answer is the answer: that command could not be done, and nothing is wrong with Caspar.
  request(command,{status=202,refusable=false}={}){
    if(typeof command!=='string'||!command.length||Buffer.byteLength(command,'utf16le')>8192||/[\x00-\x1f\x7f]/.test(command)||!Number.isInteger(status)||status<200||status>299||typeof refusable!=='boolean')return Promise.reject(Error('CONSOLE_COMMAND'));
    if(this.closed)return Promise.reject(Error('CONSOLE_CLOSED'));
    if(this.pending)return Promise.reject(Error('CONSOLE_BUSY'));
    if(this.sequence>=0xffffffff){this.fail('CONSOLE_SEQUENCE');return Promise.reject(Error('CONSOLE_SEQUENCE'));}
    const id='p'+(++this.sequence);
    return new Promise((resolve,reject)=>{
      const timer=setTimeout(()=>this.fail('CONSOLE_TIMEOUT'),this.timeoutMs);
      this.pending={id,status,refusable,resolve,reject,timer,bytes:0,lines:0,at:this.clock()};
      try{this.child.stdin.write(Buffer.from('REQ '+id+' '+command+'\r\n','utf16le'),error=>{if(error)this.fail('CONSOLE_INPUT');});}
      catch{this.fail('CONSOLE_INPUT');}
    });
  }
  consume(chunk){
    if(this.closed)return;
    const bytes=Buffer.isBuffer(chunk)?chunk:Buffer.from(chunk);
    this.lastOutputAt=this.clock();
    if(this.pending){this.pending.bytes+=bytes.length;if(this.pending.bytes>this.maxReplyBytes)return this.fail('CONSOLE_REPLY_LIMIT');}
    // Work in bounded pieces: a chunk may contain many short log lines.
    let offset=0;
    while(offset<bytes.length&&!this.closed){
      const end=bytes.indexOf(10,offset),limit=end<0?bytes.length:end;
      if(this.buffer.length+limit-offset>this.maxLineBytes)return this.fail('CONSOLE_LINE_LIMIT');
      this.buffer=Buffer.concat([this.buffer,bytes.subarray(offset,limit)]);
      if(end<0)return;
      // Windows CRT Unicode text output can expand AMCP CRLF to CRCRLF.
      // Accept only the two documented forms; extra control bytes still fail.
      let line=this.buffer;for(let n=0;n<2&&line[line.length-1]===13;n++)line=line.subarray(0,line.length-1);
      this.buffer=Buffer.alloc(0);offset=end+1;
      let text=line.toString('utf8');
      if(this.pending)this.pending.lines++;
      // A log line of Caspar's may be cut by the answer: "[…] Received message … #RES p7 202 CLEAR OK".
      const inside=this.pending&&!text.startsWith('#RES ')?text.lastIndexOf('#RES '+this.pending.id+' '):-1;
      if(inside>0)text=text.slice(inside);
      if(!text.startsWith('#RES '))continue;
      const match=/^#RES (p[0-9]{1,10}) ([0-9]{3})(?: [^\x00-\x1f\x7f]*)?$/.exec(text);
      if(!match||!this.pending||match[1]!==this.pending.id)return this.fail('CONSOLE_PROTOCOL');
      const p=this.pending;
      const status=Number(match[2]);
      if(status!==p.status&&!(p.refusable&&status>=400))return this.fail('CONSOLE_REJECTED');
      this.pending=null;this.answered++;clearTimeout(p.timer);p.resolve({status});
    }
  }
  fail(code){
    if(this.closed)return;this.closed=true;this.buffer=Buffer.alloc(0);
    const pending=this.pending;this.pending=null;
    const at=this.clock();
    this.faultEvidence={fault:code,pendingReplyBytes:pending?pending.bytes:null,pendingReplyLines:pending?pending.lines:null,hostLiveAtFault:this.hostLive(),
      msSinceOutputAtFault:this.lastOutputAt===null?null:Math.max(0,Math.floor(at-this.lastOutputAt)),msSinceRequestAtFault:pending?Math.max(0,Math.floor(at-pending.at)):null};
    if(pending){clearTimeout(pending.timer);pending.reject(Error(code));}
    // EOF terminates containment independently of a blocked native command.
    try{this.child.stdin.end();}catch{}
    this.emit('fault',{code});
  }
  close(){this.fail('CONSOLE_CLOSED');}
  hostLive(){return this.child.exitCode===null&&this.child.signalCode===null;}
  // Fixed codes, counts, booleans and whole milliseconds: never output text or commands.
  diagnostics(){
    const f=this.faultEvidence||{fault:null,pendingReplyBytes:null,pendingReplyLines:null,hostLiveAtFault:null,msSinceOutputAtFault:null,msSinceRequestAtFault:null};
    return{fault:f.fault,requests:this.sequence,answered:this.answered,pendingReplyBytes:f.pendingReplyBytes,pendingReplyLines:f.pendingReplyLines,hostLiveAtFault:f.hostLiveAtFault,hostLiveNow:this.hostLive(),msSinceOutputAtFault:f.msSinceOutputAtFault,msSinceRequestAtFault:f.msSinceRequestAtFault};
  }
}
module.exports={CasparConsole};
