'use strict';
// ADR: docs/adr/spx-requests.md
const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs/promises');
const path=require('node:path');
const WebSocket=require('ws');
const {fixture}=require('./fixtures/game-day-spx.cjs');
const {foreignRefusal}=require('../scripts/lib/foreign-page.cjs');
const {isInside,isName,openFolder,wordsAt,logAt}=require('../utils/spx_safe.js');
const HTML='text/html,application/xhtml+xml',SITE={'Sec-Fetch-Site':'cross-site','Sec-Fetch-Mode':'no-cors','Sec-Fetch-Dest':'image',Referer:'https://elsewhere.invalid/'};
const LINK={'Sec-Fetch-Site':'cross-site','Sec-Fetch-Mode':'navigate','Sec-Fetch-Dest':'document',Accept:HTML,Referer:'https://elsewhere.invalid/'};
const FORM={'Content-Type':'application/x-www-form-urlencoded'};
const exists=file=>fs.access(file).then(()=>true,()=>false);
function upgrade(f,Origin){return new Promise(resolve=>{const host=f.origin.slice(7),ws=new WebSocket('ws://'+host+'/socket.io/?EIO=4&transport=websocket',{headers:{Host:host,...(Origin===undefined?{}:{Origin})},handshakeTimeout:5000});
 ws.once('open',()=>{ws.terminate();resolve(true);});ws.once('error',()=>resolve(false));ws.once('unexpected-response',()=>{ws.terminate();resolve(false);});});}
// A template's own log line over Socket.IO, then a turn of the server behind it.
function sendToLog(f,level){return new Promise((resolve,reject)=>{const ws=new WebSocket(f.origin.replace('http','ws')+'/socket.io/?EIO=4&transport=websocket',{handshakeTimeout:5000});let sent=false;ws.on('error',reject);
 ws.on('message',raw=>{const text=String(raw);if(text[0]==='0')ws.send('40');else if(text.startsWith('40')&&!sent){sent=true;ws.send('42'+JSON.stringify(['SPXMessage2Server',{spxcmd:'saveToLog',level,message:'x'}]));f.request('/api/v1/version').then(()=>{ws.terminate();resolve();},reject);}});});}

test('Game Day mode: a page of another website in this PC\'s browser reaches no command of SPX',{timeout:60000},async t=>{
 const f=await fixture(t),name=f.origin.slice(7),port=name.split(':')[1];
 for(const [url,options] of [['/api/v1/item/play',{headers:SITE}],['/api/v1/panic',{headers:LINK}],['/CCG/system/%7B%22command%22:%22RESTARTSERVER%22%7D',{headers:SITE}],['/api/v1/panic',{headers:{Origin:'null'}}],
  ['/api/v1/version',{headers:{Origin:'https://elsewhere.invalid'}}],['/api/v1/version',{headers:{Referer:'https://elsewhere.invalid/x'}}],['/gc/Bench/Run',{headers:{...LINK,'Sec-Fetch-Dest':'iframe'}}],['/shows',{headers:{...LINK,'Sec-Fetch-Dest':'iframe'}}],
  ['/config',{method:'POST',headers:{...LINK,...FORM,Origin:'https://elsewhere.invalid'},body:'general[username]=x'}],['/shows/Bench',{method:'DELETE',headers:{Origin:'https://elsewhere.invalid'}}],['/socket.io/?EIO=4&transport=polling',{headers:{Origin:'https://elsewhere.invalid'}}]]){
  const r=await f.request(url,options);if(url.startsWith('/socket')){assert.equal(r.status,400,url);continue;}assert.equal(r.status,403,url);assert.equal(r.value.code,'ORIGIN_DENIED',url);
 }
 assert.equal((await f.request('/api/v1/version',{headers:{Host:'elsewhere.invalid:'+port}})).value.code,'LOCAL_ONLY','a website\'s name that points at this PC');
 assert.equal(await upgrade(f,'https://elsewhere.invalid'),false);assert.equal(f.child.exitCode,null);
 // What this PC's own programs and pages do stays.
 for(const headers of [{},{Host:'localhost:'+port},{Origin:'http://localhost:'+port,'Sec-Fetch-Site':'cross-site'},{Origin:'http://127.0.0.1:9000'},{'Sec-Fetch-Site':'same-origin',Referer:f.origin+'/shows'},{'Sec-Fetch-Site':'none'}])
  assert.equal((await f.request('/api/v1/version',{headers})).status,200,JSON.stringify(headers));
 for(const origin of [undefined,f.origin,'http://localhost:'+port])assert.equal(await upgrade(f,origin),true,String(origin));
 assert.equal((await f.request('/shows',{headers:LINK})).status,200,'a link to a page opens it');
 assert.notEqual((await f.request('/piraiders/media/test-'+'a'.repeat(64)+'/graphic.mjs',{headers:{Origin:'null','Sec-Fetch-Site':'cross-site'}})).status,403,'a test graphic keeps its own frame');
 for(const url of ['/renderer/','/css/bootstrap.min.css'])assert.equal((await f.request(url,{headers:{...SITE,'Sec-Fetch-Dest':'iframe'}})).status,200,url);
});

test('no request is run as code, and names never lead out of the data folder',{timeout:60000},async t=>{
 const f=await fixture(t,{appMode:false}),mark=path.join(f.root,'ran'),code="global.process.getBuiltinModule('fs').writeFileSync("+JSON.stringify(mark)+",'x')",q=encodeURIComponent;
 assert.equal((await f.request('/api/logger/?message=x&level='+q('info(1);'+code+';logger.info'))).status,400);
 assert.equal((await f.request('/api/logger/',{method:'POST',json:{message:'x',level:'info(1);'+code+';logger.info'}})).status,400);
 for(const level of ['error','INFO','debug'])assert.equal((await f.request('/api/logger/?message=x&level='+level)).status,200,level);
 assert.equal((await f.request('/api/logger/?message=x')).status,200);
 await sendToLog(f,'info(1);'+code+';logger.info');
 const page=await f.request('/show/Bench/config?ERR='+q('x;'+code));assert.equal(page.status,200);
 const known=await f.request('/show/Bench/config?ERR=templateDefinitionMissing');assert.match(known.text,/messagerror/);assert.doesNotMatch(known.text,/error\.templateDefinitionMissing<\/div>/);
 for(const gone of ['control','controljson'])assert.equal((await f.request('/CCG/'+gone+'/'+q(JSON.stringify({profile:'x',element:'x;'+code})))).status,404,gone);
 assert.equal(await exists(mark),false,'nothing ran');
 const outside=path.join(f.appRoot,'outside.json');await fs.writeFile(outside,'{"templates":[{"itemID":"1"}]}');const kept=path.join(f.appRoot,'kept');await fs.mkdir(kept);
 for(const [url,options] of [['/shows/'+q('../kept'),{method:'DELETE'}],['/shows/%2e',{method:'DELETE'}],['/show/Bench/'+q('../../../outside'),{method:'DELETE'}],['/api/savefile/'+q('../outside'),{method:'POST',json:{a:1}}],['/api/saverundownfile/'+q('..')+'/x',{method:'POST',json:{a:1}}],
  ['/api/v1/changeItemID?rundownfile='+q(outside)+'&ID=1&newID=2',{}],['/gc/sortTemplates',{method:'POST',json:{rundownfile:outside,newTemplateOrderArr:[]}}],['/gc/renameRundown',{method:'POST',json:{foldnam:'Bench',orgname:'Run.json',newname:'../../../moved'}}]])
  assert.equal((await f.request(url,options)).status,400,url);
 for(const [url,json] of [['/api/exportCSVfile',{foldername:'..',datafile:'x'}],['/api/exportCSVfile',{foldername:'Bench',datafile:'../x'}],['/api/readExcelData',{filename:'../config.json'}],['/gc/duplicateRundown',{foldname:'Bench',filename:'../../../outside.json'}],
  ...['datafile','rundownfile','RundownFile'].map(key=>['/gc/none',{[key]:outside}]),...['showFolder','foldname','foldnam','orgname','newname','filename','filebasename','foldername'].map(key=>['/gc/none',{[key]:'../x'}]),
  ...['project','rundown'].map(key=>['/gc/none',{updateRundownItem:{[key]:'../x'}}])])assert.equal((await f.request(url,{method:'POST',json})).status,400,url+JSON.stringify(json));
 assert.equal((await f.request('/api/v1/changeItemData?rundownfile='+q(outside)+'&ID=1&key=out&newValue=x')).status,400);
 assert.equal(await fs.readFile(outside,'utf8'),'{"templates":[{"itemID":"1"}]}');assert.ok(await exists(kept));assert.ok(await exists(path.join(f.appRoot,'DATAROOT','Bench','data','Run.json')));
 assert.equal((await f.request('/api/saverundownfile/Bench/New',{method:'POST',json:{templates:[]}})).status,200);assert.ok(await exists(path.join(f.appRoot,'DATAROOT','Bench','data','New.json')));
 assert.equal((await f.request('/api/openFileFolder/?openFolderOnly='+q('../kept'))).status,404);
 assert.equal((await f.request('/CCG/requestInfo?server=NONE&command=INFO')).status,404);
 assert.equal((await f.request('/CCG/system/broken')).status,400);
});

test('with an SPX login set, the background requests and the login itself need it',{timeout:60000},async t=>{
 const f=await fixture(t,{appMode:false,auth:true}),file=path.join(f.appRoot,'DATAROOT','Bench','data','Run.json');await fs.writeFile(file,'{"templates":[{"itemID":"1"}]}');
 const id='/api/v1/changeItemID?rundownfile='+encodeURIComponent(file)+'&ID=1&newID=2',before=await fs.readFile(f.configFile,'utf8');
 for(const [url,options] of [[id,{}],['/api/savefile/x',{method:'POST',json:{}}],['/api/saverundownfile/Bench/x',{method:'POST',json:{}}],['/api/exportCSVfile',{method:'POST',json:{}}],['/api/browseFiles/',{method:'POST',json:{}}],['/api/files',{}],['/CCG/requestInfo?server=x&command=INFO',{}],[id.replace('changeItemID','changeItemData'),{}],['/api/openFileFolder/?openFolderOnly=csv',{}],['/CCG/system/%7B%22command%22:%22RESTARTSERVER%22%7D',{}],['/CCG/disable',{method:'POST',json:{server:'x',disabled:true}}]])
  assert.equal((await f.request(url,options)).status,401,url);
 const taken=await f.request('/saveauthpolicy',{method:'POST',headers:FORM,body:'policy=0'});assert.equal(taken.headers.location,'/login');assert.equal(await fs.readFile(f.configFile,'utf8'),before);
 const signed=await f.request('/',{method:'POST',headers:FORM,body:'username=bench-operator&password=fixture-password'}),Cookie=signed.headers['set-cookie'][0].split(';')[0];
 assert.equal((await f.request(id,{headers:{Cookie}})).status,200);assert.equal(JSON.parse(await fs.readFile(file,'utf8')).templates[0].itemID,'2');
});

test('the API key saves a rundown without a login',{timeout:60000},async t=>{
 const f=await fixture(t,{appMode:false,auth:true,apikey:'fixture-key'}),save=key=>f.request('/api/saverundownfile/Bench/Keyed?apikey='+key,{method:'POST',json:{templates:[]}});
 assert.equal((await save('other')).status,401);assert.equal((await save('fixture-key')).status,200);
});

test('the first choice of a login still works',{timeout:60000},async t=>{
 const f=await fixture(t,{policy:true});
 assert.equal((await f.request('/saveauthpolicy',{method:'POST',headers:{...FORM,Origin:f.origin},body:'policy=1&username=bench-operator&password=new-password'})).headers.location,'/');
 assert.notEqual(JSON.parse(await fs.readFile(f.configFile,'utf8')).general.password,'');
});

test('whose page a request is from',()=>{
 const own={hostname:'STADIUM-PC',domain:'SCHOOL.EXAMPLE',interfaces:()=>({eth0:[{address:'192.0.2.5'},{address:'fe80::5%eth0'}]})},ask=(headers,more={})=>foreignRefusal({method:'GET',originalUrl:'/api/v1/version',headers:{host:'127.0.0.1:5656',...headers},...more},own);
 for(const host of ['127.0.0.1:5656','[::1]:5656','localhost','192.0.2.5:5656','stadium-pc:5656','stadium-pc.local','Stadium-PC.school.example:5656',undefined])assert.equal(ask({host}),null,host);
 for(const host of ['elsewhere.invalid','localhost.elsewhere.invalid','xstadium-pc:5656','stadium-pc.elsewhere.invalid',''])assert.equal(ask({host}),'LOCAL_ONLY',host);
 for(const origin of ['http://192.0.2.5:5656','http://stadium-pc:80','http://[::1]:1'])assert.equal(ask({origin,'sec-fetch-site':'cross-site'}),null,origin);
 for(const origin of ['http://192.0.2.6','null','file://','https://stadium-pc-x.invalid','http://stadium-pc.elsewhere.invalid'])assert.equal(ask({origin}),'ORIGIN_DENIED',origin);
 assert.equal(ask({host:'stadium-pc.school.example',origin:'http://other.school.example','sec-fetch-site':'same-site'}),'ORIGIN_DENIED','another website under the same parent name');
 assert.equal(ask({origin:'http://localhost:9000','sec-fetch-site':'same-site'}),null);
 assert.equal(ask({'sec-fetch-site':'cross-site'}),'ORIGIN_DENIED','a page that hides its address');
 for(const originalUrl of ['/renderer/../api/v1/panic','/%72enderer/%2e%2e/api/v1/panic','/renderer/..%5c..%5capi','/%zz'])assert.equal(ask({origin:'null'},{originalUrl}),'ORIGIN_DENIED',originalUrl);
});

test('the small checks',()=>{
 const root=path.resolve('data');
 for(const good of ['a','a/b.json','..a'])assert.equal(isInside(root,path.join(root,good)),true,good);
 for(const bad of [root,path.join(root,'..','x'),path.resolve('data-2','x'),'',null,['x'],path.join(root,'a')+'\0'])assert.equal(isInside(root,bad),false,String(bad));
 for(const bad of ['','.','..','a/b','a\\b',' ',undefined,['a']])assert.equal(isName(bad),false,String(bad));assert.equal(isName('My show (1)'),true);
 assert.equal(wordsAt({a:{b:'x'}},'a.b'),'x');assert.equal(wordsAt({a:{}},'a.constructor.name'),undefined);
 assert.equal(logAt({error(){}},'constructor','x'),false);
 const ran=[],run=(file,args,options)=>ran.push([file,args,options.windowsVerbatimArguments===true]);
 assert.equal(openFolder(__dirname,{platform:'win32',run}),true);assert.deepEqual(ran,[['explorer.exe',['"'+__dirname+'"'],true]]);
 assert.equal(openFolder(__filename,{run}),false);assert.equal(openFolder(path.join(__dirname,'none'),{run}),false);assert.equal(ran.length,1);
});
