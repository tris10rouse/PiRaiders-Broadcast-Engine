'use strict';
// Issue #266: Stop All on the real SPX rundown page, watched as a renderer would see it.
// ADR: docs/adr/stop-all.md
const {test,before,after}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs/promises');
const path=require('node:path');
const net=require('node:net');
const {chromium}=require('playwright');
const {fixture}=require('../fixtures/game-day-spx.cjs');
let browser;
before(async()=>{browser=await chromium.launch({headless:true,...(process.env.PIRAIDERS_BROWSER_EXECUTABLE?{executablePath:process.env.PIRAIDERS_BROWSER_EXECUTABLE}:{}),args:['--no-sandbox']});});
after(()=>browser?.close());
const row=(index,over={})=>({description:'Synthetic '+index,playserver:'-',playchannel:'1',playlayer:'1',webplayout:String(index%5+1),out:'manual',steps:'1',dataformat:'json',uicolor:'1',onair:index<5?'true':'false',
 DataFields:[{field:'f0',ftype:'textfield',title:'Text',value:'Bench '+index}],relpath:'/bench/'+index+'.html',itemID:String(1000+index),...over});
async function open(t,templates,more={},options={}){
 const f=await fixture(t,options),context=await browser.newContext({viewport:{width:1440,height:1000}});t.after(()=>context.close());
 const file=path.join(f.appRoot,'DATAROOT','Bench','data','Run.json');await fs.writeFile(file,JSON.stringify({...more,templates}));
 const watcher=await context.newPage();await watcher.goto(f.origin+'/shows');
 await watcher.evaluate(()=>new Promise(resolve=>{window.heard=[];const socket=window.io();socket.on('SPXMessage2Client',value=>{if(/^(?:play|stop)Template$/.test(value.spxcmd))window.heard.push({cmd:value.spxcmd,layer:value.webplayout,at:performance.now()});});socket.on('connect',resolve);}));
 const page=await context.newPage(),requests=[];page.on('request',value=>{if(value.method()==='POST'&&value.url().includes('/gc/'))requests.push(new URL(value.url()).pathname);});
 await page.goto(f.origin+'/gc/Bench/Run');assert.equal(await page.locator('.itemrow').count(),templates.length);
 const heard=count=>watcher.waitForFunction(value=>window.heard.length>=value,count,{timeout:10000}).then(()=>watcher.waitForTimeout(300)).then(()=>watcher.evaluate(()=>window.heard));
 const onAir=async()=>{for(let i=0;i<40;i++){try{const list=JSON.parse(await fs.readFile(file,'utf8')).templates.filter(value=>value.onair==='true').map(value=>value.itemID);if(!list.length||i===39)return list;}catch{}await watcher.waitForTimeout(50);}};
 return{f,context,page,watcher,requests,heard,onAir,file};
}

test('Stop All on 101 rows: one request, one stop for each layer and all together, and every row off',{timeout:60000},async t=>{
 const {page,requests,heard,onAir}=await open(t,Array.from({length:101},(_,i)=>row(i)));
 const spent=await page.evaluate(()=>{const from=performance.now();window.stopAll();return performance.now()-from;});
 const list=await heard(5);t.diagnostic('101 rows: page '+Math.round(spent)+' ms, first to last stop '+Math.round(list.at(-1).at-list[0].at)+' ms, stops '+list.length);
 assert.deepEqual(list.map(value=>value.cmd+' '+value.layer),['stopTemplate 1','stopTemplate 2','stopTemplate 3','stopTemplate 4','stopTemplate 5']);
 assert.ok(list.at(-1).at-list[0].at<1000,'the stops come together');assert.deepEqual(requests,['/gc/stopAll']);
 assert.equal(await page.locator('.itemrow[data-spx-onair=true]').count(),0);assert.deepEqual(await onAir(),[]);
 // It says what was sent, never that an output is black.
 assert.equal(await page.locator('#statusbar').innerText(),'Stop sent for 101 items.');
});

test('Escape on a short rundown whose rows share a layer sends one stop, and a Play after it stays on',{timeout:60000},async t=>{
 const {page,heard,file}=await open(t,[row(0,{webplayout:'3'}),row(1,{webplayout:'3'}),row(2,{webplayout:'3',out:'none'})]);
 await page.keyboard.press('Escape');await page.evaluate(()=>window.playItem(document.querySelectorAll('.itemrow')[1],'play'));
 const list=await heard(2);assert.deepEqual(list.map(value=>value.cmd+' '+value.layer),['stopTemplate 3','playTemplate 3']);
 assert.equal(await page.locator('.itemrow').nth(1).getAttribute('data-spx-onair'),'true');
 // The two saves of the rundown file come one after the other: it is whole, and says what is on air.
 assert.deepEqual(JSON.parse(await fs.readFile(file,'utf8')).templates.map(value=>value.onair),['false','true','false']);
});

test('closing the page right after Stop All loses no stop',{timeout:60000},async t=>{
 const {page,heard,onAir}=await open(t,Array.from({length:30},(_,i)=>row(i)));
 await Promise.all([page.waitForRequest('**/gc/stopAll'),page.evaluate(()=>window.stopAll())]);await page.close();
 assert.deepEqual((await heard(5)).map(value=>value.cmd+value.layer).sort(),['stopTemplate1','stopTemplate2','stopTemplate3','stopTemplate4','stopTemplate5']);assert.deepEqual(await onAir(),[]);
});

test('Stop All ends a row’s auto-out: the same row played again is not stopped by the old timer',{timeout:60000},async t=>{
 const {page,heard}=await open(t,[row(0,{out:'3000'}),row(1)]);
 await page.evaluate(()=>{const first=document.querySelector('.itemrow');window.playItem(first,'play');window.stopAll();first.querySelector('[name="RundownItem[out]"]').value='manual';});
 await heard(3);await page.evaluate(()=>window.playItem(document.querySelector('.itemrow'),'play'));await page.waitForTimeout(3300);
 assert.equal(await page.locator('.itemrow').first().getAttribute('data-spx-onair'),'true');assert.equal((await heard(4)).at(-1).cmd,'playTemplate');
});

for(const emptied of [false,true])test('a copy of the rundown opened later, with the same ids, is never mistaken for it'+(emptied?', also when a Continue brought it into memory':''),{timeout:60000},async t=>{
 const {f,page,context,heard,file}=await open(t,[row(0),row(1,{description:'Mine'})]);
 const copy=path.join(path.dirname(file),'Copy.json');await fs.writeFile(copy,JSON.stringify({templates:[row(0,{webplayout:'4',onair:'false'}),row(3)]}));
 const second=await context.newPage();await second.goto(f.origin+'/gc/Bench/Copy');
 if(emptied){
  // Deleting any rundown empties the memory; the Continue reads the copy again.
  const old=path.join(path.dirname(file),'Old.json');await fs.writeFile(old,'{}');await f.request('/show/Bench/Old',{method:'DELETE'});for(let i=0;i<100&&await fs.stat(old).then(()=>true,()=>false);i++)await second.waitForTimeout(20);await second.waitForTimeout(100);
  await f.request('/gc/playout',{method:'POST',json:{datafile:copy,epoch:'1003',command:'next'}});
 }
 await page.evaluate(()=>window.stopAll());await page.locator('#statusbar').getByText('Stop sent for 2 items.',{exact:true}).waitFor();
 assert.deepEqual((await heard(2)).map(value=>value.cmd+value.layer),['stopTemplate1','stopTemplate2']);
 assert.deepEqual(JSON.parse(await fs.readFile(file,'utf8')).templates.map(value=>value.description+' '+value.onair),['Synthetic 0 false','Mine false']);
 assert.equal(JSON.parse(await fs.readFile(copy,'utf8')).templates[1].onair,'true');
});

test('CasparCG gets one STOP for each of its layers, however many there are, and no layer waits for another',{timeout:60000},async t=>{
 const lines=[],sockets=[],server=net.createServer(socket=>{sockets.push(socket);socket.on('error',()=>{});socket.on('data',data=>{for(const line of String(data).split('\r\n'))if(line)lines.push({line,at:Date.now()});});});
 await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));t.after(()=>{for(const socket of sockets)socket.destroy();server.close();});
 const {page,heard}=await open(t,Array.from({length:80},(_,i)=>row(i,{playserver:'BENCH',playlayer:String(i%40+1),webplayout:i?'-':'2'})),{},{casparServers:[{name:'BENCH',host:'127.0.0.1',port:server.address().port}]});
 await page.evaluate(()=>window.stopAll());assert.equal((await heard(1)).length,1);
 const stops=lines.filter(({line})=>/STOP/.test(line));assert.deepEqual(stops.map(({line})=>line),Array.from({length:40},(_,i)=>'CG 1-'+(i+1)+' STOP 1'));
 assert.ok(stops.at(-1).at-stops[0].at<1000,'40 layers are not spaced out');
});

test('a request that fails is said on the page',{timeout:60000},async t=>{
 const {page}=await open(t,[row(0)]);await page.route('**/gc/stopAll',route=>route.abort());
 await page.evaluate(()=>window.stopAll());await page.locator('#statusbar').getByText('SPX server connection error',{exact:true}).waitFor();
});

test('each row’s own on-stop call still comes, with its own row, one after the other',{timeout:60000},async t=>{
 const {page}=await open(t,Array.from({length:6},(_,i)=>row(i,i%2?{function_onStop:'benchStopped | word | 100 | f0'}:{})));
 await page.evaluate(()=>{window.calls=[];window.benchStopped=([word,value,id])=>window.calls.push({word,value,id,at:performance.now()});window.stopAll();});
 await page.waitForFunction(()=>window.calls.length===3);const calls=await page.evaluate(()=>window.calls);
 assert.deepEqual(calls.map(({word,value,id})=>[word,value,id]),[['word','Bench 1','1001'],['word','Bench 3','1003'],['word','Bench 5','1005']]);
 assert.ok(calls[2].at-calls[0].at>=60,'they stay apart');
});

test('a row that another page removed is said and the others stop; another rundown is read from its file',{timeout:60000},async t=>{
 const {f,page,heard,watcher,file}=await open(t,[row(0),row(1)]);
 const other=path.join(f.appRoot,'DATAROOT','Bench','data','Other.json');await fs.writeFile(other,JSON.stringify({templates:[row(3,{onair:'true'})]}));
 await page.evaluate(()=>window.stopAll());await heard(2);
 const send=json=>f.request('/gc/stopAll',{method:'POST',json});
 // Still the rundown in memory, although one id is gone: a Play afterwards does not bring the stopped rows back on air.
 let answer=await send({datafile:file,items:['1000','1001','999']});assert.equal(answer.status,500);assert.match(answer.text,/not in the rundown: 1\. The others were sent a stop$/);await heard(4);
 await page.evaluate(()=>window.playItem(document.querySelectorAll('.itemrow')[1],'play'));await heard(5);assert.deepEqual(JSON.parse(await fs.readFile(file,'utf8')).templates.map(value=>value.onair),['false','true']);
 answer=await send({datafile:other,items:['1003']});assert.equal(answer.status,200);assert.equal(answer.text,'Stop sent for 1 item.');
 assert.equal((await heard(6)).at(-1).layer,'4');assert.equal(JSON.parse(await fs.readFile(other,'utf8')).templates[0].onair,'false');
 answer=await send({datafile:other,items:['1003','77']});assert.equal(answer.status,500);assert.match(answer.text,/not in the rundown: 1\./);assert.equal((await heard(7)).length,7);
 for(const json of [{datafile:other,items:['77']},{datafile:other},{items:['1003']},{datafile:other+'x',items:['1003']}])assert.equal((await send(json)).status,500);
 await watcher.waitForTimeout(200);assert.equal((await heard(7)).length,7);
 assert.equal((await send({datafile:'a\0b',items:['1000']})).status,400);assert.equal((await heard(7)).length,7);
 // The rundown that the page has open is still the one in memory.
 await page.evaluate(()=>window.playItem(document.querySelectorAll('.itemrow')[1],'play'));assert.equal((await heard(8)).at(-1).cmd,'playTemplate');
});

for(const [name,format,folder,ending] of [['SPX HTML','SPX','html','.html'],['OGraf','OGRAF','ograf','.ograf.json']])
 test('the real renderer stops every '+name+' graphic once',{timeout:60000},async t=>{
  const pack='/softpix/'+folder+'/Template_Pack_1.4.0/',graphic=(index,layer,file)=>row(index,{webplayout:layer,relpath:pack+file+ending,ografProps:{id:'bench-'+file.toLowerCase().replace('_','-'),version:'1',graphicPath:pack+file+'.mjs'}});
  const {f,context,page}=await open(t,[graphic(0,'3','NAME_LEFT'),graphic(1,'4','INFO_RIGHT'),graphic(2,'4','INFO_LEFT')],{projectFormat:format});
  const screen=await context.newPage();await screen.goto(f.origin+'/renderer');await screen.waitForTimeout(500);
  await page.evaluate(()=>{const rows=document.querySelectorAll('.itemrow');window.playItem(rows[0],'play');window.playItem(rows[1],'play');});
  // Count what reaches each graphic itself.
  await screen.waitForFunction(ograf=>[3,4].every(layer=>ograf?typeof graphicInstances['div'+layer]?.stopAction==='function':typeof document.getElementById('layer'+layer)?.contentWindow?.stop==='function'&&document.getElementById('layer'+layer).contentWindow.location.href!=='about:blank'&&typeof document.getElementById('layer'+layer).contentWindow.play==='function'),format==='OGRAF',{timeout:15000});
  await screen.waitForTimeout(500);
  await screen.evaluate(ograf=>{window.stops=[];for(const layer of [3,4]){const [owner,key]=ograf?[graphicInstances['div'+layer],'stopAction']:[document.getElementById('layer'+layer).contentWindow,'stop'],real=owner[key];owner[key]=function(...args){window.stops.push(layer);return real.apply(this,args);};}},format==='OGRAF');
  await page.evaluate(()=>window.stopAll());await screen.waitForFunction(()=>window.stops.length>=2);await screen.waitForTimeout(300);
  assert.deepEqual((await screen.evaluate(()=>window.stops)).sort(),[3,4]);
 });
