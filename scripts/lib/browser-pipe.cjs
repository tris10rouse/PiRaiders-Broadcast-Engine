'use strict';
// A browser of this PC, started by the Engine and spoken to over two pipes only it holds: no port is opened, and the
// browser ends by itself when the Engine does. ADR: docs/adr/weather-delay.md
const {spawn}=require('node:child_process');
const {EventEmitter}=require('node:events');
const fs=require('node:fs');
const path=require('node:path');
const MAX_MESSAGE=64*1024*1024;
function failure(code){return Object.assign(Error(code),{code});}
function findBrowser({env=process.env,platform=process.platform,exists=fs.existsSync}={}){
  if(platform!=='win32')return null;
  const roots=[env['ProgramFiles(x86)'],env.ProgramFiles,env.LOCALAPPDATA].filter(Boolean);
  for(const file of [['Microsoft','Edge','Application','msedge.exe'],['Google','Chrome','Application','chrome.exe']])
    for(const root of roots){const full=path.win32.join(root,...file);if(exists(full))return full;}
  return null;
}
function openBrowser({executable,profile,address,args=[],start=spawn}){
  const child=start(executable,['--remote-debugging-pipe','--user-data-dir='+profile,'--no-first-run','--no-default-browser-check','--do-not-de-elevate',
    '--disable-background-timer-throttling','--disable-backgrounding-occluded-windows','--disable-renderer-backgrounding','--disable-features=CalculateNativeWinOcclusion',
    '--window-size=1280,900',...args,address],{stdio:['ignore','ignore','ignore','pipe','pipe'],windowsHide:false});
  const events=new EventEmitter(),waiting=new Map(),input=child.stdio[3],output=child.stdio[4];let serial=0,closed=false,chunks=[],size=0;
  function end(){
    if(closed)return;closed=true;for(const {reject,timer} of waiting.values()){clearTimeout(timer);reject(failure('BROWSER_CLOSED'));}waiting.clear();
    // On Windows a helper of the browser can hold its end open after the browser is gone, so this end is let go of too.
    for(const pipe of [input,output])try{pipe.destroy();}catch{}
    events.emit('closed');
  }
  child.on('error',end);child.on('exit',end);input.on('error',end);output.on('error',end);output.on('close',end);
  function message(bytes){
    let value;try{value=JSON.parse(bytes.toString('utf8'));}catch{return;}
    const wait=waiting.get(value.id);
    if(wait){waiting.delete(value.id);clearTimeout(wait.timer);if(value.error)wait.reject(failure('BROWSER_REFUSED'));else wait.resolve(value.result);}
    else if(value.method)events.emit('event',value);
  }
  output.on('data',data=>{
    let from=0,at;
    while((at=data.indexOf(0,from))>=0){chunks.push(data.subarray(from,at));const whole=Buffer.concat(chunks);chunks=[];size=0;from=at+1;message(whole);}
    if(from<data.length){chunks.push(data.subarray(from));size+=data.length-from;if(size>MAX_MESSAGE)close();}
  });
  function send(method,params={},sessionId,timeoutMs=4000){
    if(closed)return Promise.reject(failure('BROWSER_CLOSED'));
    const id=++serial;
    return new Promise((resolve,reject)=>{
      const timer=setTimeout(()=>{waiting.delete(id);reject(failure('BROWSER_SILENT'));},timeoutMs);
      waiting.set(id,{resolve,reject,timer});input.write(JSON.stringify({id,method,params,...(sessionId?{sessionId}:{})})+'\0');
    });
  }
  async function close(){
    if(closed)return;
    const gone=new Promise(resolve=>child.once('exit',resolve));
    await send('Browser.close').catch(()=>{});
    const timer=setTimeout(()=>{try{child.kill();}catch{}},3000);
    await Promise.race([gone,new Promise(resolve=>setTimeout(resolve,5000).unref?.())]);clearTimeout(timer);end();
  }
  return Object.freeze({send,on:(name,listener)=>events.on(name,listener),close,isClosed:()=>closed});
}
module.exports={findBrowser,openBrowser};
