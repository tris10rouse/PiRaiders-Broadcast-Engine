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
const {createGraphicsStore}=require('../scripts/lib/graphics-store.cjs');
const {renderer}=require('./fixtures/whole-game.cjs');
const {pack,manifest,withFields,sha,lineupOf}=require('./fixtures/graphics-packages.cjs');
const ROOT=path.join(__dirname,'..'),MINUTE=60000;

async function pc(t,{source=true,lineup,graphic,exchange=false}={}){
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
    gone=JSON.parse(await fs.readFile(machineFile,'utf8')).source.expectedCanonicalRoot;if(!exchange)await fs.rm(gone,{recursive:true,force:true});
  }else{
    machineFile=path.join(parent,'machine.json');await fs.mkdir(path.join(parent,'events'));gone=path.join(parent,'media');
    await fs.writeFile(machineFile,JSON.stringify({schemaVersion:1,...machine,catalogDirectory:path.join(parent,'events'),mediaRoot:gone,cacheRoot:path.join(parent,'cache'),runtimeRoot:path.join(parent,'runtime')}));
  }
  if(!exchange)await assert.rejects(fs.stat(gone),{code:'ENOENT'});
  const config=JSON.parse(await fs.readFile(machineFile,'utf8'));
  if(lineup){await fs.mkdir(config.runtimeRoot,{recursive:true});await fs.writeFile(path.join(config.runtimeRoot,'game-graphics.json'),JSON.stringify({schemaVersion:1,feed:config.source.binding.feedId+'/'+config.source.binding.epoch,catalog:null,seen:{},lineups:{[lineup.lineupId]:lineup}}));}
  if(graphic)await createGraphicsStore({root:path.join(config.cacheRoot,'graphics')}).put(sha(graphic),graphic);
  // A copy left by an earlier run of the application.
  const old=path.join(config.cacheRoot,REHEARSAL_ID,'left');await fs.mkdir(old,{recursive:true});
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
  const ask=(url,{method='GET',headers={},json,raw}={})=>new Promise((resolve,reject)=>{const req=http.request({hostname:'127.0.0.1',port,path:url,method,agent:false,headers:{Host:'127.0.0.1:'+port,...(json?{'Content-Type':'application/json'}:{}),...headers}},
    res=>{const parts=[];res.on('data',part=>parts.push(part));res.on('end',()=>{const bytes=Buffer.concat(parts);let value=null;try{value=JSON.parse(bytes);}catch{}resolve({status:res.statusCode,headers:res.headers,bytes,value});});});req.on('error',reject);req.end(raw??(json?JSON.stringify(json):undefined));});
  const page=await ask('/game-day'),token=/name="piraiders-csrf" content="([a-f0-9]{64})"/.exec(page.bytes)[1],cookie=page.headers['set-cookie'][0].split(';')[0];
  const get=async route=>ask(route.startsWith('/')?route:'/game-day/api/'+route,{headers:{Cookie:cookie}});
  const state=async()=>(await get('state')).value.state;
  const post=async(route,extra={},tuple=true)=>{const now=await state();return ask('/game-day/api/'+route,{method:'POST',json:{...extra,...(tuple?{expectedEventId:now.expectedEventId,expectedSelection:now.expectedSelection}:{})},headers:{Origin:origin,Cookie:cookie,'X-PiRaiders-CSRF':token,'Sec-Fetch-Site':'same-origin','Sec-Fetch-Mode':'cors','Sec-Fetch-Dest':'empty'}});};
  const add=raw=>ask('/game-day/api/matchup-graphic',{method:'POST',raw,headers:{'Content-Type':'application/zip',Origin:origin,Cookie:cookie,'X-PiRaiders-CSRF':token,'Sec-Fetch-Site':'same-origin','Sec-Fetch-Mode':'cors','Sec-Fetch-Dest':'empty'}});
  return{get,post,add,ask,state,sessions,windows,parent,old,cache:config.cacheRoot,pictures:path.join(appRoot,REHEARSAL_FOLDER)};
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

test('a matchup: two schools this PC knows play in a graphic he added, change while it is on, and nothing else is told',async t=>{
  const bytes=pack(),g=await pc(t,{lineup:lineupOf([{bytes}])}),read=async()=>(await g.get('matchup')).value.matchup;
  const {homeName,homeLogo,awayName,awayLogo}=lineupOf([{bytes}]).items[0].fields;
  // No package is here yet: the schools are, the graphic is not.
  assert.deepEqual([(await read()).graphics,(await read()).schools.map(school=>[school.code,school.name,school.logo]).sort()],[0,[[homeLogo,homeName,false],[awayLogo,awayName,false]].sort()]);
  // Not a graphic, or not one for two schools.
  assert.deepEqual([(await g.add(Buffer.from('not a zip'))).value.code,(await g.add(pack({manifest:manifest({id:'synthetic-title',schema:{type:'object',properties:{title:{type:'string',title:'Title'}}}})}))).value.code],['GRAPHIC_REFUSED','GRAPHIC_NOT_MATCHUP']);
  assert.equal((await g.add(Buffer.alloc(41943041))).value.code,'GRAPHIC_TOO_LARGE');
  assert.deepEqual([(await g.ask('/game-day/api/matchup-graphic',{method:'POST',raw:bytes,headers:{'Content-Type':'application/zip'}})).status],[403]);
  assert.deepEqual((await g.add(bytes)).value,{ok:true,name:'Matchup',newer:null});
  // The same name and version again with other bytes takes its place.
  const newer=pack({manifest:withFields({date:{type:'string',title:'Date'},awayMascot:{type:'string',title:'Mascot',default:'SAMPLE'}})});assert.equal((await g.add(newer)).value.ok,true);assert.equal((await read()).graphics,1);
  const id='rehearsal-graphic-'+sha(newer).slice(0,40),row=(await g.get('lineup/'+REHEARSAL_ID)).value.lineup.items.at(-1);assert.deepEqual([row.id,row.name,row.output,row.state,row.graphic],[id,'Matchup',1,'READY',{picture:'graphic-'+sha(newer),fields:null}]);
  assert.equal((await g.get('/game-day/graphic/graphic-'+sha(newer))).status,200);
  assert.deepEqual([(await g.post('matchup',{home:awayLogo,away:homeLogo},false)).status,(await read()).home,(await read()).away],[200,awayLogo,homeLogo]);
  for(const [home,away] of [[homeLogo,homeLogo],[homeLogo,'NONE']])assert.equal((await g.post('matchup',{home,away},false)).value.code,'MATCHUP_SCHOOL_UNKNOWN');
  assert.equal((await g.post('rehearse',{eventId:REHEARSAL_ID})).value.ok,true);
  const pages=await Promise.all(g.sessions.map(session=>renderer(t,session)));await until(async()=>(await g.state()).active.runtime.ready,'the outputs are not ready');
  assert.equal((await g.post('command',{action:'launch',output:1,item:id})).status,200);
  const shown=()=>pages.flatMap(page=>page.shown).filter(value=>value?.data).map(value=>value.data);
  // No logo here: none is asked for. A sample is never shown as true, and the words say what it is.
  assert.deepEqual([shown().at(-1).homeName,shown().at(-1).awayName,shown().at(-1).homeLogo,shown().at(-1).awayMascot,shown().at(-1).date],[awayName,homeName,'',lineupOf([{bytes}]).items[0].fields.homeMascot??'','Rehearsal']);
  assert.equal((await g.post('matchup',{home:homeLogo,away:awayLogo},false)).status,200);await until(()=>shown().at(-1).homeName===homeName,'the graphic that is on did not change');
  assert.equal((await g.add(bytes)).value.code,'OUTPUTS_IN_USE');
  assert.equal((await g.post('end-rehearsal')).status,200);assert.equal((await g.add(bytes)).value.ok,true);
});
test('what a game brought is there for a rehearsal by itself, and graphics that can not be read never hold back the pictures',async t=>{
  const bytes=pack(),g=await pc(t,{lineup:lineupOf([{bytes}]),graphic:bytes,exchange:true}),kept=path.join(g.cache,'rehearsal-graphics');
  await g.get('state');await until(async()=>(await fs.readdir(kept).catch(()=>[])).includes(sha(bytes)),'no pass kept it');
  assert.equal((await g.get('matchup')).value.matchup.graphics,1);assert.equal((await g.get('lineup/'+REHEARSAL_ID)).value.lineup.items.length,7);
  // A file where the folder should be: nothing in it can be read.
  await fs.rm(kept,{recursive:true});await fs.writeFile(kept,'');assert.equal((await g.get('lineup/'+REHEARSAL_ID)).value.lineup.items.length,6);
  assert.equal((await g.post('rehearse',{eventId:REHEARSAL_ID})).value.ok,true);assert.equal((await g.state()).active.runtime.lineup.length,6);
});
test('a PC with its own events has no schools, so no matchup',async t=>{const g=await pc(t,{source:false});assert.equal((await g.get('matchup')).value.matchup,null);assert.equal((await g.add(pack())).value.code,'NOT_READY');});
