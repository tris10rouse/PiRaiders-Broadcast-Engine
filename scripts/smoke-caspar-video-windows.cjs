#!/usr/bin/env node
'use strict';
// First look at how the real CasparCG plays a clip. Made-up clips, off-air.
const fs=require('node:fs/promises'),path=require('node:path'),net=require('node:net');
const {spawn}=require('node:child_process'),{setTimeout:wait}=require('node:timers/promises');
const {JOB_HOST}=require('./lib/windows-job-process.cjs'),{configuration}=require('./smoke-caspar-windows.cjs');
async function freePort(){const server=net.createServer();await new Promise((r,j)=>server.listen(0,'127.0.0.1',r).once('error',j));const {port}=server.address();await new Promise(r=>server.close(r));return port;}
function ask(port,value,ms=15000){return new Promise(resolve=>{const socket=net.createConnection({host:'127.0.0.1',port});let text='',timer=setTimeout(()=>done('TIMEOUT'),ms),idle;const at=Date.now();
  const done=code=>{clearTimeout(timer);clearTimeout(idle);socket.destroy();resolve({say:value.slice(0,120),ms:Date.now()-at,answer:code||text.slice(0,2500)});};
  socket.on('error',()=>done('UNAVAILABLE'));socket.on('connect',()=>socket.write(value+'\r\n'));socket.on('data',chunk=>{text+=chunk;clearTimeout(idle);idle=setTimeout(()=>done(),/^(INFO|201)/.test(text)||value.startsWith('INFO')?400:0);});});}
async function main(){
  const root=path.resolve(path.join('build','caspar-proof-tools')),evidence=path.resolve('build','caspar-proof-evidence','video');await fs.mkdir(evidence,{recursive:true});
  const {casparDirectory:bin}=JSON.parse(await fs.readFile(path.join(root,'tools.json'),'utf8')),port=await freePort(),config=path.join(bin,'piraiders-video.config');
  for(const folder of ['media','log','data','template'])await fs.mkdir(path.join(bin,folder),{recursive:true});
  await fs.writeFile(config,configuration(port));
  const clips=path.resolve('tests','fixtures','videos');for(const name of await fs.readdir(clips))await fs.copyFile(path.join(clips,name),path.join(bin,'media','v-'+name));
  const child=spawn(JOB_HOST,[path.join(bin,'casparcg.exe'),config,'--user-data-dir=browser-video'],{cwd:bin,env:{...process.env,GALLIUM_DRIVER:'llvmpipe',LIBGL_ALWAYS_SOFTWARE:'1',MESA_GL_VERSION_OVERRIDE:'4.5COMPAT'},windowsHide:true,shell:false,stdio:['pipe','pipe','pipe']});
  let out='';for(const stream of [child.stdout,child.stderr])stream.on('data',chunk=>{if(out.length<400000)out+=chunk;});
  child.stdin.on('error',()=>{});const log=[],say=async(value,ms)=>{const r=await ask(port,value,ms);log.push(r);console.log(JSON.stringify(r));return r;};
  try{
    for(let n=0;n<120;n++){if((await ask(port,'VERSION',1000)).answer.startsWith('201'))break;await wait(500);}
    await say('PLAY 1-10 #FF808080');
    const ways=['-codec:v libx264 -preset:v ultrafast -crf:v 20 -codec:a pcm_s16le','-codec:v libx264 -preset fast -crf 23','-codec:v mpeg4 -codec:a pcm_s16le','-vcodec libx264 -acodec aac',''];let how='';
    for(const [n,way] of ways.entries()){await say('ADD 1-700 FILE "try-'+n+'.mov" '+way);await wait(1500);const r=await say('REMOVE 1-700');if(r.answer.startsWith('202')){how=way;break;}}
    for(const name of ['h264','h264-60','silent','square','hevc','prores','ten-bit','big','cut','nothing']){
      const ext=name==='prores'?'.mov':'.mp4',rec='rec-'+name+'.mov';
      await say('ADD 1-700 FILE "'+rec+'" '+how);
      await wait(500);
      const loaded=await say('LOADBG 1-20 "v-'+name+(name==='nothing'?'':ext)+'"');
      if(!/^4|^5/.test(loaded.answer)){await wait(name==='hevc'?1:200);await say('PLAY 1-20');await wait(1500);await say('INFO 1-20');await wait(3000);await say('CLEAR 1-20');}
      await wait(500);await say('REMOVE 1-700');await wait(500);
    }
    await say('ADD 1-700 FILE "rec-more.mov" '+how);
    // Loop, quiet, fitted, one clip after another, and one straight over another.
    await say('LOADBG 1-20 "v-h264.mp4" LOOP');await wait(200);await say('MIXER 1-20 VOLUME 0');await say('PLAY 1-20');await wait(4500);
    await say('LOADBG 1-20 "v-square.mp4"');await wait(200);await say('MIXER 1-20 FILL 0.21875 0 0.5625 1');await say('MIXER 1-20 VOLUME 1');await say('PLAY 1-20');await wait(1500);
    await say('LOADBG 1-20 "v-cut.mp4"');await say('LOADBG 1-20 EMPTY');await wait(500);await say('PLAY 1-20');await wait(500);
    await say('LOADBG 1-21 "v-h264.mp4"');await wait(300);await say('LOADBG 1-21 EMPTY');await say('CLEAR 1-21');await say('INFO 1');
    await say('MIXER 1-20 CLEAR');await say('REMOVE 1-700');
    for(const n of await fs.readdir(path.join(bin,'media')))if(/^(rec|try)-/.test(n))await fs.copyFile(path.join(bin,'media',n),path.join(evidence,n));
  }finally{await fs.writeFile(path.join(evidence,'out.txt'),out);await fs.writeFile(path.join(evidence,'log.json'),JSON.stringify(log,null,1));child.stdin.end();await wait(3000);}
}
main().then(()=>process.exit(0),error=>{console.error(error);process.exit(1);});
