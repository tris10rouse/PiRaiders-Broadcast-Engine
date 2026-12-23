'use strict';
// Issue #266. ADR: docs/adr/stop-all.md
const test=require('node:test');
const assert=require('node:assert/strict');
const {stopTargets,rowsOf}=require('../utils/stop_all.js');
const row=(itemID,over={})=>({itemID,relpath:'/bench/'+itemID+'.html',playserver:'-',playchannel:'1',playlayer:'1',webplayout:'1',onair:'false',...over});
const seen=list=>list.map(value=>value.playserver==='-'?'web '+value.webplayout:value.playserver+' '+value.playchannel+'-'+value.playlayer);

test('a long rundown gets one stop for each layer, never one for each row',()=>{
 const rows=Array.from({length:101},(_,i)=>row('i'+i,{webplayout:String(i%5+1)}));
 assert.deepEqual(seen(stopTargets(rows)),['web 1','web 2','web 3','web 4','web 5']);
 assert.deepEqual(seen(stopTargets(rows.slice(0,2))),['web 1','web 2']);assert.deepEqual(stopTargets([]),[]);
});

test('a web layer and a CasparCG layer are two targets, and every one of them is stopped once',()=>{
 const rows=[row('a',{playserver:'OVERLAY',playlayer:'4'}),row('b',{playserver:'OVERLAY',playlayer:'5'}),row('c',{playserver:'OVERLAY',playlayer:4,webplayout:'-'}),
  row('d',{playserver:'WALL',playlayer:'4',webplayout:2}),row('e',{playserver:'OVERLAY',playchannel:'2',playlayer:'4',webplayout:'2'}),row('f',{webplayout:'-'}),row('g',{playserver:undefined,webplayout:''})];
 assert.deepEqual(seen(stopTargets(rows)),['OVERLAY 1-4','OVERLAY 1-5','WALL 1-4','OVERLAY 2-4','web 1','web 2']);
});

test('the row on air speaks for its layer, else the last one, with what a stop needs',()=>{
 const rows=[row('a'),row('b',{onair:'true',graphicPath:'g'}),row('c')];
 const [target]=stopTargets(rows,'OGRAF');
 assert.deepEqual({relpath:target.relpath,relpathCCG:target.relpathCCG,projectFormat:target.projectFormat,graphicPath:target.graphicPath,dataformat:target.dataformat,playserver:target.playserver},
  {relpath:'/bench/b.html',relpathCCG:'/bench/b',projectFormat:'OGRAF',graphicPath:'g',dataformat:'json',playserver:'-'});
 assert.equal(stopTargets([row('a'),row('c')])[0].relpath,'/bench/c.html');assert.equal(stopTargets([row('a')])[0].projectFormat,'SPX');
});

test('the rows are found by id, and an id without a row is counted',()=>{
 const rundown={templates:[row('1'),row(2),row('3')]};
 assert.deepEqual(rowsOf(rundown,['2','1','9']),{rows:[rundown.templates[0],rundown.templates[1]],missing:1});
 for(const none of [{},null,false,'GetJsonData error'])assert.deepEqual(rowsOf(none,['1']),{rows:[],missing:1});
});

test('a rundown knows its file, whatever the spelling, and one never read or saved is unknown',()=>{
 const {noteFile,isOfFile}=require('../utils/save_queue.js'),rundown={templates:[]};
 assert.equal(isOfFile(rundown,'x/a.json'),undefined);assert.equal(isOfFile({},'x/a.json'),undefined);
 noteFile(rundown,'x/a.json');assert.equal(isOfFile(rundown,'x/../x/a.json'),true);assert.equal(isOfFile(rundown,'x/b.json'),false);
 noteFile(rundown,'x/b.json');assert.equal(isOfFile(rundown,'x/b.json'),true);noteFile(null,'x');noteFile('error','x');
});

test('a rundown is read once, only after its save has ended, for all who ask meanwhile',async()=>{
 const {nextSave,noteFile,rundownOf}=require('../utils/save_queue.js'),other={templates:[]};noteFile(other,'x/b.json');
 let held=other,end,reads=0,ready=false;const memory={get:()=>held,set:value=>{held=value;}},read=()=>{assert.equal(ready,true,'read during a save');reads++;return{templates:['a']};};
 const save=nextSave('x/a.json',()=>new Promise(resolve=>{end=()=>{ready=true;resolve();};}));
 const asked=[rundownOf('x/a.json',memory,read),rundownOf('x/a.json',memory,read)];await new Promise(resolve=>setImmediate(resolve));assert.equal(reads,0);assert.equal(held,other);
 end();await save;const [one,two]=await Promise.all(asked);assert.equal(one,two);assert.equal(held,one);assert.equal(reads,1);
 assert.equal(await rundownOf('x/../x/a.json',memory,read),one);assert.equal(reads,1);
 for(const bad of [false,{},Error('broken')])await assert.rejects(rundownOf('x/c.json',memory,()=>bad),value=>/could not be read/.test(value));assert.equal(held,one);
});

test('saves of one file never overlap, a failed one holds up nothing, and other files do not wait',async()=>{
 const {nextSave,saving}=require('../utils/save_queue.js'),saved=async file=>{while(saving(file))await saving(file);},log=[],ends={};
 const job=name=>()=>{log.push(name+' starts');return new Promise((resolve,reject)=>{ends[name]={resolve:()=>{log.push(name+' ends');resolve(name);},reject};});};
 const turn=()=>new Promise(resolve=>setImmediate(resolve));
 const one=nextSave('a',job('one')),two=nextSave('a',job('two')),thrown=nextSave('a',()=>{throw Error('refused');}),three=nextSave('a',job('three')),other=nextSave('b',job('other'));
 let idle=false;saved('a').then(()=>{idle=true;});
 await turn();assert.deepEqual(log,['one starts','other starts']);
 ends.one.resolve();assert.equal(await one,'one');await turn();assert.deepEqual(log.slice(2),['one ends','two starts']);
 ends.two.reject(Error('disk'));await assert.rejects(two,/disk/);await assert.rejects(thrown,/refused/);await turn();assert.equal(log.at(-1),'three starts');assert.equal(idle,false);
 ends.three.resolve();ends.other.resolve();assert.deepEqual(await Promise.all([three,other]),['three','other']);await saved('a');await turn();assert.equal(idle,true);
 assert.equal(await nextSave('a',async()=>'again'),'again');
});
