'use strict';
// Issue #341: two rundowns open at once in the real SPX app. ADR: docs/adr/rundown-memory.md
const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs/promises');
const path=require('node:path');
const net=require('node:net');
const {fixture}=require('./fixtures/game-day-spx.cjs');
const row=(itemID,description,layer,over={})=>({description,playserver:'BENCH',playchannel:'1',playlayer:String(layer),webplayout:'-',out:'manual',steps:'2',dataformat:'json',uicolor:'1',onair:'false',
 DataFields:[{field:'f0',ftype:'textfield',title:'Text',value:description}],relpath:'/softpix/html/Template_Pack_1.4.0/NAME_LEFT.html',itemID,...over});
// A and its copy B: item 1 is in both, on other layers. The playout server's lines show which row was used.
async function open(t){
 const lines=[],sockets=[],server=net.createServer(socket=>{sockets.push(socket);socket.on('error',()=>{});socket.on('data',data=>lines.push(...String(data).split('\r\n').filter(Boolean)));});
 await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));t.after(()=>{for(const socket of sockets)socket.destroy();server.close();});
 const f=await fixture(t,{casparServers:[{name:'BENCH',host:'127.0.0.1',port:server.address().port}]}),folder=path.join(f.appRoot,'DATAROOT','Bench','data');
 const a=path.join(folder,'A.json'),b=path.join(folder,'B.json');
 await fs.writeFile(a,JSON.stringify({templates:[row('1','A1',11),row('2','A2',12)]}));await fs.writeFile(b,JSON.stringify({templates:[row('1','B1',21),row('3','B3',23)]}));
 const page=async name=>assert.equal((await f.request('/gc/Bench/'+name)).status,200);
 const press=(datafile,epoch,command,more={})=>f.request('/gc/playout',{method:'POST',json:{datafile,epoch,command,...more}});
 const rows=async file=>JSON.parse(await fs.readFile(file,'utf8')).templates.map(value=>value.description+(value.onair==='true'?' on':''));
 const last=async count=>{for(let i=0;i<100&&lines.length<count;i++)await new Promise(resolve=>setTimeout(resolve,20));assert.equal(lines.length,count,lines.join('\n'));return /^CG (\S+) (\S+)/.exec(lines.at(-1)).slice(1).join(' ');};
 return{f,a,b,folder,page,press,rows,last};
}

test('Play, Continue, Update and Stop go to the rundown that asked, and never change the other file',{timeout:60000},async t=>{
 const {a,b,page,press,rows,last}=await open(t);await page('A');await page('B');
 const copy=await fs.readFile(b,'utf8');let count=0;
 for(const [command,line] of [['play','1-11 ADD'],['next','1-11 NEXT'],['update','1-11 UPDATE']]){
  assert.equal((await press(a,'1',command,{fields:[]})).status,200,command);assert.equal(await last(++count),line);
 }
 assert.deepEqual(await rows(a),['A1 on','A2']);assert.equal(await fs.readFile(b,'utf8'),copy);
 // In turn: each keeps what it has on air.
 assert.equal((await press(b,'3','play')).status,200);assert.equal(await last(++count),'1-23 ADD');
 assert.equal((await press(a,'2','play')).status,200);assert.equal(await last(++count),'1-12 ADD');
 assert.deepEqual(await rows(a),['A1 on','A2 on']);assert.deepEqual(await rows(b),['B1','B3 on']);
 assert.equal((await press(a,'1','stop')).status,200);assert.equal(await last(++count),'1-11 STOP');
 assert.deepEqual(await rows(a),['A1','A2 on']);assert.deepEqual(await rows(b),['B1','B3 on']);
});

test('presses sent together for a rundown that is not in memory are all kept',{timeout:60000},async t=>{
 const {a,page,press,rows}=await open(t);
 for(let i=0;i<5;i++){
  await page('B');const answers=await Promise.all([press(a,'1','play'),press(a,'2','play')]);assert.deepEqual(answers.map(value=>value.status),[200,200]);assert.deepEqual(await rows(a),['A1 on','A2 on']);
  await page('B');await Promise.all([press(a,'1','stop'),press(a,'2','stop')]);assert.deepEqual(await rows(a),['A1','A2']);
 }
});

test('one open rundown still plays from memory, without reading its file',{timeout:60000},async t=>{
 const {a,page,press,rows,last}=await open(t);await page('A');
 const text=await fs.readFile(a,'utf8');await fs.writeFile(a,text.replaceAll('A1','changed on disk'));
 assert.equal((await press(a,'1','play')).status,200);assert.equal(await last(1),'1-11 ADD');assert.deepEqual(await rows(a),['A1 on','A2']);
});

test('an item copied on one page does not enter the other rundown',{timeout:60000},async t=>{
 const {f,a,b,page,press,rows}=await open(t);await page('A');await page('B');
 assert.equal((await f.request('/gc/Bench/A',{method:'POST',json:{command:'duplicateRundownItem',datafile:a,listname:'A',sourceEpoch:'2',cloneEpoch:'9'}})).status,200);
 assert.deepEqual(await rows(a),['A1','A2','A2']);assert.equal((await press(b,'3','play')).status,200);assert.deepEqual(await rows(b),['B1','B3 on']);
 // On its own page the copied item plays at once.
 await page('A');await f.request('/gc/Bench/A',{method:'POST',json:{command:'duplicateRundownItem',datafile:a,listname:'A',sourceEpoch:'1',cloneEpoch:'10'}});assert.equal((await press(a,'10','play')).status,200);
});

test('an OGraf rundown not yet saved by SPX is read like its page reads it, and a missing or broken file is refused',{timeout:60000},async t=>{
 const {b,folder,page,press,rows,last}=await open(t),file=path.join(folder,'O.json');
 await fs.writeFile(file,JSON.stringify({ografs:[row('1','O1',31)]}));await page('O');await page('B');
 assert.equal((await press(file,'1','play')).status,200);assert.equal(await last(1),'1-31 ADD');assert.deepEqual(await rows(file),['O1 on']);
 // A command by the API reads the file itself, and leaves the open rundown in memory.
 const api=path.join(folder,'P.json');await fs.writeFile(api,JSON.stringify({ografs:[row('1','P1',41)]}));await page('B');
 assert.equal((await press(api,'1','play',{forceFileReadOnce:true})).status,200);assert.equal(await last(2),'1-41 ADD');assert.deepEqual(await rows(api),['P1 on']);assert.deepEqual(await rows(b),['B1','B3']);
 await page('B');const copy=await fs.readFile(b,'utf8'),broken=path.join(folder,'Broken.json');await fs.writeFile(broken,'{"templates":[');
 for(const none of [broken,path.join(folder,'None.json')])assert.equal((await press(none,'1','stop')).status,500);
 assert.equal(await fs.readFile(broken,'utf8'),'{"templates":[');assert.equal(await fs.readFile(b,'utf8'),copy);assert.equal((await press(b,'1','play')).status,200);assert.equal(await last(3),'1-21 ADD');
});
