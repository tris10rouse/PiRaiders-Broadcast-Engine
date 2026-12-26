#!/usr/bin/env node
'use strict';
// Issue #315: made-up videos on an output of the real CasparCG, pressed as Game Day presses them, and recorded frame by frame.
// Disposable and off-air: no NDI and no graphics card, so it says nothing about how smoothly a playback PC plays.
// ADR: docs/adr/videos.md
const assert=require('node:assert/strict'),fs=require('node:fs/promises'),path=require('node:path');
const {setTimeout:wait}=require('node:timers/promises'),{PNG}=require('pngjs');
const {spawnSupervisedProcess}=require('./lib/windows-job-process.cjs');
const {createPreparedEventRuntime}=require('./lib/prepared-event-runtime.cjs');
const {CasparConsole}=require('./lib/caspar-console.cjs');
const {createVideosStore}=require('./lib/videos-store.cjs');
const {videoPart}=require('./lib/videos-media.cjs');
const {readRawMov}=require('./lib/raw-mov.cjs');
const {sha,clip,FOLDER}=require('../tests/fixtures/videos.cjs');
const COLOURS={grey:[128,128,128],red:[240,20,20],green:[20,220,20],blue:[20,20,240],black:[0,0,0]},NEAR=26;
function nameOf(rgb){return Object.keys(COLOURS).find(name=>COLOURS[name].every((value,n)=>Math.abs(value-rgb[n])<=NEAR))||'other '+rgb.join(',');}
function at(movie,frame,x,y){const row=Math.round(frame.length/movie.height),from=y*row+x*3;return[...frame.subarray(from,from+3)];}
// What the middle of the picture showed: [colour, for how many pictures], in order.
function runsOf(movie){
  const runs=[];for(const frame of movie.frames){const name=nameOf(at(movie,frame,movie.width>>1,movie.height>>1));if(runs.at(-1)?.[0]===name)runs.at(-1)[1]++;else runs.push([name,1]);}
  return runs;
}
async function until(check,label,ms=60000){const end=Date.now()+ms;while(Date.now()<end){if(await check())return;await wait(20);}throw Error(label);}
async function main(){
  const root=path.resolve(process.argv[2]||path.join('build','caspar-proof-tools')),evidence=path.resolve('build','caspar-proof-evidence','video'),work=path.join(root,'video');
  await fs.rm(work,{recursive:true,force:true});await fs.mkdir(evidence,{recursive:true});await fs.mkdir(path.join(work,'source'),{recursive:true});
  const {casparDirectory:bin}=JSON.parse(await fs.readFile(path.join(root,'tools.json'),'utf8'));
  const png=new PNG({width:160,height:90});for(let i=0;i<png.data.length;i+=4)png.data.set([...COLOURS.grey,255],i);await fs.writeFile(path.join(work,'source','0.png'),PNG.sync.write(png));
  const store=createVideosStore({root:path.join(work,'videos')}),graphics=[];
  for(const [name,atEnd,sound] of [['short.mp4','black',true],['square.mp4','hold',true],['hevc.mp4','loop',false],['prores.mov','black',true]]){
    const bytes=clip(name),type=path.extname(name).slice(1);
    // The store takes an exchange folder; the made-up videos' own folder stands in for it.
    const video=await store.put({from:FOLDER,relative:name,sha256:sha(bytes),type,byteLength:bytes.length});
    graphics.push(videoPart({item:'video-'+graphics.length,video,atEnd,sound}));
  }
  const now=Date.now(),began=Date.now(),clients=[],commands=[];
  const profile={schemaVersion:1,provider:'local-manual',eventId:'local-video-proof',productionWindow:{start:new Date(now-60000).toISOString(),end:new Date(now+600000).toISOString(),prewarmMinutes:0},
    spx:{executable:process.execPath,args:['-e','0'],cwd:work},caspar:{executable:path.join(bin,'casparcg.exe'),cwd:bin,runtimeDir:path.join(work,'runtime')},
    media:{provider:'local-lexical-v1',sourceDir:path.join(work,'source'),cacheDir:path.join(work,'cache'),startup:{mode:'source'}},
    playback:{mode:'manual',intervalMs:4000,transition:{type:'cut',durationMs:0}},presentation:{port:0},rossTalk:{host:'127.0.0.1',port:47788,allowedSenders:['127.0.0.1'],commandMap:{1:'launch',8:'stop'},acknowledgements:true},output:{type:'none'}};
  const runtime=await createPreparedEventRuntime(profile,{manageSpx:false,ownSwitcher:false,graphics,supervisorOptions:{maxRestarts:0},
    spawnProcess:(file,args,options,privateInput)=>spawnSupervisedProcess(file,args,{...options,env:{...options.env,GALLIUM_DRIVER:'llvmpipe',LIBGL_ALWAYS_SOFTWARE:'1',MESA_GL_VERSION_OVERRIDE:'4.5COMPAT'}},{forwardStdin:privateInput}),
    // The recorder shares the console with the presses, one command at a time.
    consoleFactory:child=>{const client=new CasparConsole(child,{timeoutMs:60000}),request=client.request.bind(client);let last=Promise.resolve();client.request=(...all)=>{const next=last.then(async()=>{const from=Date.now();try{return await request(...all);}finally{commands.push([Date.now()-began,Date.now()-from,all[0].split(' "')[0].split(' -')[0]]);}});last=next.catch(()=>{});return next;};clients.push(client);return client;}});
  const record={presses:[],steps:{},commands,states:[]};let failed=null;
  // How the runtime itself saw it, change by change.
  const watching=setInterval(()=>{const {state,lastError,generation,ready,index}=runtime.snapshot(),last=record.states.at(-1),now=[state,lastError,generation,ready,index];if(!last||JSON.stringify(last.slice(1))!==JSON.stringify(now))record.states.push([Date.now()-began,...now]);},50);
  try{
    await runtime.start();await until(()=>runtime.snapshot().ready,'EVENT_READY',90000);
    const folder=path.join(profile.caspar.runtimeDir,(await fs.readdir(profile.caspar.runtimeDir))[0],'media');
    const press=async(action,part)=>{const from=Date.now(),{ok,code=null}=await runtime.dispatch(action,part);record.presses.push({at:from-began,action,part:part??null,ok,code,ms:Date.now()-from});return{ok,code};};
    // The pictures are kept at 32 by 18, so nothing has to be unpacked to read them.
    async function filmed(name,work){
      const file='proof-'+name+'.mov';await wait(300);await clients[0].request('ADD 1-700 FILE "'+file+'" -codec:v rawvideo -filter:v scale=32:18:flags=neighbor,format=rgb24 -codec:a pcm_s16le');await wait(500);
      try{await work();}finally{await wait(300);await clients[0].request('REMOVE 1-700');}
      let movie=null;await until(async()=>{try{movie=readRawMov(await fs.readFile(path.join(folder,file)));return movie.frames.length>0;}catch(error){record.steps[name]={unread:error.message};return false;}},'RECORDING_'+name.toUpperCase(),15000);
      const step=record.steps[name]={runs:runsOf(movie),sound:movie.sound.map(value=>value>0.01?'#':'.').join('')};console.log(JSON.stringify({event:'video-proof-step',name,...step}));
      return{movie,...step};
    }
    const names=step=>step.runs.map(([name])=>name);
    const near=(value,wanted,slack)=>assert.ok(Math.abs(value-wanted)<=slack,value+' pictures, not about '+wanted);
    const end=Date.now()+150000,odd=[];let n=0;
    if(process.env.AUTO==='0'){const all=clients[0].request;clients[0].request=(command,...more)=>command.includes(' AUTO')?Promise.resolve({status:202}):all(command,...more);}
    for(;Date.now()<end;n++){
      const from=commands.length,at=Date.now()-began,was=runtime.snapshot().generation;
      if(process.env.REC==='1')await clients[0].request('ADD 1-700 FILE "p'+n+'.mov" -codec:v rawvideo -filter:v scale=32:18:flags=neighbor,format=rgb24 -codec:a pcm_s16le');
      const a=await press('launch',0),b=await press('launch',1);const started=Date.now();while(runtime.snapshot().index!==null&&Date.now()-started<20000)await wait(20);
      const took=Date.now()-started;
      if(process.env.REC==='1')await clients.at(-1).request('REMOVE 1-700');
      const slow=commands.slice(from).filter(c=>c[1]>300),snap=runtime.snapshot();
      if(!a.ok||!b.ok||took>2500||slow.length||snap.generation!==was)odd.push([n,at,a,b,took,slow,snap.generation,snap.lastError]);
      if(snap.generation!==was)await until(()=>runtime.snapshot().ready,'AGAIN',60000);
      await wait(200);
    }
    console.log(JSON.stringify({event:'video-proof-stress',rec:process.env.REC,auto:process.env.AUTO,n,odd}));record.presses.length=0;commands.length=0;
    throw Error('STRESSED');
    // GitHub's computers have no graphics card, and draw too slowly in the first seconds to count by.
    await press('launch',0);await filmed('warm-up',async()=>{assert.equal((await press('launch',1)).ok,true);await wait(5000);});
    // One after another over a picture, black at its own end, and its sound with it.
    await press('launch',0);
    const first=await filmed('end-black',async()=>{assert.equal((await press('launch',1)).ok,true);await until(()=>runtime.snapshot().index===null,'VIDEO_END',10000);assert.equal(runtime.snapshot().pattern,false);await wait(400);});
    assert.deepEqual(names(first),['grey','red','green','blue','black']);for(const [,count] of first.runs.slice(1,4))near(count,30,2);
    assert.ok(first.sound.includes('#'.repeat(25)),'SOUND');
    // From black to a square video that holds its last picture, with black beside it.
    const second=await filmed('hold-square',async()=>{assert.equal((await press('next')).ok,true);await wait(4500);assert.equal(runtime.snapshot().index,2);});
    assert.deepEqual(names(second),['black','red','green','blue']);assert.ok(second.runs[3][1]>60,'HOLD');assert.equal(second.sound.includes('#'),false);
    const still=second.movie.frames.at(-1),side=x=>nameOf(at(second.movie,still,x,9));assert.deepEqual([side(1),side(5),side(9),side(22),side(26),side(30)],['black','black','blue','blue','black','black']);
    assert.equal(nameOf(at(second.movie,still,16,0)),'blue');assert.equal(nameOf(at(second.movie,still,16,17)),'blue');
    // Straight from one video to the next, round and round, silent because its sound is off; then a picture.
    const third=await filmed('loop',async()=>{assert.equal((await press('next')).ok,true);await wait(6500);assert.equal((await press('launch',0)).ok,true);await wait(300);});
    assert.deepEqual(names(third).slice(0,7),['blue','red','green','blue','red','green','blue']);assert.equal(names(third).at(-1),'grey');assert.equal(names(third).includes('black'),false);assert.equal(third.sound.includes('#'),false);
    // Stop is as quick over a video as over anything else, whichever it is.
    record.stops=[];
    for(const part of [1,3,4,1,3,4]){assert.equal((await press('launch',part)).ok,true);await wait(900);assert.equal((await press('stop')).ok,true);record.stops.push(record.presses.at(-1).ms);await wait(200);}
    await press('launch',0);
    // Stop in the middle, and ProRes.
    const fourth=await filmed('stop',async()=>{assert.equal((await press('launch',4)).ok,true);await wait(1500);assert.equal((await press('stop')).ok,true);await wait(500);});
        assert.deepEqual(names(fourth),['grey','red','green','black']);
    // One whose file went is refused, and what is on stays on.
    await press('launch',0);await fs.rm(path.join(folder,graphics[0].name));
    const fifth=await filmed('refused',async()=>{assert.deepEqual(await press('launch',1),{ok:false,code:'VIDEO_NOT_PLAYED'});await wait(500);});
    assert.deepEqual(names(fifth),['grey']);assert.equal(runtime.snapshot().ready,true);assert.equal((await press('launch',2)).ok,true);assert.equal((await press('stop')).ok,true);
  }catch(error){failed=error;}
  finally{clearInterval(watching);await runtime.close().catch(error=>{failed??=error;});await fs.writeFile(path.join(evidence,'videos.json'),JSON.stringify({...record,passed:!failed,failure:failed?String(failed.message).slice(0,500):null},null,1));await fs.rm(work,{recursive:true,force:true,maxRetries:10,retryDelay:200}).catch(()=>{});}
  console.log(JSON.stringify({event:'video-proof',passed:!failed,presses:record.presses,stops:record.stops,states:record.states,commands}));
  if(failed)throw failed;
}
if(require.main===module)main().then(()=>process.exit(0),error=>{console.error(error);process.exit(1);});
module.exports={runsOf,nameOf};
