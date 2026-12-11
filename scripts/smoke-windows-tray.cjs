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
const fs=require('node:fs'),fsp=require('node:fs/promises'),path=require('node:path'),http=require('node:http'),net=require('node:net');
const {spawn,execFile}=require('node:child_process');
const {setTimeout:sleep}=require('node:timers/promises');
const {performance}=require('node:perf_hooks');
const {processTable,descendants}=require('./windows-process-evidence.cjs');
const {buildConsoleProof,output:CONSOLE_PROOF}=require('./build-console-proof.cjs');
const {proveTray}=require('./tray-proof.cjs');

const TRAY_TIMEOUT_MS=30000;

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

function windowsTrayOps({root,port}){
  const tray=path.join(root,'app','build','windows','PiRaiders.Tray.exe');
  const tree=async pid=>descendants(processTable(),pid).map(p=>({pid:p.ProcessId,parent:p.ParentProcessId,creation:p.CreationUtcTicks,image:path.win32.basename(p.ExecutablePath)}));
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
    now:()=>performance.now(),
    sleep:ms=>sleep(ms)
  };
}

// After a passed bench test in `root`: the bench's machine file becomes the
// operator's, then the proof. Writes <evidence>/windows-tray.json.
async function smokeWindowsTray({root,port,evidence}){
  if(process.platform!=='win32')throw Error('Windows is required for the tray proof');
  buildConsoleProof();
  const config=path.join(root,'app','config','piraiders-app.json');
  await fsp.copyFile(path.join(root,'app','bench-test','machine.json'),config,fs.constants.COPYFILE_EXCL);
  const record=await proveTray(windowsTrayOps({root,port}));
  const result={...record,claims:'hosted Windows CI only; demo data; no stadium PC, operator desktop, board or on-air claim'};
  await fsp.writeFile(path.join(evidence,'windows-tray.json'),JSON.stringify(result,null,2)+'\n',{flag:'wx'});
  return result;
}

module.exports={smokeWindowsTray,windowsTrayOps};
