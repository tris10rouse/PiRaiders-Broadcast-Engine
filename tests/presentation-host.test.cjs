'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const http = require('node:http');
const net = require('node:net');
const { WebSocket } = require('ws');
const { PNG } = require('pngjs');
const { stageSnapshot } = require('../scripts/lib/media-snapshot.cjs');
const { graphicPart } = require('../scripts/lib/graphics-media.cjs');
const { videoPart } = require('../scripts/lib/videos-media.cjs');
const { createPresentationHost } = require('../scripts/lib/presentation-host.cjs');
const wait = ms => new Promise(resolve => setTimeout(resolve,ms));
async function until(predicate, timeout = 3000) {
  const deadline = Date.now() + timeout;
  while (!predicate()) { if (Date.now() >= deadline) throw Error('Fixture state deadline'); await wait(5); }
}
async function fixture(t, options = {}) {
  const temporary = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(),'piraiders-session-')));
  const sourceDir = path.join(temporary,'source'), cacheDir = path.join(temporary,'cache');
  await fs.mkdir(sourceDir);
  const png = PNG.sync.write({width:2,height:2,data:Buffer.alloc(16,255)});
  await fs.writeFile(path.join(sourceDir,'01.png'),png); await fs.writeFile(path.join(sourceDir,'02.png'),png);
  const prepared = await stageSnapshot({sourceDir,cacheDir,quietMs:0});
  const host = await createPresentationHost({snapshotDir:prepared.snapshotDir,commandTimeoutMs:1000,controllerOptions:{mode:'manual'},...options});
  t.after(async () => { await host.close(); await fs.rm(temporary,{recursive:true,force:true,maxRetries:10,retryDelay:50}); });
  const token = new URL(host.getProgramURL()).hash.slice('#piraiders='.length);
  return {host,prepared,png,temporary,token};
}
function request(host, url, {method='GET',headers={},body} = {}) {
  return new Promise((resolve,reject) => {
    const address = new URL(host.origin);
    const req = http.request({hostname:address.hostname,port:address.port || 80,path:url,method,agent:false,headers},res => {
      const chunks = []; res.on('data',bytes=>chunks.push(bytes)); res.on('error',reject);
      res.on('end',()=>resolve({status:res.statusCode,headers:res.headers,bytes:Buffer.concat(chunks)}));
    });
    req.on('error',reject); req.end(body);
  });
}
async function bootstrap(f, extra = {}) {
  const response = await request(f.host,'/piraiders/session',{method:'POST',headers:{origin:f.host.origin,authorization:'Bearer '+f.token,...extra}});
  assert.equal(response.status,204);
  return response.headers['set-cookie'][0].split(';')[0];
}
function rawClient(t, f, cookie, {token=f.token,origin=f.host.origin,closeAfterAuth=false} = {}) {
  const address = new URL(f.host.origin), events = [], messages = [];
  const ws = new WebSocket('ws://' + address.host + '/piraiders/socket.io/?EIO=4&transport=websocket', {headers:{Origin:origin,Cookie:cookie}});
  let closed = false, error = null, quiet = false;
  ws.on('error',value=>{error=value;}); ws.on('close',()=>{closed=true;});
  ws.on('message',bytes=>{
    const text = bytes.toString(); messages.push(text);
    if (text[0] === '0') { ws.send('40'+JSON.stringify({token})); if (closeAfterAuth) ws.close(); }
    else if (text === '2') { if (!quiet) ws.send('3'); }
    else if (text.startsWith('42')) { const value=JSON.parse(text.slice(2)); events.push({name:value[0],value:value[1]}); }
    else if (text.startsWith('44')) events.push({name:'connect_error',value:JSON.parse(text.slice(2))});
  });
  t.after(()=>ws.terminate());
  return {ws,messages,events,get closed(){return closed;},get error(){return error;},quiet(){quiet=true;},
    send(name,value){ws.send('42'+JSON.stringify([name,value]));},
    async next(name,timeout=3000){await until(()=>events.some(e=>e.name===name)||closed||error,timeout);const index=events.findIndex(e=>e.name===name);if(index<0)throw Error('Fixture socket closed before '+name);return events.splice(index,1)[0].value;},
    async init(){const value=await this.next('init');this.epoch=value.epoch;return value;},
    ready(){this.send('ready',{epoch:this.epoch});},
    ack(command,ok=true,code){this.send('ack',{epoch:command.epoch,id:command.id,ok,...(ok?{}:{code})});}
  };
}
async function program(t,f) {
  const cookie = await bootstrap(f), client = rawClient(t,f,cookie);
  await client.init(); client.ready(); await until(()=>f.host.snapshot().renderer.ready);
  return {client,cookie};
}

test('host serves exact native assets and offline verified image bytes with no credential-bearing diagnostics', async t => {
  const f = await fixture(t), {host} = f;
  await fs.rm(path.join(f.temporary,'source'),{recursive:true});
  assert.ok(Object.isFrozen(host)); assert.equal(new URL(host.origin).hostname,'127.0.0.1');
  assert.equal(new URL(host.getProgramURL()).search,''); assert.match(f.token,/^[\w-]{43}$/);
  assert.ok(!JSON.stringify(host.snapshot()).includes(f.token)); assert.ok(!JSON.stringify(host).includes(f.token));
  for (const url of ['/templates/piraiders/slideshow/SLIDESHOW.html','/templates/piraiders/slideshow/presentation-client.js','/piraiders/socket.io/socket.io.js']) {
    const response = await request(host,url); assert.equal(response.status,200); assert.ok(response.bytes.length > 100);
    assert.equal(response.headers['cache-control'],'private, no-store'); assert.equal(response.headers['x-content-type-options'],'nosniff');
    assert.equal(response.headers['cross-origin-resource-policy'],'same-origin'); assert.equal(response.headers['referrer-policy'],'no-referrer');
    assert.equal(response.headers['access-control-allow-origin'],undefined); assert.ok(!response.bytes.includes(Buffer.from(f.token)));
  }
  const src = '/piraiders/media/' + f.prepared.manifest.id + '/' + f.prepared.manifest.files[0].src;
  assert.equal((await request(host,src)).status,403);
  const cookie = await bootstrap(f);
  const response = await request(host,src,{headers:{cookie}}); assert.equal(response.status,200); assert.deepEqual(response.bytes,f.png);
  for (const url of ['/', '/server.js','/templates/piraiders/slideshow/../SLIDESHOW.html','/templates/piraiders/slideshow/%53LIDESHOW.html',src+'?private=anything'])
    assert.equal((await request(host,url,{headers:{cookie}})).status,404);
  const head = await request(host,src,{method:'HEAD',headers:{cookie}}); assert.equal(head.status,200); assert.equal(head.bytes.length,0);
});

test('bootstrap and media enforce actual Host/Origin/site and separate per-host HttpOnly cookies', async t => {
  const a = await fixture(t), b = await fixture(t);
  for (const headers of [{},{origin:a.host.origin},{origin:a.host.origin,authorization:'Bearer invalid'},
    {origin:'http://example.invalid',authorization:'Bearer '+a.token},{origin:a.host.origin,authorization:'Bearer '+a.token,'sec-fetch-site':'same-site'},
    {origin:a.host.origin,authorization:'Bearer '+a.token,host:'example.invalid'}, {origin:a.host.origin,authorization:'Bearer '+'é'.repeat(43)}]) {
    const response = await request(a.host,'/piraiders/session',{method:'POST',headers}); assert.equal(response.status,403); assert.equal(response.bytes.length,0);
  }
  assert.equal((await request(a.host,'/piraiders/session',{method:'POST',headers:{origin:a.host.origin,authorization:'Bearer '+a.token},body:'x'})).status,400);
  const ac = await bootstrap(a), bc = await bootstrap(b); assert.notEqual(ac.split('=')[0],bc.split('=')[0]);
  const full = await request(a.host,'/piraiders/session',{method:'POST',headers:{origin:a.host.origin,authorization:'Bearer '+a.token}});
  assert.match(full.headers['set-cookie'][0],/; Path=\/piraiders\/; HttpOnly; SameSite=Strict$/);
  const src = '/piraiders/media/'+a.prepared.manifest.id+'/'+a.prepared.manifest.files[0].src;
  for (const headers of [{cookie:bc},{cookie:ac,origin:b.host.origin},{cookie:ac,'sec-fetch-site':'same-site'},{cookie:ac,'sec-fetch-site':'cross-site'},
    {cookie:ac,host:'127.0.0.1:1','x-forwarded-host':new URL(a.host.origin).host},{cookie:ac+'; '+ac}])
    assert.equal((await request(a.host,src,{headers})).status,403);
  assert.equal((await request(a.host,src,{headers:{cookie:ac+'; '+bc}})).status,200);
  assert.equal((await request(a.host,'/piraiders/socket.io/socket.io.js',{headers:{host:'example.invalid'}})).status,403);
});

test('socket admission requires both capability and cookie plus exact origin, and cannot evict existing program', async t => {
  const f = await fixture(t), cookie = await bootstrap(f);
  for (const options of [{token:'é'.repeat(43)},{origin:'http://example.invalid'},{token:'invalid'}]) {
    const client=rawClient(t,f,cookie,options);
    await until(()=>client.closed||client.error||client.events.some(e=>e.name==='connect_error'));
    assert.equal(f.host.snapshot().renderer.connected,false);
  }
  const noCookie=rawClient(t,f,''); await until(()=>noCookie.closed||noCookie.error); assert.equal(f.host.snapshot().renderer.connected,false);
  const first=rawClient(t,f,cookie); await first.init(); first.ready(); await until(()=>f.host.snapshot().renderer.ready);
  const second=rawClient(t,f,cookie); const denied=await second.next('connect_error'); assert.match(denied.message,/RENDERER_IN_USE/);
  assert.equal(f.host.snapshot().renderer.epoch,first.epoch); assert.equal(f.host.snapshot().renderer.ready,true);
});

test('an authenticated client disappearing during namespace admission releases its reservation promptly', async t => {
  const f=await fixture(t,{commandTimeoutMs:3000}), cookie=await bootstrap(f);
  for (let attempt=0;attempt<3;attempt++) {
    const vanished=rawClient(t,f,cookie,{closeAfterAuth:true});
    await until(()=>vanished.closed); await until(()=>!f.host.snapshot().renderer.connected,1000);
    const replacement=rawClient(t,f,cookie); await replacement.init(); replacement.ready(); await until(()=>f.host.snapshot().renderer.ready);
    replacement.ws.terminate(); await until(()=>!f.host.snapshot().renderer.connected);
  }
});

test('readiness requires matching initial-black acknowledgment and a fresh Launch, not navigation', async t => {
  const f=await fixture(t), cookie=await bootstrap(f), client=rawClient(t,f,cookie);
  assert.deepEqual(await f.host.dispatch({action:'launch'}),{action:null,ok:false,code:'INVALID_COMMAND'});
  assert.equal((await f.host.dispatch('reload')).code,'INVALID_COMMAND'); assert.equal((await f.host.dispatch('launch')).code,'NOT_READY');
  await client.init(); assert.equal(f.host.snapshot().renderer.connected,true); assert.equal(f.host.snapshot().renderer.presentation,'unverified');
  client.send('ready',{epoch:'old'}); await wait(20); assert.equal(f.host.snapshot().renderer.ready,false);
  client.ready(); await until(()=>f.host.snapshot().renderer.ready); assert.equal(f.host.snapshot().renderer.presentation,'black');
  assert.equal((await f.host.dispatch('next')).code,'NOT_PLAYING');
  const pending=f.host.dispatch('launch'), command=await client.next('command');
  assert.equal(command.type,'show'); assert.equal(f.host.snapshot().controller.index,null); assert.equal(f.host.snapshot().renderer.pending,1);
  assert.ok(command.src.startsWith('/piraiders/media/'+f.prepared.manifest.id+'/'));
  client.ack(command); assert.equal((await pending).ok,true); assert.equal(f.host.snapshot().controller.index,0); assert.equal(f.host.snapshot().renderer.presentation,'frame');
});

test('stale, wrong-epoch and duplicate ACK cannot commit current work; ordinary render failure retains committed frame', async t => {
  const f=await fixture(t), {client}=await program(t,f);
  const launch=f.host.dispatch('launch'), first=await client.next('command');
  client.send('ack',{epoch:'stale',id:first.id,ok:true}); await wait(20); assert.equal(f.host.snapshot().controller.index,null);
  client.ack(first); await launch;
  const next=f.host.dispatch('next'), second=await client.next('command');
  client.ack(first); await wait(20); assert.equal(f.host.snapshot().controller.index,0); assert.equal(f.host.snapshot().renderer.pending,1);
  client.ack(second,false,'LOAD_FAILED'); assert.equal((await next).code,'RENDER_FAILED');
  assert.equal(f.host.snapshot().controller.index,0); assert.equal(f.host.snapshot().controller.autoSuspended,true); assert.equal(f.host.snapshot().renderer.presentation,'frame');
  const retry=f.host.dispatch('next'), third=await client.next('command'); client.ack(third); await retry; assert.equal(f.host.snapshot().controller.index,1);
});

test('Stop sends cancellation and one black while late show ACK cannot overwrite acknowledged black', async t => {
  const f=await fixture(t), {client}=await program(t,f);
  const launch=f.host.dispatch('launch'), first=await client.next('command'); client.ack(first); await launch;
  const next=f.host.dispatch('next'), shown=await client.next('command'), stop=f.host.dispatch('stop');
  assert.equal((await next).code,'CANCELLED'); assert.deepEqual(await client.next('cancel'),{epoch:client.epoch,id:shown.id});
  const black=await client.next('command'); assert.equal(black.type,'black');
  const repeats=Array.from({length:30},()=>f.host.dispatch('stop')); assert.ok(repeats.every(value=>value===stop));
  assert.equal(f.host.snapshot().renderer.pending,2); client.ack(black); assert.equal((await stop).ok,true);
  assert.equal(f.host.snapshot().renderer.presentation,'black'); assert.equal(f.host.snapshot().controller.state,'stopped');
  client.ack(shown); await until(()=>f.host.snapshot().renderer.pending===0);
  assert.equal(f.host.snapshot().renderer.presentation,'black'); assert.equal(f.host.snapshot().controller.index,null);
  assert.equal(client.events.some(value=>value.name==='command'),false);
});

test('negative black paint acknowledgment invalidates readiness and requires fresh session instead of claiming old frame', async t => {
  const f=await fixture(t), {client}=await program(t,f);
  const launch=f.host.dispatch('launch'), first=await client.next('command'); client.ack(first); await launch;
  const stop=f.host.dispatch('stop'), black=await client.next('command'); client.ack(black,false,'TRANSITION_FAILED');
  assert.equal((await stop).ok,false); await until(()=>!f.host.snapshot().renderer.connected);
  assert.equal(f.host.snapshot().renderer.presentation,'unverified'); assert.equal(f.host.snapshot().controller.state,'stopped');
  assert.equal((await f.host.dispatch('launch')).code,'NOT_READY'); assert.equal(f.host.snapshot().renderer.lastError,'BLACK_UNVERIFIED');
});

test('disconnect rejects active and queued work, preserves mode, and fresh connection requires Launch', async t => {
  const f=await fixture(t), {client,cookie}=await program(t,f);
  const launch=f.host.dispatch('launch'), command=await client.next('command'); client.ack(command); await launch;
  for (const mode of ['auto','manual']) { const change=f.host.dispatch(mode), feedback=await client.next('command'); assert.equal(feedback.type,'feedback'); client.ack(feedback); await change; }
  const next=f.host.dispatch('next'); await client.next('command'); const queued=f.host.dispatch('previous'); client.ws.terminate();
  assert.equal((await next).ok,false); assert.equal((await queued).ok,false); await until(()=>!f.host.snapshot().renderer.connected);
  assert.equal(f.host.snapshot().renderer.presentation,'unverified'); assert.equal(f.host.snapshot().controller.state,'stopped');
  assert.equal(f.host.snapshot().controller.mode,'manual'); assert.equal(f.host.snapshot().controller.nextAdvanceAt,null);
  const reconnect=rawClient(t,f,cookie); await reconnect.init(); assert.notEqual(reconnect.epoch,client.epoch); reconnect.ready(); await until(()=>f.host.snapshot().renderer.ready);
  assert.equal((await f.host.dispatch('next')).code,'NOT_PLAYING');
  const fresh=f.host.dispatch('launch'), shown=await reconnect.next('command'); reconnect.ack(shown); await fresh; assert.equal(f.host.snapshot().controller.index,0);
});

// The runtime opens a new page in the place of a lost one, which it says by giving onLost.
async function answer(client,type){const command=await client.next('command');assert.equal(command.type,type);client.ack(command);return command;}
const comesBack=async(t,f)=>{const {client}=await program(t,f);return client;};
test('a page lost while a picture is on gets that picture back, in its own mode; a weather delay comes back too', async t => {
  const notes=[],f=await fixture(t,{onLost(){},onPage:(...note)=>notes.push(note)}), {host}=f; let client=await comesBack(t,f);
  for(const action of ['launch','next']){const press=host.dispatch(action);await answer(client,'show');assert.equal((await press).ok,true);}
  const {slide}=host.snapshot().controller; client.ws.terminate(); await until(()=>!host.snapshot().renderer.connected); assert.equal(host.snapshot().controller.state,'stopped');
  // Lost once more before its picture is there.
  client=await comesBack(t,f); assert.equal((await client.next('command')).src,slide.src); client.ws.terminate(); await until(()=>!host.snapshot().renderer.connected);
  client=await comesBack(t,f); assert.equal((await answer(client,'show')).src,slide.src); await until(()=>host.snapshot().controller.state==='playing');
  assert.deepEqual([host.snapshot().controller.index,host.snapshot().controller.mode],[1,'manual']);
  assert.deepEqual(notes.map(([code,{why,during,ok}])=>[code,why??ok,during]),[['OUTPUT_PAGE_LOST','disconnected','playing'],['OUTPUT_PAGE_LOST','disconnected','show'],['OUTPUT_PICTURE_BACK',true,undefined]]);
  // A press that was on its way fails; what was on before it comes back.
  const next=host.dispatch('next'); await client.next('command'); client.ws.terminate(); assert.equal((await next).ok,false);
  client=await comesBack(t,f); assert.equal((await answer(client,'show')).src,slide.src); await until(()=>host.snapshot().controller.state==='playing');
  const g=await fixture(t,{onLost(){},readNotice:()=>null}); client=await comesBack(t,g); const delay=g.host.dispatch('delay'); await answer(client,'delay'); await delay;
  client.ws.terminate(); await until(()=>!g.host.snapshot().renderer.connected); client=await comesBack(t,g); await answer(client,'delay'); await until(()=>g.host.snapshot().controller.state==='delay');
});
test('a weather delay that was on its way comes instead of the picture; what a new page refused, a graphic and a video never come later', async t => {
  const lose=async(f,client)=>{client.ws.terminate();await until(()=>!f.host.snapshot().renderer.connected);return comesBack(t,f);},nothing=async client=>{await wait(100);assert.deepEqual(client.events,[]);};
  const play=async(f,client,part,type)=>{const press=f.host.dispatch('launch',part);if(type)await answer(client,type);assert.equal((await press).ok,true);};
  const f=await fixture(t,{onLost(){},readNotice:()=>null}); let client=await comesBack(t,f); await play(f,client,undefined,'show');
  const press=f.host.dispatch('delay'); assert.equal((await client.next('command')).type,'delay'); client=await lose(f,client); assert.equal((await press).ok,false);
  await answer(client,'delay'); await until(()=>f.host.snapshot().controller.state==='delay');
  let stop=f.host.dispatch('stop'); await answer(client,'black'); await stop; await play(f,client,undefined,'show'); client=await lose(f,client);
  client.ack(await client.next('command'),false,'LOAD_FAILED'); await until(()=>!f.host.snapshot().controller.busy); client=await lose(f,client); await nothing(client);
  const spec=graphicPart({item:'item-0',graphic:{sha256:'a'.repeat(64),id:'synthetic',version:'1.0.0',main:'graphic.mjs',folder:f.temporary,files:[]},data:{}});
  const video=videoPart({item:'video-1',video:{sha256:'1'.repeat(64),file:'unused',type:'mp4',aspect:16/9,durationMs:300},atEnd:'hold',sound:false});
  const g=await fixture(t,{onLost(){},snapshotDir:[f.prepared.snapshotDir,spec,video],player:{async play(){},async clear(){}}}); client=await comesBack(t,g);
  await play(g,client,1,'graphic'); client=await lose(g,client); await nothing(client);
  await play(g,client,2,'clear'); client=await lose(g,client); await nothing(client);
});
test('a Stop before, during or after a page is lost keeps the output black, and so does a page nobody opens again by itself', async t => {
  const nothing=async(host,client)=>{await wait(100);assert.deepEqual(client.events,[]);assert.equal(host.snapshot().controller.state,'stopped');};
  const f=await fixture(t,{onLost(){}}), {host}=f; let client=await comesBack(t,f);
  const play=async()=>{const press=host.dispatch('launch');await answer(client,'show');assert.equal((await press).ok,true);},lose=async()=>{client.ws.terminate();await until(()=>!host.snapshot().renderer.connected);client=await comesBack(t,f);};
  await play(); let stop=host.dispatch('stop'); await answer(client,'black'); await stop; await lose(); await nothing(host,client);
  await play(); stop=host.dispatch('stop'); await client.next('command'); await lose(); assert.equal((await stop).ok,false); await nothing(host,client);
  await play(); client.ws.terminate(); await until(()=>!host.snapshot().renderer.connected); await host.dispatch('stop'); client=await comesBack(t,f); await nothing(host,client);
  // A Stop while the picture is on its way back.
  await play(); await lose(); const back=await client.next('command'); assert.equal(back.type,'show'); stop=host.dispatch('stop'); await client.next('cancel'); client.ack(back); await answer(client,'black'); assert.equal((await stop).ok,true); await nothing(host,client);
  await play(); await lose(); assert.equal((await client.next('command')).type,'show'); stop=host.dispatch('stop'); await client.next('cancel'); await lose(); assert.equal((await stop).ok,false); await nothing(host,client);
  const g=await fixture(t); client=await comesBack(t,g); const press=g.host.dispatch('launch'); await answer(client,'show'); await press;
  client.ws.terminate(); await until(()=>!g.host.snapshot().renderer.connected); await nothing(g.host,await comesBack(t,g));
});
test('a silent page keeps its picture for 11 seconds, and 2.5 after a Stop', {timeout:40000}, async t => {
  const run=async stops=>{
    let lostAt=null;const notes=[],f=await fixture(t,{commandTimeoutMs:12000,onLost:()=>{lostAt=performance.now();},onPage:(...note)=>notes.push(note)}), {client}=await program(t,f);
    const press=f.host.dispatch('launch');await answer(client,'show');await press;client.quiet();await wait(1200);const at=performance.now(),stop=stops?f.host.dispatch('stop'):null;
    await until(()=>lostAt!==null,14000);if(stop)assert.equal((await stop).ok,false);const [code,{why,silentMs,during}]=notes[0];
    assert.deepEqual([code,why,during],['OUTPUT_PAGE_LOST','silent',stops?'black':'playing']);assert.ok(silentMs>=(stops?3600:10900),'silent for '+silentMs);return lostAt-at;
  };
  const [plain,stopped]=await Promise.all([run(false),run(true)]);assert.ok(plain>8500&&plain<12500,'given up after '+plain);assert.ok(stopped>2300&&stopped<4000,'Stop took '+stopped);
});

test('initialization deadline disconnects an unready renderer and permits a fresh session', async t => {
  const f=await fixture(t,{commandTimeoutMs:200}), cookie=await bootstrap(f), client=rawClient(t,f,cookie);
  await client.init(); await until(()=>!f.host.snapshot().renderer.connected); assert.equal(f.host.snapshot().renderer.lastError,'SESSION_TIMEOUT'); assert.equal(f.host.snapshot().renderer.ready,false); assert.equal(f.host.snapshot().controller.state,'stopped');
  const reconnect=rawClient(t,f,cookie); await reconnect.init(); assert.equal(f.host.snapshot().renderer.lastError,'SESSION_TIMEOUT');
  reconnect.ready(); await until(()=>f.host.snapshot().renderer.ready); assert.equal(f.host.snapshot().renderer.lastError,null);
});

test('unacknowledged command and orphan cancellation deadlines close session rather than allowing concurrent normal work', async t => {
  const f=await fixture(t,{commandTimeoutMs:200}), {client}=await program(t,f);
  const launch=f.host.dispatch('launch'); await client.next('command');
  assert.equal((await launch).ok,false); await until(()=>!f.host.snapshot().renderer.connected); assert.equal(f.host.snapshot().controller.state,'stopped');
  assert.equal(f.host.snapshot().renderer.lastError,'SESSION_TIMEOUT');
  const {client:again}=await program(t,f); const nextLaunch=f.host.dispatch('launch'), first=await again.next('command'); again.ack(first); await nextLaunch;
  const next=f.host.dispatch('next'); await again.next('command'); const stop=f.host.dispatch('stop'); await next; await again.next('cancel');
  const black=await again.next('command'); again.ack(black); await stop;
  const later=f.host.dispatch('launch'); assert.equal(f.host.snapshot().renderer.pending,1); // old canceled show only
  await until(()=>!f.host.snapshot().renderer.connected); assert.equal((await later).ok,false); assert.equal(f.host.snapshot().controller.state,'stopped');
});

test('malformed/future ACK or browser-originated controller command fails session closed without raw error details', async t => {
  const f=await fixture(t);
  for (const send of [client=>client.send('ack',{epoch:client.epoch,id:100000,ok:true}),
    client=>client.send('ack',{epoch:client.epoch,id:1,ok:false,code:'/private/student.png'}),
    client=>client.send('ready',{epoch:client.epoch,extra:'secret'}), client=>client.send('dispatch','launch')]) {
    const {client}=await program(t,f); send(client); await until(()=>!f.host.snapshot().renderer.connected);
    assert.equal(f.host.snapshot().renderer.presentation,'unverified'); assert.equal(f.host.snapshot().controller.state,'stopped');
  }
});

test('close is bounded/idempotent, cancels pending work, frees listener and never returns another program credential', async t => {
  const f=await fixture(t), {client}=await program(t,f);
  const pending=f.host.dispatch('launch'); await client.next('command');
  const start=Date.now(), first=f.host.close(); assert.equal(f.host.close(),first); await first;
  assert.ok(Date.now()-start<2000); assert.equal((await pending).ok,false); assert.equal(f.host.snapshot().closed,true);
  assert.equal((await f.host.dispatch('launch')).code,'CLOSED'); assert.throws(()=>f.host.getProgramURL(),{code:'CLOSED'});
  await until(()=>client.closed); const address=new URL(f.host.origin);
  const port=net.createServer(); await new Promise((resolve,reject)=>{port.once('error',reject);port.listen(Number(address.port),'127.0.0.1',resolve);});
  await new Promise(resolve=>port.close(resolve));
});

test('invalid host/controller options and occupied port fail before leaving an orphan listener', async t => {
  for (const raw of [null,[],{host:'0.0.0.0'},{port:-1},{commandTimeoutMs:99},{commandTimeoutMs:60000},{prepareTimeoutMs:99},{prepareTimeoutMs:120001},
    {controllerOptions:{scheduler:{}}},{controllerOptions:{mode:'invalid'}},{controllerOptions:{transition:{type:'fade',durationMs:1000}},commandTimeoutMs:100}])
    await assert.rejects(createPresentationHost(raw),{code:'INVALID_OPTIONS'});
  const f=await fixture(t), address=new URL(f.host.origin);
  await assert.rejects(createPresentationHost({snapshotDir:f.prepared.snapshotDir,port:Number(address.port)}),{code:'START_FAILED'});
  assert.equal((await request(f.host,'/templates/piraiders/slideshow/SLIDESHOW.html')).status,200);
});

test('CEF bootstrap with absent Origin requires full same-origin metadata, explicit marker and private capability; WS stays strict',async t=>{
  const f=await fixture(t),headers={authorization:'Bearer '+f.token,'x-piraiders-bootstrap':'1','sec-fetch-site':'same-origin','sec-fetch-mode':'cors','sec-fetch-dest':'empty'};
  const invalid=[{authorization:'Bearer invalid'},{origin:'null'},{origin:'http://example.invalid'},{origin:'http://127.0.0.1:1'},
    {'x-piraiders-bootstrap':'0'},{'x-piraiders-bootstrap':['1','1']},{'sec-fetch-site':'none'},{'sec-fetch-site':'same-site'},{'sec-fetch-site':'cross-site'},
    {'sec-fetch-site':['same-origin','same-origin']},{'sec-fetch-mode':'no-cors'},{'sec-fetch-mode':'navigate'},{'sec-fetch-dest':'document'},{'sec-fetch-dest':'iframe'},
    {host:'127.0.0.1:1','x-forwarded-host':new URL(f.host.origin).host}].map(extra=>({...headers,...extra}));
  for(const key of Object.keys(headers)){const value={...headers};delete value[key];invalid.push(value);}
  for(const [caseIndex,value] of invalid.entries()){const result=await request(f.host,'/piraiders/session',{method:'POST',headers:value});assert.equal(result.status,403,'bootstrap denial case '+caseIndex);assert.equal(result.bytes.length,0);assert.equal(result.headers['set-cookie'],undefined);}
  const valid=await request(f.host,'/piraiders/session',{method:'POST',headers});assert.equal(valid.status,204);assert.equal(valid.bytes.length,0);assert.equal(valid.headers['access-control-allow-origin'],undefined);assert.match(valid.headers['set-cookie'][0],/HttpOnly; SameSite=Strict/);
  for(const method of ['GET','OPTIONS'])assert.equal((await request(f.host,'/piraiders/session',{method,headers})).status,405);
  assert.equal((await request(f.host,'/piraiders/session',{method:'POST',headers,body:'x'})).status,400);
  const address=new URL(f.host.origin),cookie=valid.headers['set-cookie'][0].split(';')[0];
  for(const origin of [undefined,'null','http://127.0.0.1:1']){
    const rejected=new WebSocket('ws://'+address.host+'/piraiders/socket.io/?EIO=4&transport=websocket',{headers:{...headers,Cookie:cookie,...(origin===undefined?{}:{Origin:origin})}});
    const status=await new Promise((resolve,reject)=>{rejected.on('unexpected-response',(_req,res)=>{res.resume();resolve(res.statusCode);rejected.terminate();});rejected.on('open',()=>{rejected.terminate();reject(Error('WS_ORIGIN_BYPASSED'));});rejected.on('error',()=>{});});assert.ok(status===400||status===403,'Engine.IO parsing or strict Origin admission must reject');
  }
  const good=rawClient(t,f,cookie);await good.init();good.ready();await until(()=>f.host.snapshot().renderer.ready);
});
