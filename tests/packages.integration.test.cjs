'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const http=require('node:http');
const path=require('node:path');
const {builtinModules}=require('node:module');
const {fixture}=require('./fixtures/game-day-spx.cjs');
const {ownAddress}=require('../utils/own_address.js');
test('this PC\'s address is its first IPv4 one on a network',()=>{
 const lo=[{family:'IPv4',address:'127.0.0.1',internal:true}];
 assert.equal(ownAddress({lo,eth0:[{family:'IPv6',address:'2001:db8::1'},{family:'IPv4',address:'192.0.2.7'}],eth1:[{family:'IPv4',address:'192.0.2.8'}]}),'192.0.2.7');
 assert.equal(ownAddress({lo}),'127.0.0.1');assert.equal(ownAddress({}),'127.0.0.1');
});
test('every package that is used is named in package.json, and none is there unused',()=>{
 const root=path.join(__dirname,'..'),used=new Set(),{dependencies,devDependencies}=require('../package.json'),named=Object.keys(dependencies);
 const read=code=>[...code.replace(/^\s*\/\*[^]*?\*\/|(^|\s)\/\/.*$/gm,'').matchAll(/(?:\b(?:require(?:\.resolve)?|import)\s*\(\s*|\bfrom\s+|^\s*import\s+)(['"`])([\w@][^'"`$\s]*)\1/gm)].map(([,,name])=>name.replace(/^node:/,'').split('/').slice(0,name[0]==='@'?2:1).join('/'));
 assert.deepEqual(read("require( 'a' );require(`b/c`);require.resolve('@d/e/f');import('g');\nimport h from 'h';\nimport 'i'\n f(); // was require('j')\n// require('k')\n/* require('l') */\nrequire('./m');require('node:fs')"),['a','b','@d/e','g','h','i','fs']);
 const look=folder=>{for(const entry of fs.readdirSync(folder,{withFileTypes:true})){const file=path.join(folder,entry.name);
  if(entry.isDirectory())look(file);else if(/\.[cm]?js$/.test(entry.name))for(const name of read(fs.readFileSync(file,'utf8')))used.add(name);}};
 for(const folder of ['routes','utils','scripts','tools','vendor'])look(path.join(root,folder));for(const name of read(fs.readFileSync(path.join(root,'server.js'),'utf8')))used.add(name);
 assert.deepEqual([...used].filter(name=>!builtinModules.includes(name)&&!named.includes(name)&&!devDependencies[name]).sort(),[]);
 assert.deepEqual(named.filter(name=>!used.has(name)),[]);
});
test('a feed is fetched for a template, and one that can\'t be reached is answered',{timeout:60000},async t=>{
 const f=await fixture(t,{appMode:false}),seen=[],feed=http.createServer((req,res)=>{seen.push(req.headers['x-feed']);if(req.url==='/none'){res.writeHead(404);return res.end('none');}res.setHeader('Content-Type','application/json');res.end('{"score":[7,3]}');});
 await new Promise(resolve=>feed.listen(0,'127.0.0.1',resolve));t.after(()=>feed.close());const url='http://127.0.0.1:'+feed.address().port;
 const post=url=>f.request('/api/v1/feedproxy',{method:'POST',json:{url,headers:{'x-feed':'one'}}});
 let r=await f.request('/api/v1/feedproxy?url='+encodeURIComponent(url+'/a'));assert.deepEqual([r.status,r.value],[200,{score:[7,3]}]);
 r=await post(url+'/a');assert.deepEqual([r.status,r.value,seen[1]],[200,{score:[7,3]},'one']);assert.equal((await post(url+'/none')).status,404);
 const gone=http.createServer();await new Promise(resolve=>gone.listen(0,'127.0.0.1',resolve));const shut='http://127.0.0.1:'+gone.address().port;await new Promise(resolve=>gone.close(resolve));
 r=await post(shut);assert.equal(r.status,500);assert.match(String(r.value||r.text),/ECONNREFUSED/);assert.equal((await f.request('/api/v1/feedproxy?url='+encodeURIComponent(shut))).status,500);assert.equal(f.child.exitCode,null);
});
