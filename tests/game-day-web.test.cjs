'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs/promises');
const os=require('node:os');
const path=require('node:path');
const http=require('node:http');
const {randomBytes,createHmac}=require('node:crypto');
const express=require('express');
const session=require('express-session');
const cors=require('cors');
const signature=require('cookie-signature');
const exphbs=require('express-handlebars');
const {createGameDayWeb}=require('../scripts/lib/game-day-web.cjs');
const wait=ms=>new Promise(resolve=>setTimeout(resolve,ms));
async function until(fn){const end=Date.now()+3000;while(!fn()){if(Date.now()>=end)throw Error('Web fixture deadline');await wait(5);}}
function deferred(){let resolve;const promise=new Promise(done=>{resolve=done;});return{promise,resolve};}
async function fixture(t,{username='',password='',startupSecret,firewall,livePictures}={}){
 const root=await fs.mkdtemp(path.join(os.tmpdir(),'PiRaiders web router ')),priorConfig=global.config,priorSecret=process.env.PIRAIDERS_APP_STARTUP_SECRET;
 global.config={general:{username,password}};if(startupSecret===undefined)delete process.env.PIRAIDERS_APP_STARTUP_SECRET;else process.env.PIRAIDERS_APP_STARTUP_SECRET=startupSecret;
 await fs.mkdir(path.join(root,'views'));await fs.mkdir(path.join(root,'static','css'),{recursive:true});await fs.mkdir(path.join(root,'static','js'),{recursive:true});await fs.mkdir(path.join(root,'static','game-day'),{recursive:true});
 await fs.writeFile(path.join(root,'views','view-game-day.handlebars'),'<!doctype html><meta name="piraiders-csrf" content="{{csrfToken}}"><h1>Game Day route fixture</h1>');await fs.writeFile(path.join(root,'views','view-authpolicy.handlebars'),'<h1>Existing authentication policy for {{user}}</h1>');
 await fs.writeFile(path.join(root,'static','css','piraiders-game-day.css'),'body { color: green; }');await fs.writeFile(path.join(root,'static','js','piraiders-game-day.js'),'/* guarded script fixture */');await fs.writeFile(path.join(root,'static','game-day','index.html'),'UNPROTECTED_STATIC_SHADOW');
 const calls=[],gate={prepare:null,command:null},manager={snapshot:()=>gate.snapshot||({expectedEventId:null,expectedSelection:0,state:'idle'}),listEvents:async()=>({ok:true,events:[]}),
  prepare:async(id,tuple)=>{calls.push(['prepare',id,tuple]);return gate.prepare?gate.prepare:{ok:true,candidateId:'a'.repeat(48)};},activate:async raw=>{calls.push(['activate',raw]);if(gate.activateThrows)throw new Error('synthetic');return gate.activate||{ok:true};},discardCandidate:async raw=>{calls.push(['discard',raw]);return{ok:true};},endDeadEvent:async raw=>{calls.push(['end-dead',raw]);return gate.endDead?gate.endDead:{ok:true};},stopEverything:async tuple=>{calls.push(['stop-everything',tuple]);return{ok:true};},dispatch:async(action,tuple,...output)=>{calls.push(['command',action,tuple,...output]);return gate.command&&action!=='stop'?gate.command:{ok:true};},close:()=>{calls.push(['close']);return Promise.resolve({ok:true});}};
 const app=express(),store=new session.MemoryStore(),sessionSecret='synthetic-session-fixture';let web;
 app.engine('handlebars',exphbs.engine({extname:'.handlebars'}));app.set('view engine','handlebars');app.set('views',path.join(root,'views'));
 // Reserve the actual server port before constructing exact-origin policy.
 const server=http.createServer(app);await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));const port=server.address().port,origin='http://127.0.0.1:'+port;
 web=createGameDayWeb({manager,port,appRoot:root,livePictures,...(firewall?{firewall}:{})});if(priorSecret===undefined)delete process.env.PIRAIDERS_APP_STARTUP_SECRET;else process.env.PIRAIDERS_APP_STARTUP_SECRET=priorSecret;
 app.use(web.guard);const legacy=middleware=>(req,res,next)=>web.matches(req)?next():middleware(req,res,next);
 app.use(legacy(express.static(path.join(root,'static'))));app.use(legacy(express.json()));app.use(legacy(cors()));app.use(session({secret:sessionSecret,resave:false,saveUninitialized:false,store}));app.use(web.router);
 app.get('/legacy',(req,res)=>res.json({legacy:true}));app.post('/legacy',(req,res)=>res.json({legacy:true,body:req.body}));
 t.after(async()=>{await web.close();await new Promise(resolve=>server.close(resolve));global.config=priorConfig;if(priorSecret===undefined)delete process.env.PIRAIDERS_APP_STARTUP_SECRET;else process.env.PIRAIDERS_APP_STARTUP_SECRET=priorSecret;await fs.rm(root,{recursive:true,force:true,maxRetries:10,retryDelay:50});});
 function request(url,{method='GET',headers={},body,json}={}){const content=json===undefined?body:JSON.stringify(json);return new Promise((resolve,reject)=>{const req=http.request({hostname:'127.0.0.1',port,path:url,method,agent:false,headers:{Host:'127.0.0.1:'+port,...(json===undefined?{}:{'Content-Type':'application/json'}),...headers}},res=>{const chunks=[];res.on('data',chunk=>chunks.push(chunk));res.on('end',()=>{const text=Buffer.concat(chunks).toString();let value;try{value=JSON.parse(text);}catch{}resolve({status:res.statusCode,headers:res.headers,text,value});});});req.on('error',reject);req.end(content);});}
 async function page(cookie){const response=await request('/game-day',{headers:cookie?{Cookie:cookie}:{}}),match=/name="piraiders-csrf" content="([a-f0-9]{64})"/.exec(response.text);return{response,token:match?.[1],cookie:response.headers['set-cookie']?.[0].split(';')[0]||cookie};}
 function cookieFor(user){const sid=randomBytes(24).toString('hex');return new Promise((resolve,reject)=>store.set(sid,{cookie:{originalMaxAge:null,expires:null,httpOnly:true,path:'/'},user},error=>error?reject(error):resolve('connect.sid='+encodeURIComponent('s:'+signature.sign(sid,sessionSecret)))));}
 const tuple={expectedEventId:null,expectedSelection:0};
 return{root,app,server,web,manager,calls,gate,request,page,cookieFor,origin,tuple,globalConfig:global.config,mutation:(p)=>({Origin:origin,Cookie:p.cookie,'X-PiRaiders-CSRF':p.token,'Sec-Fetch-Site':'same-origin','Sec-Fetch-Mode':'cors','Sec-Fetch-Dest':'empty'})};
}

test('real HTTP page/token/state/assets are guarded before static/CORS while legacy SPX middleware is preserved',async t=>{
 const f=await fixture(t),p=await f.page();assert.equal(p.response.status,200);assert.match(p.token,/^[a-f0-9]{64}$/);assert.ok(!p.response.text.includes('UNPROTECTED_STATIC_SHADOW'));
 for(const url of ['/game-day/api/state','/GAME-DAY/API/STATE/','/css/piraiders-game-day.css','/JS/PIRAIDERS-GAME-DAY.JS/']){const r=await f.request(url,{headers:{Cookie:p.cookie}});assert.equal(r.status,200,url);assert.equal(r.headers['access-control-allow-origin'],undefined);assert.equal(r.headers['cache-control'],'no-store');assert.equal(r.headers['referrer-policy'],'no-referrer');assert.equal(r.headers['x-frame-options'],'DENY');assert.match(r.headers['content-security-policy'],/script-src 'self'/);assert.match(r.headers['content-security-policy'],/frame-ancestors 'none'/);}
 assert.equal((await f.request('/legacy',{method:'POST',json:{existing:'SPX'},headers:{Origin:'https://foreign.invalid'}})).status,403,'a page of another website: docs/adr/spx-requests.md');
 const old=await f.request('/legacy',{method:'POST',json:{existing:'SPX'},headers:{Origin:'http://localhost:9000'}});assert.equal(old.status,200);assert.equal(old.headers['access-control-allow-origin'],'*');assert.deepEqual(old.value.body,{existing:'SPX'});
 const again=await f.page(p.cookie);assert.equal(again.token,p.token);const other=await f.page();assert.notEqual(other.token,p.token);
});

test('exact Host, Origin, Fetch Metadata and protected path variants fail closed without CORS',async t=>{
 const f=await fixture(t);
 const cases=[['/game-day',{Host:'localhost:'+new URL(f.origin).port}],['/game-day',{Host:'127.0.0.1:'+new URL(f.origin).port+'.evil'}],['/game-day',{Origin:'https://foreign.invalid'}],['/game-day',{Origin:'null'}],['/game-day',{'Sec-Fetch-Site':'cross-site'}],['/game-day',{'Sec-Fetch-Site':'same-site'}],['/game-day',{'Sec-Fetch-Mode':'websocket'}],['/game-day',{'Sec-Fetch-Dest':'iframe'}]];
 for(const[url,headers]of cases){const r=await f.request(url,{headers});assert.equal(r.status,403);assert.equal(r.headers['access-control-allow-origin'],undefined);}
 for(const url of ['/g%61me-day','/game-day/../legacy','/x/../game-day/api/state','/game-day//api/state','/game-day\\api\\state','/css/piraiders-game-day%2Ecss','/game-day?token=private','http://foreign.invalid/game-day/api/state','http://foreign.invalid/css/piraiders-game-day.css']){const r=await f.request(url);assert.equal(r.status,400,url);assert.equal(r.headers['access-control-allow-origin'],undefined);assert.ok(!r.text.includes('private'));}
 const forwarded=await f.request('/game-day/api/state',{headers:{'X-Forwarded-For':'203.0.113.9','X-Forwarded-Host':'foreign.invalid'}});assert.equal(forwarded.status,200);
 let status,value,next=false;f.web.guard({url:'/game-day',headers:{host:new URL(f.origin).host},rawHeaders:['Host',new URL(f.origin).host],socket:{remoteAddress:'203.0.113.9'},method:'GET'},{set(){},status(v){status=v;return this;},json(v){value=v;}},()=>{next=true;});assert.equal(status,403);assert.equal(value.code,'LOCAL_ONLY');assert.equal(next,false,'simulated remote OS boundary must deny');
});

test('mutation security requires exact Origin and constant-time session-bound CSRF without accepting URL/body tokens',async t=>{
 const f=await fixture(t),p=await f.page(),other=await f.page(),json={action:'stop',...f.tuple};
 const cases=[{}, {Origin:'https://foreign.invalid'}, {Origin:f.origin}, {...f.mutation(p),'X-PiRaiders-CSRF':'f'.repeat(64)}, {...f.mutation(p),'X-PiRaiders-CSRF':other.token}, {...f.mutation(p),'Sec-Fetch-Site':'none'}, {...f.mutation(p),'Sec-Fetch-Mode':'no-cors'}, {...f.mutation(p),'Sec-Fetch-Dest':'document'}];
 for(const headers of cases){const r=await f.request('/game-day/api/command',{method:'POST',headers,json});assert.equal(r.status,403);assert.equal(r.headers['access-control-allow-origin'],undefined);}
 assert.equal(f.calls.length,0);const ok=await f.request('/game-day/api/command',{method:'POST',headers:f.mutation(p),json});assert.equal(ok.status,200);assert.deepEqual(f.calls[0],['stop-everything',f.tuple]);
 const query=await f.request('/game-day/api/command?csrf='+p.token,{method:'POST',headers:f.mutation(p),json});assert.equal(query.status,400);assert.ok(!query.text.includes(p.token));
 const options=await f.request('/game-day/api/command',{method:'OPTIONS',headers:{Origin:f.origin,'Access-Control-Request-Headers':'X-PiRaiders-CSRF'}});assert.equal(options.status,405);assert.equal(options.headers['access-control-allow-origin'],undefined);
});

test('strict4KiB JSON and fixed endpoint schemas reject malformed, compressed, unknown and executable-bearing input',async t=>{
 const f=await fixture(t),p=await f.page(),headers=f.mutation(p);
 for(const json of [null,[],{}, {action:'STOP',...f.tuple},{action:'next',...f.tuple,output:0},{action:'next',...f.tuple,output:4},{action:'next',...f.tuple,output:'2'},{action:'next',...f.tuple,output:null},{action:'stop',...f.tuple,extra:true},{action:'stop',...f.tuple,expectedSelection:'0'},{action:'stop',...f.tuple,expectedEventId:'../private'}]){const r=await f.request('/game-day/api/command',{method:'POST',headers,json});assert.equal(r.status,400);}
 for(const[url,json]of [['prepare',{eventId:'../private',...f.tuple}],['activate',{candidateId:'not-candidate',...f.tuple}],['discard',{candidateId:'f'.repeat(48),...f.tuple,executable:'/private/path'}]])assert.equal((await f.request('/game-day/api/'+url,{method:'POST',headers,json})).status,400);
 const huge=await f.request('/game-day/api/command',{method:'POST',headers:{...headers,'Content-Type':'application/json'},body:JSON.stringify({action:'stop',...f.tuple,pad:'x'.repeat(5000)})});assert.equal(huge.status,413);assert.equal(huge.value.code,'INVALID_JSON');
 for(const bad of [{headers:{'Content-Type':'text/plain'},body:'private'},{headers:{'Content-Type':'application/json'},body:'{private'},{headers:{'Content-Type':'application/json','Content-Encoding':'gzip'},body:'private'}]){const r=await f.request('/game-day/api/command',{method:'POST',headers:{...headers,...bad.headers},body:bad.body});assert.ok([400,415].includes(r.status));assert.ok(!r.text.includes('private'));}
 assert.equal(f.calls.length,0);assert.equal((await f.request('/game-day/api/quit',{method:'POST',headers,json:{}})).status,404);assert.equal((await f.request('/game-day/api/state',{method:'DELETE',headers})).status,405);
});

test('page and API preserve existing SPX session/login/policy semantics without a new credential endpoint',async t=>{
 const f=await fixture(t,{username:'operator',password:'hashed-existing-policy'});
 const page=await f.request('/game-day');assert.equal(page.status,302);assert.equal(page.headers.location,'/login');assert.equal((await f.request('/game-day/api/state')).value.code,'AUTH_REQUIRED');assert.equal((await f.request('/css/piraiders-game-day.css')).status,401);
 const wrong=await f.cookieFor('other');assert.equal((await f.request('/game-day/api/state',{headers:{Cookie:wrong}})).status,401);
 const cookie=await f.cookieFor('operator'),p=await f.page(cookie);assert.equal(p.response.status,200);assert.match(p.token,/^[a-f0-9]{64}$/);assert.equal((await f.request('/game-day/api/events',{headers:{Cookie:cookie}})).status,200);
 f.globalConfig.general.password='';const redirected=await f.request('/game-day');assert.equal(redirected.status,302);assert.equal(redirected.headers.location,'/');const policy=await f.request('/game-day/api/state',{headers:{Cookie:cookie}});assert.equal(policy.status,403);assert.equal(policy.value.code,'AUTH_POLICY_REQUIRED');
});

test('actual asynchronous manager work survives request disconnect and priority Stop is never queued behind it',async t=>{
 const f=await fixture(t),p=await f.page(),hold=deferred();f.gate.prepare=hold.promise;
 const preparing=f.request('/game-day/api/prepare',{method:'POST',headers:f.mutation(p),json:{eventId:'alpha',...f.tuple}});await until(()=>f.calls.some(v=>v[0]==='prepare'));
 const stop=await f.request('/game-day/api/command',{method:'POST',headers:f.mutation(p),json:{action:'stop',...f.tuple}});assert.equal(stop.status,200);assert.equal(f.calls.filter(v=>v[0]==='close').length,0);hold.resolve({ok:false,code:'PREPARE_FAILED'});assert.equal((await preparing).status,422);
 const gate=deferred();f.gate.command=gate.promise;const address=new URL(f.origin);const dropped=http.request({hostname:address.hostname,port:address.port,path:'/game-day/api/command',method:'POST',agent:false,headers:{...f.mutation(p),'Content-Type':'application/json'}});dropped.on('error',()=>{});dropped.end(JSON.stringify({action:'reload',...f.tuple}));await until(()=>f.calls.some(v=>v[0]==='command'&&v[1]==='reload'));dropped.destroy();const another=await f.request('/game-day/api/command',{method:'POST',headers:f.mutation(p),json:{action:'stop',...f.tuple}});assert.equal(another.status,200);gate.resolve({ok:false,code:'CANCELLED'});await wait(20);
});

test('thrown manager errors never echo paths and close is synchronous/idempotent',async t=>{
 const f=await fixture(t),p=await f.page();f.manager.snapshot=()=>{throw Error('/private/student');};const state=await f.request('/game-day/api/state');assert.equal(state.status,500);assert.deepEqual(state.value,{ok:false,code:'STATE_UNAVAILABLE'});
 f.manager.listEvents=()=>{throw Error('/private/student');};assert.equal((await f.request('/game-day/api/events')).value.code,'CATALOG_INVALID');f.manager.stopEverything=()=>{throw Error('/private/student');};const command=await f.request('/game-day/api/command',{method:'POST',headers:f.mutation(p),json:{action:'stop',...f.tuple}});assert.equal(command.value.code,'OPERATION_FAILED');assert.ok(!command.text.includes('student'));
 const closing=f.web.close();assert.equal(f.calls.filter(v=>v[0]==='close').length,1);assert.strictEqual(f.web.close(),closing);await closing;assert.equal((await f.request('/game-day/api/state')).value.code,'CLOSED');
});

test('owned startup HMAC proves readiness without login/session secrets and rejects malformed or foreign probes',async t=>{
 const secret=randomBytes(32).toString('hex'),f=await fixture(t,{username:'operator',password:'existing',startupSecret:secret}),probe=randomBytes(16).toString('hex');
 const r=await f.request('/game-day/internal/startup-identity',{headers:{'X-PiRaiders-Startup-Probe':probe}});assert.equal(r.status,200);assert.deepEqual(r.value,{app:'piraiders',proof:createHmac('sha256',Buffer.from(secret,'hex')).update(probe,'ascii').digest('hex')});assert.equal(r.headers['set-cookie'],undefined);assert.equal(r.headers['access-control-allow-origin'],undefined);assert.ok(!r.text.includes(secret));assert.ok(!r.text.includes(probe));
 for(const value of ['','A'.repeat(32),'x'.repeat(32),'a'.repeat(33)]){const bad=await f.request('/game-day/internal/startup-identity',{headers:{'X-PiRaiders-Startup-Probe':value}});assert.equal(bad.status,400);assert.equal(bad.value.code,'INVALID_PROBE');}
 const missing=await f.request('/game-day/internal/startup-identity');assert.equal(missing.status,400);const foreign=await f.request('/game-day/internal/startup-identity',{headers:{Origin:'https://foreign.invalid','X-PiRaiders-Startup-Probe':probe}});assert.equal(foreign.status,403);const head=await f.request('/game-day/internal/startup-identity',{method:'HEAD',headers:{'X-PiRaiders-Startup-Probe':probe}});assert.equal(head.status,405);
});

test('Q-148: alive answers this PC only, before and without Diagnostics, so a slow check never fails a new version',async t=>{
 const f=await fixture(t),url='/game-day/internal/alive';let read=0;const snapshot=f.manager.snapshot;f.manager.snapshot=()=>{read++;return snapshot();};
 const r=await f.request(url);assert.equal(r.status,200);assert.deepEqual(r.value,{ok:true});assert.equal(read,0,'no Diagnostics or tray state read');
 assert.equal(r.headers['set-cookie'],undefined);assert.equal(r.headers['access-control-allow-origin'],undefined);
 assert.equal((await f.request(url,{method:'HEAD'})).status,405);assert.equal((await f.request(url,{method:'POST'})).status,403);
 assert.equal((await f.request(url,{headers:{Origin:'https://foreign.invalid'}})).status,403);assert.equal((await f.request(url+'?x=1')).status,400);
 const relayed=await new Promise((resolve,reject)=>{const h=new URL(f.origin).host,req={url,originalUrl:url,method:'GET',headers:{host:h},rawHeaders:['Host',h],socket:{remoteAddress:'::1',localAddress:'::1'}};
  const res={set(){},status(status){this.statusCode=status;return this;},json(value){resolve({status:this.statusCode,value});}};f.web.guard(req,res,()=>f.web.router.handle(req,res,error=>reject(error||Error('missing alive response'))));});
 assert.deepEqual(relayed,{status:403,value:{ok:false,code:'LOCAL_ONLY'}});
 await f.web.close();const closed=await f.request(url);assert.equal(closed.status,503);assert.equal(closed.value.code,'CLOSED');
});

test('Q-122: the tray state answers this PC only, with no login, session or path',async t=>{
 const f=await fixture(t,{username:'operator',password:'existing'}),url='/game-day/internal/tray-state';
 const r=await f.request(url);assert.equal(r.status,200);assert.deepEqual(r.value,{ok:true,tray:{state:'ready',code:'READY',gameOn:false},update:null},'no update look here: no update words');
 assert.equal(r.headers['set-cookie'],undefined);assert.equal(r.headers['access-control-allow-origin'],undefined);assert.equal(r.headers['cache-control'],'no-store');
 f.gate.snapshot={expectedEventId:'synthetic-event',expectedSelection:1,candidate:null,preparing:false,active:{cleanup:'open',runtime:{state:'ready',ready:true,output:'ndi',lastError:null,preparing:false,restartsExhausted:false}}};
 assert.deepEqual((await f.request(url)).value.tray,{state:'ready',code:'READY',gameOn:true},'an active event is a game on');
 f.gate.snapshot={...f.gate.snapshot,active:{cleanup:'open',runtime:{state:'waiting',ready:false,output:'ndi',lastError:'CASPAR_EXITED',preparing:false,restartsExhausted:true}}};
 assert.deepEqual((await f.request(url)).value.tray,{state:'needs-you',code:'RENDERER_STOPPED',gameOn:true});
 f.gate.snapshot={expectedEventId:null,expectedSelection:0,preparing:true};
 assert.deepEqual((await f.request(url)).value.tray,{state:'working',code:'PREPARING',gameOn:false});
 const head=await f.request(url,{method:'HEAD'});assert.equal(head.status,405);
 for(const method of ['POST','PUT']){assert.equal((await f.request(url,{method})).status,403,method);const m=await f.request(url,{method,headers:{Origin:f.origin,'Sec-Fetch-Site':'same-origin','Sec-Fetch-Mode':'cors','Sec-Fetch-Dest':'empty'}});assert.equal(m.status,405,method);}
 const foreign=await f.request(url,{headers:{Origin:'https://foreign.invalid'}});assert.equal(foreign.status,403);
 const host=await f.request(url,{headers:{Host:'localhost:'+new URL(f.origin).port}});assert.equal(host.status,403);
 const query=await f.request(url+'?x=1');assert.equal(query.status,400);
 // A relay that reached this PC on another interface, even from a loopback peer with the right Host.
 const relayed=await new Promise((resolve,reject)=>{const h=new URL(f.origin).host,req={url,originalUrl:url,method:'GET',headers:{host:h},rawHeaders:['Host',h],socket:{remoteAddress:'::1',localAddress:'::1'}};
  const res={set(){},status(status){this.statusCode=status;return this;},json(value){resolve({status:this.statusCode,value});}};f.web.guard(req,res,()=>f.web.router.handle(req,res,error=>reject(error||Error('missing tray response'))));});
 assert.deepEqual(relayed,{status:403,value:{ok:false,code:'LOCAL_ONLY'}});
 assert.equal(f.calls.length,0,'reading the tray state starts nothing');
 await f.web.close();const closed=await f.request(url);assert.equal(closed.status,503);assert.equal(closed.value.code,'CLOSED');
});

test('manual app mode without startup secret exposes no identity proof endpoint',async t=>{
 const f=await fixture(t);const r=await f.request('/game-day/internal/startup-identity',{headers:{'X-PiRaiders-Startup-Probe':'a'.repeat(32)}});assert.equal(r.status,404);assert.equal(r.value.code,'NOT_FOUND');
});


test('web close reserves before reentrant cleanup, preserves failure and retries synchronously',async t=>{
 const f=await fixture(t);let nested,calls=0;f.manager.close=()=>{calls++;nested=f.web.close();return Promise.resolve({ok:false,code:'CLOSE_FAILED'});};const first=f.web.close();assert.equal(calls,1);assert.strictEqual(nested,first);assert.deepEqual(await first,{ok:false,code:'CLOSE_FAILED'});
 f.manager.close=()=>{calls++;nested=f.web.close();throw Error('/private/shutdown');};const second=f.web.close();assert.equal(calls,2);assert.strictEqual(nested,second);assert.deepEqual(await second,{ok:false,code:'CLOSE_FAILED'});
 f.manager.close=()=>{calls++;nested=f.web.close();return Promise.resolve({ok:true});};const third=f.web.close();assert.equal(calls,3);assert.strictEqual(nested,third);assert.deepEqual(await third,{ok:true});assert.strictEqual(f.web.close(),third);
});


test('startup proof rejects a different-interface relay even with allowed loopback peer and numeric Host',async t=>{
 const f=await fixture(t,{startupSecret:randomBytes(32).toString('hex')}),host=new URL(f.origin).host,probe='a'.repeat(32);
 const outcome=await new Promise((resolve,reject)=>{const req={url:'/game-day/internal/startup-identity',originalUrl:'/game-day/internal/startup-identity',method:'GET',headers:{host,'x-piraiders-startup-probe':probe},rawHeaders:['Host',host,'X-PiRaiders-Startup-Probe',probe],socket:{remoteAddress:'::1',localAddress:'::1'}};
  const res={set(){},status(status){this.statusCode=status;return this;},json(value){resolve({status:this.statusCode,value});}};f.web.guard(req,res,()=>f.web.router.handle(req,res,error=>reject(error||Error('missing identity response'))));});
 assert.deepEqual(outcome,{status:403,value:{ok:false,code:'LOCAL_ONLY'}});
 const ordinary=await f.request('/game-day/api/state');assert.equal(ordinary.status,200,'ordinary UI semantics unchanged');
});


test('actual machine initialization accepts a canonical config alias but refuses a different file without source reads',async t=>{
 const f=await fixture(t),configFile=path.join(f.root,'config.json'),other=path.join(f.root,'other-config.json'),alias=path.join(f.root,'config-alias'),source=path.join(f.root,'offline-source'),machineFile=path.join(f.root,'machine.json');
 await fs.writeFile(configFile,'{}');await fs.writeFile(other,'{}');await fs.symlink(f.root,alias,process.platform==='win32'?'junction':'dir');await fs.mkdir(path.join(f.root,'catalog'));
 await fs.writeFile(machineFile,JSON.stringify({schemaVersion:1,spxConfigFile:'config.json',catalogDirectory:path.join(f.root,'catalog'),mediaRoot:source,cacheRoot:path.join(f.root,'cache'),runtimeRoot:path.join(f.root,'runtime'),caspar:{executable:process.execPath,cwd:f.root},output:{type:'none'},rossTalk:{host:'127.0.0.1',port:7788,allowedSenders:['127.0.0.1'],commandMap:{1:'launch',8:'stop'}}}));
 const originals=new Map();let sourceReads=0;for(const name of ['stat','lstat','realpath','open','opendir']){const original=fs[name];originals.set(name,original);fs[name]=async(value,...args)=>{if(typeof value==='string'&&(value===source||value.startsWith(source+path.sep))){sourceReads++;throw Error('source unavailable');}return original.call(fs,value,...args);};}
 try{
  for(const [reference,expected]of [[path.join(alias,'config.json'),200],[other,503]]){
   const app=express(),server=http.createServer(app);await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));const port=server.address().port,web=createGameDayWeb({port,appRoot:f.root,machineFile,configFile:reference});app.use(web.guard);app.use(session({secret:'canonical-config-fixture',resave:false,saveUninitialized:false}));app.use(web.router);
   try{const response=await new Promise((resolve,reject)=>{const request=http.get({hostname:'127.0.0.1',port,path:'/game-day/api/state',agent:false,headers:{Host:'127.0.0.1:'+port}},res=>{const chunks=[];res.on('data',chunk=>chunks.push(chunk));res.on('end',()=>resolve({status:res.statusCode,value:JSON.parse(Buffer.concat(chunks).toString())}));});request.on('error',reject);});assert.equal(response.status,expected);if(expected===200){assert.equal(response.value.state.state,'idle');assert.equal(response.value.state.preparing,false);}else assert.deepEqual(response.value,{ok:false,code:'APP_CONFIG_INVALID'});}
   finally{await web.close();await new Promise(resolve=>server.close(resolve));}
  }
  assert.equal(sourceReads,0);assert.equal(await fs.readFile(configFile,'utf8'),'{}');assert.equal(await fs.readFile(other,'utf8'),'{}');
 }finally{for(const[name,original]of originals)fs[name]=original;}
});

// Q-009: ending a dead event is a protected mutation with an exact body; a live event answers 409.
test('end-dead: CSRF-protected, exact schema, the manager decides; a live event answers 409 EVENT_NOT_DEAD',async t=>{
 const f=await fixture(t),p=await f.page(),headers=f.mutation(p);
 assert.equal((await f.request('/game-day/api/end-dead',{method:'POST',headers:{Origin:f.origin,Cookie:p.cookie},json:f.tuple})).status,403);
 for(const json of [{},{...f.tuple,candidateId:'a'.repeat(48)},{...f.tuple,expectedSelection:'0'},{expectedEventId:'../private',expectedSelection:0}])
  assert.equal((await f.request('/game-day/api/end-dead',{method:'POST',headers,json})).status,400);
 assert.equal(f.calls.length,0);
 const ok=await f.request('/game-day/api/end-dead',{method:'POST',headers,json:f.tuple});assert.equal(ok.status,200);assert.deepEqual(f.calls[0],['end-dead',f.tuple]);
 f.gate.endDead={ok:false,code:'EVENT_NOT_DEAD'};
 const live=await f.request('/game-day/api/end-dead',{method:'POST',headers,json:f.tuple});assert.deepEqual([live.status,live.value.code],[409,'EVENT_NOT_DEAD']);
});

// Q-126: one press starts a media. The route prepares it, then activates the
// candidate it made with the selection the preparation answered; a refused
// activation leaves nothing prepared behind (its candidate is discarded).
test('start: one CSRF-protected press prepares then activates; a refused activation discards what it prepared',async t=>{
 const f=await fixture(t),p=await f.page(),headers=f.mutation(p),json={eventId:'sel-alpha',...f.tuple},c='a'.repeat(48);
 assert.equal((await f.request('/game-day/api/start',{method:'POST',headers:{Origin:f.origin,Cookie:p.cookie},json})).status,403);
 for(const bad of [{},{...f.tuple},{eventId:'../private',...f.tuple},{...json,candidateId:c},{...json,expectedSelection:'0'}])
  assert.equal((await f.request('/game-day/api/start',{method:'POST',headers,json:bad})).status,400);
 assert.equal(f.calls.length,0);
 f.gate.prepare={ok:true,candidateId:c,expectedSelection:3};
 const ok=await f.request('/game-day/api/start',{method:'POST',headers,json});
 assert.deepEqual([ok.status,ok.value],[200,{ok:true}]);
 assert.deepEqual(f.calls,[['prepare','sel-alpha',f.tuple],['activate',{candidateId:c,expectedEventId:null,expectedSelection:3}]]);
 // A refused preparation answers its own code and activates nothing.
 f.calls.length=0;f.gate.prepare={ok:false,code:'WINDOW_ACTIVE'};
 const held=await f.request('/game-day/api/start',{method:'POST',headers,json});
 assert.deepEqual([held.status,held.value.code],[409,'WINDOW_ACTIVE']);assert.deepEqual(f.calls.map(v=>v[0]),['prepare']);
 // A refused activation: its code, and the candidate it made is discarded.
 f.calls.length=0;f.gate.prepare={ok:true,candidateId:c,expectedSelection:3};f.gate.activate={ok:false,code:'ADMISSION_DENIED'};
 f.gate.snapshot={expectedEventId:null,expectedSelection:3,state:'prepared',candidate:{candidateId:c}};
 const refused=await f.request('/game-day/api/start',{method:'POST',headers,json});
 assert.deepEqual([refused.status,refused.value.code],[503,'ADMISSION_DENIED']);
 assert.deepEqual(f.calls,[['prepare','sel-alpha',f.tuple],['activate',{candidateId:c,expectedEventId:null,expectedSelection:3}],['discard',{candidateId:c,expectedEventId:null,expectedSelection:3}]]);
 // Another candidate (someone prepared meanwhile) is never discarded by it.
 f.calls.length=0;f.gate.snapshot={expectedEventId:null,expectedSelection:3,state:'prepared',candidate:{candidateId:'b'.repeat(48)}};
 await f.request('/game-day/api/start',{method:'POST',headers,json});
 assert.deepEqual(f.calls.map(v=>v[0]),['prepare','activate']);
 // An activation that throws (not a refusal) still discards this press's candidate.
 f.calls.length=0;f.gate.snapshot={expectedEventId:null,expectedSelection:3,state:'prepared',candidate:{candidateId:c}};f.gate.activate=null;f.gate.activateThrows=true;
 const thrown=await f.request('/game-day/api/start',{method:'POST',headers,json});
 assert.deepEqual([thrown.status,thrown.value.code],[503,'OPERATION_FAILED']);
 assert.deepEqual(f.calls.map(v=>v[0]),['prepare','activate','discard']);
});

test('Q-171: a playback command may name an output; Stop without one blacks every output',async t=>{
 const f=await fixture(t),p=await f.page(),headers=f.mutation(p),send=json=>f.request('/game-day/api/command',{method:'POST',headers,json:{...json,...f.tuple}});
 for(const json of [{action:'next'},{action:'next',output:2},{action:'stop',output:3},{action:'stop'}])assert.equal((await send(json)).status,200);
 assert.deepEqual(f.calls,[['command','next',f.tuple],['command','next',f.tuple,2],['command','stop',f.tuple,3],['stop-everything',f.tuple]]);
});

test('Issue #310: Play may name one item of an output; a move and use-moves keep the token rule and an exact schema',async t=>{
 const f=await fixture(t),p=await f.page(),headers=f.mutation(p),seen=[];
 f.manager.moveItem=async raw=>{seen.push(['move',raw]);return raw.output===3?{ok:false,code:'ON_AIR'}:{ok:true,...raw};};f.manager.rebuildActive=async raw=>{seen.push(['use-moves',raw]);return{ok:false,code:'ON_AIR'};};
 const send=(name,json,extra={})=>f.request('/game-day/api/'+name,{method:'POST',headers:{...headers,...extra},json});
 assert.equal((await send('command',{action:'launch',output:2,item:'item-a',...f.tuple})).status,200);assert.deepEqual(f.calls,[['command','launch',f.tuple,2,'item-a']]);
 for(const json of [{action:'launch',item:'item-a'},{action:'next',output:2,item:'item-a'},{action:'launch',output:2,item:'../a'},{action:'launch',output:2,item:null}])assert.equal((await send('command',{...json,...f.tuple})).status,400,JSON.stringify(json));
 for(const output of [1,null])assert.equal((await send('move',{eventId:'game-a',itemId:'item-a',output})).status,200);
 const on=await send('move',{eventId:'game-a',itemId:'item-a',output:3});assert.equal(on.status,409);assert.match(on.text,/ON_AIR/);
 for(const json of [{eventId:'game-a',itemId:'item-a'},{eventId:'game-a',itemId:'item-a',output:4},{eventId:'game-a',itemId:'item-a',output:'1'},{eventId:'../a',itemId:'item-a',output:1},{eventId:'game-a',itemId:'item-a',output:1,path:'x'}])assert.equal((await send('move',json)).status,400,JSON.stringify(json));
 const used=await send('use-moves',f.tuple);assert.equal(used.status,409);assert.equal((await send('use-moves',{...f.tuple,eventId:'game-a'})).status,400);
 for(const [name,json] of [['move',{eventId:'game-a',itemId:'item-a',output:1}],['use-moves',f.tuple]])assert.equal((await send(name,json,{'X-PiRaiders-CSRF':'0'.repeat(64)})).status,403,name);
 assert.deepEqual(seen,[['move',{eventId:'game-a',itemId:'item-a',output:1}],['move',{eventId:'game-a',itemId:'item-a',output:null}],['move',{eventId:'game-a',itemId:'item-a',output:3}],['use-moves',f.tuple]],'a refused request never reaches the manager');
});

test('issue #343: a move may bring the whole order of its output, also a long one, and nothing else',async t=>{
 const f=await fixture(t),p=await f.page(),headers=f.mutation(p),seen=[];f.manager.moveItem=async raw=>{seen.push(raw);return{ok:true};};
 const send=json=>f.request('/game-day/api/move',{method:'POST',headers,json}),long=Array.from({length:228},(_,n)=>('item-'+n+'-').padEnd(64,'x')),move={eventId:'game-a',itemId:long[3],output:2,order:long};
 assert.equal((await send(move)).status,200);assert.deepEqual(seen,[move]);
 for(const bad of [{output:null},{order:[]},{order:['item-b']},{order:'item-a'},{order:null},{order:[long[3],'../a']},{order:[long[3],7]},{order:[...long,'one-more']},{extra:1}])assert.equal((await send({...move,...bad})).status,400,JSON.stringify(bad).slice(0,80));
 assert.equal(seen.length,1);
});

test('a Play before its output is ready answers 409 and says so, never a fault',async t=>{
 const f=await fixture(t),p=await f.page();f.manager.dispatch=async()=>({ok:false,code:'OUTPUT_STARTING'});
 const early=await f.request('/game-day/api/command',{method:'POST',headers:f.mutation(p),json:{action:'launch',output:1,item:'item-a',...f.tuple}});assert.deepEqual([early.status,early.value.code],[409,'OUTPUT_STARTING']);
});

test('issue #331: restart-output keeps the token rule and an exact schema',async t=>{
 const f=await fixture(t),p=await f.page(),headers=f.mutation(p),seen=[];
 f.manager.restartOutput=async(raw,output)=>{seen.push([raw,output]);return output===2?{ok:false,code:'OUTPUT_NOT_STOPPED'}:{ok:true,output};};
 const send=(json,extra={})=>f.request('/game-day/api/restart-output',{method:'POST',headers:{...headers,...extra},json});
 assert.equal((await send({output:1,...f.tuple})).status,200);assert.equal((await send({output:2,...f.tuple})).status,409);
 for(const json of [f.tuple,{output:0,...f.tuple},{output:'1',...f.tuple},{output:1},{output:1,...f.tuple,path:'x'}])assert.equal((await send(json)).status,400,JSON.stringify(json));
 assert.equal((await send({output:1,...f.tuple},{'X-PiRaiders-CSRF':'0'.repeat(64)})).status,403);
 assert.deepEqual(seen,[[f.tuple,1],[f.tuple,2]],'a refused request never reaches the manager');
});

test('issue #333: test-pattern keeps the token rule and an exact schema, and is no playback command',async t=>{
 const f=await fixture(t),p=await f.page(),headers=f.mutation(p),seen=[];
 f.manager.testPattern=async(raw,output)=>{seen.push([raw,output]);return output===2?{ok:false,code:'ON_AIR'}:{ok:true,output};};
 const send=(json,extra={},route='test-pattern')=>f.request('/game-day/api/'+route,{method:'POST',headers:{...headers,...extra},json});
 assert.equal((await send({output:1,...f.tuple})).status,200);assert.equal((await send({output:2,...f.tuple})).status,409);
 for(const json of [f.tuple,{output:0,...f.tuple},{output:'1',...f.tuple},{output:1},{output:1,...f.tuple,path:'x'}])assert.equal((await send(json)).status,400,JSON.stringify(json));
 assert.equal((await send({output:1,...f.tuple},{'X-PiRaiders-CSRF':'0'.repeat(64)})).status,403);
 assert.equal((await send({action:'pattern',output:1,...f.tuple},{},'command')).status,400);assert.equal((await send({gpi:1,action:'pattern',output:1,...f.tuple},{},'switcher-try')).status,400);
 assert.deepEqual(seen,[[f.tuple,1],[f.tuple,2]],'a refused request never reaches the manager');
});

// Q-038: a browser that opens the page by a host name (`localhost`) is still
// refused, but gets a small fixed HTML page naming the one address that works.
// API routes, assets, non-browser reads and mutations keep the JSON answer.
test('Host refusal of a browser page GET answers a fixed HTML page naming only the numeric loopback address',async t=>{
 const f=await fixture(t),port=new URL(f.origin).port,address='http://127.0.0.1:'+port+'/game-day',html='text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8';
 for(const[url,host]of [['/game-day','localhost:'+port],['/game-day/','localhost:'+port],['/game-day','LOCALHOST:'+port],['/game-day','rebind.invalid:'+port],['/game-day','127.0.0.1:'+port+'.evil']]){
  const r=await f.request(url,{headers:{Host:host,Accept:html,'Sec-Fetch-Site':'none','Sec-Fetch-Mode':'navigate','Sec-Fetch-Dest':'document'}});
  assert.equal(r.status,403,host);assert.match(r.headers['content-type'],/^text\/html; charset=utf-8/,host);assert.equal(r.value,undefined,host);
  assert.ok(r.text.includes(address),host);assert.match(r.text,/<title>Game Day: open this address<\/title>/);
  assert.match(r.text,/<h1>Open Game Day at this address<\/h1>/);assert.doesNotMatch(r.text,/Launch|print/i,'Q-144: no console prints an address');
  assert.ok(!/localhost|rebind|evil|piraiders-csrf|set-cookie/i.test(r.text),host);assert.equal(r.headers['set-cookie'],undefined,host);
  assert.deepEqual([...r.text.matchAll(/https?:\/\/[^\s<"']+/g)].map(m=>m[0]),[address,address],host);
  assert.equal(r.headers['access-control-allow-origin'],undefined);assert.equal(r.headers['cache-control'],'no-store');assert.equal(r.headers['x-frame-options'],'DENY');assert.match(r.headers['content-security-policy'],/default-src 'none'/);
 }
 const localhost='localhost:'+port,json=[['/game-day',{Host:localhost}],['/game-day',{Host:localhost,Accept:'application/json'}],['/game-day/api/state',{Host:localhost,Accept:html}],['/game-day/api/diagnostics',{Host:localhost,Accept:html}],
  ['/css/piraiders-game-day.css',{Host:localhost,Accept:html}],['/game-day/internal/startup-identity',{Host:localhost,Accept:html}],['/game-day/other',{Host:localhost,Accept:html}]];
 for(const[url,headers]of json){const r=await f.request(url,{headers});assert.equal(r.status,403,url);assert.deepEqual(r.value,{ok:false,code:'LOCAL_ONLY'},url);}
 for(const method of ['POST','HEAD','PUT']){const r=await f.request('/game-day',{method,headers:{Host:localhost,Accept:html}});assert.equal(r.status,403,method);if(method!=='HEAD')assert.deepEqual(r.value,{ok:false,code:'LOCAL_ONLY'},method);}
 // Q-042: a remote peer that is not listed, opening the page in a browser, gets
 // the fixed page naming only its own address (from the socket); never JSON, never the page.
 let status,value,sent,next=false;f.web.guard({url:'/game-day',headers:{host:new URL(f.origin).host,accept:html},rawHeaders:['Host',new URL(f.origin).host,'Accept',html],socket:{remoteAddress:'203.0.113.9'},method:'GET'},{set(){},status(v){status=v;return this;},json(v){value=v;},send(v){sent=v;},type(){return this;}},()=>{next=true;});
 assert.equal(status,403);assert.equal(value,undefined);assert.match(sent,/203\.0\.113\.9/);assert.ok(!/127\.0\.0\.1|piraiders-csrf/.test(sent));assert.equal(next,false);
 const ok=await f.page();assert.equal(ok.response.status,200,'the numeric address still serves the page');assert.match(ok.token,/^[a-f0-9]{64}$/);
});

test('Windows Firewall: its state, one question at a time, and none while a game is on',async t=>{
 const asked=[];let state='missing',answer=deferred(),reads=0;
 const f=await fixture(t,{firewall:{report:async()=>{reads++;return{state};},change:value=>{asked.push(value.action);return answer.promise;}}}),p=await f.page(),headers=f.mutation(p);
 const read=async()=>(await f.request('/game-day/api/firewall',{headers:{Cookie:p.cookie}})).value.firewall,allow=json=>f.request('/game-day/api/firewall-allow',{method:'POST',headers,json});
 assert.deepEqual(await read(),{state:'missing',here:true,reading:false,asking:false,said:null});assert.equal((await allow({extra:true})).status,400);
 f.gate.snapshot={state:'active',active:{eventId:'game-a'}};assert.deepEqual([(await allow({})).status,(await allow({})).value.code],[409,'FIREWALL_GAME_ON']);f.gate.snapshot=null;assert.deepEqual(asked,[]);
 assert.equal((await f.request('/game-day/api/firewall-allow',{method:'POST',headers:{Origin:f.origin},json:{}})).status,403);
 assert.deepEqual((await allow({})).value,{ok:true});assert.equal((await allow({})).value.code,'FIREWALL_ASKING');assert.equal((await read()).asking,true);assert.equal(reads,1,'nothing is read while Windows asks');
 answer.resolve({change:'declined',state});await wait(20);assert.deepEqual(await read(),{state:'missing',here:true,reading:false,asking:false,said:'FIREWALL_DECLINED'});
 answer=deferred();await allow({});state='ready';answer.resolve({change:'added',state});await wait(20);assert.deepEqual(await read(),{state:'ready',here:true,reading:false,asking:false,said:null});
 answer={promise:Promise.reject(Error('synthetic'))};answer.promise.catch(()=>{});await allow({});await wait(20);assert.equal((await read()).said,'FIREWALL_FAILED');assert.deepEqual(asked,['on','on','on']);
});
test('live pictures: signed in only, by the numbers the page has, and closed with the application',async t=>{
 const looks=[];let closed=0;const livePictures={look:async seen=>{looks.push(seen);return{here:true,live:[2],pictures:[{number:2,serial:7,at:1,bytes:Buffer.from('synthetic jpeg')}]};},close:async()=>{closed++;}};
 const f=await fixture(t,{username:'operator',password:'synthetic',livePictures});
 assert.equal((await f.request('/game-day/live/0-0-0')).status,401);assert.deepEqual(looks,[]);
 const headers={Cookie:await f.cookieFor('operator')},answer=await f.request('/game-day/live/0-6-0',{headers});
 assert.equal(answer.status,200);assert.equal(answer.headers['content-type'],'application/octet-stream');assert.equal(answer.headers['cache-control'],'no-store');assert.match(answer.text,/"live":\[2\].*synthetic jpeg$/);assert.deepEqual(looks,[[0,6,0]]);
 for(const url of ['/game-day/live/0-0','/game-day/live/a-0-0','/game-day/live/0-0-0-0'])assert.equal((await f.request(url,{headers})).status,404);
 await f.web.close();assert.equal(closed,1);
 const plain=await fixture(t),none=await plain.request('/game-day/live/0-0-0');assert.equal(none.status,200);assert.match(none.text,/"here":false,"live":\[\]/);
});
