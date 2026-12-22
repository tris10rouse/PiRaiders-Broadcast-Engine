#!/usr/bin/env node
'use strict';
// Issue #353: a made-up 3D (WebGL) graphic on an output's own page in the real CasparCG, with the browser's 3D off and on.
// Disposable and off-air: no NDI, and no graphics card, so it says nothing about how fast a real one draws.
// ADR: docs/adr/graphics.md
const assert=require('node:assert/strict'),fs=require('node:fs/promises'),path=require('node:path'),net=require('node:net');
const {spawn}=require('node:child_process'),{setTimeout:wait}=require('node:timers/promises'),{PNG}=require('pngjs');
const {JOB_HOST}=require('./lib/windows-job-process.cjs');
const {stageSnapshot}=require('./lib/media-snapshot.cjs');
const {createPresentationHost}=require('./lib/presentation-host.cjs');
const {createGraphicsStore}=require('./lib/graphics-store.cjs');
const {graphicPart}=require('./lib/graphics-media.cjs');
const {configuration,checkPixels,command}=require('./smoke-caspar-windows.cjs');
const {pack,sha,manifest}=require('../tests/fixtures/graphics-packages.cjs');
const RED=[240,20,20],GREEN=[0,170,0],BLACK=[0,0,0];
const SCRIPT=`export default class extends HTMLElement {
  async load() {
    const canvas = document.createElement('canvas'); canvas.width = innerWidth; canvas.height = innerHeight; canvas.style.cssText = 'position:absolute;inset:0;width:100%;height:100%';
    this.gl = canvas.getContext('webgl2') || canvas.getContext('webgl'); if (!this.gl) throw Error('no 3D'); this.append(canvas);
    const draw = () => { if (!this.isConnected) return; this.gl.clearColor(0, 170 / 255, 0, 1); this.gl.clear(this.gl.COLOR_BUFFER_BIT); requestAnimationFrame(draw); }; requestAnimationFrame(draw);
  }
  async playAction() {} async updateAction() {} async stopAction() {} async customAction() {} async dispose() {}
}`;
// Too heavy to be drawn in time without a graphics card, while its script takes no time at all.
const HEAVY=SCRIPT.replace(/    const draw = [^\n]*\n/,`    const gl = this.gl, program = gl.createProgram();
    for (const [type, text] of [[gl.VERTEX_SHADER, 'attribute vec2 p; void main() { gl_Position = vec4(p, 0., 1.); }'], [gl.FRAGMENT_SHADER, 'precision highp float; uniform float t; void main() { float a = t + gl_FragCoord.x * .001; for (int i = 0; i < 150; i++) a = fract(sin(a) * 1.7 + .3); gl_FragColor = vec4(0., a * .01, 1., 1.); }']]) { const shader = gl.createShader(type); gl.shaderSource(shader, text); gl.compileShader(shader); gl.attachShader(program, shader); }
    gl.bindAttribLocation(program, 0, 'p'); gl.linkProgram(program); gl.useProgram(program); gl.bindBuffer(gl.ARRAY_BUFFER, gl.createBuffer()); gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 3, -1, -1, 3]), gl.STATIC_DRAW); gl.enableVertexAttribArray(0); gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);
    const at = gl.getUniformLocation(program, 't'); let n = 0; const draw = () => { if (!this.isConnected) return; gl.uniform1f(at, n++); gl.drawArrays(gl.TRIANGLES, 0, 3); requestAnimationFrame(draw); }; requestAnimationFrame(draw);\n`);
async function until(check,label,ms){const end=Date.now()+ms;while(Date.now()<end){if(await check())return;await wait(100);}throw Error(label);}
async function freePort(){const server=net.createServer();await new Promise((r,j)=>server.listen(0,'127.0.0.1',r).once('error',j));const {port}=server.address();await new Promise(r=>server.close(r));return port;}
async function proof(html3d,{bin,root,evidence}){
  const port=await freePort(),name=html3d?'on':'off',config=path.join(bin,'piraiders-3d-'+name+'.config');
  for(const folder of ['media','log','data','template'])await fs.mkdir(path.join(bin,folder),{recursive:true});
  await fs.writeFile(config,configuration(port,{html3d}));
  const work=path.join(root,'3d-'+name),source=path.join(work,'source');await fs.mkdir(source,{recursive:true});
  const png=new PNG({width:160,height:90});for(let i=0;i<png.data.length;i+=4)png.data.set([...RED,255],i);await fs.writeFile(path.join(source,'0.png'),PNG.sync.write(png));
  const {snapshotDir}=await stageSnapshot({sourceDir:source,cacheDir:path.join(work,'cache'),quietMs:0});
  const store=createGraphicsStore({root:path.join(work,'graphics')}),parts=[];
  for(const [n,own] of [{files:{'graphic.mjs':SCRIPT}},{manifest:manifest({id:'synthetic-heavy'}),files:{'graphic.mjs':HEAVY}}].entries()){const bytes=pack(own);parts.push(graphicPart({item:'item-'+n,graphic:await store.put(sha(bytes),bytes,{active(){}}),data:{}}));}
  const host=await createPresentationHost({snapshotDir:[snapshotDir,...parts],controllerOptions:{mode:'manual'}});
  const child=spawn(JOB_HOST,[path.join(bin,'casparcg.exe'),config,'--log-severity=disable','--disable-logging','--user-data-dir=browser-3d-'+name],{cwd:bin,
    env:{...process.env,GALLIUM_DRIVER:'llvmpipe',LIBGL_ALWAYS_SOFTWARE:'1',MESA_GL_VERSION_OVERRIDE:'4.5COMPAT'},windowsHide:true,shell:false,stdio:['pipe','ignore','ignore']});
  child.stdin.on('error',()=>{});const exited=new Promise(resolve=>{child.once('exit',resolve);child.once('error',resolve);});let shots=0;
  async function shows(rgb){
    let last;
    for(let n=0;n<8;n++){
      const stem='piraiders-3d-'+name+'-'+shots++,file=path.join(bin,'media',stem+'.png');await command(port,'ADD 1 IMAGE "'+stem+'"');
      try{await until(async()=>{try{checkPixels(await fs.readFile(file),rgb);return true;}catch(error){last=error;return false;}},'PIXELS',3000);await fs.copyFile(file,path.join(evidence,stem+'.png'));return true;}catch{await fs.copyFile(file,path.join(evidence,stem+'-other.png')).catch(()=>{});}
    }
    return last?false:null;
  }
  try{
    await until(()=>command(port,'VERSION',{prefix:'201 ',timeoutMs:1000}).then(()=>true,()=>false),'CASPAR_STARTUP',60000);
    await command(port,'PLAY 1-10 [HTML] "'+host.getProgramURL()+'"');
    await until(()=>host.snapshot().renderer.ready,'PAGE_READY',60000);
    const press=async action=>{const at=Date.now(),answer=await host.dispatch(action);return{ok:answer.ok,code:answer.code??null,ms:Date.now()-at};};
    const record={html3d,launch:await press('launch'),picture:await shows(RED),graphic:await press('next')};
    record.after=await shows(record.graphic.ok?GREEN:RED);if(html3d){record.heavy=await press('next');record.afterHeavy=await shows(GREEN);}
    record.pageKept=host.snapshot().renderer.ready;
    record.stop=await press('stop');record.black=await shows(BLACK);
    return record;
  }finally{await host.close();child.stdin.end();await Promise.race([exited,wait(15000)]);}
}
async function main(){
  if(process.platform!=='win32')throw Error('WINDOWS_REQUIRED');
  const root=path.resolve(process.argv[2]||path.join('build','caspar-proof-tools')),evidence=path.resolve('build','caspar-proof-evidence','3d');
  await fs.mkdir(evidence,{recursive:true});
  const {casparDirectory:bin}=JSON.parse(await fs.readFile(path.join(root,'tools.json'),'utf8')),records=[];
  for(const html3d of [false,true]){const record=await proof(html3d,{bin,root,evidence});records.push(record);console.log(JSON.stringify(record));}
  await fs.writeFile(path.join(evidence,'result.json'),JSON.stringify({graphicsCard:false,records},null,2));
  const [off,on]=records;
  for(const record of records)assert.ok(record.launch.ok&&record.picture&&record.after&&record.pageKept&&record.stop.ok&&record.black,'OUTPUT_LOST');
  assert.deepEqual([off.graphic.ok,off.graphic.code],[false,'GRAPHIC_NEEDS_3D']);
  assert.equal(on.graphic.ok,true,'3D_NOT_DRAWN');
  assert.deepEqual([on.heavy.ok,on.heavy.code,on.afterHeavy],[false,'GRAPHIC_TOO_SLOW',true],'HEAVY_NOT_REFUSED');
}
if(require.main===module)main().then(()=>process.exit(0),error=>{console.error(/^[A-Z0-9_]{1,64}$/.test(error.message)?error.message:'CASPAR_3D_PROOF_FAILED '+(error.code||''));process.exit(1);});
module.exports={proof};
