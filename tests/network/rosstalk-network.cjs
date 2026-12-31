'use strict';
// A whole made-up game heard over a made-up network: this process is the PiRaiders PC, and each sender has its own
// network stack, address and cable. Linux and root only: `sudo npm run bench:rosstalk-network` (needs iproute2 and
// iptables). Nothing outside these network namespaces is touched. It proves the listener over real TCP between
// separate addresses; the switcher, Windows Firewall, NDI and the displays stay for the off-air test.
const {execFileSync,spawn,spawnSync}=require('node:child_process'),path=require('node:path');
const PC='10.77.0.10',SWITCHER='10.77.0.20',HOSTS={engine:PC,switcher:SWITCHER,stranger:'10.77.0.30',router:'10.77.0.1'};
const ip=(...args)=>execFileSync('ip',args,{stdio:['ignore','pipe','pipe']}).toString();
if(!process.env.ROSSTALK_NETWORK){
  if(process.platform!=='linux'||process.getuid()!==0){console.error('This bench needs Linux and root.');process.exit(2);}
  const tag='rt'+process.pid%10000,name=host=>tag+host,names=['lan',...Object.keys(HOSTS),'far'],made=[];let status=1;
  try{
    for(const host of names){ip('netns','add',name(host));made.push(host);ip('-n',name(host),'link','set','lo','up');}
    ip('-n',name('lan'),'link','add','br0','type','bridge');ip('-n',name('lan'),'link','set','br0','up');
    for(const [host,address] of Object.entries(HOSTS)){
      ip('-n',name('lan'),'link','add','to-'+host,'type','veth','peer','name','eth0','netns',name(host));ip('-n',name('lan'),'link','set','to-'+host,'master','br0','up');
      ip('-n',name(host),'addr','add',address+'/24','dev','eth0');ip('-n',name(host),'link','set','eth0','up');
    }
    ip('-n',name('router'),'link','add','eth1','type','veth','peer','name','eth0','netns',name('far'));
    ip('-n',name('router'),'addr','add','10.78.0.1/24','dev','eth1');ip('-n',name('router'),'link','set','eth1','up');ip('-n',name('far'),'addr','add','10.78.0.20/24','dev','eth0');ip('-n',name('far'),'link','set','eth0','up');
    ip('netns','exec',name('router'),'sysctl','-qw','net.ipv4.ip_forward=1');ip('-n',name('engine'),'route','add','default','via',HOSTS.router);ip('-n',name('far'),'route','add','default','via','10.78.0.1');
    status=spawnSync('ip',['netns','exec',name('engine'),process.execPath,'--test','--test-concurrency=1',__filename],{stdio:'inherit',env:{...process.env,ROSSTALK_NETWORK:tag}}).status??1;
  }finally{for(const host of made)try{ip('netns','del',name(host));}catch{}}
  process.exit(status);
}
const {test}=require('node:test'),assert=require('node:assert/strict'),readline=require('node:readline'),{setTimeout:sleep}=require('node:timers/promises');
const {setUp,button,DURING}=require('../fixtures/whole-game.cjs'),{until}=require('../exchange-provider-fixtures.cjs');
const {SwitcherListener}=require('../../scripts/lib/switcher-listener.cjs'),{switcherTable,sendersChange}=require('../../scripts/lib/switcher-table.cjs');
const tag=process.env.ROSSTALK_NETWORK,within=(host,...args)=>execFileSync('ip',['netns','exec',tag+host,...args],{stdio:['ignore','pipe','pipe']}).toString();
function sender(t,host){
  const child=spawn('ip',['netns','exec',tag+host,'python3','-u',path.join(__dirname,'sender.py')],{stdio:['pipe','pipe','inherit']}),lines=[],waiting=[];
  readline.createInterface({input:child.stdout}).on('line',line=>waiting.length?waiting.shift()(line):lines.push(line));t.after(()=>child.kill());
  const tell=line=>{child.stdin.write(line+'\n');return lines.length?Promise.resolve(lines.shift()):new Promise(resolve=>waiting.push(resolve));};
  return{tell,connect:()=>tell('connect '+PC+' 7788'),press:async(...gpis)=>tell('send '+gpis.map(gpi=>'GPI '+gpi+'\\r\\n').join(''))};
}
// The settings are the ones the page saves when this address is typed there.
async function game(t,senders=[SWITCHER]){
  let listener;const table=switcherTable({1:'launch',2:'next',3:'previous',8:'stop'}),rossTalk={host:'127.0.0.1',port:7788,allowedSenders:['127.0.0.1'],commandMap:{1:'launch'},acknowledgements:true};
  Object.assign(rossTalk,sendersChange(senders,rossTalk));
  const g=await setUp(t,[[button('First',10,{order:[0,1]}),1],[button('Second',30),2],[button('Third',50),3]],{switcher:{table:()=>table,listenerFor:({press,heard})=>listener=new SwitcherListener(rossTalk,{table:()=>table,press,heard})}});
  const [{eventId}]=await g.service.playbackCatalog.list();g.clock.now=DURING;assert.equal((await g.start(eventId)).ok,true);await g.onScreens();
  const shows=()=>g.outputs().map(value=>value[2]==='showing'?1:0).join('');
  return{g,shows,counts:()=>listener.snapshot(),becomes:async(wanted,why)=>{try{await until(()=>shows()===wanted);}catch{}assert.equal(shows(),wanted,why);},last:()=>g.manager.snapshot().lastButton,refusedAt:()=>g.manager.snapshot().switcher.refusedAt};
}
test('a listed switcher on another machine works all three outputs, and Stop everything ends them',async t=>{
  const e=await game(t),s=sender(t,'switcher');assert.equal(await s.connect(),'ok');
  for(const [gpi,shown] of [[1,'100'],[11,'110'],[21,'111'],[2,'111'],[18,'101'],[99,'000']]){await s.press(gpi);await e.becomes(shown,'GPI '+gpi);}
  assert.equal(await s.tell('read 0.3'),String.raw`b'OK 1 launch\r\nOK 2 launch\r\nOK 3 launch\r\nOK 4 next\r\nOK 5 stop\r\nOK 6 stop\r\n'`);
});
test('a machine that is not listed is refused and said so, and never disturbs the listed one',async t=>{
  const e=await game(t),other=sender(t,'stranger'),s=sender(t,'switcher');await other.connect();await other.press(1);assert.match(await other.tell('read 1'),/closed|Error/);
  assert.equal(e.shows(),'000');assert.ok(Number.isFinite(e.refusedAt()));await s.connect();await s.press(1);await e.becomes('100');
});
test('a listed switcher on another part of the network, through a router',async t=>{const e=await game(t,['10.78.0.20']),s=sender(t,'far');assert.equal(await s.connect(),'ok');await s.press(1);await e.becomes('100');});
test('a new connection for every press, closed at once',async t=>{
  const e=await game(t),s=sender(t,'switcher');for(let i=0;i<20;i++)for(const [gpi,shown] of [[1,'100'],[8,'000']]){await s.connect();await s.press(gpi);await s.tell('close');await e.becomes(shown,'press '+i);}
  assert.equal(e.counts().completed,40);
});
test('one connection held for the whole game: a press after a pause, an unused number and another command',async t=>{
  const e=await game(t),s=sender(t,'switcher');await s.connect();await s.press(1);await e.becomes('100');await sleep(12000);await s.press(8);await e.becomes('000','the Stop after the pause');
  await s.press(55);await sleep(200);await s.press(1);await e.becomes('100');await s.tell(String.raw`send CC 1:2\r\n\r\n`);await sleep(200);await s.press(8);await e.becomes('000');
  await s.press(1);await e.becomes('100');await s.tell(String.raw`send \x00\r\n`);await sleep(200);await s.press(8);await e.becomes('000','the Stop after a garbled command');
});
test('a command cut over five packets, and other line ends',async t=>{
  const e=await game(t),s=sender(t,'switcher');await s.connect();for(const part of ['G','PI',' 1','\\r','\\n']){await s.tell('send '+part);await sleep(60);}await e.becomes('100');
  await s.tell('send GPI 11\\n');await e.becomes('110');await s.tell('send GPI 21\\r');await e.becomes('111');
});
test('the switcher\'s cable out for 15 seconds: the held connection works again, and what was pressed meanwhile arrives',async t=>{
  const e=await game(t),s=sender(t,'switcher'),cable=state=>within('lan','ip','link','set','to-switcher',state);await s.connect();await s.press(1);await e.becomes('100');
  cable('down');try{await sleep(1000);await s.press(8);await sleep(14000);assert.equal(e.shows(),'100');}finally{cable('up');}
  for(let i=0;i<300&&e.shows()!=='000';i++)await sleep(100);assert.equal(e.shows(),'000');await s.press(1);await e.becomes('100');
});
test('one packet in five lost: every press arrives, once and in order',async t=>{
  const e=await game(t),s=sender(t,'switcher'),lose=way=>within('engine','iptables',way,'INPUT','-i','eth0','-m','statistic','--mode','random','--probability','0.2','-j','DROP');
  assert.equal(await s.connect(),'ok');lose('-A');try{for(let i=0;i<20;i++){await s.press(1);await s.press(8);await sleep(30);}for(let i=0;i<400&&e.counts().accepted<40;i++)await sleep(100);}finally{lose('-D');}
  await e.becomes('000');assert.equal(e.counts().accepted,40);
});
test('a switcher that lost its power again and again still gets in',async t=>{
  const e=await game(t),s=sender(t,'switcher');for(let i=0;i<16;i++){await s.connect();await s.tell('hold');}
  const again=sender(t,'switcher');await again.connect();await again.press(1);await e.becomes('100');
});
// Known and written in the checklist: PiRaiders hears only while a game's outputs are on.
test('the outputs off and on again: a held connection may lose its first press, a new connection none',async t=>{
  const e=await game(t),s=sender(t,'switcher'),{g}=e;await s.connect();await s.press(1);await e.becomes('100');assert.equal((await g.manager.close()).ok,true);
  const next=await game(t);await s.press(99);await sleep(300);assert.notEqual(await s.press(1),'ok','the sender learns of it at its next press');await s.connect();await s.press(1);await next.becomes('100');
});
