'use strict';
// Q-134 (part 3a of Q-123): the Windows side of the tray proof
// (scripts/tray-proof.cjs) on an extracted ZIP whose bench test has just
// passed: the bench's own demo machine file (app\bench-test\machine.json,
// its paths relative to app\) is copied to app\config\piraiders-app.json, so
// the tray program starts the app the way the operator's PC would, on the
// bench's own port. The window check is the CI-only console helper
// (native/windows/ConsoleProof.cs `windows`), built here, never shipped.
// Hosted Windows CI evidence only: no stadium PC, desktop an operator sees,
// board or on-air claim.
const fs=require('node:fs'),fsp=require('node:fs/promises'),path=require('node:path'),http=require('node:http'),net=require('node:net'),os=require('node:os');
const {spawn,execFile}=require('node:child_process');
const {setTimeout:sleep}=require('node:timers/promises');
const {performance}=require('node:perf_hooks');
const {processTable,descendants,identityReason}=require('./windows-process-evidence.cjs');
const {buildConsoleProof,output:CONSOLE_PROOF}=require('./build-console-proof.cjs');
const {proveTray}=require('./tray-proof.cjs');
const auto=require('./lib/autostart.cjs');

const TRAY_TIMEOUT_MS=30000;

// Q-135: Launch-PiRaiders.cmd through PowerShell, as the other proofs run the
// entries. stdio is ignored and only the exit is awaited: the tray the entry
// starts may hold inherited handles for as long as it runs.
function runEntry(entry,args,timeoutMs){
  return new Promise(resolve=>{
    const powershell=path.join(process.env.SystemRoot,'System32','WindowsPowerShell','v1.0','powershell.exe');
    const child=spawn(powershell,['-NoLogo','-NoProfile','-NonInteractive','-Command','& $env:PIRAIDERS_TRAY_ENTRY '+args.join(' ')+'; exit $LASTEXITCODE'],
      {env:{...process.env,PIRAIDERS_TRAY_ENTRY:entry,PIRAIDERS_NO_PAUSE:'1'},stdio:'ignore',windowsHide:true,shell:false});
    const timer=setTimeout(()=>{try{child.kill();}catch{}resolve(null);},timeoutMs);
    child.once('exit',code=>{clearTimeout(timer);resolve(code);});
    child.once('error',()=>{clearTimeout(timer);resolve(-1);});
  });
}

function runFile(file,args,timeoutMs){
  return new Promise(resolve=>{
    execFile(file,args,{windowsHide:true,timeout:timeoutMs,maxBuffer:65536,encoding:'utf8'},(error,stdout)=>{
      resolve({exitCode:error?(Number.isInteger(error.code)?error.code:null):0,stdout:String(stdout||'')});
    });
  });
}

// GET the tray state as the tray program does: 127.0.0.1, no proxy, bounded.
function trayState(port){
  return new Promise(resolve=>{
    const request=http.get({host:'127.0.0.1',port,path:'/game-day/internal/tray-state',agent:false,timeout:2500,headers:{Accept:'application/json'}},response=>{
      let body='';response.setEncoding('utf8');
      response.on('data',chunk=>{body+=chunk;if(body.length>4096)request.destroy();});
      response.on('end',()=>{try{const v=JSON.parse(body);resolve(response.statusCode===200&&v.ok===true&&v.tray?v.tray.state:null);}catch{resolve(null);}});
      response.on('error',()=>resolve(null));
    });
    request.on('timeout',()=>request.destroy());
    request.on('error',()=>resolve(null));
  });
}

function portFree(port){
  return new Promise(resolve=>{
    const socket=net.createConnection({host:'127.0.0.1',port});
    socket.setTimeout(1000,()=>{socket.destroy();resolve(false);});
    socket.once('connect',()=>{socket.destroy();resolve(false);});
    socket.once('error',error=>resolve(error.code==='ECONNREFUSED'));
  });
}

// What the shortcut read back runs: 'tray' (this extraction's icon program, in
// this extraction) or 'other'. The shell reads a short (8.3) folder name such
// as RUNNER~1 back in full (#250's bench job: SHORTCUT_NOT_TRAY while Setup
// read it as on), so both sides are resolved before they are compared.
async function shortcutTarget(link,{tray,root},platform=process.platform){
  if(!link||typeof link!=='object')return'other';
  return await auto.sameFile(link.target,tray,platform)&&await auto.sameFile(link.directory,root,platform)?'tray':'other';
}
// ADR: docs/adr/tray-proof-tree.md
const INCOMPLETE=new Set(['IMAGE_MISSING','CREATION_MISSING']);
function trayTree(rows,pid){
  try{return descendants(rows,pid).map(p=>({pid:p.ProcessId,parent:p.ParentProcessId,creation:p.CreationUtcTicks,image:path.win32.basename(p.ExecutablePath)}));}
  catch(error){if(INCOMPLETE.has(identityReason(error)))error.incomplete=true;throw error;}
}
function windowsTrayOps({root,port}){
  const tray=path.join(root,'app','build','windows','PiRaiders.Tray.exe');
  const tree=async pid=>trayTree(processTable(),pid);
  const windows=async pid=>{
    const r=await runFile(CONSOLE_PROOF,['windows',String(pid)],15000);
    const m=/^PIRAIDERS_WINDOWS ([01]) ([01]) (\d{1,4})\r?\n$/.exec(r.stdout);
    if(r.exitCode!==0||!m)throw Object.assign(Error('WINDOW_CHECK_FAILED'),{code:'WINDOW_CHECK_FAILED',exitCode:r.exitCode});
    return{console:Number(m[1]),consoleVisible:Number(m[2]),visible:Number(m[3])};
  };
  return{
    // A console program in a new console of its own (hidden): its window must be seen.
    async control(){
      const ping=path.join(process.env.SystemRoot,'System32','PING.EXE');
      const host=spawn(CONSOLE_PROOF,['start',ping,'-n','60','127.0.0.1'],{stdio:'ignore',windowsHide:true});
      try{
        let child=null;
        for(let i=0;i<30&&!child;i++){await sleep(500);try{child=(await tree(host.pid)).find(p=>p.image==='ping.exe')||null;}catch{}}
        if(!child)return{consoleWindows:0};
        return{consoleWindows:(await windows(child.pid)).console};
      }finally{host.kill();}
    },
    async start(args){
      const child=spawn(tray,args,{stdio:'ignore',windowsHide:false});
      const exited=new Promise(resolve=>{child.once('exit',code=>resolve(code));child.once('error',()=>resolve(-1));});
      await sleep(500);
      return{pid:child.pid,exited};
    },
    async run(args){return(await runFile(tray,args,TRAY_TIMEOUT_MS)).exitCode;},
    trayState:()=>trayState(port),
    tree,
    windows,
    async left(list){
      const rows=processTable();
      return list.filter(p=>rows.some(r=>r.ProcessId===p.pid&&(!r.CreationUtcTicks||r.CreationUtcTicks===p.creation))).length;
    },
    async kill(pid){try{process.kill(pid);}catch{}},
    portFree:()=>portFree(port),
    launch:args=>{
      if(!args.every(a=>a==='--no-browser'))throw Error('LAUNCH_ARGS');
      return runEntry(path.join(root,'Launch-PiRaiders.cmd'),args,TRAY_TIMEOUT_MS);
    },
    async trays(){
      const own=tray.toLowerCase();
      return processTable().filter(p=>typeof p.ExecutablePath==='string'&&p.ExecutablePath.toLowerCase()===own).map(p=>({pid:p.ProcessId,creation:p.CreationUtcTicks}));
    },
    // Q-135: in a temporary Startup folder, never the runner's own.
    async shortcut(){
      const startupDir=await fsp.mkdtemp(path.join(os.tmpdir(),'PiRaiders Startup 鷹 ! '));
      try{
        const appRoot=path.join(root,'app'),file=path.join(startupDir,auto.SHORTCUT),shell=auto.windowsShortcutShell();
        await shell.write(file,auto.oldLauncherFor(appRoot));
        const before=(await auto.autostartReport({appRoot,startupDir,shell})).state;
        let asked=false;
        const setup=await auto.autostartSetup({appRoot,startupDir,shell,request:null,interactive:true,ask:async()=>{asked=true;return false;},notice:()=>{}});
        const link=await shell.read(file);
        return{before,change:setup.change,after:setup.state,asked,target:await shortcutTarget(link,{tray,root}),arguments:link.arguments};
      }finally{await fsp.rm(startupDir,{recursive:true,force:true,maxRetries:10,retryDelay:100});}
    },
    now:()=>performance.now(),
    sleep:ms=>sleep(ms)
  };
}

// Q-139: an error outside proveTray (an EBUSY with no tray step, many times
// on hosted Windows) names its step, the part that threw (failedOp) and the
// system call that answered (syscall), in fixed words; never its message or
// path. A syscall Node words with a path (`spawnSync C:\\...`) keeps its first word.
const KINDS=new Set(['Error','TypeError','RangeError','SyntaxError','ReferenceError','AggregateError']);
function fixedSyscall(value){
  if(typeof value!=='string')return null;
  const word=value.split(' ')[0].replace(/([a-z])([A-Z])/g,'$1_$2').toLowerCase();
  return /^[a-z][a-z0-9_]{0,31}$/.test(word)?word:null;
}
function stageError(step,op,thrown){
  const error=thrown instanceof Error?thrown:Error('OP_FAILED');
  if(error.failedOp===undefined){
    error.failedOp=op;
    error.errorKind=thrown instanceof Error&&KINDS.has(thrown.name)?thrown.name.replace(/([a-z])([A-Z])/g,'$1_$2').toUpperCase():'OTHER';
  }
  if(!error.failedStep)error.failedStep=step;
  if(!error.code)error.code='OP_FAILED';
  return error;
}
async function stage(step,op,run){try{return await run();}catch(error){throw stageError(step,op,error);}}

// After a passed bench test in `root`: the bench's machine file becomes the
// operator's, then the proof. Writes <evidence>/windows-tray.json. `deps`
// replaces the Windows parts in Linux tests only.
async function smokeWindowsTray({root,port,evidence},deps={}){
  const {platform=process.platform,build=buildConsoleProof,copyFile=fsp.copyFile,writeFile=fsp.writeFile,prove=proveTray,ops=windowsTrayOps}=deps;
  if(platform!=='win32')throw Error('Windows is required for the tray proof');
  await stage('TRAY_PREPARE','CONSOLE_PROOF_BUILD',()=>build());
  const config=path.join(root,'app','config','piraiders-app.json');
  await stage('TRAY_PREPARE','MACHINE_FILE_COPY',()=>copyFile(path.join(root,'app','bench-test','machine.json'),config,fs.constants.COPYFILE_EXCL));
  const record=await prove(ops({root,port}));
  const result={...record,claims:'hosted Windows CI only; demo data; no stadium PC, operator desktop, board or on-air claim'};
  await stage('TRAY_EVIDENCE','TRAY_RECORD_WRITE',()=>writeFile(path.join(evidence,'windows-tray.json'),JSON.stringify(result,null,2)+'\n',{flag:'wx'}));
  return result;
}

module.exports={smokeWindowsTray,windowsTrayOps,trayTree,shortcutTarget,stageError,fixedSyscall};
