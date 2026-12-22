'use strict';
// Q-043: in Game Day mode the SPX dashboard, its routes and its Socket.IO
// answer only the stadium PC itself and the computers the machine file lists,
// and a listed computer only with the one SPX login. Plain SPX mode (no machine
// file) keeps upstream behaviour. Loopback stand-ins: the "other computer"
// connects from 127.0.0.2 (listed) or 127.0.0.3 (not listed) to 127.0.0.1.
const test=require('node:test');
const assert=require('node:assert/strict');
const {fixture:spxFixture}=require('./fixtures/game-day-spx.cjs');
const {isSamePc,remoteGameDayLine}=require('../scripts/lib/remote-game-day.cjs');
const LISTED='127.0.0.2',OTHER='127.0.0.3',HTML='text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8';
const HANDSHAKE='/socket.io/?EIO=4&transport=polling';
const FORM={'Content-Type':'application/x-www-form-urlencoded'};

async function login(f,from){
 const r=await f.request('/',{method:'POST',localAddress:from,headers:{...FORM,Origin:f.origin},body:new URLSearchParams({username:'bench-operator',password:'fixture-password'}).toString()});
 assert.equal(r.status,302,r.text);return r.headers['set-cookie'][0].split(';')[0];
}
const WebSocket=require('ws');
// A direct WebSocket handshake (no polling first): true when Socket.IO's engine accepts the upgrade.
function upgrade(f,localAddress,headers={}){return new Promise(resolve=>{const port=f.origin.split(':')[2];
 const ws=new WebSocket('ws://127.0.0.1:'+port+'/socket.io/?EIO=4&transport=websocket',{localAddress,headers:{Host:'127.0.0.1:'+port,...headers},handshakeTimeout:5000});
 ws.once('open',()=>{ws.terminate();resolve(true);});ws.once('error',()=>resolve(false));ws.once('unexpected-response',()=>{ws.terminate();resolve(false);});});}
const opened=r=>r.status===200&&/^0\{.*"sid"/.test(r.text);

test('remote address line: off with a fixed reason, or the stadium PC\'s own address and port',()=>{
 const interfaces={lo:[{family:'IPv4',address:'127.0.0.1',internal:true},{family:'IPv6',address:'::1',internal:true}],
  eth0:[{family:'IPv4',address:'192.0.2.5',internal:false},{family:'IPv6',address:'fe80::5',internal:false},{family:'IPv6',address:'2001:db8::5',internal:false}],
  wifi:[{family:'IPv4',address:'169.254.7.7',internal:false}]};
 const on=remoteGameDayLine({allowedAddresses:['198.51.100.20'],loginSet:true,port:5656,interfaces});
 assert.equal(on,'Remote Game Day: on a listed computer, open http://192.0.2.5:5656/game-day and sign in with the SPX login.');
 assert.ok(!on.includes('198.51.100.20'),'the listed address is never printed');
 // An IPv6 entry in the list also prints the PC's routable IPv6 address, bracketed.
 assert.equal(remoteGameDayLine({allowedAddresses:['2001:db8::20'],loginSet:true,port:5656,interfaces}),
  'Remote Game Day: on a listed computer, open http://192.0.2.5:5656/game-day or http://[2001:db8::5]:5656/game-day and sign in with the SPX login.');
 assert.equal(remoteGameDayLine({allowedAddresses:[],loginSet:true,port:5656,interfaces}),
  'Remote Game Day is off: the machine file lists no other computer (remoteGameDay.allowedAddresses).');
 assert.equal(remoteGameDayLine({allowedAddresses:['198.51.100.20'],loginSet:false,port:5656,interfaces}),
  'Remote Game Day is off: the SPX login is not set. Choose a username and password in SPX on this PC.');
 assert.equal(remoteGameDayLine({allowedAddresses:['198.51.100.20'],loginSet:true,port:5656,interfaces:{lo:interfaces.lo,wifi:interfaces.wifi}}),
  'Remote Game Day is off: this PC has no network address another computer can open.');
});

test('the stadium PC itself is a peer whose address is the address it connected to',()=>{
 assert.equal(isSamePc({remoteAddress:'192.0.2.5',localAddress:'192.0.2.5'}),true);
 assert.equal(isSamePc({remoteAddress:'::ffff:192.0.2.5',localAddress:'192.0.2.5'}),true);
 assert.equal(isSamePc({remoteAddress:'192.0.2.6',localAddress:'192.0.2.5'}),false);
 assert.equal(isSamePc({remoteAddress:'0.0.0.0',localAddress:'0.0.0.0'}),false);
 assert.equal(isSamePc({remoteAddress:undefined,localAddress:undefined}),false);
});

test('actual SPX, Game Day mode: a computer that is not listed reaches no SPX route and no socket',{timeout:60000},async t=>{
 const f=await spxFixture(t,{auth:true,remoteAddresses:[LISTED]});
 for(const url of ['/','/login','/api/v1/version','/CCG/system','/css/spx_gc.css','/renderer'])
  {const r=await f.request(url,{localAddress:OTHER});assert.equal(r.status,403,url);assert.deepEqual(r.value,{ok:false,code:'LOCAL_ONLY'},url);}
 const page=await f.request('/',{localAddress:OTHER,headers:{Accept:HTML}});assert.equal(page.status,403);assert.match(page.headers['content-type'],/^text\/html/);
 assert.ok(page.text.includes('<code>'+OTHER+'</code>')&&!page.text.includes(LISTED));
 const posted=await f.request('/saveauthpolicy',{method:'POST',localAddress:OTHER,headers:FORM,body:'policy=0'});assert.equal(posted.status,403);
 assert.ok(!opened(await f.request(HANDSHAKE,{localAddress:OTHER})),'socket handshake refused');
 const cookie=await login(f,'127.0.0.1');
 assert.ok(!opened(await f.request(HANDSHAKE,{localAddress:OTHER,headers:{Cookie:cookie}})),'a stolen session does not help a computer that is not listed');
 assert.equal(await upgrade(f,OTHER,{Cookie:cookie}),false,'WebSocket upgrade refused');
 assert.equal(await upgrade(f,'127.0.0.1'),true,'the stadium PC WebSocket opens');
});

test('actual SPX, Game Day mode: a listed computer reaches the dashboard and its socket only after the SPX login',{timeout:60000},async t=>{
 const f=await spxFixture(t,{auth:true,remoteAddresses:[LISTED]});
 const before=await f.request('/',{localAddress:LISTED,headers:{Accept:HTML}});assert.equal(before.status,302);assert.equal(before.headers.location,'/login');
 assert.equal((await f.request('/login',{localAddress:LISTED,headers:{Accept:HTML}})).status,200);
 const api=await f.request('/api/v1/version',{localAddress:LISTED});assert.equal(api.status,401);assert.deepEqual(api.value,{ok:false,code:'AUTH_REQUIRED'});
 assert.equal((await f.request('/api/savefile/x',{method:'POST',localAddress:LISTED,json:{},headers:{Origin:f.origin}})).status,401);
 assert.ok(!opened(await f.request(HANDSHAKE,{localAddress:LISTED})),'no socket before the login');
 const cookie=await login(f,LISTED);
 const bare=await f.request('/',{localAddress:LISTED,headers:{Accept:HTML,Cookie:cookie}});assert.equal(bare.status,302);assert.equal(bare.headers.location,'/game-day');
 const dashboard=await f.request('/shows',{localAddress:LISTED,headers:{Accept:HTML,Cookie:cookie}});assert.equal(dashboard.status,200);
 assert.equal((await f.request('/api/v1/version',{localAddress:LISTED,headers:{Cookie:cookie}})).status,200);
 assert.ok(opened(await f.request(HANDSHAKE,{localAddress:LISTED,headers:{Cookie:cookie}})),'socket opens with the SPX login');
 assert.equal(await upgrade(f,LISTED),false,'no WebSocket before the login');
 assert.equal(await upgrade(f,LISTED,{Cookie:cookie,Origin:f.origin}),true,'WebSocket opens with the SPX login');
 assert.equal(await upgrade(f,LISTED,{Cookie:cookie,Origin:'http://rebind.invalid'}),false,'WebSocket from a foreign page refused');
 // A spoofed Host (a rebinding website), a foreign Origin or a cross-site fetch is refused.
 for(const Host of ['localhost:'+f.origin.split(':')[2],'rebind.invalid:'+f.origin.split(':')[2],LISTED+':'+f.origin.split(':')[2]]){
  const r=await f.request('/api/v1/version',{localAddress:LISTED,headers:{Host,Cookie:cookie}});assert.equal(r.status,403,Host);assert.equal(r.value.code,'LOCAL_ONLY',Host);
  assert.ok(!opened(await f.request(HANDSHAKE,{localAddress:LISTED,headers:{Host,Cookie:cookie}})),Host);
 }
 const foreign=await f.request('/api/v1/version',{localAddress:LISTED,headers:{Origin:'http://rebind.invalid',Cookie:cookie}});assert.equal(foreign.status,403);assert.equal(foreign.value.code,'ORIGIN_DENIED');
 assert.ok(!opened(await f.request(HANDSHAKE,{localAddress:LISTED,headers:{Origin:'http://rebind.invalid',Cookie:cookie}})));
 const crossSite=await f.request('/api/v1/version',{localAddress:LISTED,headers:{'Sec-Fetch-Site':'cross-site',Cookie:cookie}});assert.equal(crossSite.status,403);assert.equal(crossSite.value.code,'FETCH_DENIED');
 // The stadium PC keeps upstream SPX behaviour: no Host rule, its socket opens.
 assert.equal((await f.request('/api/v1/version',{headers:{Host:'localhost:'+f.origin.split(':')[2]}})).status,200);
 assert.ok(opened(await f.request(HANDSHAKE)),'the stadium PC socket opens');
});

test('actual SPX, Game Day mode: a blank SPX password refuses even a listed computer on SPX routes and the socket',{timeout:60000},async t=>{
 const f=await spxFixture(t,{policy:true,remoteAddresses:[LISTED]});
 const r=await f.request('/api/v1/version',{localAddress:LISTED});assert.equal(r.status,403);assert.deepEqual(r.value,{ok:false,code:'AUTH_POLICY_REQUIRED'});
 const page=await f.request('/',{localAddress:LISTED,headers:{Accept:HTML}});assert.equal(page.status,403);assert.match(page.text,/needs the SPX login/);
 const posted=await f.request('/saveauthpolicy',{method:'POST',localAddress:LISTED,headers:{...FORM,Origin:f.origin},body:'policy=0'});assert.equal(posted.status,403);
 assert.ok(!opened(await f.request(HANDSHAKE,{localAddress:LISTED})));
 assert.ok(opened(await f.request(HANDSHAKE)),'the stadium PC socket opens');
});

test('actual SPX, Game Day mode with no list: every other computer is refused',{timeout:60000},async t=>{
 const f=await spxFixture(t,{auth:true});
 assert.equal((await f.request('/api/v1/version',{localAddress:LISTED})).value.code,'LOCAL_ONLY');
 assert.ok(!opened(await f.request(HANDSHAKE,{localAddress:LISTED})));
});

test('actual SPX, plain SPX mode (no machine file): upstream behaviour for any computer',{timeout:60000},async t=>{
 const f=await spxFixture(t,{appMode:false});
 assert.equal((await f.request('/api/v1/version',{localAddress:OTHER})).status,200);
 assert.ok(opened(await f.request(HANDSHAKE,{localAddress:OTHER})),'plain SPX socket opens for any computer');
});

test('a graphic’s test play: its own files answer a listed computer’s frame, which has no origin and no login; nothing else does',{timeout:60000},async t=>{
 const f=await spxFixture(t,{auth:true,remoteAddresses:[LISTED]}),file='/piraiders/media/test-'+'a'.repeat(64)+'/graphic.mjs',frame={Origin:'null','Sec-Fetch-Site':'cross-site'};
 assert.equal((await f.request(file,{localAddress:LISTED,headers:frame})).status,404,'asked for, and no such play is open');
 assert.equal((await f.request(file,{localAddress:LISTED,headers:{'Sec-Fetch-Site':'cross-site'}})).status,404,'a picture is asked for with no origin at all');
 assert.equal((await f.request(file,{localAddress:LISTED,headers:{Origin:'http://elsewhere.invalid'}})).status,403);
 assert.equal((await f.request(file,{localAddress:OTHER,headers:frame})).status,403);
 const other=file.replace('graphic.mjs','');
 for(const url of ['/api/v1/version','/shows','/piraiders/media/other/graphic.mjs',...['..%2f..%2f..%2ftemplates/piraiders/slideshow/graphic-layer.js','%2e%2e/%2E%2E/x.js','..%5c..%5cx.js','%252e%252e/x.js','a//x.js','a/..%2fx.js'].map(path=>other+path)])assert.equal((await f.request(url,{localAddress:LISTED,headers:frame})).status,403,url);
});
