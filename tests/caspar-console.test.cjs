'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const {spawn}=require('node:child_process');
const {CasparConsole}=require('../scripts/lib/caspar-console.cjs');
// Real pipes and a synthetic peer exercise framing/failure. This is not Caspar
// or Windows evidence; the dedicated Windows workflow proves those separately.
const peer=`let pending=Buffer.alloc(0);process.stdin.on('data',b=>{pending=Buffer.concat([pending,b]);let n;while((n=pending.indexOf(Buffer.from('\\r\\n','utf16le')))>=0){const s=pending.subarray(0,n).toString('utf16le');pending=pending.subarray(n+4);const m=/^REQ (p[0-9]+) (.*)$/.exec(s);if(!m)process.exit(9);const id=m[1],cmd=m[2];if(cmd==='STALL')continue;if(cmd==='CLOSE')return process.exit();if(cmd==='BAD')process.stdout.write('#RES wrong 202 PRIVATE-SECRET\\r\\n');else if(cmd==='REJECT')process.stdout.write('#RES '+id+' 400 PRIVATE-SECRET\\r\\n');else if(cmd==='BIG')process.stdout.write('x'.repeat(20000));else if(cmd==='FLOOD')process.stdout.write(('x\\n').repeat(180000));else{process.stdout.write('native echo PRIVATE-SECRET\\r\\n#RE');setTimeout(()=>process.stdout.write('S '+id+' '+(cmd==='VERSION'?201:202)+' OK'+(cmd.includes('鷹')?'\\r\\r\\n':'\\r\\n')+'version payload\\r\\n'),5);}}});process.stdin.on('end',()=>process.exit());`;
function fixture(t,options){const child=spawn(process.execPath,['-e',peer],{stdio:['pipe','pipe','pipe']});const client=new CasparConsole(child,options);t.after(()=>{client.close();child.kill();});return{child,client};}
test('console client uses UTF16 private pipes and accepts only correlated bounded status',async t=>{
  const{client}=fixture(t);assert.deepEqual(await client.request('VERSION',{status:201}),{status:201});assert.deepEqual(await client.request('PLAY 1-10 "鷹 🏴"'),{status:202});
  for(const value of ['',null,'PLAY\nKILL','PLAY\0','x'.repeat(4097)])await assert.rejects(client.request(value),/CONSOLE_COMMAND/);
  await assert.rejects(client.request('VERSION',{status:400}),/CONSOLE_COMMAND/);client.close();await assert.rejects(client.request('PLAY'),/CONSOLE_CLOSED/);
});
test('native errors, malformed/foreign replies and quotas fail closed without echoing secrets',async t=>{
  for(const [command,code]of [['BAD','CONSOLE_PROTOCOL'],['REJECT','CONSOLE_REJECTED'],['BIG','CONSOLE_LINE_LIMIT'],['FLOOD','CONSOLE_REPLY_LIMIT'],['CLOSE','CONSOLE_OUTPUT_CLOSED']]){
    const{client}=fixture(t);await assert.rejects(client.request(command),error=>error.message===code&&!error.message.includes('SECRET'));assert.equal(client.closed,true);await assert.rejects(client.request('VERSION'),/CONSOLE_CLOSED/);
  }
});
test('stalled commands bound pending work and close independently; late replies cannot resurrect it',async t=>{
  const{client,child}=fixture(t,{timeoutMs:150});const pending=client.request('STALL');await assert.rejects(client.request('VERSION'),/CONSOLE_BUSY/);await assert.rejects(pending,/CONSOLE_TIMEOUT/);assert.equal(client.closed,true);
  client.consume(Buffer.from('#RES p1 202 OK\r\n'));await assert.rejects(client.request('VERSION'),/CONSOLE_CLOSED/);assert.equal(child.stdin.writableEnded,true);
});

test('an answer in the middle of a log line of Caspar is still the answer (issue #315)',async t=>{
  const{client}=fixture(t,{timeoutMs:2000});const answer=client.request('STALL');
  client.consume(Buffer.from('[2026-01-01 00:00:00.000] [info]    Received message from Console: REQ p1 CLEAR 1-20\\r\\n#RES p1 202 CLEAR OK\r\r\n\r\n'));
  assert.deepEqual(await answer,{status:202});
  // Another number inside a log line is no answer to this request.
  const other=client.request('STALL');client.consume(Buffer.from('[info] #RES p1 202 OK\r\n'));assert.equal(client.closed,false);
  client.consume(Buffer.from('[info] #RES p2 404 NO\r\n'));await assert.rejects(other,/CONSOLE_REJECTED/);
});

test('Console proof rejects a single leftover overlay pixel anywhere in black output',()=>{
  const {PNG}=require('pngjs');
  const {checkConsolePixels,consoleConfiguration}=require('../scripts/smoke-caspar-console-windows.cjs');
  const data=Buffer.alloc(1920*1080*4);for(let i=3;i<data.length;i+=4)data[i]=255;
  const encode=()=>PNG.sync.write({width:1920,height:1080,data});checkConsolePixels(encode(),[0,0,0]);
  const corner=(1920*1080-1)*4;data[corner]=255;assert.throws(()=>checkConsolePixels(encode(),[0,0,0]),/BLACK_PIXELS/);data[corner]=0;data[corner+3]=0;assert.throws(()=>checkConsolePixels(encode(),[0,0,0]),/BLACK_PIXELS/);
  const config=consoleConfiguration();assert.match(config,/<controllers\/>/);assert.doesNotMatch(config,/<tcp>/);assert.match(config,/<log-path disabled="true">/);
});

test('Console proof failure line names the step and kind of an uncoded failure without its message',()=>{
  const {consoleFailureReport,amcpStep}=require('../scripts/smoke-caspar-console-windows.cjs');
  const secret='http://127.0.0.1:1234/private#piraiders='+'A'.repeat(43);
  assert.equal(amcpStep('PLAY 1-10 [HTML] "'+secret+'"'),'AMCP_PLAY');assert.equal(amcpStep('VERSION'),'AMCP_VERSION');assert.equal(amcpStep(secret),'AMCP_OTHER');
  const killed=Object.assign(Error('Command failed: powershell.exe '+secret),{killed:true,signal:'SIGTERM',code:null,stderr:secret});
  const report=consoleFailureReport({phase:'START',step:'LISTENER_QUERY',stepElapsedMs:15012.7,error:killed});
  assert.equal(report.code,'ASSERTION_OR_COMPONENT');assert.equal(report.kind,'CHILD_KILLED');assert.equal(report.step,'LISTENER_QUERY');assert.equal(report.stepElapsedMs,15012);
  assert.doesNotMatch(JSON.stringify(report),/private|piraiders|127\.0|powershell/i);
  const coded=consoleFailureReport({phase:'CEF',step:'CEF_WAIT',stepElapsedMs:60000,error:Error('CEF_READY'),captures:['mixer-red']});
  assert.equal(coded.code,'CEF_READY');assert.equal(coded.kind,'OTHER');assert.deepEqual(coded.captures,['mixer-red']);
  const odd=consoleFailureReport({phase:'START',step:secret,stepElapsedMs:-5,error:null});
  assert.equal(odd.step,'UNKNOWN');assert.equal(odd.stepElapsedMs,0);assert.equal(odd.code,'ASSERTION_OR_COMPONENT');assert.equal(odd.kind,'NON_ERROR');
  assert.equal(consoleFailureReport({phase:'START',step:'SETUP',stepElapsedMs:NaN,error:Error('x')}).stepElapsedMs,null);
});

test('Console diagnostics after an unanswered request name counts and host state, never output text (Q-048)',async t=>{
  const quiet=`process.stdout.write('up');process.stdin.on('data',b=>{const s=b.toString('utf16le');if(s.includes(' MUTTER'))process.stdout.write('native echo PRIVATE-SECRET\\r\\nmore PRIVATE-SECRET\\r\\n');else{const m=/REQ (p[0-9]+)/.exec(s);if(m)process.stdout.write('#RES '+m[1]+' 201 OK\\r\\n');}});process.stdin.on('end',()=>process.exit());`;
  const child=spawn(process.execPath,['-e',quiet],{stdio:['pipe','pipe','pipe']});t.after(()=>child.kill());
  // The short time limit is for the answers, not for how long this computer takes to start the peer.
  await new Promise(resolve=>child.stdout.once('data',resolve));
  let clock=1000;const client=new CasparConsole(child,{timeoutMs:300,clock:()=>clock});t.after(()=>client.close());
  assert.deepEqual(client.diagnostics(),{fault:null,requests:0,answered:0,pendingReplyBytes:null,pendingReplyLines:null,hostLiveAtFault:null,hostLiveNow:true,msSinceOutputAtFault:null,msSinceRequestAtFault:null});
  await client.request('VERSION',{status:201});
  const pending=client.request('ADD 1 MUTTER');await new Promise(r=>setTimeout(r,100));clock=1450;await assert.rejects(pending,/CONSOLE_TIMEOUT/);
  const d=client.diagnostics();
  assert.equal(d.fault,'CONSOLE_TIMEOUT');assert.equal(d.requests,2);assert.equal(d.answered,1);assert.ok(d.pendingReplyBytes>0);assert.equal(d.pendingReplyLines,2);
  assert.equal(d.hostLiveAtFault,true);assert.equal(d.msSinceRequestAtFault,450);assert.equal(d.msSinceOutputAtFault,450);
  assert.doesNotMatch(JSON.stringify(d),/SECRET|echo|ADD/);
});

test('Console proof failure line carries console and capture counts in fixed form (Q-048)',()=>{
  const {consoleFailureReport}=require('../scripts/smoke-caspar-console-windows.cjs');
  const secret='http://127.0.0.1:1234/private#piraiders='+'A'.repeat(43);
  const report=consoleFailureReport({phase:'RECOVERY',step:'AMCP_ADD',stepElapsedMs:60000,error:Error('CONSOLE_TIMEOUT'),captures:['restart-black'],
    console:{fault:'CONSOLE_TIMEOUT',requests:31,answered:30,pendingReplyBytes:0,pendingReplyLines:0,hostLiveAtFault:true,hostLiveNow:false,msSinceOutputAtFault:61234.9,msSinceRequestAtFault:60001,extra:secret},
    consoleGenerations:2,capture:{name:'restart-launch-red',attempt:3,extra:secret}});
  assert.deepEqual(report.console,{fault:'CONSOLE_TIMEOUT',requests:31,answered:30,pendingReplyBytes:0,pendingReplyLines:0,hostLiveAtFault:true,hostLiveNow:false,msSinceOutputAtFault:61234,msSinceRequestAtFault:60001});
  assert.equal(report.consoleGenerations,2);assert.deepEqual(report.capture,{name:'restart-launch-red',attempt:3});
  const odd=consoleFailureReport({phase:'RECOVERY',step:'AMCP_ADD',stepElapsedMs:1,error:Error('x'),console:{fault:secret,requests:'9',hostLiveAtFault:'yes'},consoleGenerations:-1,capture:{name:secret,attempt:99}});
  assert.equal(odd.console.fault,'UNKNOWN');assert.equal(odd.console.requests,null);assert.equal(odd.console.hostLiveAtFault,null);assert.equal(odd.consoleGenerations,null);assert.deepEqual(odd.capture,{name:'UNKNOWN',attempt:null});
  assert.doesNotMatch(JSON.stringify(odd),/private|piraiders|127\.0/i);
  const none=consoleFailureReport({phase:'START',step:'SETUP',stepElapsedMs:0,error:Error('x')});
  assert.equal(none.console,null);assert.equal(none.capture,null);assert.equal(none.consoleGenerations,null);
});
