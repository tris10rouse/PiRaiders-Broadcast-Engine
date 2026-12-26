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
// `film` records what the output sends. Without it, videos follow one another as fast as they can and nothing may stall.
async function proof(film){
  const root=path.resolve(process.argv[2]||path.join('build','caspar-proof-tools')),evidence=path.resolve('build','caspar-proof-evidence','video'),work=path.join(root,'video');
  await fs.rm(work,{recursive:true,force:true});await fs.mkdir(evidence,{recursive:true});await fs.mkdir(path.join(work,'source'),{recursive:true});
  const {casparDirectory:bin}=JSON.parse(await fs.readFile(path.join(root,'tools.json'),'utf8'));
  const png=new PNG({width:160,height:90});for(let i=0;i<png.data.length;i+=4)png.data.set([...COLOURS.grey,255],i);await fs.writeFile(path.join(work,'source','0.png'),PNG.sync.write(png));
  const store=createVideosStore({root:path.join(work,'videos')}),graphics=[];
  for(const [name,atEnd,sound] of [[film||process.env.MODE==='long'?'h264.mp4':'short.mp4','black',true],['square.mp4','hold',true],['hevc.mp4','loop',false],['prores.mov','black',true]]){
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
    if(!film){
      const mode=process.env.MODE,end=Date.now()+170000;let n=0,hung=null;
      const all=clients[0].request;clients[0].request=(command,...more)=>{
        if(mode==='noauto'&&command.includes(' AUTO'))return Promise.resolve({status:202});
        if(mode==='mute'&&command.includes('VOLUME 1'))command=command.replace('VOLUME 1','VOLUME 0');
        const timer=setTimeout(()=>{void look(command.split(' ')[0]);},6000);return all(command,...more).finally(()=>clearTimeout(timer));};
      let seen=false,looking=null;
      function look(what){if(seen)return;seen=true;looking=(async()=>{
        const {execFile}=require('node:child_process'),run=(file,args)=>new Promise(resolve=>execFile(file,args,{maxBuffer:32e6,timeout:60000},(error,out)=>resolve(String(out||'')+(error?' ['+error.code+']':''))));
        const pid=(await run('powershell.exe',['-NoProfile','-Command','(Get-Process casparcg | Where-Object {$_.Threads.Count -gt 40} | Sort-Object WorkingSet -Descending | Select-Object -First 1).Id'])).trim();
        console.log('HANG '+what+' pid '+pid);
        const out=await run('C:\\Program Files (x86)\\Windows Kits\\10\\Debuggers\\x64\\cdb.exe',['-pv','-p',pid,'-c','~*kc 14; qd']);
        for(const line of out.split('\n'))if(!/https?:|token/i.test(line))console.log('STACK '+line.trimEnd());
      })();return looking;}
      try{for(;Date.now()<end;n++){
        assert.equal((await press('launch',0)).ok,true,'picture');assert.equal((await press('launch',mode==='long'?1:1)).ok,true,'video');
        if(mode==='stops'||mode==='long'||n%3===2){await wait(300);assert.equal((await press('stop')).ok,true,'stop');}
        else await until(()=>runtime.snapshot().index===null,'VIDEO_END',9000);
        if(runtime.snapshot().generation!==1)throw Error('AGAIN');
      }}catch(error){hung=error.message;}
      await looking;
      console.log(JSON.stringify({event:'video-proof-try',mode,n,hung,slow:commands.filter(c=>c[1]>400),last:commands.slice(-6),lost:runtime.snapshot().lastError}));
      throw Error('TRIED');
    }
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
    // Stop in the middle, and ProRes.
    const fourth=await filmed('stop',async()=>{assert.equal((await press('launch',4)).ok,true);await wait(1500);assert.equal((await press('stop')).ok,true);await wait(500);});
        assert.deepEqual(names(fourth),['grey','red','green','black']);
    // One whose file went is refused, and what is on stays on.
    await press('launch',0);await fs.rm(path.join(folder,graphics[0].name));
    const fifth=await filmed('refused',async()=>{assert.deepEqual(await press('launch',1),{ok:false,code:'VIDEO_NOT_PLAYED'});await wait(500);});
    assert.deepEqual(names(fifth),['grey']);assert.equal(runtime.snapshot().ready,true);assert.equal((await press('launch',2)).ok,true);assert.equal((await press('stop')).ok,true);
    return record;
  }catch(error){failed=error;}
  finally{clearInterval(watching);await runtime.close().catch(error=>{failed??=error;});await fs.writeFile(path.join(evidence,film?'videos.json':'videos-in-a-row.json'),JSON.stringify({...record,passed:!failed,failure:failed?String(failed.message).slice(0,500):null},null,1));await fs.rm(work,{recursive:true,force:true,maxRetries:10,retryDelay:200}).catch(()=>{});}
  console.log(JSON.stringify({event:'video-proof',passed:!failed,presses:record.presses,stops:record.stops,states:record.states,commands}));
  if(failed)throw failed;
}
// CasparCG's own recorder stops the whole of CasparCG now and then: 3 of 4 runs with it did, and none of 348 videos without it
// (December 26, 2026). It is only the camera of this proof, so a recording that ended that way is made again.
async function main(){
  await proof(false);
  for(let left=3;;left--)try{return await proof(true);}catch(error){if(left===0||!/^CONSOLE_/.test(error.message))throw error;console.log(JSON.stringify({event:'video-proof-recorder-stopped',left}));}
}
if(require.main===module)main().then(()=>process.exit(0),error=>{console.error(error);process.exit(1);});
module.exports={runsOf,nameOf};
