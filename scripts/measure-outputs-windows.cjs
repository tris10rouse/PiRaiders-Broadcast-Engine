#!/usr/bin/env node
'use strict';
// Q-166: what one, two and three outputs cost a PC, measured with actual
// Caspar, CEF and NDI senders, each with its own connected NDI receiver, black
// and playing. CI tooling only: run by hand after the prepared-event proof's
// preparation steps (`node scripts/measure-outputs-windows.cjs`, with `--video=<file>` for
// a video on every output instead of the pictures); the proof
// itself uses only the start of two outputs. No job runs the whole measurement:
// three outputs overload a hosted runner. Its numbers are never a stadium PC's.
const assert=require('node:assert/strict');
const fs=require('node:fs/promises');
const os=require('node:os');
const path=require('node:path');
const crypto=require('node:crypto');
const net=require('node:net');
const {promisify}=require('node:util');
const {spawn,execFile}=require('node:child_process');
const {setTimeout:wait}=require('node:timers/promises');
const {PNG}=require('pngjs');
const {descendants}=require('./windows-process-evidence.cjs');
const {requestProbe}=require('./ndi-proof-client.cjs');
const {createPreparedEventRuntime}=require('./lib/prepared-event-runtime.cjs');
const {createGameOutputs}=require('./lib/game-day-outputs.cjs');
const {outputNdiNames,outputProfile}=require('./lib/output-set.cjs');
const {CasparConsole}=require('./lib/caspar-console.cjs');
const {createVideosStore}=require('./lib/videos-store.cjs');
const {videoPart}=require('./lib/videos-media.cjs');
const WIDTH=1920,HEIGHT=1080,MARK=[20,160,60],SAMPLE_MS=8000,READY_MS=60000,RUN_MS=170000,HOLD_MS=10000,LEAD_MS=500;

// CPU time in 100 ns units, the clock read in the same query, and (when asked)
// what the GPU counters say. A PC without those counters answers null.
const COST_QUERY="$ErrorActionPreference='Stop'; $rows = @(Get-CimInstance Win32_Process -ErrorAction Stop | Select-Object ProcessId,ParentProcessId,ExecutablePath,WorkingSetSize,KernelModeTime,UserModeTime,@{Name='CreationUtcTicks';Expression={if($null -eq $_.CreationDate){$null}else{$_.CreationDate.ToUniversalTime().Ticks.ToString([System.Globalization.CultureInfo]::InvariantCulture)}}}); $at = [DateTime]::UtcNow.Ticks.ToString([System.Globalization.CultureInfo]::InvariantCulture); $gpu = $null; if($env:PIRAIDERS_COST_GPU -eq '1'){ try { $gpu = @((Get-Counter '\\GPU Engine(*)\\Utilization Percentage' -ErrorAction Stop).CounterSamples | Select-Object InstanceName,CookedValue) } catch { $gpu = $null } }; $json = ConvertTo-Json -Compress -Depth 4 -InputObject @{at=$at;rows=$rows;gpu=$gpu}; $bytes = [System.Text.UTF8Encoding]::new($false).GetBytes($json); [Console]::OpenStandardOutput().Write($bytes,0,$bytes.Length)";
// Asynchronous: this process also serves the pictures, so it is never held up.
async function costTable({gpu=false}={}){
  return JSON.parse((await promisify(execFile)('powershell.exe',['-NoProfile','-NonInteractive','-Command',COST_QUERY],{encoding:'utf8',timeout:60000,windowsHide:true,maxBuffer:8*1024*1024,env:{...process.env,PIRAIDERS_COST_GPU:gpu?'1':'0'}})).stdout);
}
// A failed measurement names its step and fixed codes only, never the system's words.
const FIXED=/^[A-Z_][A-Z_0-9]{0,79}$/;
function fixedCode(error){return[error?.message,error?.code].find(value=>typeof value==='string'&&FIXED.test(value))||'ASSERTION_OR_COMPONENT';}
function round(value){return Math.round(value*100)/100;}
function trees(table,hosts){
  const owned=new Map();
  for(const host of hosts)for(const row of descendants(table.rows,host))owned.set(row.ProcessId+':'+row.CreationUtcTicks,row.ProcessId);
  return table.rows.filter(row=>owned.has(row.ProcessId+':'+row.CreationUtcTicks));
}
function cpuTicks(row){
  const value=Number(row.KernelModeTime)+Number(row.UserModeTime);
  if(!Number.isFinite(value)||value<0)throw Error('COST_ROW_INVALID');
  return value;
}
// What the senders' own process trees used between two readings. A process
// started in between counts from its start; one that ended is not counted.
function outputCost(before,after,hosts,{cores}){
  const elapsed=Number(BigInt(after.at)-BigInt(before.at));
  if(!(elapsed>0)||!Number.isSafeInteger(cores)||cores<1||!hosts.length)throw Error('COST_READING_INVALID');
  const key=row=>row.ProcessId+':'+row.CreationUtcTicks;
  const was=new Map(trees(before,hosts).map(row=>[key(row),cpuTicks(row)])),rows=trees(after,hosts);
  let used=0,workingSet=0;
  for(const row of rows){
    used+=Math.max(0,cpuTicks(row)-(was.get(key(row))??0));
    if(!Number.isSafeInteger(row.WorkingSetSize)||row.WorkingSetSize<0)throw Error('COST_ROW_INVALID');
    workingSet+=row.WorkingSetSize;
  }
  const coresUsed=used/elapsed;
  return{seconds:round(elapsed/1e7),processes:rows.length,coresUsed:round(coresUsed),cpuPercentOfPc:round(coresUsed/cores*100),memoryMB:Math.round(workingSet/1048576)};
}
// The senders' share of the GPU, summed over its engines, or null where Windows
// has no such counter (a hosted runner draws on the CPU).
function gpuUse(table,hosts){
  if(!Array.isArray(table.gpu)||!table.gpu.length)return null;
  const pids=new Set(trees(table,hosts).map(row=>row.ProcessId));let total=0;
  for(const sample of table.gpu){
    const match=/^pid_(\d+)_/.exec(String(sample?.InstanceName));
    if(match&&pids.has(Number(match[1]))&&Number.isFinite(sample.CookedValue))total+=sample.CookedValue;
  }
  return round(total);
}
function machineBusy(before,after){
  let idle=0,total=0;
  after.forEach((cpu,n)=>{for(const [name,value] of Object.entries(cpu.times)){const spent=value-before[n].times[name];total+=spent;if(name==='idle')idle+=spent;}});
  return total>0?round((1-idle/total)*100):null;
}

// A detailed picture (so NDI has real work to compress) with the receiver's
// five check points in one colour on every slide.
function picture(seed){
  const png=new PNG({width:WIDTH,height:HEIGHT}),points=[[960,540],[480,270],[1440,270],[480,810],[1440,810]];
  let noise=seed>>>0;
  for(let y=0;y<HEIGHT;y++)for(let x=0;x<WIDTH;x++){
    noise=(Math.imul(noise,1664525)+1013904223)>>>0;
    const at=(y*WIDTH+x)*4,marked=points.some(([px,py])=>Math.abs(x-px)<40&&Math.abs(y-py)<40),grain=noise>>>27;
    const rgb=marked?MARK:[(x*seed>>3)&223,(y*seed>>2)&223,((x+y)>>2)&223].map(value=>value+grain);
    png.data[at]=rgb[0];png.data[at+1]=rgb[1];png.data[at+2]=rgb[2];png.data[at+3]=255;
  }
  return PNG.sync.write(png,{deflateLevel:1});
}

async function freePorts(){
  for(let tries=0;tries<50;tries++){
    const base=20000+crypto.randomInt(20000),held=[];
    try{for(const port of [base,base+1,base+2]){const server=net.createServer();await new Promise((resolve,reject)=>server.once('error',reject).listen(port,'127.0.0.1',resolve));held.push(server);}return base;}
    catch{}finally{await Promise.all(held.map(server=>new Promise(resolve=>server.close(resolve))));}
  }
  throw Error('COST_PORTS');
}

function costProfile({label,port,dir,sourceDir,casparDirectory,ndiRuntimeDirectory,nowMs}){
  return{schemaVersion:1,provider:'local-manual',eventId:'local-outputs-cost',productionWindow:{start:new Date(nowMs-60000).toISOString(),end:new Date(nowMs+600000).toISOString(),prewarmMinutes:0},
    spx:{executable:process.execPath,args:['-e','0'],cwd:dir},
    caspar:{executable:path.join(casparDirectory,'casparcg.exe'),cwd:casparDirectory,runtimeDir:path.join(dir,'runtime')},
    media:{provider:'local-lexical-v1',sourceDir,cacheDir:path.join(dir,'cache'),startup:{mode:'source'}},
    playback:{mode:'auto',intervalMs:4000,transition:{type:'fade',durationMs:500}},presentation:{port:0},
    rossTalk:{host:'127.0.0.1',port,allowedSenders:['127.0.0.1'],commandMap:{1:'launch',8:'stop'},acknowledgements:true},
    output:{type:'ndi',name:label,runtimeDirectory:ndiRuntimeDirectory}};
}
async function measureOutputs({casparDirectory,ndiRuntimeDirectory,ndiDll,jobHost,probe,spawnSupervised,workDir,runs=[[1],[2],[3]],video=null}){
  if(process.platform!=='win32')throw Error('WINDOWS_REQUIRED');
  const cores=os.cpus().length,label='PiRaiders-Cost-CI-'+crypto.randomUUID().replaceAll('-','').slice(0,16),names=outputNdiNames(label);
  await fs.rm(workDir,{recursive:true,force:true});
  const sourceDir=path.join(workDir,'source'),frames=path.join(workDir,'frames');
  await fs.mkdir(sourceDir,{recursive:true});await fs.mkdir(frames);
  await fs.writeFile(path.join(sourceDir,'01.png'),picture(3));await fs.writeFile(path.join(sourceDir,'02.png'),picture(5));
  const receiverErrors=new Set();
  // A video plays round and round instead of the pictures. It needs the check points of `picture` in their colour too.
  const graphics=[];
  if(video){
    const store=createVideosStore({root:path.join(workDir,'videos')}),bytes=await fs.readFile(video),type=path.extname(video).slice(1).toLowerCase();
    const kept=await store.put({from:path.dirname(video),relative:path.basename(video),sha256:crypto.createHash('sha256').update(bytes).digest('hex'),type,byteLength:bytes.length});
    graphics.push(videoPart({item:'cost-video',video:kept,atEnd:'loop',sound:true}));
  }
  async function receiver(name){
    const token=crypto.randomBytes(32).toString('base64url');
    const child=spawn(jobHost,[probe,ndiDll,name,frames],{cwd:workDir,env:{...process.env,PIRAIDERS_NDI_PROBE_TOKEN:token},windowsHide:true,shell:false,stdio:['pipe','pipe','pipe']});
    child.stderr.on('data',chunk=>{for(const code of String(chunk).match(/\bNDI_PROBE_FAILED_[A-Z_]+\b/g)||[])receiverErrors.add(code);});
    child.stdin.on('error',()=>{});
    const closed=new Promise(resolve=>child.once('close',resolve));
    let seq=0,port;
    try{
      port=await new Promise((resolve,reject)=>{
        const timer=setTimeout(()=>reject(Error('COST_RECEIVER_TIMEOUT')),20000);let text='';
        child.once('error',()=>reject(Error('COST_RECEIVER_SPAWN')));void closed.then(()=>reject(Error('COST_RECEIVER_EXITED')));
        child.stdout.on('data',chunk=>{text=(text+chunk).slice(-16384);for(const line of text.split('\n'))try{const value=JSON.parse(line);if(value?.event==='ndi-probe-ready'){clearTimeout(timer);resolve(value.port);}}catch{}});
      });
    }catch(error){child.stdin.end();throw error;}
    return{request:(command,values,timeoutMs)=>requestProbe(port,token,++seq,command,values,timeoutMs),
      async close(){try{await requestProbe(port,token,++seq,'close',{},5000);}catch{}child.stdin.end();await Promise.race([closed,wait(10000)]);}};
  }
  // Three outputs can take a whole PC: a run that outlasts its time is ended from
  // outside its own steps, and the answer says so.
  async function run(outputs,options){
    const hosts=new Set();let timer;
    const late=new Promise(resolve=>{timer=setTimeout(()=>resolve({outputs,...options,fits:false,step:'DEADLINE',code:'COST_RUN_TOO_LONG'}),RUN_MS);});
    const value=await Promise.race([steps(outputs,hosts,options),late]);clearTimeout(timer);
    for(const pid of hosts)await promisify(execFile)('taskkill.exe',['/PID',String(pid),'/T','/F'],{windowsHide:true,timeout:15000}).catch(()=>{});
    return value;
  }
  async function steps(outputs,hosts,{startOnly=false}={}){
    const receivers=[],port=await freePorts(),now=Date.now(),dir=path.join(workDir,'outputs-'+outputs+(startOnly?'-start':''));
    const profile=costProfile({label,port,dir,sourceDir,casparDirectory,ndiRuntimeDirectory,nowMs:now});
    function spawnProcess(executable,args,options,privateInput){
      const child=spawnSupervised(executable,args,{...options,env:{...options.env,GALLIUM_DRIVER:'llvmpipe',LIBGL_ALWAYS_SOFTWARE:'1',MESA_GL_VERSION_OVERRIDE:'4.5COMPAT'}},{forwardStdin:privateInput});
      const sender=hosts.size+1,at=Date.now();hosts.add(child.pid);timeline.push({ms:at-began,sender,event:'STARTED'});
      child.once('close',exitCode=>{hosts.delete(child.pid);timeline.push({ms:Date.now()-began,sender,event:'ENDED',exitCode,aliveMs:Date.now()-at});});
      child.on('error',()=>{});
      return child;
    }
    const runtimes=[],timeline=[],taskkillCodes=[];let game,step='BUILD',failed=null,began=Date.now();
    try{
      const entries=Array.from({length:outputs},(_,n)=>({id:'cost-'+(n+1),output:n+1,profile}));
      game=await createGameOutputs({entries,ndiNames:names,build:async(n,lineup)=>{
        const runtime=await createPreparedEventRuntime(outputProfile(lineup[0].profile,n,names[n-1]),
          {manageSpx:false,...(graphics.length?{graphics}:{}),spawnProcess,consoleFactory:child=>new CasparConsole(child,{timeoutMs:60000}),
            supervisorOptions:{execFileProcess:(file,args,options,done)=>execFile(file,args,options,(error,...rest)=>{taskkillCodes.push(error?error.code??'FAILED':0);done(error,...rest);})}});
        runtimes.push(runtime);return runtime;
      }});
      step='START';began=Date.now();const cpuStart=os.cpus();await game.start();const seen=new Map();
      while(!game.snapshot().ready){
        runtimes.forEach((runtime,n)=>{const {state,lastError,ready}=runtime.snapshot(),text=[state,lastError,ready].join();if(seen.get(n)!==text&&timeline.length<200){seen.set(n,text);timeline.push({ms:Date.now()-began,output:n+1,state,lastError,ready});}});
        if(Date.now()-began>READY_MS)throw Error('COST_OUTPUTS_NOT_READY');await wait(200);
      }
      const readyMs=Date.now()-began,startBusyPercent=machineBusy(cpuStart,os.cpus()),starts=timeline.filter(value=>value.event==='STARTED').length;assert.equal(hosts.size,outputs,'COST_SENDER_COUNT');
      if(startOnly){
        // One that can't share the PC ends a few seconds after it was ready.
        for(const end=Date.now()+HOLD_MS;Date.now()<end;await wait(200))if(!game.snapshot().ready)throw Error('COST_OUTPUT_NOT_STEADY');
        assert.equal(timeline.filter(value=>value.event==='STARTED').length,outputs,'COST_SENDER_RESTARTED');
      }
      if(startOnly)return{outputs,startOnly,fits:true,readyMs,startBusyPercent,starts,taskkillCodes};
      step='RECEIVERS';
      for(let n=1;n<=outputs;n++){const one=await receiver(names[n-1]);receivers.push(one);await one.request('discover',{timeoutMs:30000},35000);}
      async function sample(phase,rgb){
        await wait(LEAD_MS);
        const before=await costTable(),cpuBefore=os.cpus(),started=Date.now();
        const received=await Promise.all(receivers.map((one,n)=>one.request('frame',{name:'cost-'+outputs+'-'+phase+'-'+(n+1),rgb,minFrames:3,minDurationMs:2000,timeoutMs:20000},25000).catch(error=>({code:fixedCode(error)}))));
        const left=SAMPLE_MS-(Date.now()-started);if(left>0)await wait(left);
        const cpuAfter=os.cpus(),after=await costTable({gpu:true});
        assert.equal(hosts.size,outputs,'COST_SENDER_LOST');
        return{...outputCost(before,after,[...hosts],{cores}),wholePcBusyPercent:machineBusy(cpuBefore,cpuAfter),gpuPercent:gpuUse(after,[...hosts]),
          received:received.map((value,n)=>value.code?{output:n+1,code:value.code}:({output:n+1,connections:value.connections,framesPerSecond:round((value.distinctTimestamps-1)/(value.sampleDurationMs/1000))}))};
      }
      step='BLACK';const black=await sample('black',[0,0,0]);
      step='LAUNCH';const launchCodes=[];
      for(let n=1;n<=outputs;n++){const value=await game.dispatchOutput(n,'launch',graphics.length?1:undefined);if(value.ok!==true)launchCodes.push(value.code);}
      step='PLAYING';const playing=await sample('playing',MARK);
      return{outputs,fits:true,readyMs,startBusyPercent,starts,launchCodes,timeline,black,playing};
    }catch(error){
      failed={step,code:fixedCode(error)};
      const before=await costTable().catch(()=>null),cpuBefore=os.cpus();await wait(4000);
      const cpuAfter=os.cpus(),after=await costTable().catch(()=>null);
      try{failed.load={wholePcBusyPercent:machineBusy(cpuBefore,cpuAfter),...outputCost(before,after,[...hosts],{cores})};}catch(problem){failed.load=fixedCode(problem);}
    }
    finally{
      const states=runtimes.map(runtime=>{const value=runtime.snapshot();return{state:value.state,lastError:value.lastError,ready:value.ready};});
      await Promise.allSettled(receivers.map(one=>one.close()));
      const closeCode=game?await game.close().then(()=>null,fixedCode):null;
      const leftover=closeCode?await fs.rm(path.join(dir,'runtime'),{recursive:true}).then(()=>'REMOVED',fixedCode):null;
      if(failed||closeCode){
        console.error(JSON.stringify({event:'outputs-cost-step-failed',outputs,...(failed||{step:'CLOSE',code:closeCode}),closeCode,leftover,taskkillCodes,sendersLeft:hosts.size,states,timeline,afterClose:runtimes.map(runtime=>runtime.snapshot().lastError),receiverErrors:[...receiverErrors]}));
        const left=await costTable().then(table=>table.rows.filter(row=>/casparcg\.exe$/i.test(String(row.ExecutablePath))).length,()=>null);
        return{outputs,fits:false,...(failed||{step:'CLOSE',code:closeCode}),timeline,casparLeft:left};
      }
    }
  }
  // One processor stays free for the PC itself, or an overload freezes it. The
  // renderers inherit this limit.
  if(cores<2||cores>32)throw Error('COST_CORES');
  await promisify(execFile)('powershell.exe',['-NoProfile','-NonInteractive','-Command','$ErrorActionPreference=\'Stop\'; (Get-Process -Id '+process.pid+').ProcessorAffinity=[IntPtr]'+(2**(cores-1)-1)],{timeout:20000,windowsHide:true});
  const results=[];
  for(const [outputs,options] of runs){const value=await run(outputs,options);console.log(JSON.stringify({event:'outputs-cost-run',...value}));results.push(value);}
  await fs.rm(workDir,{recursive:true,force:true,maxRetries:10,retryDelay:200}).catch(()=>{});
  return{event:'outputs-cost-measured',format:'1080p30 NDI',renderer:'software (Mesa llvmpipe)',cores,coresForOutputs:cores-1,memoryMB:Math.round(os.totalmem()/1048576),
    sourceCommit:process.env.PIRAIDERS_PROOF_SOURCE_SHA||null,results,hostedRunnerOnly:true,stadiumHardwareTested:false};
}
async function main(){
  if(process.platform!=='win32')throw Error('WINDOWS_REQUIRED');
  const given=process.argv.slice(2),film=given.find(value=>value.startsWith('--video=')),video=film?path.resolve(film.slice(8)):null;
  const appRoot=path.resolve(__dirname,'..'),root=path.resolve(given.find(value=>!value.startsWith('--'))||path.join(appRoot,'build','caspar-proof-tools'));
  const read=async name=>JSON.parse(await fs.readFile(path.join(root,name),'utf8'));
  const tools=await read('tools.json'),ndi=await read('ndi-runtime.json');
  const {spawnSupervisedProcess,JOB_HOST}=require('./lib/windows-job-process.cjs'),{output:probe}=require('./build-ndi-probe.cjs');
  console.log(JSON.stringify(await measureOutputs({casparDirectory:tools.casparDirectory,ndiRuntimeDirectory:ndi.runtimeDirectory,ndiDll:ndi.dllPath,
    jobHost:JOB_HOST,probe,spawnSupervised:spawnSupervisedProcess,workDir:path.join(root,'outputs-cost'),video}),null,2));
}
if(require.main===module)main().then(()=>process.exit(0),error=>{console.error(fixedCode(error));process.exit(1);});
module.exports={COST_QUERY,fixedCode,outputCost,gpuUse,machineBusy,picture,costProfile,measureOutputs};
