'use strict';
// The rehearsal that is always there: through the real web adapter, source service, manager, opener and prepared
// runtime on a PC with no game, whose exchange folder is gone. Only Caspar and its page are made up.
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs/promises'),path=require('node:path'),os=require('node:os'),http=require('node:http');
const {EventEmitter}=require('node:events');
const express=require('express'),session=require('express-session'),exphbs=require('express-handlebars'),{PNG}=require('pngjs');
const {createGameDayWeb}=require('../scripts/lib/game-day-web.cjs');
const {createPreparedEventRuntime}=require('../scripts/lib/prepared-event-runtime.cjs');
const {createRossTalkSession}=require('../scripts/lib/rosstalk-session.cjs');
const {REHEARSAL_ID,REHEARSAL_FOLDER,REHEARSAL_ITEMS}=require('../scripts/lib/rehearsal-media.cjs');
const {buildExchangeActivationFixture}=require('../scripts/exchange-activation-fixture.cjs');
const {renderer}=require('./fixtures/whole-game.cjs');
const ROOT=path.join(__dirname,'..'),MINUTE=60000;

async function pc(t,{source=true}={}){
  const parent=await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(),'PiRaiders rehearsal media '))),appRoot=path.join(parent,'app');
  t.after(()=>fs.rm(parent,{recursive:true,force:true,maxRetries:10,retryDelay:100}));
  await fs.mkdir(path.join(appRoot,'config'),{recursive:true});await fs.writeFile(path.join(appRoot,'config','spx.json'),'{}');
  await fs.mkdir(path.join(appRoot,'components'));await fs.writeFile(path.join(appRoot,'components','casparcg.exe'),'synthetic OS boundary only');
  await fs.cp(path.join(ROOT,REHEARSAL_FOLDER),path.join(appRoot,REHEARSAL_FOLDER),{recursive:true});
  const free=http.createServer();await new Promise(resolve=>free.listen(0,'127.0.0.1',resolve));const talk=free.address().port;await new Promise(resolve=>free.close(resolve));
  const machine={spxConfigFile:'config/spx.json',caspar:{executable:path.join(appRoot,'components','casparcg.exe'),cwd:path.join(appRoot,'components')},output:{type:'none'},
    rossTalk:{host:'127.0.0.1',port:talk,allowedSenders:['127.0.0.1'],commandMap:{1:'launch',8:'stop'}}};
  let machineFile,gone;
  if(source){
    const built=await buildExchangeActivationFixture({root:path.join(parent,'proof'),machine});machineFile=built.machineFile;
    gone=JSON.parse(await fs.readFile(machineFile,'utf8')).source.expectedCanonicalRoot;await fs.rm(gone,{recursive:true,force:true});
  }else{
    machineFile=path.join(parent,'machine.json');await fs.mkdir(path.join(parent,'events'));gone=path.join(parent,'media');
    await fs.writeFile(machineFile,JSON.stringify({schemaVersion:1,...machine,catalogDirectory:path.join(parent,'events'),mediaRoot:gone,cacheRoot:path.join(parent,'cache'),runtimeRoot:path.join(parent,'runtime')}));
  }
  await assert.rejects(fs.stat(gone),{code:'ENOENT'});
  // A copy left by an earlier run of the application.
  const old=path.join(JSON.parse(await fs.readFile(machineFile,'utf8')).cacheRoot,REHEARSAL_ID,'left');await fs.mkdir(old,{recursive:true});
  const sessions=[],windows=[];
  const runtimeFactory=async(profile,options)=>{windows.push(options.senderWindow);return createPreparedEventRuntime(profile,{...options,supervisorOptions:{platform:'linux',maxRestarts:0},
    spawnProcess:()=>{const child=new EventEmitter();child.pid=100;child.stdin={end(){setImmediate(()=>child.emit('exit',1));}};child.kill=()=>setImmediate(()=>child.emit('exit',0));setImmediate(()=>child.emit('spawn'));return child;},
    consoleFactory:child=>{const client=new EventEmitter();client.close=()=>child.stdin.end();client.request=async value=>({status:value==='VERSION'?201:202});return client;},
    sessionFactory:async(value,own)=>{const made=await createRossTalkSession({...value,rossTalk:{...value.rossTalk,port:0}},{...own,allowEphemeral:true});sessions.push(made);return made;}});};
  const prior=global.config;global.config={general:{username:'',password:''}};
  const app=express();app.engine('handlebars',exphbs.engine({extname:'.handlebars'}));app.set('view engine','handlebars');app.set('views',path.join(ROOT,'views'));
  const server=http.createServer(app);await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
  const port=server.address().port,origin='http://127.0.0.1:'+port,web=createGameDayWeb({port,appRoot,machineFile,configFile:path.join(appRoot,'config','spx.json'),runtimeFactory});
  app.use(web.guard);app.use(session({secret:'synthetic-rehearsal-media',resave:false,saveUninitialized:false}));app.use(web.router);
  t.after(async()=>{await web.close();await new Promise(resolve=>server.close(resolve));global.config=prior;});
  const ask=(url,{method='GET',headers={},json}={})=>new Promise((resolve,reject)=>{const req=http.request({hostname:'127.0.0.1',port,path:url,method,agent:false,headers:{Host:'127.0.0.1:'+port,...(json?{'Content-Type':'application/json'}:{}),...headers}},
    res=>{const parts=[];res.on('data',part=>parts.push(part));res.on('end',()=>{const bytes=Buffer.concat(parts);let value=null;try{value=JSON.parse(bytes);}catch{}resolve({status:res.statusCode,headers:res.headers,bytes,value});});});req.on('error',reject);req.end(json?JSON.stringify(json):undefined);});
  const page=await ask('/game-day'),token=/name="piraiders-csrf" content="([a-f0-9]{64})"/.exec(page.bytes)[1],cookie=page.headers['set-cookie'][0].split(';')[0];
  const get=async route=>ask(route.startsWith('/')?route:'/game-day/api/'+route,{headers:{Cookie:cookie}});
  const state=async()=>(await get('state')).value.state;
  const post=async(route,extra={},tuple=true)=>{const now=await state();return ask('/game-day/api/'+route,{method:'POST',json:{...extra,...(tuple?{expectedEventId:now.expectedEventId,expectedSelection:now.expectedSelection}:{})},headers:{Origin:origin,Cookie:cookie,'X-PiRaiders-CSRF':token,'Sec-Fetch-Site':'same-origin','Sec-Fetch-Mode':'cors','Sec-Fetch-Dest':'empty'}});};
  return{get,post,state,sessions,windows,parent,old,pictures:path.join(appRoot,REHEARSAL_FOLDER)};
}
async function until(check,what){for(let n=0;n<500;n++){if(await check())return;await new Promise(resolve=>setTimeout(resolve,20));}assert.fail(what);}

test('the pictures are all there, 1920 by 1080, as many as each item says',async()=>{
  assert.deepEqual((await fs.readdir(path.join(ROOT,REHEARSAL_FOLDER))).sort(),REHEARSAL_ITEMS.map(item=>item.id).sort());
  for(const item of REHEARSAL_ITEMS){
    const names=(await fs.readdir(path.join(ROOT,REHEARSAL_FOLDER,item.id))).sort();assert.deepEqual(names,Array.from({length:item.pictures},(_,index)=>index+1+'.png'));
    for(const name of names){const png=PNG.sync.read(await fs.readFile(path.join(ROOT,REHEARSAL_FOLDER,item.id,name)));assert.deepEqual([png.width,png.height],[1920,1080]);
      // The yellow band that says REHEARSAL, at the top and the bottom.
      for(const y of [8,1072])assert.deepEqual([...png.data.subarray((y*1920+960)*4,(y*1920+960)*4+3)],[242,185,13],item.id+'/'+name);}
  }
});

for(const source of [true,false])test((source?'no game, no exchange folder':'a PC with its own events, none yet, and no media folder')+': the rehearsal media starts black, plays on three outputs and ends by one press',async t=>{
  const g=await pc(t,{source}),{value}=await g.get('outputs');
  assert.deepEqual([value.rehearsal,value.video],[{eventId:REHEARSAL_ID,displayName:'Rehearsal media'},'none']);
  assert.deepEqual((await g.get('events')).value.events,[],'it is not one of the games');
  const {lineup}=(await g.get('lineup/'+REHEARSAL_ID)).value;assert.deepEqual(lineup.items.map(item=>[item.id,item.output,item.pictures,item.state]),REHEARSAL_ITEMS.map(item=>[item.id,item.output,item.pictures,'READY']));
  // Only a rehearsal can use it: never a start as a game.
  for(const route of ['start','prepare'])assert.deepEqual([(await g.post(route,{eventId:REHEARSAL_ID})).value.code,(await g.state()).active,(await g.state()).candidate],['INVALID_REQUEST',null,null]);
  // His move holds for the rehearsal too.
  assert.equal((await g.post('move',{eventId:REHEARSAL_ID,itemId:'rehearsal-final',output:2},false)).status,200);
  const started=await g.post('rehearse',{eventId:REHEARSAL_ID});assert.deepEqual([started.status,started.value.code],[200,undefined]);
  const {active}=await g.state();assert.deepEqual([active.eventId,active.rehearsal,active.runtime.output],[REHEARSAL_ID,true,'none']);assert.ok(Date.parse(active.productionWindow.end)-Date.now()<=30*MINUTE);
  assert.ok(g.windows.every(window=>Date.parse(window.end)-Date.parse(window.start)<=30*MINUTE));
  await assert.rejects(fs.stat(g.old),{code:'ENOENT'});
  const pages=await Promise.all(g.sessions.map(session=>renderer(t,session)));
  await until(async()=>(await g.state()).active.runtime.ready,'the outputs are not ready');
  const rows=async()=>(await g.state()).active.runtime.outputs;assert.deepEqual((await rows()).map(row=>row.state),['black','black','black']);assert.deepEqual(pages.map(page=>page.shown.length),[0,0,0]);
  assert.deepEqual((await g.state()).active.runtime.lineup.map(item=>[item.id,item.output,item.count]),[['rehearsal-sponsors',1,3],['rehearsal-starters',1,3],['rehearsal-crowd',2,2],['rehearsal-halftime',2,1],['rehearsal-final',2,1],['rehearsal-welcome',3,1]]);
  for(const [output,item,place] of [[1,'rehearsal-starters',4],[2,'rehearsal-final',4],[3,'rehearsal-welcome',1]]){
    assert.equal((await g.post('command',{action:'launch',output,item})).status,200);const row=(await rows())[output-1];assert.deepEqual([row.state,row.item],['showing',place]);
    const preview=await g.get('/game-day/output/'+output+'/'+row.item+'/'+row.deck);assert.equal(preview.status,200);assert.ok(preview.bytes.equals(await fs.readFile(path.join(ROOT,REHEARSAL_FOLDER,item,'1.png'))));
  }
  assert.deepEqual([(await g.post('command',{action:'stop',output:1})).status,(await g.post('command',{action:'reload',output:1})).status,(await rows())[0].state],[200,200,'black']);
  // Reload reads every item's own folder again, and none that leads elsewhere.
  const starters=path.join(g.pictures,'rehearsal-starters'),fresh=await fs.readFile(path.join(g.pictures,'rehearsal-crowd','2.png'));await fs.writeFile(path.join(starters,'1.png'),fresh);
  assert.equal((await g.post('command',{action:'reload',output:1})).status,200);assert.equal((await g.post('command',{action:'launch',output:1,item:'rehearsal-starters'})).status,200);
  const row=(await rows())[0];assert.ok((await g.get('/game-day/output/1/'+row.item+'/'+row.deck)).bytes.equals(fresh));
  const elsewhere=path.join(g.parent,'elsewhere');await fs.rename(starters,elsewhere);await fs.symlink(elsewhere,starters,'junction');
  assert.equal((await g.post('command',{action:'reload',output:1})).value.ok,false);
  assert.deepEqual((await g.get('played')).value.games,[],'a rehearsal is not in the record');
  assert.equal((await g.post('end-rehearsal')).status,200);assert.equal((await g.state()).active,null);
});
