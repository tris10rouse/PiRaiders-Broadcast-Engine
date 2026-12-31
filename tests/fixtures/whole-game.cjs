'use strict';
// A whole game from a synthetic exchange folder to running presentations: the clock and the renderers are made up;
// the service, manager, runtime, presentation host and provider are the real ones.
const assert=require('node:assert/strict'),fs=require('node:fs/promises'),path=require('node:path'),crypto=require('node:crypto'),http=require('node:http');
const {EventEmitter}=require('node:events');
const {WebSocket}=require('ws');
const lib='../../scripts/lib/';
const {loadGameDayMachineConfig}=require(lib+'game-day-catalog.cjs');
const {createExchangeApprovalStore}=require(lib+'exchange-approval-store.cjs');
const {createExchangeSourceService}=require(lib+'exchange-source-service.cjs');
const {createGameDayManager}=require(lib+'game-day-manager.cjs');
const {createOutputMoves}=require(lib+'output-moves.cjs');
const {createPreparedEventRuntime}=require(lib+'prepared-event-runtime.cjs');
const {createRossTalkSession}=require(lib+'rosstalk-session.cjs');
const {fixture,source,image,seal,copy,until}=require('../exchange-provider-fixtures.cjs');

const START='2026-10-23T18:00:00-05:00',END='2026-10-23T23:45:00-05:00';
const BEFORE=Date.parse('2026-10-20T12:00:00Z'),DURING=Date.parse('2026-10-24T01:00:00Z');
function button(label,red,{sequence=1,order=[0]}={}){
  const m=source([image('png',red),image('png',red+1)].slice(0,Math.max(...order)+1),order);
  m.identityTuple[4]=label;m.button.displayLabel=label;m.button.normalizedLabel=label;m.generationSequence=sequence;
  m.event.timing={timeZone:'America/Chicago',eventStartsAt:null,startSource:'missing',eventEndsAt:null,endSource:'missing',
    broadcastWindow:{startsAt:START,endsAt:END,startSource:'override',endSource:'override'},operatingWindow:null,unavailableReasons:[]};
  return seal(m);
}
// One version 3 catalog of one game: [button, output] in the order sent.
async function publish(f,list,sequence,installationIds=[]){
  const published=[];
  for(const [m] of list){
    published.push(await f.publish(m,{assets:false}));
    for(let red=0;red<60;red++){const bytes=image('png',red),name='assets/'+crypto.createHash('sha256').update(bytes).digest('hex')+'.png';if(m.assets.some(asset=>asset.deliveryPath===name))await f.write(name,bytes);}
  }
  const {catalog}=published[0],event=copy(catalog.events[0]),keys=new Set();
  event.selections=published.map((p,index)=>{const entry=copy(p.catalog.events[0].selections[0]);keys.add(entry.targetBoardKey);return{...entry,output:list[index][1]};});
  event.playbackSystems=[...keys].map(boardKey=>({boardKey,displayName:'Synthetic system'}));
  await f.write('catalog.json',{...catalog,contractVersion:'piraiders-event-catalog/3',catalogSequence:sequence,
    systems:[...keys].map(systemKey=>({systemKey,displayName:'Synthetic system',installationIds})),events:[event]});
}
async function renderer(t,session){
  const token=new URL(session.getProgramURL()).hash.slice('#piraiders='.length),url=new URL(session.origin),shown=[],page={shown,refuse:null};
  const cookie=await new Promise((resolve,reject)=>{
    const req=http.request({hostname:url.hostname,port:url.port,path:'/piraiders/session',method:'POST',agent:false,headers:{Origin:session.origin,Authorization:'Bearer '+token}},
      res=>{res.resume();res.on('end',()=>res.statusCode===204?resolve(res.headers['set-cookie'][0].split(';')[0]):reject(Error('BOOTSTRAP_FAILED')));});
    req.on('error',reject);req.end();
  });
  const ws=new WebSocket('ws://'+url.host+'/piraiders/socket.io/?EIO=4&transport=websocket',{headers:{Origin:session.origin,Cookie:cookie}});
  ws.on('error',()=>{});t.after(()=>ws.terminate());
  const held=[],answer=bytes=>{
    if(page.silent){held.push(bytes);return;}
    const value=bytes.toString();
    if(value[0]==='0')ws.send('40'+JSON.stringify({token}));else if(value==='2')ws.send('3');
    else if(value.startsWith('42')){
      const [name,data]=JSON.parse(value.slice(2));
      if(name==='init')ws.send('42'+JSON.stringify(['ready',{epoch:data.epoch}]));
      if(name==='command'){if(data.type==='show')shown.push(data.src);if(['graphic','update'].includes(data.type))shown.push(data);const refused=data.type==='graphic'&&page.refuse;ws.send('42'+JSON.stringify(['ack',{epoch:data.epoch,id:data.id,ok:!refused,...(refused?{code:refused}:{})}]));}
    }
  };ws.on('message',answer);
  await until(()=>session.snapshot().presentation.renderer.ready);
  const get=src=>new Promise((resolve,reject)=>http.get(session.origin+src,{headers:{Cookie:cookie}},res=>{const parts=[];res.on('data',part=>parts.push(part));res.on('end',()=>resolve({status:res.statusCode,bytes:Buffer.concat(parts)}));}).on('error',reject));
  return Object.assign(page,{get,drop:()=>ws.terminate(),silentFor:ms=>{page.silent=true;setTimeout(()=>{page.silent=false;held.splice(0).forEach(answer);},ms);}});
}
async function setUp(t,list,{installationId,before=async()=>{},switcher,readNotice,accepted=list.length,now=BEFORE}={}){
  const f=await fixture(t),clock={now},sessions=[],built=[],children=[];
  await publish(f,list,1,installationId?[installationId]:[]);await before(f);
  const raw={schemaVersion:1,spxConfigFile:'config/spx.json',catalogDirectory:path.join(f.parent,'catalog'),mediaRoot:f.config.sourceRoot,cacheRoot:f.config.cacheDir,
    runtimeRoot:path.join(f.parent,'runtime'),caspar:{executable:process.execPath,cwd:f.parent},output:{type:'none'},
    rossTalk:{host:'127.0.0.1',port:7788,allowedSenders:['127.0.0.1'],commandMap:{1:'launch',8:'stop'}},
    source:{providerId:'approved-feed',journalDirectory:f.config.journalDir,journalStoreId:f.config.storeId,approvalDirectory:path.join(f.parent,'private','approvals'),
      approvalStoreId:crypto.randomUUID(),expectedCanonicalRoot:f.config.sourceRoot,binding:copy(f.config.binding),
      ...(installationId?{reports:{folder:path.join(f.parent,'reports',installationId),stateDirectory:path.join(f.parent,'private','reports')}}:{})}};
  const file=path.join(f.parent,'machine.json');await fs.writeFile(file,JSON.stringify(raw));
  const machine=await loadGameDayMachineConfig(file,{appRoot:f.parent,nodeExecutable:process.execPath});
  await fs.mkdir(path.dirname(machine.source.approvalDirectory),{recursive:true});
  assert.equal((await createExchangeApprovalStore().initialize(machine.source.approvalDirectory,machine.source.approvalStoreId)).ok,true);
  let games=null,timer=null;
  const open=()=>{const value=createExchangeSourceService(machine,{reports:false,playing:()=>Boolean(games?.snapshot().active||games?.snapshot().candidate),gamePlays:()=>Boolean(games?.snapshot().active&&!games.snapshot().active.rehearsal||games?.snapshot().candidate),graphicsRead:read=>games?.refreshGraphics(read),spxFolder:()=>path.join(f.parent,'DATAROOT'),acceptance:{nowMs:()=>clock.now,setTimeout:tick=>{timer=tick;return{unref(){}};},clearTimeout:()=>{}}});t.after(()=>value.close());return value;};
  const service=open();
  const base=async(profile,options)=>{
    const runtime=await createPreparedEventRuntime(profile,{...options,...(readNotice?{readNotice}:{}),playback:undefined,supervisorOptions:{platform:'linux',maxRestarts:0},
      spawnProcess:(command,args,options)=>{const child=new EventEmitter();child.pid=100;child.cwd=options.cwd;child.asked=[];children.push(child);child.stdin={end(){setImmediate(()=>child.emit('exit',1));}};child.kill=()=>setImmediate(()=>child.emit('exit',0));setImmediate(()=>child.emit('spawn'));return child;},
      consoleFactory:child=>{const client=new EventEmitter();client.close=()=>child.stdin.end();client.request=async value=>{if(value!=='VERSION'&&!value.startsWith('PLAY 1-10 '))child.asked.push(value);return{status:value==='VERSION'?201:value===child.refuses?404:202};};return client;},
      sessionFactory:async (value,sessionOptions)=>{const session=await createRossTalkSession({...value,presentation:{...value.presentation,controllerOptions:{...value.presentation.controllerOptions,mode:'manual'}},rossTalk:{...value.rossTalk,port:0}},{...sessionOptions,allowEphemeral:true});sessions.push(session);return session;}});
    built.push({buttons:(options.preparedMedia===null?[]:options.lineup||[profile]).map(own=>own.media.identityTuple[4]),runtimeDir:profile.caspar.runtimeDir,logos:typeof options.readLogo});return runtime;
  };
  const moves=createOutputMoves({file:path.join(machine.runtimeRoot,'output-moves.json')}),admission={...service.admission};
  const manager=createGameDayManager({catalog:service.playbackCatalog,runtimeFactory:service.preparedRuntimeFactory(base),clock:()=>clock.now,sourceRoot:machine.mediaRoot,
    privateRoots:[machine.runtimeRoot,machine.catalogDirectory,machine.source.approvalDirectory],admitCandidate:value=>admission.admitCandidate(value),refreshAdmission:value=>admission.refreshAdmission(value),threeOutputs:true,outputMoves:moves,...(switcher?{switcher}:{})});
  games=manager;t.after(()=>manager.close());
  const refresh=async()=>{assert.equal((await service.refreshCatalog()).ok,true);await until(()=>!service.loadingState().loading);};
  await refresh();assert.deepEqual(service.acceptanceState().counts.accepted,accepted,JSON.stringify(service.acceptanceState()));
  const request=extra=>{const s=manager.snapshot();return{expectedEventId:s.expectedEventId,expectedSelection:s.expectedSelection,...extra};};
  const start=async id=>{const prepared=await manager.prepare(id,request());if(!prepared.ok)return prepared;return manager.activate(request({candidateId:prepared.candidateId}));};
  const outputs=()=>manager.snapshot().active.runtime.outputs.map(value=>[value.number,value.empty,value.state,value.item]);
  return{tick:()=>timer(),f,file,clock,machine,service,manager,admission,built,sessions,children,open,refresh,request,start,outputs,
    send:(output,action)=>manager.dispatch(action,request(),output),
    // The outputs start together, so the one with several buttons is put first.
    onScreens:async()=>{const all=[];sessions.sort((a,b)=>Number(b.snapshot().presentation.controller.deckId.startsWith('lineup-'))-Number(a.snapshot().presentation.controller.deckId.startsWith('lineup-')));for(const session of sessions)all.push(await renderer(t,session));await until(()=>manager.snapshot().active.runtime.ready);return all;}};
}
module.exports={START,END,BEFORE,DURING,button,publish,renderer,setUp};
