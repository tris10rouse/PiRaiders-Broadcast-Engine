'use strict';
// SPX's saves: whole or not at all, one after the other, and always answered. ADR: docs/adr/rundown-memory.md
const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs/promises');
const os=require('node:os');
const path=require('node:path');
const net=require('node:net');
const {fixture}=require('./fixtures/game-day-spx.cjs');
const {nextSave,replaceFile,inTurn,saving}=require('../utils/save_queue.js');
const FORM={'Content-Type':'application/x-www-form-urlencoded'};
const read=async file=>JSON.parse(await fs.readFile(file,'utf8'));
const row=itemID=>({itemID,description:'Item '+itemID,playserver:'BENCH',playchannel:'1',playlayer:'1',webplayout:'-',out:'manual',onair:'false',DataFields:[{field:'f0',ftype:'textfield',title:'Text',value:'old'}],relpath:'/softpix/html/Template_Pack_1.4.0/NAME_LEFT.html'});
async function open(t){
 const f=await fixture(t,{appMode:false}),project=path.join(f.appRoot,'DATAROOT','Bench'),folder=path.join(project,'data'),file=path.join(folder,'Run.json'),profile=path.join(project,'profile.json');
 const post=(url,json)=>f.request(url,{method:'POST',json}),alive=async()=>assert.equal((await f.request('/api/v1/version')).status,200);
 // A folder with the name that a save writes to first: no save of that file can work.
 const block=async target=>{const name=path.join(path.dirname(target),'.'+path.basename(target)+'.tmp');await fs.mkdir(path.join(name,'x'),{recursive:true});return()=>fs.rm(name,{recursive:true});};
 return{f,project,folder,file,profile,post,alive,block};
}
// The second of two servers answers; the first one is gone.
async function withCaspar(t){
 const lines=[],sockets=[],server=net.createServer(socket=>{sockets.push(socket);socket.on('error',()=>{});socket.on('data',data=>lines.push(String(data)));});await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));t.after(()=>{for(const socket of sockets)socket.destroy();server.close();});
 const f=await fixture(t,{appMode:false,casparServers:[{name:'GONE',host:'127.0.0.1',port:1},{name:'BENCH',host:'127.0.0.1',port:server.address().port}]}),file=path.join(f.appRoot,'DATAROOT','Bench','data','Run.json');
 const heard=async wanted=>{for(let i=0;i<150&&!wanted.test(lines.join(''));i++)await new Promise(resolve=>setTimeout(resolve,20));assert.match(lines.join(''),wanted);};
 return{f,file,lines,heard,post:(url,json)=>f.request(url,{method:'POST',json})};
}

test('a save that fails leaves the old file whole, and the next one works',async t=>{
 const folder=await fs.mkdtemp(path.join(os.tmpdir(),'spx saves ')),file=path.join(folder,'a.json');t.after(()=>fs.rm(folder,{recursive:true,force:true}));
 await replaceFile(file,'first');assert.equal(await fs.readFile(file,'utf8'),'first');
 const rename=fs.rename;t.after(()=>{fs.rename=rename;});let tries=0;
 fs.rename=async()=>{tries++;throw Object.assign(Error('full'),{code:'ENOSPC'});};
 await assert.rejects(nextSave(file,()=>replaceFile(file,'second')),{code:'ENOSPC'});assert.equal(tries,1);assert.equal(await fs.readFile(file,'utf8'),'first');
 // Windows, while something else has the file open.
 fs.rename=async(...names)=>{if(++tries<4)throw Object.assign(Error('open'),{code:'EPERM'});return rename(...names);};
 await nextSave(file,()=>replaceFile(file,'third'));assert.equal(tries,4);assert.equal(await fs.readFile(file,'utf8'),'third');
 assert.deepEqual(await fs.readdir(folder),['a.json'],'nothing is left beside it');
});

test('a turn ends when its request does, also a failed one',async()=>{
 const order=[],failed=[],request=inTurn(req=>req.file,async req=>{order.push('start '+req.name);await new Promise(resolve=>setTimeout(resolve,20));order.push('end '+req.name);if(req.fails)throw Error('x');});
 await Promise.all([request({file:'a',name:1,fails:true},null,error=>failed.push(error.message)),request({file:'./a',name:2}),request({file:'b',name:3}),request({name:4})]);
 assert.deepEqual(failed,['x']);assert.ok(order.indexOf('end 1')<order.indexOf('start 2'),'the same file waits');
 for(const free of [3,4])assert.ok(order.indexOf('start '+free)<order.indexOf('end 1'),'another file does not');
});

test('a turn also waits for a save that a Play asked for while it waited',async()=>{
 const done=[];let first,second;nextSave('z',()=>new Promise(resolve=>{first=resolve;})).then(()=>done.push('A'));
 const turn=inTurn(()=>'z',async()=>{done.push('turn');})({},null,assert.fail);
 await new Promise(setImmediate);nextSave('z',()=>new Promise(resolve=>{second=resolve;})).then(()=>done.push('B'));first();
 await new Promise(setImmediate);assert.deepEqual(done,['A']);second();await turn;assert.equal(saving('z'),undefined);assert.deepEqual(done,['A','B','turn']);
});

test('changes that are sent together are all kept',{timeout:60000},async t=>{
 const {f,file,profile,post}=await open(t),ids=Array.from({length:12},(_,i)=>String(i+1));await fs.writeFile(file,JSON.stringify({templates:ids.map(row)}));
 const answers=await Promise.all([...ids.map(id=>post('/gc/saveItemChanges',{rundownfile:file,epoch:id,DataFields:[{field:'f0',value:'new '+id}]})),
  f.request('/api/v1/changeItemData?rundownfile='+encodeURIComponent(file)+'&ID=3&key=out&newValue=none'),f.request('/api/v1/changeItemID?rundownfile='+encodeURIComponent(file)+'&ID=4&newID=44'),
  post('/gc/Bench/Run',{command:'removeItemFromRundown',datafile:file,listname:'Run',epoch:'5'}),post('/gc/Bench/Run',{command:'duplicateRundownItem',datafile:file,listname:'Run',sourceEpoch:'6',cloneEpoch:'66'})]);
 assert.deepEqual([...new Set(answers.map(value=>value.status))],[200]);
 const rows=(await read(file)).templates;assert.deepEqual(rows.map(value=>value.itemID).sort(),[...ids.filter(id=>!['4','5'].includes(id)),'44','66'].sort());
 for(const value of rows)assert.match(value.DataFields[0].value,/^new /,value.itemID);assert.equal(rows.find(value=>value.itemID==='3').out,'none');
 // Settings, while opening a rundown saves the list of recent ones.
 await Promise.all([...ids.map(id=>post('/gc/saveConfigChanges',{key:'key'+id,val:id})),f.request('/gc/Bench/Run')]);
 const general=(await read(f.configFile)).general;for(const id of ids)assert.equal(general['key'+id],id);assert.deepEqual(general.recents,['Bench/Run']);
 // The project's own file.
 await fs.writeFile(profile,JSON.stringify({templates:[]}));await Promise.all(ids.map(()=>post('/show/Bench/config',{command:'addshowextra',ftype:'button',showFolder:'Bench'})));
 assert.equal((await read(profile)).showExtras.CustomControls.length,12);
});

test('a Play during a change, or before the page is loaded again, keeps the change',{timeout:60000},async t=>{
 const {f,file,profile,post}=await open(t),play=(epoch,command='play')=>post('/gc/playout',{datafile:file,epoch,command,fields:[]}),rows=async()=>(await read(file)).templates;
 const web=id=>({...row(id),playserver:'-',webplayout:id==='p'?'9':id}),ids=rows=>rows.map(value=>value.itemID);await fs.writeFile(profile,JSON.stringify({templates:[web('p')]}));
 for(let i=0;i<8;i++){
  await fs.writeFile(file,JSON.stringify({templates:['1','2','3'].map(web)}));assert.equal((await f.request('/gc/Bench/Run')).status,200);
  const edit=value=>post('/gc/saveItemChanges',{rundownfile:file,epoch:'2',DataFields:[{field:'f0',value}]});
  assert.deepEqual((await Promise.all([play('1'),edit('new'),play('3'),post('/gc/sortTemplates',{rundownfile:file,newTemplateOrderArr:['3','2','1']}),play('2')])).map(value=>value.status),[200,200,200,200,200]);
  let now=await rows();assert.deepEqual(ids(now),['3','2','1']);assert.equal(now[1].DataFields[0].value,'new');assert.deepEqual(now.map(value=>value.onair),['true','true','true']);
  await post('/gc/Bench/Run',{command:'addItemToRundown',datafile:file,listname:'Run',foldername:'Bench',templateindex:0});await play('1','stop');now=await rows();assert.equal(now.length,4);assert.deepEqual(now.map(value=>value.onair),['true','true','false','false']);
  await post('/gc/clearPlayouts',{datafile:file});await play('1');assert.deepEqual((await rows()).map(value=>value.onair),['false','false','true','false']);
  await post('/api/saverundownfile/Bench/Run',{templates:[web('8')]});assert.equal((await play('8')).status,200);assert.deepEqual(ids(await rows()),['8']);
 }
});

test('presses behind a slow save keep the change, whichever rundown is in memory, and a Play behind Clear stays on',{timeout:60000},async t=>{
 const own=await fs.mkdtemp(path.join(os.tmpdir(),'spx-slow-')),slow=path.join(own,'slow.cjs'),options=process.env.NODE_OPTIONS;t.after(()=>fs.rm(own,{recursive:true,force:true}));
 await fs.writeFile(slow,"const fs=require('node:fs').promises,{rename}=fs;fs.rename=async(...names)=>{if(names[1].endsWith('Run.json'))await new Promise(resolve=>setTimeout(resolve,400));return rename(...names);};");
 process.env.NODE_OPTIONS=(options||'')+' --require "'+slow.replaceAll('\\','/')+'"';let opened;try{opened=await open(t);}finally{if(options===undefined)delete process.env.NODE_OPTIONS;else process.env.NODE_OPTIONS=options;}
 const {f,folder,file,post}=opened,web=id=>({...row(id),playserver:'-',webplayout:id}),soon=()=>new Promise(resolve=>setTimeout(resolve,60)),page=async name=>assert.equal((await f.request('/gc/Bench/'+name)).status,200);
 const play=epoch=>post('/gc/playout',{datafile:file,epoch,command:'play'}),edit=()=>post('/gc/saveItemChanges',{rundownfile:file,epoch:'3',DataFields:[{field:'f0',value:'new'}]});
 const together=async presses=>{const answers=[];for(const press of presses){answers.push(press());await soon();}assert.deepEqual((await Promise.all(answers)).map(value=>value.status),presses.map(()=>200));return(await read(file)).templates.map(value=>value.onair+' '+value.DataFields[0].value);};
 for(const last of [[()=>play('2'),edit],[edit,()=>play('2')]]){
  for(const name of ['Run','Other'])await fs.writeFile(path.join(folder,name+'.json'),JSON.stringify({templates:['1','2','3'].map(web)}));
  await page('Run');assert.deepEqual(await together([()=>play('1'),()=>f.request('/gc/Bench/Other'),...last]),['true old','true old','false new']);
 }
 // The page loaded again during a save, and a request that reads the file itself.
 const again=async()=>{await fs.writeFile(file,JSON.stringify({templates:['1','2','3'].map(web)}));await page('Run');};
 await again();await together([()=>play('1'),()=>f.request('/gc/Bench/Run'),edit]);assert.deepEqual(await together([()=>play('2')]),['true old','true old','false new']);
 await again();assert.deepEqual(await together([()=>play('1'),()=>post('/gc/playout',{datafile:file,epoch:'2',command:'play',forceFileReadOnce:true}),edit]),['true old','true old','false new']);
 await again();assert.deepEqual(await together([edit,()=>post('/gc/clearPlayouts',{datafile:file}),()=>play('1')]),['true old','false old','false new']);
});

test('a save that can\'t be made is answered, and changes no file',{timeout:60000},async t=>{
 const {f,file,profile,post,alive,block}=await open(t);await fs.writeFile(file,JSON.stringify({templates:[row('1')]}));await fs.writeFile(profile,JSON.stringify({templates:[row('1')],showExtras:{CustomControls:[{}]}}));
 for(const [target,sends] of [[file,[['/gc/saveItemChanges',{rundownfile:file,epoch:'1',DataFields:[{field:'f0',value:'new'}]}],['/gc/sortTemplates',{rundownfile:file,newTemplateOrderArr:['1']}],['/gc/playout',{datafile:file,epoch:'1',command:'play'}],
   ['/gc/clearPlayouts',{datafile:file}],...['removeItemFromRundown','duplicateRundownItem','addItemToRundown','addAllItemsToRundown'].map(command=>['/gc/Bench/Run',{command,datafile:file,listname:'Run',foldername:'Bench',templateindex:0,sourceEpoch:'1',cloneEpoch:'2',epoch:'1'}]),['/api/saverundownfile/Bench/Run',{templates:[]}]]],
  [profile,[...['removeTemplate','removeExtra','saveExtra','saveGeneralSettings'].map(name=>['/show/Bench/config/'+name,{showFolder:'Bench',extraData:{}}]),['/show/Bench/config/saveTemplate',{showFolder:'Bench',templateData:{DataFields:'[]'}}],['/show/Bench/config',{command:'addshowextra',ftype:'button',showFolder:'Bench'}]]],
  [f.configFile,[['/gc/saveConfigChanges',{key:'a',val:'b'}],['/CCG/disable',{server:'x',disabled:true}]]]]){
  const before=await fs.readFile(target,'utf8'),free=await block(target);
  for(const [url,json] of sends){const answer=await post(url,json),what=url+' '+(json.command||'')+' '+answer.text;assert.equal(answer.status,500,what);if(!url.startsWith('/api/save'))assert.match(answer.text,/E(?:ISDIR|PERM|ACCES|EXIST)/,what);}
  if(target===file){await post('/gc/Bench/Run',{command:'importCSVdata',RundownFile:file,curFolder:f.root,importFile:'none.csv'}).then(answer=>assert.equal(answer.status,500));}
  if(target===f.configFile)assert.match((await f.request('/config',{method:'POST',headers:FORM,body:'general[port]=1'})).text,/Error saving config/);
  assert.equal(await fs.readFile(target,'utf8'),before);await free();await alive();
 }
 // A setting that was refused is not saved later with something else.
 assert.equal((await f.request('/gc/Bench/Run')).status,200);await post('/gc/saveConfigChanges',{key:'later',val:'1'});const {general}=await read(f.configFile);assert.equal(general.later,'1');assert.equal(general.a,undefined);
 // The same for a text, with the rundown in memory.
 const free=await block(file);assert.equal((await post('/gc/saveItemChanges',{rundownfile:file,epoch:'1',DataFields:[{field:'f0',value:'refused'}]})).status,500);await free();
 assert.equal((await post('/gc/playout',{datafile:file,epoch:'1',command:'stop'})).status,200);assert.equal((await read(file)).templates[0].DataFields[0].value,'old');
 const fresh=path.join(path.dirname(file),'Fresh.json'),unblock=await block(fresh);assert.equal((await post('/show/Bench',{filebasename:'Fresh'})).status,500);await unblock();
 assert.equal((await post('/gc/saveItemChanges',{rundownfile:file,epoch:'1',DataFields:[{field:'f0',value:'new'}]})).status,200);assert.equal((await read(file)).templates[0].DataFields[0].value,'new');
 // A damaged project file is never written over with the words of the error.
 await fs.writeFile(profile,'{"templates":[');assert.equal((await post('/show/Bench/config/saveGeneralSettings',{showFolder:'Bench'})).status,500);assert.equal(await fs.readFile(profile,'utf8'),'{"templates":[');
});

test('copies, new names and the settings page',{timeout:60000},async t=>{
 const {f,folder,file,post,alive}=await open(t),names=async()=>(await fs.readdir(folder)).sort();await fs.writeFile(file,'{"templates":[],"mark":1}');
 assert.equal((await post('/gc/duplicateRundown',{foldname:'Bench',filename:'Run.json'})).status,200);await fs.writeFile(path.join(folder,'Run copy.json'),'{"mine":true}');
 assert.equal((await post('/gc/duplicateRundown',{foldname:'Bench',filename:'Run.json'})).status,200);
 assert.deepEqual(await names(),['Run copy (2).json','Run copy.json','Run.json']);assert.deepEqual(await read(path.join(folder,'Run copy.json')),{mine:true},'an earlier copy stays');
 assert.equal((await post('/gc/renameRundown',{foldnam:'Bench',orgname:'Run.json',newname:'Run copy'})).status,200);assert.deepEqual(await names(),['Run copy (1).json','Run copy (2).json','Run copy.json']);
 for(const [url,json] of [['/gc/duplicateRundown',{foldname:'Bench',filename:'None.json'}],['/gc/renameRundown',{foldnam:'Bench',orgname:'None.json',newname:'x'}]])assert.equal((await post(url,json)).status,500,url);await alive();
 const server=(n,name)=>['name','host','port'].map(key=>'casparcg[servers]['+n+']['+key+']='+(key==='name'?name:name&&'1')).join('&'),old=await read(f.configFile);
 const fields=Object.entries(old.general).filter(([,value])=>typeof value!=='object').map(([key,value])=>'general['+key+']='+encodeURIComponent(value)).join('&');
 assert.match((await f.request('/config',{method:'POST',headers:FORM,body:[fields,server(0,''),server(1,''),server(2,'KEEP'),server(3,'')].join('&')})).text,/Changes saved/);
 assert.deepEqual((await read(f.configFile)).casparcg.servers.map(value=>value.name),['KEEP']);
});

test('a file that is still being saved is copied or renamed only after it, and two never take the same name',async t=>{
 const folder=await fs.mkdtemp(path.join(os.tmpdir(),'spx names ')),at=name=>path.join(folder,name);t.after(()=>fs.rm(folder,{recursive:true,force:true}));
 global.config={general:{loglevel:'error',logfolder:folder,dataroot:folder}};const spx=require('../utils/spx_server_functions.js');
 // A save under way: the new text is there only when it ends.
 const saving=async(name,mark,job)=>{await fs.writeFile(at(name),'old');let end;const save=nextSave(at(name),()=>new Promise(resolve=>{end=resolve;}).then(()=>fs.writeFile(at(name),mark))),after=job();await new Promise(resolve=>setTimeout(resolve,30));end();await Promise.all([save,after]);};
 await saving('A.json','new',()=>spx.duplicateFile(at('A.json'),' copy'));assert.equal(await fs.readFile(at('A copy.json'),'utf8'),'new');
 await fs.writeFile(at('B.json'),'b');await saving('A.json','a',()=>Promise.all([spx.renameRundown(at('A.json'),'Same'),spx.renameRundown(at('B.json'),'Same')]));
 assert.deepEqual([await fs.readFile(at('Same.json'),'utf8'),await fs.readFile(at('Same (1).json'),'utf8')],['b','a']);
});

test('a server that was added since SPX started keeps no other from being cleared',()=>{
 const sent=[];global.CCGSockets=[{spxname:'OLD',write:text=>sent.push(text)}];global.config={...global.config,casparcg:{servers:[{name:'ADDED'},{name:'OLD'}]}};
 require('../utils/playout_casparCG.js').clearChannelsFromGCServer();assert.match(sent[0],/^CLEAR 1/);
});

test('Clear, Play and Stop go out while a save of their rundown hangs',{timeout:60000,skip:process.platform==='win32'&&'needs a named pipe'},async t=>{
 const {f,file,post,heard}=await withCaspar(t);await fs.writeFile(file,JSON.stringify({templates:[row('1')]}));assert.equal((await f.request('/gc/Bench/Run')).status,200);
 const pipe=path.join(path.dirname(file),'.Run.json.tmp');require('node:child_process').execFileSync('mkfifo',[pipe]);
 const held=post('/gc/saveItemChanges',{rundownfile:file,epoch:'1',DataFields:[{field:'f0',value:'new'}]});await new Promise(resolve=>setTimeout(resolve,200));
 const presses=[post('/gc/clearPlayouts',{datafile:file})];await heard(/CLEAR 1/);
 presses.push(post('/gc/playout',{datafile:file,epoch:'1',command:'play'}));await heard(/CG 1-1 ADD/);presses.push(post('/gc/playout',{datafile:file,epoch:'1',command:'stop'}));await heard(/CG 1-1 STOP/);
 presses.push(post('/gc/stopAll',{datafile:file,items:['1']}));await heard(/CG 1-1 STOP[^]*CG 1-1 STOP/);
 await fs.readFile(pipe);await Promise.all([held,...presses]);
});

test('clearing the outputs never waits for the rundown file, and every button is answered',{timeout:60000},async t=>{
 const {f,file,heard}=await withCaspar(t);await fs.writeFile(file,'{"templates":[');
 assert.equal((await f.request('/gc/clearPlayouts',{method:'POST',json:{datafile:file}})).status,500,'its rows can\'t be marked');
 await heard(/CLEAR 1/);
 assert.equal((await f.request('/gc/playout',{method:'POST',json:{command:'customAction',id:'x',webplayout:'1'}})).status,200);
 const templates=path.join(f.root,'templates');await fs.mkdir(templates);await fs.writeFile(path.join(templates,'plain.html'),'<p>no definition</p>');
 const added=await f.request('/show/Bench/config',{method:'POST',json:{command:'addtemplate',showFolder:'Bench',curFolder:templates,template:'plain.html'}});assert.match(added.headers.location||added.text,/ERR=templateDefinitionMissing/);
});
