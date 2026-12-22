'use strict';
// The renderer page's address for school logos: only <TEAMCODE>.png, no listing, a plain not found otherwise.
const test=require('node:test');
const assert=require('node:assert/strict');
const http=require('node:http');
const express=require('express');
const {createLogoHandler,LOGO_ADDRESS}=require('../scripts/lib/school-logos.cjs');
const {diagnose}=require('../scripts/lib/game-day-diagnostics.cjs');
const {fixture:spxFixture}=require('./fixtures/game-day-spx.cjs');

async function serve(t,read){
 const app=express();app.use(createLogoHandler(read));app.use((req,res)=>res.status(200).send('next'));
 const server=await new Promise(resolve=>{const s=app.listen(0,'127.0.0.1',()=>resolve(s));});t.after(()=>new Promise(resolve=>server.close(resolve)));
 return(path,{method='GET',headers={}}={})=>new Promise((resolve,reject)=>{const req=http.request({host:'127.0.0.1',port:server.address().port,path,method,headers,agent:false},res=>{
  const parts=[];res.on('data',p=>parts.push(p));res.on('end',()=>resolve({status:res.statusCode,headers:res.headers,body:Buffer.concat(parts)}));});req.on('error',reject);req.end();});
}
test('the logo address serves a team code\'s PNG and nothing else',async t=>{
 const bytes=Buffer.from('made-up picture'),asked=[];
 const get=await serve(t,async code=>{asked.push(code);if(code==='CCC')throw Error('C:\\private');return code==='AAA'?{bytes,md5:'0'.repeat(32)}:null;});
 const ok=await get(LOGO_ADDRESS+'AAA.png?v=2');
 assert.equal(ok.status,200);assert.deepEqual(ok.body,bytes);assert.equal(ok.headers['content-type'],'image/png');
 assert.equal(ok.headers['cache-control'],'no-cache');assert.equal(ok.headers['x-content-type-options'],'nosniff');
 assert.equal((await get(LOGO_ADDRESS+'AAA.png',{headers:{'If-None-Match':ok.headers.etag}})).status,304);
 assert.equal((await get(LOGO_ADDRESS+'AAA.png',{method:'HEAD'})).status,200);
 asked.length=0;
 for(const name of ['','aaa.png','AAA.PNG','AAA','AAA.jpg','AAA.png.courier-old','AAA-girls.png','ABCDEFGHIJKLM.png','%41AA.png','..%2Fondisk.json','../ondisk.json','AAA.png/','x/AAA.png']){
  const r=await get(LOGO_ADDRESS+name);assert.equal(r.status,404,name);assert.equal(r.body.toString(),'LOGO_NOT_FOUND',name);
 }
 assert.equal((await get(LOGO_ADDRESS.slice(0,-1))).status,404);
 assert.deepEqual(asked,[],'none of those names reaches the folder');
 for(const code of ['BBB','CCC']){const r=await get(LOGO_ADDRESS+code+'.png');assert.equal(r.status,404);assert.equal(r.body.toString(),'LOGO_NOT_FOUND');assert.equal(r.headers['cache-control'],'no-store');}
 assert.equal((await get(LOGO_ADDRESS+'AAA.png',{method:'POST'})).status,405);
 assert.equal((await get('/elsewhere')).body.toString(),'next');
});
test('diagnostics name the missing team codes, and anything malformed is dropped',async()=>{
 const base={status:()=>null,catalogState:()=>null},of=async state=>JSON.parse(JSON.stringify((await diagnose({source:{...base,courier:{logoState:async()=>state}}})).logos));
 const good={state:'missing',code:'LOGO_MISSING',missingCount:1,missing:['BBB']};
 assert.deepEqual(await of(good),good);
 for(const bad of [null,{...good,missing:['C:\\private']},{...good,state:'fine'},{...good,code:'a path'},{...good,missingCount:0}])
  assert.deepEqual(await of(bad),{state:'unknown',code:'STATE_UNAVAILABLE',missingCount:null,missing:[]});
 assert.equal((await diagnose({source:{...base,courier:null}})).logos.state,'not-used');
 assert.equal((await diagnose({})).logos.state,'not-used');
});
test('actual SPX, Game Day mode: the address is mounted, behind the same computer and login rules as the renderer page',{timeout:60000},async t=>{
 const f=await spxFixture(t,{auth:true,remoteAddresses:['127.0.0.2']});
 const r=await f.request(LOGO_ADDRESS+'AAA.png');assert.equal(r.status,404);assert.equal(r.text,'LOGO_NOT_FOUND');
 const listed=await f.request(LOGO_ADDRESS+'AAA.png',{localAddress:'127.0.0.2'});assert.equal(listed.status,401,'listed, not signed in');
 const other=await f.request(LOGO_ADDRESS+'AAA.png',{localAddress:'127.0.0.3'});assert.equal(other.status,403);assert.deepEqual(other.value,{ok:false,code:'LOCAL_ONLY'});
});
test('the Game Day adapter reads logos through its source service\'s courier module, or finds none',async t=>{
 const {createGameDayWeb}=require('../scripts/lib/game-day-web.cjs');
 const service=courier=>({...Object.fromEntries(['refreshCatalog','catalogState','catalogEventsPage','catalogSelectionsPage','reviewSelection','confirmSelection','revokeSelection','status','close'].map(name=>[name,()=>({})])),courier});
 for(const [courier,status] of [[{readLogo:async()=>({bytes:Buffer.from('x'),md5:'1'.repeat(32)})},200],[null,404]]){
  const app=express();app.use(createGameDayWeb({port:1,appRoot:__dirname,sourceService:service(courier)}).logos);
  const server=await new Promise(resolve=>{const s=app.listen(0,'127.0.0.1',()=>resolve(s));});t.after(()=>new Promise(resolve=>server.close(resolve)));
  assert.equal((await fetch('http://127.0.0.1:'+server.address().port+LOGO_ADDRESS+'AAA.png')).status,status);
 }
});
