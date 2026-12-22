'use strict';
// Issue #311: the switcher's table and the one listener, without a game.
const test=require('node:test'),assert=require('node:assert/strict'),net=require('node:net');
const {switcherTable,commandMapOf}=require('../scripts/lib/switcher-table.cjs');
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

async function listening(t,{allowedSenders=['127.0.0.1'],press,maxQueue=32}){
  const heard=[],table=switcherTable(TODAY),listener=new SwitcherListener({host:'127.0.0.1',port:0,allowedSenders,commandMap:TODAY,acknowledgements:true,maxQueue},{table:()=>table,press,heard:value=>heard.push(value),allowEphemeral:true});
  t.after(()=>listener.close());const {port}=await listener.start(),socket=net.connect(port,'127.0.0.1');let text='';socket.setEncoding('ascii');socket.on('data',part=>{text+=part;});socket.on('error',()=>{});t.after(()=>socket.destroy());
  return{listener,heard,socket,text:()=>text,write:(...gpis)=>socket.write(gpis.map(gpi=>'GPI '+gpi+'\r\n').join(''))};
}
test('a slow button on one output never holds back another, and Stop is taken even when too many wait',async t=>{
  let release;const slow=new Promise(resolve=>{release=resolve;}),pressed=[];
  const g=await listening(t,{maxQueue:1,press:async row=>{pressed.push(row.output+' '+row.action);if(row.action==='reload')await slow;return{ok:row.output!==3,code:'OUTPUT_EMPTY'};}});
  g.write(5,12,18);await until(()=>g.text().split('\r\n').length>2);assert.deepEqual(pressed,['1 reload','2 stop']);assert.match(g.text(),/^ERR 2 BUSY\r\nOK 3 stop\r\n$/);
  release();await until(()=>/OK 1 reload/.test(g.text()));g.write(21);await until(()=>/ERR 4 OUTPUT_EMPTY/.test(g.text()));
  assert.deepEqual(g.heard.map(({gpi,worked,listed})=>[gpi,worked,listed]),[[18,true,true],[5,true,true],[21,false,true]]);
});
test('a device that is not on the list is refused as before, and said without its address',async t=>{
  let pressed=0;const g=await listening(t,{allowedSenders:['192.0.2.7'],press:async()=>{pressed++;return{ok:true};}});
  await new Promise(resolve=>g.socket.once('close',resolve));assert.equal(pressed,0);assert.equal(g.heard.length,1);assert.deepEqual(Object.keys(g.heard[0]).sort(),['at','refused']);
});
