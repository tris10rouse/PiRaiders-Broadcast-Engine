'use strict';
// Issue #311: the switcher's table and the one listener, without a game.
const test=require('node:test'),assert=require('node:assert/strict'),net=require('node:net');
const {switcherTable,commandMapOf,checkRows}=require('../scripts/lib/switcher-table.cjs');
const {SwitcherListener}=require('../scripts/lib/switcher-listener.cjs');
const {normalizeRossTalkConfig,parseRossTalkLine}=require('../scripts/lib/rosstalk-protocol.cjs');
const {until}=require('./exchange-provider-fixtures.cjs');
const TODAY={1:'launch',2:'next',3:'previous',4:'auto',5:'reload',6:'manual',8:'stop'};
const short=rows=>rows.map(row=>[row.gpi,row.output,row.action]);

test('today\'s file keeps Output 1 as it is; Outputs 2 and 3 get the same last digits, and 99 stops everything',()=>{
  const same=output=>[['launch',1],['next',2],['previous',3],['auto',4],['manual',6],['stop',8]].map(([action,digit])=>[(output-1)*10+digit,output,action]);
  assert.deepEqual(short(switcherTable(TODAY)),[...Object.entries(TODAY).map(([gpi,action])=>[Number(gpi),1,action]),...same(2),...same(3),[99,'all','stop']]);
  // A number the file already uses keeps its meaning.
  assert.deepEqual(short(switcherTable({12:'stop'})).filter(row=>row[0]===12),[[12,1,'stop']]);
  assert.deepEqual(short(switcherTable({1:'1:launch',7:'3:next'})),[[1,1,'launch'],[7,3,'next']],'a table saved from the page is all there is');
  const full=Object.fromEntries(Array.from({length:64},(_,n)=>[100+n,'next']));assert.equal(switcherTable(full).length,64);
  const table=switcherTable(TODAY),map=commandMapOf(table);assert.deepEqual(switcherTable(normalizeRossTalkConfig({allowedSenders:['127.0.0.1'],commandMap:map}).commandMap),table);
  for(const bad of ['4:next','0:next','2:quit','all:next','2:','2:next ','2:next\n','ALL:stop'])assert.throws(()=>normalizeRossTalkConfig({allowedSenders:['127.0.0.1'],commandMap:{1:bad}}),undefined,bad);
  assert.deepEqual(parseRossTalkLine('GPI 1',{1:'1:launch'}).command,{gpi:1,action:'launch'});assert.equal(parseRossTalkLine('GPI 1',{1:'2:launch'}).code,'UNMAPPED_GPI','one output alone never takes another\'s button');
});

test('a button for one item: its name is kept as typed, and a wrong name is refused in the file and from the page',()=>{
  const rows=[{gpi:31,output:'item',action:'launch',item:'Halftime: Band & Drill'}],map=commandMapOf(rows);assert.deepEqual(map,{31:'item:Halftime: Band & Drill'});
  const settings={allowedSenders:['127.0.0.1'],commandMap:map};assert.deepEqual(switcherTable(normalizeRossTalkConfig(settings).commandMap),rows);assert.deepEqual(checkRows(rows,settings),{rows,code:null});
  assert.equal(parseRossTalkLine('GPI 31',map).code,'UNMAPPED_GPI','one output alone has no such button');
  for(const item of ['',' Halftime','Halftime ','Half\ntime','x'.repeat(201),undefined]){assert.equal(checkRows([{...rows[0],item}],settings).code,'SWITCHER_ITEM',String(item));assert.throws(()=>normalizeRossTalkConfig({...settings,commandMap:{31:'item:'+(item??'')}}),undefined,String(item));}
  assert.equal(checkRows([{...rows[0],action:'stop'}],settings).code,'INVALID_REQUEST');assert.equal(checkRows([{gpi:31,output:2,action:'launch',item:'Halftime'}],settings).code,'INVALID_REQUEST');
});

async function listening(t,{allowedSenders=['127.0.0.1'],press,maxQueue=32}){
  const heard=[],table=switcherTable(TODAY),listener=new SwitcherListener({host:'127.0.0.1',port:0,allowedSenders,commandMap:TODAY,acknowledgements:true,maxQueue},{table:()=>table,press,heard:value=>heard.push(value),allowEphemeral:true});
  t.after(()=>listener.close());const {port}=await listener.start(),socket=net.connect(port,'127.0.0.1');let text='';socket.setEncoding('ascii');socket.on('data',part=>{text+=part;});socket.on('error',()=>{});t.after(()=>socket.destroy());
  return{listener,heard,socket,text:()=>text,write:(...gpis)=>socket.write(gpis.map(gpi=>'GPI '+gpi+'\r\n').join(''))};
}
test('a graphic the PC can’t draw, or a press before the output is ready, is heard with its reason, any other failure without',async t=>{
  const g=await listening(t,{press:row=>Promise.resolve({ok:false,code:row.output===2?'OUTPUT_STARTING':row.action==='next'?'GRAPHIC_TOO_SLOW':'BUSY'})});
  g.write(1,2,11);await until(()=>g.heard.length===3);assert.deepEqual(g.heard.map(({gpi,why})=>[gpi,why]),[[1,undefined],[2,'GRAPHIC_TOO_SLOW'],[11,'OUTPUT_STARTING']]);await until(()=>/ERR 3 OUTPUT_STARTING/.test(g.text()));
});
test('a slow button on one output never holds back or refuses another; an answer of busy is heard as not worked',async t=>{
  let release;const slow=new Promise(resolve=>{release=resolve;}),pressed=[];
  const g=await listening(t,{maxQueue:1,press:row=>{pressed.push(row.output+' '+row.action);if(row.action==='reload')return slow;if(row.output===3)throw Error('synthetic');return Promise.resolve(row.action==='next'?{ok:false,code:'BUSY'}:{ok:true});}});
  g.write(5,1,2,12,11,18);await until(()=>g.text().split('\r\n').length>5);assert.deepEqual(pressed,['1 reload','1 launch','1 next','2 next','2 launch','2 stop']);assert.equal(g.text(),'OK 2 launch\r\nERR 3 BUSY\r\nERR 4 BUSY\r\nOK 5 launch\r\nOK 6 stop\r\n');
  release({ok:true});await until(()=>/OK 1 reload/.test(g.text()));g.write(21);await until(()=>/ERR 7 HANDLER_FAILED/.test(g.text()));
  assert.deepEqual(g.heard.map(({gpi,worked,listed})=>[gpi,worked,listed]),[[1,true,true],[2,false,true],[12,false,true],[11,true,true],[18,true,true],[5,true,true],[21,false,true]]);
});
test('a device that is not on the list is refused as before, and said without its address',async t=>{
  let pressed=0;const g=await listening(t,{allowedSenders:['192.0.2.7'],press:async()=>{pressed++;return{ok:true};}});
  await new Promise(resolve=>g.socket.once('close',resolve));assert.equal(pressed,0);assert.equal(g.heard.length,1);assert.deepEqual(Object.keys(g.heard[0]).sort(),['at','refused']);
});
test('a switcher that holds its connection is heard after a pause, a number not in the table, another command and an empty line',async t=>{
  t.mock.timers.enable({apis:['setTimeout']});const pressed=[],g=await listening(t,{press:async row=>{pressed.push(row.output+' '+row.action);return{ok:true};}});
  const heard=async(bytes,count)=>{g.socket.write(bytes);for(let i=0;i<200&&pressed.length<count;i++)await new Promise(resolve=>setImmediate(resolve));for(let i=0;i<20;i++)await new Promise(resolve=>setImmediate(resolve));};
  await heard('GPI 1\r\n',1);t.mock.timers.tick(3600000);await heard('GPI 8\r\n',2);await heard('GPI 55\r\nCC 1:2\r\n\r\nGPI 2\r\n',3);
  assert.deepEqual(pressed,['1 launch','1 stop','1 next']);assert.equal(g.listener.snapshot().connections,1);assert.deepEqual(g.heard.filter(value=>value.listed===false).map(value=>value.gpi),[55]);
});
test('a line that ends with a carriage return or a line feed alone is one press, and CR/LF is never two',async t=>{
  const pressed=[],g=await listening(t,{press:async row=>{pressed.push(row.action);return{ok:true};}});
  g.socket.write('GPI 1\nGPI 2\rGPI 3\r');await until(()=>pressed.length===3);g.socket.write('\nGPI 8\r\n');await until(()=>pressed.length===4);assert.deepEqual(pressed,['launch','next','previous','stop']);assert.equal(g.listener.snapshot().rejected,0);
});
test('a line with a wrong byte or too many is dropped alone: the Stop after it works on the same connection',async t=>{
  const pressed=[],g=await listening(t,{press:async row=>{pressed.push(row.action);return{ok:true};}});
  for(const [bad,count] of [['\0\r\n',1],['GPI 1\x80\n',2],['x'.repeat(140)+'\r\n',3],['\0GPI 1\r\n',4]]){g.socket.write(Buffer.from(bad,'latin1'));g.socket.write('GPI 8\r\n');await until(()=>pressed.length===count);}
  assert.deepEqual(pressed,Array(4).fill('stop'));assert.equal(g.listener.snapshot().rejected,4);assert.equal(g.listener.snapshot().connections,1);
});
test('connections a device left behind never keep it out: the longest silent one makes room',async t=>{
  const pressed=[],g=await listening(t,{press:async row=>{pressed.push(row.action);return{ok:true};}}),{port}=g.listener.address();
  const open=()=>new Promise((resolve,reject)=>{const socket=net.connect(port,'127.0.0.1',()=>resolve(socket));socket.on('error',reject);t.after(()=>socket.destroy());});
  const left=[];for(let i=0;i<15;i++)left.push(await open());await until(()=>g.listener.snapshot().connections===16);g.write(1);await until(()=>pressed.length===1);
  const gone=new Promise(resolve=>left[0].once('close',resolve));left[0].resume();const again=await open();again.write('GPI 8\r\n');await until(()=>pressed.length===2);await gone;
  g.write(2);await until(()=>pressed.length===3);assert.deepEqual(pressed,['launch','stop','next']);assert.equal(g.listener.snapshot().connections,16);
});
