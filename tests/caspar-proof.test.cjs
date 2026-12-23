'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs/promises');
const os=require('node:os');
const path=require('node:path');
const http=require('node:http');
const net=require('node:net');
const crypto=require('node:crypto');
const {PNG}=require('pngjs');
const {download,preparationDiagnostic}=require('../scripts/prepare-caspar-proof.cjs');
const {configuration,checkPixels,command}=require('../scripts/smoke-caspar-windows.cjs');
test('proof download verifies actual streamed bytes and removes corrupt/oversize/failed attempts',async t=>{
  const root=await fs.mkdtemp(path.join(os.tmpdir(),'PiRaiders proof download '));
  const bytes=Buffer.alloc(100000,17),sha256=crypto.createHash('sha256').update(bytes).digest('hex');
  const server=http.createServer((req,res)=>{if(req.url==='/fail'){res.writeHead(503);return res.end();}res.write(bytes.subarray(0,50000));res.end(bytes.subarray(50000));});
  await new Promise(r=>server.listen(0,'127.0.0.1',r));
  t.after(async()=>{await new Promise(r=>server.close(r));await fs.rm(root,{recursive:true,force:true});});
  const pin={name:'fixture',url:'http://127.0.0.1:'+server.address().port,sha256,maxBytes:bytes.length};
  const target=path.join(root,'fixture');
  const result=await download(pin,target);assert.equal(result.bytes,bytes.length);assert.deepEqual(await fs.readFile(target),bytes);await fs.rm(target);
  for(const [override,code]of [[{sha256:'0'.repeat(64)},'DOWNLOAD_HASH'],[{maxBytes:1},'DOWNLOAD_LIMIT'],[{url:pin.url+'/fail'},'DOWNLOAD_FAILED']]){
    await assert.rejects(download({...pin,...override},target,{sleep:async()=>{}}),new RegExp(code));assert.deepEqual(await fs.readdir(root),[]);
  }
});
test('a pin mismatch reports the observed digest and length before removal and can never become success',async t=>{
  const root=await fs.mkdtemp(path.join(os.tmpdir(),'PiRaiders proof mismatch '));
  const bytes=Buffer.alloc(70000,23),observed=crypto.createHash('sha256').update(bytes).digest('hex');
  const server=http.createServer((req,res)=>res.end(bytes));await new Promise(r=>server.listen(0,'127.0.0.1',r));
  t.after(async()=>{await new Promise(r=>server.close(r));await fs.rm(root,{recursive:true,force:true});});
  const pin={name:'fixture',url:'http://127.0.0.1:'+server.address().port,sha256:'0'.repeat(64),maxBytes:bytes.length},target=path.join(root,'fixture');
  const seen=[];
  await assert.rejects(download(pin,target,{onMismatch:async value=>{seen.push({...value,frozen:Object.isFrozen(value),present:(await fs.readFile(value.file)).equals(bytes)});}}),/^Error: DOWNLOAD_HASH$/);
  assert.equal(seen.length,1);assert.equal(seen[0].observedSha256,observed);assert.equal(seen[0].bytes,bytes.length);assert.equal(seen[0].present,true);assert.equal(seen[0].frozen,true);
  assert.deepEqual(await fs.readdir(root),[]);
  // A failing or "approving" hook changes nothing: same error, nothing retained.
  for(const onMismatch of [()=>{throw Error('PRIVATE');},async()=>true])await assert.rejects(download(pin,target,{onMismatch}),/^Error: DOWNLOAD_HASH$/);
  assert.deepEqual(await fs.readdir(root),[]);
  // A matching pin never calls the hook.
  let called=false;await download({...pin,sha256:observed},target,{onMismatch:()=>{called=true;}});assert.equal(called,false);
  const {pinMismatchDiagnostic,PIN}=require('../scripts/prepare-ndi-proof.cjs');
  assert.deepEqual(pinMismatchDiagnostic(PIN,observed,bytes.length,{signatureStatus:'Valid',signer:' CN=Example ',fileVersion:'1.2.3.4   ',productVersion:null,productName:'x'.repeat(300),extra:'C:\\private'}),
    {event:'ndi-installer-pin-mismatch',name:'ndi-runtime',expectedSha256:PIN.sha256,observedSha256:observed,bytes:bytes.length,signature:{signatureStatus:'Valid',signer:'CN=Example',fileVersion:'1.2.3.4',productVersion:null,productName:'x'.repeat(200)}});
  assert.deepEqual(pinMismatchDiagnostic(PIN,'not-a-digest',-1,null),{event:'ndi-installer-pin-mismatch',name:'ndi-runtime',expectedSha256:PIN.sha256,observedSha256:null,bytes:null,signature:null});
});
test('proof protocol uses real bounded TCP and never exposes native echoed private text',async t=>{
  const server=net.createServer(socket=>socket.on('data',bytes=>{
    if(bytes.toString().startsWith('BAD'))socket.end('400 PRIVATE-URL-SECRET\r\n');
    else if(bytes.toString().startsWith('BIG'))socket.end('x'.repeat(17000));
    else if(bytes.toString().startsWith('CLOSE'))socket.end();
    else if(bytes.toString().startsWith('STALL'))return;
    else socket.end('202 PLAY OK\r\n');
  }));await new Promise(r=>server.listen(0,'127.0.0.1',r));t.after(()=>new Promise(r=>server.close(r)));
  const port=server.address().port;await command(port,'PLAY');
  for(const [value,code]of [['BAD','PROTOCOL_REJECTED'],['BIG','PROTOCOL_LIMIT'],['CLOSE','PROTOCOL_CLOSED'],['STALL','PROTOCOL_TIMEOUT']])await assert.rejects(command(port,value,{timeoutMs:value==='STALL'?100:5000}),error=>error.message===code&&!error.message.includes('SECRET'));
});
test('proof rejects wrong or stale mixed-frame pixels',()=>{
  const data=Buffer.alloc(1920*1080*4);for(let i=0;i<data.length;i+=4)data.set([240,20,20,255],i);
  const bytes=PNG.sync.write({width:1920,height:1080,data});checkPixels(bytes,[240,20,20]);assert.throws(()=>checkPixels(bytes,[0,0,0]),/MIXED_PIXELS/);
  assert.throws(()=>checkPixels(PNG.sync.write({width:1920,height:1080,data:Buffer.alloc(data.length)}),[0,0,0]),/ALPHA_UNVERIFIED/);
  const config=configuration(5250);assert.match(config,/<log-path disabled="true">/);assert.match(config,/<auto-load>false<\/auto-load>/);assert.doesNotMatch(config,/<address>/);assert.throws(()=>configuration(0));
});

test('tool preparation failure diagnostics retain only fixed phase and allowlisted categories',()=>{
  const error=Object.assign(Error('private-path https://secret/?token=hidden'),{code:'ECONNRESET',cause:{code:'UND_ERR_SOCKET',message:'private-stderr'},stderr:'private-stderr'});
  const result=preparationDiagnostic(error,'DOWNLOAD','caspar');
  assert.deepEqual(result,{event:'caspar-proof-preparation-failed',phase:'DOWNLOAD',tool:'caspar',code:'TOOL_PREPARATION_FAILED',systemErrorCode:'ECONNRESET',causeCode:'UND_ERR_SOCKET',timedOut:false});
  assert.deepEqual(preparationDiagnostic(Object.assign(Error('DOWNLOAD_HASH'),{code:'PRIVATE',cause:{code:'PRIVATE'},name:'TimeoutError'}),'PRIVATE','PRIVATE'),{event:'caspar-proof-preparation-failed',phase:'UNKNOWN',tool:null,code:'DOWNLOAD_HASH',systemErrorCode:null,causeCode:null,timedOut:true});
  assert.equal(JSON.stringify(result).includes('private'),false);
  assert.equal(preparationDiagnostic(null,null,null).code,'TOOL_PREPARATION_FAILED');
});

test('Q-057: a lost connection mid-download is retried, bounded, with each attempt printed as fixed codes only',async t=>{
  const root=await fs.mkdtemp(path.join(os.tmpdir(),'PiRaiders proof retry '));
  t.after(()=>fs.rm(root,{recursive:true,force:true}));
  const bytes=Buffer.alloc(60000,29),sha256=crypto.createHash('sha256').update(bytes).digest('hex');
  const pin={name:'mesa',url:'https://example.invalid/private?token=hidden',sha256,maxBytes:bytes.length},target=path.join(root,'mesa.7z');
  const socketLost=()=>Object.assign(Error('terminated https://example.invalid/private'),{cause:Object.assign(Error('other side closed private'),{code:'UND_ERR_SOCKET'})});
  // The body dies after its first chunk, as on PR #177's job 142753583493.
  const broken=()=>({ok:true,status:200,body:(async function*(){yield bytes.subarray(0,1000);throw socketLost();})()});
  const good=()=>({ok:true,status:200,body:(async function*(){yield bytes.subarray(0,30000);yield bytes.subarray(30000);})()});
  let calls=0;const attempts=[],waits=[];
  const result=await download(pin,target,{fetchImpl:async()=>(++calls===1?broken():good()),onAttempt:value=>attempts.push(value),sleep:async ms=>{waits.push(ms);}});
  assert.equal(calls,2);assert.equal(result.bytes,bytes.length);assert.equal(result.sha256,sha256);assert.deepEqual(await fs.readFile(target),bytes);
  assert.deepEqual(attempts,[{event:'caspar-proof-download-attempt',tool:'mesa',attempt:1,of:3,code:'UND_ERR_SOCKET',retry:true}]);
  assert.equal(waits.length,1);assert.equal(JSON.stringify(attempts).includes('private'),false);
  assert.deepEqual((await fs.readdir(root)).sort(),['mesa.7z']);await fs.rm(target);
  // Bounded: three connection failures in a row (reset, socket, timeout) end with the last error; nothing kept.
  calls=0;attempts.length=0;
  const failures=[()=>{throw Object.assign(Error('x'),{code:'ECONNRESET'});},()=>broken(),()=>{throw Object.assign(Error('x'),{name:'TimeoutError'});}];
  await assert.rejects(download(pin,target,{fetchImpl:async()=>failures[calls++](),onAttempt:value=>attempts.push(value),sleep:async()=>{}}),error=>error.name==='TimeoutError');
  assert.equal(calls,3);assert.deepEqual(attempts.map(a=>[a.attempt,a.code,a.retry]),[[1,'ECONNRESET',true],[2,'UND_ERR_SOCKET',true],[3,'TIMEOUT',false]]);
  assert.deepEqual(await fs.readdir(root),[]);
  // The server's own passing trouble is retried and named by its number, as on publish run 51223060742.
  calls=0;attempts.length=0;const status=value=>({ok:false,status:value,body:null}),answers=[status(504),status(429),good()];
  assert.equal((await download(pin,target,{fetchImpl:async()=>answers[calls++],onAttempt:value=>attempts.push(value),sleep:async()=>{}})).sha256,sha256);
  assert.deepEqual(attempts.map(a=>[a.attempt,a.code,a.status,a.retry]),[[1,'DOWNLOAD_FAILED',504,true],[2,'DOWNLOAD_FAILED',429,true]]);await fs.rm(target);
  calls=0;attempts.length=0;await assert.rejects(download(pin,target,{fetchImpl:async()=>{calls++;return status(503);},onAttempt:value=>attempts.push(value),sleep:async()=>{}}),error=>error.message==='DOWNLOAD_FAILED'&&error.httpStatus===503);
  assert.equal(calls,3);assert.equal(attempts[2].retry,false);
  // The edges, and a status that is no whole number stays out of the line.
  for(const [value,tries]of [[408,3],[500,3],[599,3],[499,1],[600,1],['503 PRIVATE',1]]){calls=0;attempts.length=0;await assert.rejects(download(pin,target,{fetchImpl:async()=>{calls++;return status(value);},onAttempt:line=>attempts.push(line),sleep:async()=>{}}),/DOWNLOAD_FAILED/);assert.equal(calls,tries,String(value));assert.equal(attempts[0].status,Number.isInteger(value)?value:undefined);}
  // Never retried: a hash mismatch, the size limit, any other HTTP error, or an unknown error.
  for(const [response,code]of [[good,'DOWNLOAD_HASH'],[()=>({ok:false,status:404,body:null}),'DOWNLOAD_FAILED'],[()=>{throw Error('PRIVATE');},'PRIVATE']]){
    calls=0;attempts.length=0;
    await assert.rejects(download({...pin,sha256:code==='DOWNLOAD_HASH'?'0'.repeat(64):sha256},target,{fetchImpl:async()=>{calls++;return response();},onAttempt:value=>attempts.push(value),sleep:async()=>{}}),new RegExp(code));
    assert.equal(calls,1,code);assert.equal(attempts.length,1);assert.equal(attempts[0].retry,false);assert.equal(JSON.stringify(attempts).includes('PRIVATE'),false);
  }
  calls=0;await assert.rejects(download({...pin,maxBytes:10},target,{fetchImpl:async()=>{calls++;return good();},onAttempt:()=>{},sleep:async()=>{}}),/DOWNLOAD_LIMIT/);assert.equal(calls,1);
  assert.deepEqual(await fs.readdir(root),[]);
});
