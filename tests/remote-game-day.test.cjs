'use strict';
// Q-042: Game Day from one listed computer on the school network. Loopback
// stand-ins: the "other computer" connects from 127.0.0.2 (or 127.0.0.3, not
// listed) to the stadium PC's 127.0.0.1, so its peer is not the PC itself.
const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs/promises');
const os=require('node:os');
const path=require('node:path');
const http=require('node:http');
const {randomBytes}=require('node:crypto');
const express=require('express');
const session=require('express-session');
const signature=require('cookie-signature');
const exphbs=require('express-handlebars');
const {createGameDayWeb}=require('../scripts/lib/game-day-web.cjs');
const {normalizeRemoteGameDay}=require('../scripts/lib/remote-game-day.cjs');
const {loadGameDayMachineConfig}=require('../scripts/lib/game-day-catalog.cjs');
const {fixture:spxFixture}=require('./fixtures/game-day-spx.cjs');
const LISTED='127.0.0.2',OTHER='127.0.0.3',HTML='text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8';

async function fixture(t,{username='operator',password='hashed-existing-policy',remoteAddresses=[LISTED],source=false,networkInterfaces,weather}={}){
 const root=await fs.mkdtemp(path.join(os.tmpdir(),'PiRaiders remote Game Day ')),priorConfig=global.config;global.config={general:{username,password}};
 await fs.mkdir(path.join(root,'views'));await fs.mkdir(path.join(root,'static','css'),{recursive:true});await fs.mkdir(path.join(root,'static','js'),{recursive:true});
 await fs.writeFile(path.join(root,'views','view-game-day.handlebars'),'<!doctype html><meta name="piraiders-csrf" content="{{csrfToken}}"><h1>Game Day route fixture</h1><i id="pair-here" data-value="{{pairHere}}"></i><i id="remote-line">{{remoteLine}}</i>');
 await fs.writeFile(path.join(root,'static','css','piraiders-game-day.css'),'body { color: green; }');await fs.writeFile(path.join(root,'static','js','piraiders-game-day.js'),'/* fixture */');
 const calls=[],manager={snapshot:()=>({expectedEventId:null,expectedSelection:0,state:'idle'}),listEvents:async()=>({ok:true,events:[]}),
  prepare:async(id,tuple)=>{calls.push(['prepare',id,tuple]);return{ok:true,candidateId:'a'.repeat(48)};},activate:async raw=>{calls.push(['activate',raw]);return{ok:true};},
  discardCandidate:async raw=>{calls.push(['discard',raw]);return{ok:true};},endDeadEvent:async raw=>{calls.push(['end-dead',raw]);return{ok:true};},
  stopEverything:async tuple=>{calls.push(['command','stop',tuple]);return{ok:true};},dispatch:async(action,tuple)=>{calls.push(['command',action,tuple]);return{ok:true};},close:()=>Promise.resolve({ok:true})};
 const ok=name=>async raw=>{calls.push([name,raw]);return{ok:true};};
 const sourceService={refreshCatalog:ok('refresh'),catalogState:()=>({state:'ready'}),catalogEventsPage:ok('events'),catalogSelectionsPage:ok('selections'),reviewSelection:ok('review'),
  confirmSelection:ok('approve'),revokeSelection:ok('revoke'),status:()=>({state:'ready'}),close:()=>{},
  clearOut:{list:async()=>({code:null,files:[]}),clear:ids=>{calls.push(['clear-out',ids]);return null;}},
  reports:{writer:{status:async()=>({paired:false}),pair:async raw=>{calls.push(['pair',raw.keyId]);return{ok:true,keyId:raw.keyId};}}}};
 const app=express(),store=new session.MemoryStore(),sessionSecret='synthetic-remote-session';
 app.engine('handlebars',exphbs.engine({extname:'.handlebars'}));app.set('view engine','handlebars');app.set('views',path.join(root,'views'));
 const server=http.createServer(app);await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));const port=server.address().port,host='127.0.0.1:'+port,origin='http://'+host;
 const web=createGameDayWeb({...(source?{sourceService}:{manager}),remoteAddresses,port,appRoot:root,...(networkInterfaces?{networkInterfaces}:{}),...(weather?{weather}:{})});
 app.use(web.guard);app.use(session({secret:sessionSecret,resave:false,saveUninitialized:false,store}));app.use(web.router);
 t.after(async()=>{await web.close();await new Promise(resolve=>server.close(resolve));global.config=priorConfig;await fs.rm(root,{recursive:true,force:true,maxRetries:10,retryDelay:50});});
 function request(url,{method='GET',from=LISTED,headers={},json}={}){return new Promise((resolve,reject)=>{const req=http.request({hostname:'127.0.0.1',port,path:url,method,agent:false,localAddress:from,
  headers:{Host:host,...(json===undefined?{}:{'Content-Type':'application/json'}),...headers}},res=>{const chunks=[];res.on('data',c=>chunks.push(c));res.on('end',()=>{const text=Buffer.concat(chunks).toString();let value;try{value=JSON.parse(text);}catch{}resolve({status:res.statusCode,headers:res.headers,text,value});});});
  req.on('error',reject);req.end(json===undefined?undefined:JSON.stringify(json));});}
 function cookieFor(user){const sid=randomBytes(24).toString('hex');return new Promise((resolve,reject)=>store.set(sid,{cookie:{originalMaxAge:null,expires:null,httpOnly:true,path:'/'},user},error=>error?reject(error):resolve('connect.sid='+encodeURIComponent('s:'+signature.sign(sid,sessionSecret)))));}
 async function page(cookie,from=LISTED){const response=await request('/game-day',{from,headers:{Cookie:cookie}}),match=/name="piraiders-csrf" content="([a-f0-9]{64})"/.exec(response.text);return{response,token:match?.[1],cookie};}
 const mutation=p=>({Origin:origin,Cookie:p.cookie,'X-PiRaiders-CSRF':p.token,'Sec-Fetch-Site':'same-origin','Sec-Fetch-Mode':'cors','Sec-Fetch-Dest':'empty'});
 return{web,calls,request,cookieFor,page,mutation,port,host,origin,tuple:{expectedEventId:null,expectedSelection:0}};
}

test('machine-file address list: numeric literals only, canonical, de-duplicated, empty by default',()=>{
 assert.deepEqual(normalizeRemoteGameDay(undefined),{allowedAddresses:[]});
 assert.deepEqual(normalizeRemoteGameDay({allowedAddresses:[]}),{allowedAddresses:[]});
 const list=normalizeRemoteGameDay({allowedAddresses:['192.0.2.10','::ffff:192.0.2.10','2001:DB8:0:0::1','198.51.100.7']});
 assert.deepEqual(list.allowedAddresses,['192.0.2.10','2001:db8::1','198.51.100.7']);assert.ok(Object.isFrozen(list)&&Object.isFrozen(list.allowedAddresses));
 for(const bad of [null,[],'192.0.2.10',{},{allowedAddresses:'192.0.2.10'},{allowedAddresses:['192.0.2.10'],extra:true},{allowedAddresses:['stadium-pc.invalid']},{allowedAddresses:['192.0.2.0/24']},
  {allowedAddresses:['192.0.2.*']},{allowedAddresses:['0.0.0.0']},{allowedAddresses:['::']},{allowedAddresses:['255.255.255.255']},{allowedAddresses:['224.0.0.1']},{allowedAddresses:['ff02::1']},
  {allowedAddresses:['fe80::1%eth0']},{allowedAddresses:[' 192.0.2.10']},{allowedAddresses:[1]},{allowedAddresses:[null]},{allowedAddresses:Array(17).fill(0).map((_,i)=>'192.0.2.'+(i+1))}])
  assert.throws(()=>normalizeRemoteGameDay(bad),undefined,JSON.stringify(bad));
 // Review round: only ff00::/8 is multicast; ff::1 and ff1::1 are unicast and allowed.
 assert.deepEqual(normalizeRemoteGameDay({allowedAddresses:['ff::1','0ff1::1','ff00::1'.replace('ff00','fe80')]}).allowedAddresses,['ff::1','ff1::1','fe80::1']);
 assert.throws(()=>normalizeRemoteGameDay({allowedAddresses:['ff00::1']}));
 // eslint-disable-next-line no-sparse-arrays
 assert.throws(()=>normalizeRemoteGameDay({allowedAddresses:[,'192.0.2.10']}));
});

test('machine loader keeps the list and refuses an invalid one as MACHINE_CONFIG_INVALID',async t=>{
 const root=await fs.mkdtemp(path.join(os.tmpdir(),'PiRaiders remote machine '));t.after(()=>fs.rm(root,{recursive:true,force:true}));
 await fs.mkdir(path.join(root,'catalog'));const file=path.join(root,'machine.json');
 const raw={schemaVersion:1,spxConfigFile:'config/spx.json',catalogDirectory:path.join(root,'catalog'),mediaRoot:path.join(root,'media'),cacheRoot:path.join(root,'cache'),runtimeRoot:path.join(root,'runtime'),
  caspar:{executable:path.join(root,'components/casparcg.exe'),cwd:path.join(root,'components')},output:{type:'none'},rossTalk:{host:'127.0.0.1',port:7788,allowedSenders:['127.0.0.1'],commandMap:{1:'launch',8:'stop'}}};
 const load=async value=>{await fs.writeFile(file,JSON.stringify(value));return loadGameDayMachineConfig(file,{appRoot:root,nodeExecutable:process.execPath});};
 assert.deepEqual((await load(raw)).remoteGameDay.allowedAddresses,[]);
 const machine=await load({...raw,remoteGameDay:{allowedAddresses:['::ffff:192.0.2.10']}});assert.deepEqual(machine.remoteGameDay.allowedAddresses,['192.0.2.10']);assert.ok(Object.isFrozen(machine.remoteGameDay.allowedAddresses));
 for(const remoteGameDay of [{allowedAddresses:['stadium-pc.invalid']},{allowedAddresses:['192.0.2.0/24']},{addresses:['192.0.2.10']},['192.0.2.10'],null])
  await assert.rejects(load({...raw,remoteGameDay}),{code:'MACHINE_CONFIG_INVALID'},JSON.stringify(remoteGameDay));
});

test('a listed computer with the SPX login reaches every Game Day route, approve to Stop',async t=>{
 const f=await fixture(t),cookie=await f.cookieFor('operator'),p=await f.page(cookie);
 assert.equal(p.response.status,200);assert.match(p.token,/^[a-f0-9]{64}$/);
 for(const url of ['/game-day/api/state','/game-day/api/events','/game-day/api/diagnostics','/css/piraiders-game-day.css','/js/piraiders-game-day.js'])
  assert.equal((await f.request(url,{headers:{Cookie:cookie}})).status,200,url);
 const steps=[['prepare',{eventId:'football',...f.tuple}],['activate',{candidateId:'a'.repeat(48),...f.tuple}],['discard',{candidateId:'a'.repeat(48),...f.tuple}],['end-dead',f.tuple],
  ...['launch','next','previous','toggle-auto','reload','stop'].map(action=>['command',{action,...f.tuple}])];
 for(const[name,json]of steps){const r=await f.request('/game-day/api/'+name,{method:'POST',headers:f.mutation(p),json});assert.equal(r.status,200,name+' '+r.text);}
 assert.deepEqual(f.calls.filter(c=>c[0]==='command').map(c=>c[1]),['launch','next','previous','toggle-auto','reload','stop']);
 assert.deepEqual(f.calls.slice(0,4).map(c=>c[0]),['prepare','activate','discard','end-dead']);
 // The stadium PC itself still works at the same time, with its own session.
 const local=await f.page(await f.cookieFor('operator'),'127.0.0.1');assert.equal(local.response.status,200);
 assert.equal((await f.request('/game-day/api/command',{method:'POST',from:'127.0.0.1',headers:f.mutation(local),json:{action:'stop',...f.tuple}})).status,200);
});

test('a listed computer can never add a graphic: its script would run in the output',async t=>{
 const f=await fixture(t,{source:true}),p=await f.page(await f.cookieFor('operator'));
 for(const from of [LISTED,'127.0.0.1']){const own=from===LISTED?p:await f.page(await f.cookieFor('operator'),from),r=await f.request('/game-day/api/matchup-graphic',{method:'POST',from,headers:{...f.mutation(own),'Content-Type':'application/zip'},json:{}});assert.equal(r.value.code,from===LISTED?'GRAPHIC_LOCAL_ONLY':'NOT_READY');}
});

test('a listed computer reaches the source routes: review, approve, revoke',async t=>{
 const f=await fixture(t,{source:true}),cookie=await f.cookieFor('operator'),p=await f.page(cookie);assert.equal(p.response.status,200);
 assert.equal((await f.request('/game-day/api/source/status',{headers:{Cookie:cookie}})).status,200);
 const identityTuple=['a','b','c','d','e'];
 for(const[name,json]of [['refresh',{}],['review',{identityTuple}],['approve',{identityTuple,inspectionRevision:'f'.repeat(64),productionWindow:{start:'2026-12-04T18:00:00Z',end:'2026-12-04T21:00:00Z',prewarmMinutes:15}}],['revoke',{identityTuple}]]){
  const r=await f.request('/game-day/api/source/'+name,{method:'POST',headers:f.mutation(p),json});assert.equal(r.status,200,name+' '+r.text);}
 assert.deepEqual(f.calls.map(c=>c[0]),['refresh','review','approve','revoke']);
});

// Q-063: the pairing code is the report-signing key and remote Game Day is plain HTTP,
// so a listed computer may read whether this PC is paired but never pair it.
test('a listed computer reads the pairing state but cannot pair; the stadium PC still pairs',async t=>{
 const f=await fixture(t,{source:true}),cookie=await f.cookieFor('operator'),p=await f.page(cookie);assert.equal(p.response.status,200);
 assert.match(p.response.text,/id="pair-here" data-value="false"/,'the page is told this is not the stadium PC');
 const status=await f.request('/game-day/api/source/reports',{headers:{Cookie:cookie}});
 assert.equal(status.status,200);assert.deepEqual(status.value,{ok:true,reports:{setUp:true,paired:false,keyId:null,problem:null}});
 const code='A'.repeat(52);
 for(const json of [{keyId:'k2',code},{keyId:'bad',code},{}]){
  const r=await f.request('/game-day/api/source/reports/pair',{method:'POST',headers:f.mutation(p),json});
  assert.equal(r.status,403,JSON.stringify(json));assert.deepEqual(r.value,{ok:false,code:'REPORT_PAIR_LOCAL_ONLY'});assert.equal(r.text.includes(code),false);}
 assert.deepEqual(f.calls,[],'the writer never saw a code from a remote computer');
 // The SPX login, CSRF and Origin still answer first for a remote computer.
 assert.equal((await f.request('/game-day/api/source/reports/pair',{method:'POST',headers:{...f.mutation(p),'X-PiRaiders-CSRF':'f'.repeat(64)},json:{keyId:'k2',code}})).value.code,'CSRF_DENIED');
 // The stadium PC itself pairs as before (no login on the PC's own policy is not needed here: same session).
 const local=await f.page(cookie,'127.0.0.1');assert.equal(local.response.status,200);assert.match(local.response.text,/id="pair-here" data-value="true"/);
 const paired=await f.request('/game-day/api/source/reports/pair',{method:'POST',from:'127.0.0.1',headers:f.mutation(local),json:{keyId:'k2',code}});
 assert.equal(paired.status,200,paired.text);assert.deepEqual(f.calls,[['pair','k2']]);
});

test('Q-157: Update now is this PC only: a listed computer is refused before anything is asked',async t=>{
 const f=await fixture(t,{source:true}),cookie=await f.cookieFor('operator'),p=await f.page(cookie);assert.equal(p.response.status,200);
 const r=await f.request('/game-day/api/update-now',{method:'POST',headers:f.mutation(p),json:{confirmed:true}});
 assert.equal(r.status,403);assert.deepEqual(r.value,{ok:false,code:'UPDATE_NOW_LOCAL_ONLY'});
 const wall=await f.request('/game-day/api/firewall-allow',{method:'POST',headers:f.mutation(p),json:{}});assert.deepEqual([wall.status,wall.value.code],[403,'FIREWALL_LOCAL_ONLY'],'Windows asks on the PC itself');
 const sender=await f.request('/game-day/api/switcher-senders',{method:'POST',headers:f.mutation(p),json:{senders:['192.0.2.20']}});assert.deepEqual([sender.status,sender.value.code],[403,'SWITCHER_LOCAL_ONLY']);
 const tray=await f.request('/game-day/internal/update-now',{method:'POST',headers:{Origin:f.origin},json:{confirmed:true}});
 assert.equal(tray.status,403);assert.equal(tray.value.code,'LOCAL_ONLY');
 const local=await f.page(cookie,'127.0.0.1');
 const here=await f.request('/game-day/api/update-now',{method:'POST',from:'127.0.0.1',headers:f.mutation(local),json:{confirmed:true}});
 assert.equal(here.status,409);assert.deepEqual(here.value,{ok:false,code:'UPDATE_NOT_RUNNING'},'an injected service runs no look');
 assert.deepEqual(f.calls,[]);
});

test('a computer that is not listed is refused everywhere; its browser is told only its own address',async t=>{
 const f=await fixture(t),cookie=await f.cookieFor('operator');
 for(const url of ['/game-day','/game-day/api/state','/css/piraiders-game-day.css','/game-day/internal/startup-identity']){
  const r=await f.request(url,{from:OTHER,headers:{Cookie:cookie}});assert.equal(r.status,403,url);assert.deepEqual(r.value,{ok:false,code:'LOCAL_ONLY'},url);}
 const r=await f.request('/game-day/api/command',{method:'POST',from:OTHER,headers:{Origin:f.origin,Cookie:cookie,'Sec-Fetch-Site':'same-origin'},json:{action:'stop',...f.tuple}});assert.equal(r.status,403);assert.equal(r.value.code,'LOCAL_ONLY');
 const html=await f.request('/game-day',{from:OTHER,headers:{Accept:HTML,Cookie:cookie,'Sec-Fetch-Site':'none','Sec-Fetch-Mode':'navigate','Sec-Fetch-Dest':'document'}});
 assert.equal(html.status,403);assert.match(html.headers['content-type'],/^text\/html; charset=utf-8/);assert.match(html.text,/<title>[^<]+<\/title>/);
 assert.ok(html.text.includes('<code>'+OTHER+'</code>'));assert.ok(html.text.includes('remoteGameDay.allowedAddresses'));
 assert.ok(!html.text.includes(LISTED)&&!html.text.includes('127.0.0.1')&&!/piraiders-csrf/.test(html.text));assert.equal(html.headers['set-cookie'],undefined);
 assert.equal(f.calls.length,0);
 // The default, an empty list, refuses every other computer as before.
 const g=await fixture(t,{remoteAddresses:[]});assert.equal((await g.request('/game-day/api/state',{headers:{Cookie:await g.cookieFor('operator')}})).value.code,'LOCAL_ONLY');
});

test('a listed computer needs the SPX login: blank password or no login is refused, the stadium PC unchanged',async t=>{
 for(const general of [{username:'operator',password:''},{username:'',password:''}]){
  const f=await fixture(t,general),cookie=await f.cookieFor(general.username||'default');
  const api=await f.request('/game-day/api/state',{headers:{Cookie:cookie}});assert.equal(api.status,403);assert.equal(api.value.code,'AUTH_POLICY_REQUIRED');
  assert.equal((await f.request('/css/piraiders-game-day.css',{headers:{Cookie:cookie}})).value.code,'AUTH_POLICY_REQUIRED');
  const page=await f.request('/game-day',{headers:{Cookie:cookie,Accept:HTML}});assert.equal(page.status,403);assert.match(page.headers['content-type'],/^text\/html/);
  assert.match(page.text,/needs the SPX login/);assert.ok(!/piraiders-csrf/.test(page.text));assert.equal(page.headers['set-cookie'],undefined);
  const command=await f.request('/game-day/api/command',{method:'POST',headers:{Origin:f.origin,Cookie:cookie,'X-PiRaiders-CSRF':'f'.repeat(64),'Sec-Fetch-Site':'same-origin'},json:{action:'stop',...f.tuple}});
  assert.equal(command.status,403);assert.equal(f.calls.length,0);
  // The stadium PC keeps SPX's own policy: no login means the page opens, a blank password redirects.
  const local=await f.request('/game-day',{from:'127.0.0.1'});
  if(general.username)assert.equal(local.status,302);else assert.equal(local.status,200);
 }
 const f=await fixture(t),noSession=await f.request('/game-day/api/state');assert.equal(noSession.status,401);assert.equal(noSession.value.code,'AUTH_REQUIRED');
 assert.equal((await f.request('/game-day')).headers.location,'/login');
});

test('a listed computer with a spoofed Host or a foreign Origin is refused; startup identity stays local',async t=>{
 const f=await fixture(t),cookie=await f.cookieFor('operator'),p=await f.page(cookie);
 for(const Host of ['localhost:'+f.port,LISTED+':'+f.port,'rebind.invalid:'+f.port,'127.0.0.1:'+(f.port===65535?1:f.port+1),'127.0.0.1','127.0.0.1:'+f.port+'.evil']){
  const r=await f.request('/game-day/api/state',{headers:{Host,Cookie:cookie}});assert.equal(r.status,403,Host);assert.equal(r.value.code,'LOCAL_ONLY',Host);
  const html=await f.request('/game-day',{headers:{Host,Cookie:cookie,Accept:HTML}});assert.equal(html.status,403,Host);
  assert.ok(html.text.includes('http://'+f.host+'/game-day'),Host);assert.match(html.text,/<h1>Open Game Day at this address<\/h1>/,Host);assert.doesNotMatch(html.text,/Launch|print/i,'Q-144: no console prints an address');assert.ok(!/localhost|rebind|evil|piraiders-csrf/.test(html.text),Host);
 }
 for(const Origin of ['http://localhost:'+f.port,'http://'+LISTED+':'+f.port,'https://'+f.host,'null']){
  const r=await f.request('/game-day/api/command',{method:'POST',headers:{...f.mutation(p),Origin},json:{action:'stop',...f.tuple}});assert.equal(r.status,403,Origin);assert.equal(r.value.code,'ORIGIN_DENIED',Origin);}
 const noCsrf=await f.request('/game-day/api/command',{method:'POST',headers:{...f.mutation(p),'X-PiRaiders-CSRF':'f'.repeat(64)},json:{action:'stop',...f.tuple}});assert.equal(noCsrf.value.code,'CSRF_DENIED');
 const crossSite=await f.request('/game-day/api/command',{method:'POST',headers:{...f.mutation(p),'Sec-Fetch-Site':'cross-site'},json:{action:'stop',...f.tuple}});assert.equal(crossSite.value.code,'FETCH_DENIED');
 assert.equal(f.calls.length,0);
 const identity=await f.request('/game-day/internal/startup-identity',{headers:{'X-PiRaiders-Startup-Probe':'a'.repeat(32)}});assert.equal(identity.status,403);assert.equal(identity.value.code,'LOCAL_ONLY');
 // Q-122: the tray state is this PC's only: a listed computer signed in, and one not listed, are refused.
 for(const from of [LISTED,OTHER]){const tray=await f.request('/game-day/internal/tray-state',{from,headers:{Cookie:cookie}});assert.equal(tray.status,403,from);assert.equal(tray.value.code,'LOCAL_ONLY',from);assert.equal(tray.value.tray,undefined,from);}
 const alive=await f.request('/game-day/internal/alive');assert.equal(alive.status,403);assert.equal(alive.value.code,'LOCAL_ONLY');assert.equal(alive.value.ok,false);
});

test('a remote list is only a trusted seam beside an injected backend',async()=>{
 assert.throws(()=>createGameDayWeb({remoteAddresses:[LISTED],port:5656,appRoot:path.resolve('/'),machineFile:path.resolve('/machine.json')}),{code:'APP_CONFIG_INVALID'});
 assert.throws(()=>createGameDayWeb({manager:{},remoteAddresses:['host.invalid'],port:5656,appRoot:path.resolve('/')}),{code:'APP_CONFIG_INVALID'});
});

test('actual SPX: the machine file list lets a listed computer in with the SPX login, nobody else',{timeout:60000},async t=>{
 const f=await spxFixture(t,{auth:true,remoteAddresses:[LISTED]});
 assert.equal((await f.request('/game-day/api/state',{localAddress:OTHER})).value.code,'LOCAL_ONLY');
 assert.equal((await f.request('/game-day/api/state',{localAddress:LISTED})).value.code,'AUTH_REQUIRED');
 const login=await f.request('/',{method:'POST',headers:{'Content-Type':'application/x-www-form-urlencoded'},body:new URLSearchParams({username:'bench-operator',password:'fixture-password'}).toString()});
 const cookie=login.headers['set-cookie'][0].split(';')[0];
 const page=await f.request('/game-day',{localAddress:LISTED,headers:{Cookie:cookie}});assert.equal(page.status,200);const token=/name="piraiders-csrf" content="([a-f0-9]{64})"/.exec(page.text)[1];
 assert.equal((await f.request('/game-day/api/state',{localAddress:LISTED,headers:{Cookie:cookie}})).status,200);
 const stop=await f.request('/game-day/api/command',{method:'POST',localAddress:LISTED,headers:{Origin:f.origin,Cookie:cookie,'X-PiRaiders-CSRF':token,'Sec-Fetch-Site':'same-origin','Sec-Fetch-Mode':'cors','Sec-Fetch-Dest':'empty'},json:{action:'stop',expectedEventId:null,expectedSelection:0}});
 assert.ok(![401,403].includes(stop.status),'Stop reached the manager: '+stop.status+' '+stop.text);
 // The addresses of the switcher are this PC's own business: a listed computer gets none.
 const own={Origin:f.origin,Cookie:cookie,'X-PiRaiders-CSRF':/name="piraiders-csrf" content="([a-f0-9]{64})"/.exec((await f.request('/game-day',{headers:{Cookie:cookie}})).text)[1],'Sec-Fetch-Site':'same-origin','Sec-Fetch-Mode':'cors','Sec-Fetch-Dest':'empty'};
 const saved=await f.request('/game-day/api/switcher-senders',{method:'POST',headers:own,json:{senders:['192.0.2.20']}});assert.deepEqual([saved.status,saved.value.switcher?.senders],[200,['192.0.2.20']]);
 const away=(await f.request('/game-day/api/switcher',{localAddress:LISTED,headers:{Cookie:cookie}}));assert.deepEqual([away.value.switcher.here,away.value.switcher.senders,away.text.includes('192.0.2.20')],[false,[],false]);
 assert.equal((await f.request('/game-day/api/state',{localAddress:OTHER,headers:{Cookie:cookie}})).value.code,'LOCAL_ONLY');
});

test('actual SPX: a blank SPX password refuses even a listed computer',{timeout:60000},async t=>{
 const f=await spxFixture(t,{policy:true,remoteAddresses:[LISTED]});
 const r=await f.request('/game-day/api/state',{localAddress:LISTED});assert.equal(r.status,403);assert.equal(r.value.code,'AUTH_POLICY_REQUIRED');
});

// Q-136: the icon runs PiRaiders with no console, so the line Launch printed
// there (the address to open, or why remote Game Day is off) is on this PC's
// own Game Day page, and never on a listed computer's.
test('the Game Day page on this PC shows the remote Game Day line; a listed computer never gets it',async t=>{
 const interfaces={lo:[{address:'127.0.0.1',family:'IPv4',internal:true}],lan:[{address:'198.51.100.7',family:'IPv4',internal:false}]};
 const line=text=>(/<i id="remote-line">([^<]*)<\/i>/.exec(text)||[])[1];
 const f=await fixture(t,{networkInterfaces:()=>interfaces}),cookie=await f.cookieFor('operator');
 const here=await f.page(cookie,'127.0.0.1');assert.equal(here.response.status,200);
 assert.equal(line(here.response.text),'Remote Game Day: on a listed computer, open http://198.51.100.7:'+f.port+'/game-day and sign in with the SPX login.');
 const there=await f.page(cookie,LISTED);assert.equal(there.response.status,200);
 assert.equal(line(there.response.text),'','a listed computer gets no remote Game Day line');assert.ok(!there.response.text.includes('198.51.100.7'));
 const empty=await fixture(t,{remoteAddresses:[],networkInterfaces:()=>interfaces}),off=await empty.page(await empty.cookieFor('operator'),'127.0.0.1');
 assert.equal(line(off.response.text),'Remote Game Day is off: the machine file lists no other computer (remoteGameDay.allowedAddresses).');
 const noLogin=await fixture(t,{username:'',password:'',networkInterfaces:()=>interfaces}),open=await noLogin.page('connect.sid=none','127.0.0.1');
 assert.equal(line(open.response.text),'Remote Game Day is off: the SPX login is not set. Choose a username and password in SPX on this PC.');
 const failing=await fixture(t,{networkInterfaces:()=>{throw Error('synthetic');}}),none=await failing.page(await failing.cookieFor('operator'),'127.0.0.1');
 assert.equal(line(none.response.text),'Remote Game Day is off: this PC has no network address another computer can open.');
});

test('the weather delay from another device: it sees what a board would show, never the whole page or his window',async t=>{
 const calls=[],act=name=>async()=>{calls.push(name);},id='a'.repeat(16),weather={ready:async()=>{},state:()=>({phase:'live',frame:id}),picture:()=>Buffer.from('crop'),whole:async()=>{calls.push('whole');return Buffer.from('page');},show:act('show'),use:act('use'),setCrop:act('crop'),setWords:act('words'),notice:()=>null,close:async()=>{}};
 const f=await fixture(t,{weather}),p=await f.page(await f.cookieFor('operator')),get=url=>f.request(url,{headers:{Cookie:p.cookie}}),post=(route,json)=>f.request('/game-day/api/'+route,{method:'POST',headers:f.mutation(p),json});
 assert.equal((await get('/game-day/api/weather')).value.weather.here,false);assert.equal((await get('/game-day/weather/picture/'+id)).text,'crop');const page=await get('/game-day/weather/page/1');assert.deepEqual([page.status,page.value.code],[403,'WEATHER_LOCAL_ONLY']);
 for(const[route,json]of[['window',{}],['use',{}],['crop',{x:0,y:0,width:40,height:20}]]){const r=await post('weather-'+route,json);assert.deepEqual([r.status,r.value.code],[403,'WEATHER_LOCAL_ONLY'],route);}
 assert.equal((await post('weather-words',{title:'a',message:'b'})).status,200);assert.deepEqual(calls,['words']);
});

test('another computer sees the old files of this PC but can’t delete one',async t=>{
 const f=await fixture(t,{source:true}),p=await f.page(await f.cookieFor('operator')),url='/game-day/api/clear-out',files=['old-'+'a'.repeat(40)];
 const read=await f.request(url,{headers:{Cookie:p.cookie}});assert.deepEqual(read.value.clearOut,{code:null,files:[],here:false});
 for(const json of [{files},{}]){const answer=await f.request(url,{method:'POST',headers:f.mutation(p),json});assert.deepEqual([answer.status,answer.value.code],[403,'CLEAR_OUT_LOCAL_ONLY']);}
 assert.equal(f.calls.some(([name])=>name==='clear-out'),false);
});
