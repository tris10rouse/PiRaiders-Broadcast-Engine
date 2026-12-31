'use strict';
// Q-166: the outputs turn on by themselves, through the real web adapter and
// source service on the synthetic exchange folder (a synthetic runtime stands
// in for Caspar): automatic, manual, and the setting's two routes.
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs/promises'),path=require('node:path'),os=require('node:os'),http=require('node:http');
const express=require('express'),session=require('express-session'),exphbs=require('express-handlebars');
const {createGameDayWeb}=require('../scripts/lib/game-day-web.cjs');
const {buildExchangeActivationFixture}=require('../scripts/exchange-activation-fixture.cjs');
const routes=require('../scripts/exchange-activation-routes.cjs');
const ROOT=path.join(__dirname,'..'),VIEWS=path.join(ROOT,'views'),MINUTE=60000;

async function proofMachine(t,options){
  const parent=await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(),'PiRaiders activation routes ')));
  t.after(()=>fs.rm(parent,{recursive:true,force:true,maxRetries:10,retryDelay:100}));
  const appRoot=path.join(parent,'app');await fs.mkdir(path.join(appRoot,'config'),{recursive:true});await fs.writeFile(path.join(appRoot,'config','spx.json'),'{}');
  const built=await buildExchangeActivationFixture({root:path.join(parent,'proof'),...options,machine:{spxConfigFile:'config/spx.json',
    caspar:{executable:path.join(appRoot,'components','casparcg.exe'),cwd:path.join(appRoot,'components')},output:{type:'none'},
    rossTalk:{host:'127.0.0.1',port:7788,allowedSenders:['127.0.0.1'],commandMap:{1:'launch',8:'stop'}}}});
  return{parent,appRoot,built};
}
async function serve(t,options){
  const prior=global.config;global.config={general:{username:'',password:''}};
  const app=express();app.engine('handlebars',exphbs.engine({extname:'.handlebars'}));app.set('view engine','handlebars');app.set('views',VIEWS);
  const server=http.createServer(app);await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
  const port=server.address().port,origin='http://127.0.0.1:'+port,web=createGameDayWeb({port,...options});
  app.use(web.guard);app.use(session({secret:'synthetic-activation-routes',resave:false,saveUninitialized:false}));app.use(web.router);
  t.after(async()=>{await web.close();await new Promise(resolve=>server.close(resolve));global.config=prior;});
  const texts=[],requests=[];
  function request(url,{method='GET',headers={},json}={}){requests.push({method,url});return new Promise((resolve,reject)=>{const req=http.request({hostname:'127.0.0.1',port,path:url,method,agent:false,
    headers:{Host:'127.0.0.1:'+port,...(json===undefined?{}:{'Content-Type':'application/json'}),...headers}},res=>{const chunks=[];res.on('data',c=>chunks.push(c));
    res.on('end',()=>{const text=Buffer.concat(chunks).toString();texts.push(text);let value;try{value=JSON.parse(text);}catch{}resolve({status:res.statusCode,value});});});
    req.on('error',reject);req.end(json===undefined?undefined:JSON.stringify(json));});}
  const page=await new Promise((resolve,reject)=>http.get({hostname:'127.0.0.1',port,path:'/game-day',agent:false,headers:{Host:'127.0.0.1:'+port}},res=>{const c=[];res.on('data',x=>c.push(x));res.on('end',()=>resolve({text:Buffer.concat(c).toString(),headers:res.headers}));}).on('error',reject));
  const token=/name="piraiders-csrf" content="([a-f0-9]{64})"/.exec(page.text)[1],cookie=page.headers['set-cookie'][0].split(';')[0];
  requests.length=0;
  return{web,origin,cookie,texts,requests,client:{get:url=>request(url,{headers:{Cookie:cookie}}),
    post:(url,json)=>request(url,{method:'POST',json,headers:{Origin:origin,Cookie:cookie,'X-PiRaiders-CSRF':token,'Sec-Fetch-Site':'same-origin','Sec-Fetch-Mode':'cors','Sec-Fetch-Dest':'empty'}})}};
}
function syntheticRuntime(seen){
  return async(profile,options)=>{
    seen.window=profile.productionWindow;seen.prepared=await options.preparedMedia.initial({privateRoots:options.privateRoots});let state='prepared';
    return{candidateAdmissionToken:()=>options.preparedMedia.admissionToken(),start:async()=>{state='ready';},close:async()=>{state='closed';options.preparedMedia.close();},
      snapshot:()=>({preparing:false,state,ready:state==='ready',windowAllowed:false,...seen.shows}),dispatch:async action=>{seen.actions.push(action);return{ok:true};}};
  };
}

function testClock(nowMs=Math.floor(Date.now()/1000)*1000){
  const clock={t:nowMs};
  clock.acceptance={nowMs:()=>clock.t,setTimeout:()=>({unref(){}}),clearTimeout:()=>{}};
  clock.now=()=>clock.t;clock.sleep=async ms=>{clock.t+=ms;await new Promise(r=>setTimeout(r,ms>1000?0:20));};
  return clock;
}
const pause=ms=>new Promise(r=>setTimeout(r,ms));
async function until(check,what,ms=20000){for(const end=Date.now()+ms;Date.now()<end;await pause(50))if(await check())return;assert.fail(what);}
// A game whose warm-up began five minutes ago on the PC's clock; the
// acceptance pass's clock is 20 minutes behind, so its media still loads.
async function openGame(t,{mode,served={},leadMs=15*MINUTE}={}){
  const clock=testClock(Math.floor(Date.now()/1000)*1000-20*MINUTE),window=routes.gameWindow(clock.t,{leadMs});
  assert.equal(window.warmUpAtMs<Date.now()&&window.endMs>Date.now(),leadMs===15*MINUTE);
  const machine=await proofMachine(t,{broadcastWindow:window}),seen={actions:[]};
  const read=JSON.parse(await fs.readFile(machine.built.machineFile,'utf8')),runtimeRoot=path.resolve(path.dirname(machine.built.machineFile),read.runtimeRoot),modeFile=path.join(runtimeRoot,'output-mode.json');
  if(mode){await fs.mkdir(runtimeRoot,{recursive:true});await fs.writeFile(modeFile,JSON.stringify({schemaVersion:1,mode}));}
  const s=await serve(t,{appRoot:machine.appRoot,machineFile:machine.built.machineFile,configFile:path.join(machine.appRoot,'config','spx.json'),runtimeFactory:syntheticRuntime(seen),sourceAcceptance:clock.acceptance,...served});
  const load=async()=>{await routes.refreshSource(s.client);return routes.mediaLoaded(s.client,{selectionId:machine.built.selectionId,now:clock.now,sleep:clock.sleep});};
  return{...s,...machine,clock,window,seen,modeFile,load,state:async()=>(await s.client.get('/game-day/api/state')).value.state,outputs:async()=>(await s.client.get('/game-day/api/outputs')).value.outputs};
}

test('in its window a loaded game turns on by itself: nobody presses Start, and nothing goes on air',async t=>{
  const g=await openGame(t),eventId=await g.load();
  await until(async()=>(await g.state()).active?.eventId===eventId,'the game is on');
  assert.deepEqual(await g.outputs(),{mode:'automatic',code:'ON',left:[]});
  assert.deepEqual(g.seen.actions,[],'black until Launch');
  assert.deepEqual(g.requests.filter(r=>/\/(start|prepare|activate)$/.test(r.url)),[],'no start pressed');
  // The proofs' Start step finds it on and presses nothing either.
  assert.deepEqual(await routes.startMedia(g.client,eventId),{ok:true});
  assert.deepEqual(g.requests.filter(r=>/\/start$/.test(r.url)),[]);
  assert.deepEqual((await g.client.get('/game-day/api/played')).value,{ok:true,games:[]});for(const [game,status] of [['game-a',404],['A',404],['..%2Fx',400]])assert.equal((await g.client.get('/game-day/api/played/'+game)).status,status);
  // What an output shows from now on is written down by the application itself.
  g.seen.shows={windowAllowed:true,index:0,entry:0};await until(async()=>(await g.client.get('/game-day/api/played')).value.games.length===1,'what plays is noted');delete g.seen.shows;
  const {played}=(await g.client.get('/game-day/api/played/'+eventId)).value;assert.equal(played.runs.length,1);assert.deepEqual([played.items.length,played.runs[0][0]],[1,0]);assert.ok(played.items[0].length>0);
  // Issue #311: the switcher is heard at the machine file's own address and port, from its allowed senders alone.
  const {host,port,allowedSenders}=JSON.parse(await fs.readFile(g.built.machineFile,'utf8')).rossTalk,net=require('node:net');assert.deepEqual([host,allowedSenders],['127.0.0.1',['127.0.0.1']]);
  const send=(options,line)=>new Promise(resolve=>{const socket=net.connect({port,...options},()=>{if(line)socket.end(line);});socket.on('error',error=>resolve(error.code));socket.on('close',()=>resolve('closed'));socket.resume();});
  await send({host},'GPI 1\r\n');await until(()=>g.seen.actions.length===1,'the button arrived');assert.deepEqual(g.seen.actions,['launch']);assert.equal((await g.state()).lastButton.gpi,1);
  if(process.platform==='linux'){
    assert.equal(await send({host:'127.0.0.2'}),'ECONNREFUSED','no other address');assert.equal((await g.state()).switcher.refusedAt,null);
    await send({host,localAddress:'127.0.0.3'},'GPI 1\r\n');await until(async()=>(await g.state()).switcher.refusedAt!==null,'the other sender is refused');assert.equal(g.seen.actions.length,1);
  }
});

test('manual leaves the game off in its window; set back to automatic it turns on, and both survive in the file',async t=>{
  const g=await openGame(t,{mode:'manual'}),eventId=await g.load();
  await until(async()=>(await g.outputs()).code==='MANUAL','the setting is read');
  await pause(5500); // Past one whole look of the opener (every 5 s).
  assert.equal((await g.state()).active,null);assert.equal(g.seen.prepared,undefined,'nothing was even prepared');
  assert.deepEqual(await g.outputs(),{mode:'manual',code:'MANUAL',left:[]});
  const set=await g.client.post('/game-day/api/output-mode',{mode:'automatic'});
  assert.equal(set.status,200);assert.equal(set.value.ok,true);assert.equal(JSON.parse(await fs.readFile(g.modeFile,'utf8')).mode,'automatic');
  await until(async()=>(await g.state()).active?.eventId===eventId,'the game is on');
  // Manual again mid-game never cuts what is running.
  assert.equal((await g.client.post('/game-day/api/output-mode',{mode:'manual'})).status,200);
  assert.equal((await g.state()).active?.eventId,eventId);
  assert.equal(JSON.parse(await fs.readFile(g.modeFile,'utf8')).mode,'manual');
});

test('a switcher\'s address saved on the page is used by the next game, without a restart',{skip:process.platform!=='linux'},async t=>{
  const g=await openGame(t,{mode:'manual'}),eventId=await g.load();assert.equal((await g.client.post('/game-day/api/switcher-senders',{senders:['192.0.2.20']})).status,200);assert.equal((await routes.startMedia(g.client,eventId)).ok,true);
  const {port}=JSON.parse(await fs.readFile(g.built.machineFile,'utf8')).rossTalk,socket=require('node:net').connect({port,host:'127.0.0.2',localAddress:'127.0.0.1'});t.after(()=>socket.destroy());
  await new Promise((resolve,reject)=>{socket.on('connect',resolve);socket.on('error',reject);});socket.write('GPI 1\r\n');await until(()=>g.seen.actions.length===1,'heard on every address of this PC');
});

test('manual: the person\'s own Start still turns the game on',async t=>{
  const g=await openGame(t,{mode:'manual'}),eventId=await g.load();
  assert.equal((await routes.startMedia(g.client,eventId)).ok,true);
  assert.equal((await g.state()).active?.eventId,eventId);
  assert.equal(g.requests.filter(r=>/\/start$/.test(r.url)).length,1);
});

test('rehearse and end the rehearsal, from the page only',async t=>{
  const g=await openGame(t,{leadMs:180*MINUTE}),eventId=await g.load(),tuple=async()=>{const s=await g.state();return{expectedEventId:s.expectedEventId,expectedSelection:s.expectedSelection};};
  assert.equal((await g.client.post('/game-day/api/rehearse',{eventId,...await tuple(),minutes:600})).status,400,'he can\'t choose a longer one');assert.equal((await g.client.post('/game-day/api/end-rehearsal',await tuple())).status,409,'none is on');
  const value=await g.client.post('/game-day/api/rehearse',{eventId,...await tuple()});assert.deepEqual([value.status,value.value.code],[200,undefined]);const {active}=await g.state();assert.deepEqual([active.eventId,active.rehearsal],[eventId,true]);assert.ok(Date.parse(active.productionWindow.end)-Date.now()<=30*MINUTE);assert.deepEqual(g.seen.actions,[]);
  assert.equal((await g.client.post('/game-day/api/rehearse',{eventId,...await tuple()})).value.code,'REHEARSAL_GAME_NEAR');
  assert.equal((await g.client.post('/game-day/api/end-rehearsal',await tuple())).status,200);assert.equal((await g.state()).active,null);
});

test('the setting\'s route takes one known mode, from the page only',async t=>{
  const g=await openGame(t,{mode:'manual'});
  await g.outputs();
  for(const json of [{},{mode:'on'},{mode:null},{mode:'manual',extra:1},[]]){const r=await g.client.post('/game-day/api/output-mode',json);assert.equal(r.status,400,JSON.stringify(json));assert.equal(r.value.code,'INVALID_REQUEST');}
  const port=Number(new URL(g.origin).port);
  const bare=await new Promise((resolve,reject)=>{const req=http.request({hostname:'127.0.0.1',port,path:'/game-day/api/output-mode',method:'POST',agent:false,headers:{Host:'127.0.0.1:'+port,Origin:g.origin,Cookie:g.cookie,'Content-Type':'application/json'}},res=>{res.resume();res.on('end',()=>resolve(res.statusCode));});req.on('error',reject);req.end('{"mode":"automatic"}');});
  assert.equal(bare,403,'no page token, no change');
  assert.equal(JSON.parse(await fs.readFile(g.modeFile,'utf8')).mode,'manual');
  // A setting that cannot be saved says so and stays as it was.
  await fs.rm(path.dirname(g.modeFile),{recursive:true,force:true});await fs.writeFile(path.dirname(g.modeFile),'not a folder');
  const failed=await g.client.post('/game-day/api/output-mode',{mode:'automatic'});
  assert.equal(failed.status,503);assert.equal(failed.value.code,'OUTPUT_MODE_NOT_SAVED');
  assert.equal(routes.namesPrivatePath(g.texts,[g.parent]),false);
});

test('an injected manager has no opener: both routes say so',async t=>{
  const manager={snapshot:()=>({state:'idle',active:null,candidate:null,operation:null}),listEvents:async()=>[],close:async()=>({ok:true})};
  for(const key of ['prepare','activate','discardCandidate','endDeadEvent','dispatch'])manager[key]=async()=>({ok:true});
  const parent=await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(),'PiRaiders outputs ')));t.after(()=>fs.rm(parent,{recursive:true,force:true}));
  const s=await serve(t,{appRoot:parent,manager});
  const got=await s.client.get('/game-day/api/outputs');assert.equal(got.status,409);assert.equal(got.value.code,'OUTPUT_MODE_UNAVAILABLE');
  const set=await s.client.post('/game-day/api/output-mode',{mode:'manual'});assert.equal(set.status,409);assert.equal(set.value.code,'OUTPUT_MODE_UNAVAILABLE');
});

test('two games on at once: the icon and Health say that he is needed',async t=>{
  const g=await openGame(t,{served:{startOpener:()=>({check:async()=>'SEVERAL_TO_CHOOSE',state:()=>({mode:'automatic',code:'SEVERAL_TO_CHOOSE',left:['game-a','game-b']}),close(){}})}});
  await g.outputs();await g.load();const read=async()=>(await g.client.get('/game-day/api/diagnostics')).value.diagnostics.tray;
  await until(async()=>(await read()).code==='GAME_TO_CHOOSE',JSON.stringify(await read()));assert.equal((await read()).state,'needs-you');
});

test('closing the app closes the opener before the manager',async t=>{
  const order=[];let made;
  const g=await openGame(t,{served:{startOpener:options=>{made=options;const end=options.manager.close;assert.equal(typeof end,'function');return{check:async()=>'WAITING',state:()=>({mode:'automatic',code:'WAITING',left:[]}),close(){order.push(options.manager.snapshot().closed?'manager first':'opener');}};}}});
  await g.outputs();assert.equal(typeof made.catalog,'object');
  const before=made.revision();await g.load();assert.notEqual(made.revision(),before,'an accepted game changes the revision, so its window is read');
  await g.web.close();assert.deepEqual(order,['opener']);
});

test('the proofs\' Start waits for the app\'s own start when that one won, and still names a real refusal',async()=>{
  let asked=0;const eventId='sel-'+'a'.repeat(40);
  const client=(code,on)=>({get:async()=>({status:200,value:{ok:true,state:{active:on(++asked)?{eventId}:null,operation:null,expectedEventId:null,expectedSelection:0}}}),post:async()=>({status:409,value:{ok:false,code}})});
  assert.deepEqual(await routes.startMedia(client('BUSY',n=>n>3),eventId),{ok:true});
  await assert.rejects(routes.startMedia(client('MEDIA_NOT_READY',()=>false),eventId),e=>e.code==='START_FAILED'&&e.answerCode==='MEDIA_NOT_READY');
});
