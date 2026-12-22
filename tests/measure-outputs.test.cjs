'use strict';
// Q-166: the arithmetic of the three-output cost measurement (its Windows run
// is in the prepared-event proof): only the senders' own trees are counted.
const test=require('node:test'),assert=require('node:assert/strict'),path=require('node:path'),{PNG}=require('pngjs');
const {COST_QUERY,fixedCode,outputCost,gpuUse,machineBusy,picture,costProfile,measureOutputs}=require('../scripts/measure-outputs-windows.cjs');
const {normalizePreparedEventProfile}=require('../scripts/lib/prepared-event-profile.cjs');
const {outputNdiNames,outputProfile}=require('../scripts/lib/output-set.cjs');
const T0=638000000000000000n;
function row(pid,parent,cpu,{born=1,mem=1048576*100}={}){return{ProcessId:pid,ParentProcessId:parent,ExecutablePath:'C:\\proof\\p'+pid+'.exe',WorkingSetSize:mem,KernelModeTime:cpu,UserModeTime:cpu,CreationUtcTicks:String(T0+BigInt(born))};}
const reading=(seconds,rows,gpu=null)=>({at:String(T0+BigInt(100+seconds*1e7)),rows,gpu});

test('cost counts each sender\'s own process tree, a late child from its start, and nothing else on the PC',()=>{
  const before=reading(0,[row(10,1,0),row(11,10,1e7,{born:2}),row(20,1,0),row(99,1,5e7)]);
  // 8 s later: host 10's child used 2x4e7 (8 s of one core), a new grandchild 2x1e7, host 20 1 s in all; process 99 is not ours.
  const after=reading(8,[row(10,1,0),row(11,10,5e7,{born:2}),row(12,11,1e7,{born:50}),row(20,1,5e6),row(99,1,99e7)]);
  assert.deepEqual(outputCost(before,after,[10,20],{cores:4}),{seconds:8,processes:4,coresUsed:1.38,cpuPercentOfPc:34.38,memoryMB:400});
  assert.equal(outputCost(before,after,[20],{cores:4}).coresUsed,0.13);
});
test('a reading that cannot be trusted fails instead of answering a number',()=>{
  const rows=[row(10,1,0)];
  assert.throws(()=>outputCost(reading(1,rows),reading(1,rows),[10],{cores:4}),/COST_READING_INVALID/);
  assert.throws(()=>outputCost(reading(0,rows),reading(1,rows),[],{cores:4}),/COST_READING_INVALID/);
  assert.throws(()=>outputCost(reading(0,rows),reading(1,[{...row(10,1,0),UserModeTime:'x'}]),[10],{cores:4}),/COST_ROW_INVALID/);
  assert.throws(()=>outputCost(reading(0,rows),reading(1,[row(11,1,0)]),[10],{cores:4}));
});
test('GPU use is the senders\' engines only, and null (not zero) on a PC without the counters',()=>{
  const rows=[row(10,1,0),row(11,10,0,{born:2}),row(99,1,0)];
  assert.equal(gpuUse(reading(0,rows),[10]),null);assert.equal(gpuUse(reading(0,rows,[]),[10]),null);
  assert.equal(gpuUse(reading(0,rows,[{InstanceName:'pid_11_luid_0x0_eng_0_engtype_3D',CookedValue:12.5},{InstanceName:'pid_11_luid_0x0_eng_1_engtype_Copy',CookedValue:1},{InstanceName:'pid_99_luid_0x0_eng_0_engtype_3D',CookedValue:50}]),[10]),13.5);
});
test('whole-PC use comes from every core\'s times',()=>{
  const cpu=(user,idle)=>({times:{user,nice:0,sys:0,idle,irq:0}});
  assert.equal(machineBusy([cpu(0,0),cpu(0,0)],[cpu(75,25),cpu(25,75)]),50);assert.equal(machineBusy([cpu(1,1)],[cpu(1,1)]),null);
});
test('the picture is full size, detailed, and carries the receiver\'s five check points',()=>{
  const png=PNG.sync.read(picture(3)),at=(x,y)=>[...png.data.subarray((y*png.width+x)*4,(y*png.width+x)*4+3)];
  assert.deepEqual([png.width,png.height],[1920,1080]);
  for(const [x,y] of [[960,540],[480,270],[1440,270],[480,810],[1440,810]])assert.deepEqual(at(x,y),[20,160,60]);
  const seen=new Set();for(let x=0;x<400;x++)seen.add(at(x,10).join());assert.ok(seen.size>100,'detail, not a flat colour');
});
test('the measured profile is one the app accepts, on each of the three outputs',()=>{
  const dir=path.resolve('cost'),names=outputNdiNames('PiRaiders-Cost-CI-0');
  const raw=costProfile({label:names[0],port:20000,dir,sourceDir:path.join(dir,'s'),casparDirectory:path.join(dir,'c'),ndiRuntimeDirectory:path.join(dir,'n'),nowMs:Date.now()});
  const all=[1,2,3].map(n=>normalizePreparedEventProfile(outputProfile(raw,n,names[n-1])));
  assert.equal(new Set(all.map(value=>value.output.name)).size,3);assert.equal(new Set(all.map(value=>value.caspar.runtimeDir)).size,3);
  assert.ok(all.every(value=>value.playback.mode==='auto'&&value.playback.transition.durationMs===500));
});
test('the measurement runs only on Windows and asks for no names, command lines or users',async()=>{
  if(process.platform!=='win32')await assert.rejects(measureOutputs({}),/WINDOWS_REQUIRED/);
  assert.doesNotMatch(COST_QUERY,/CommandLine|GetOwner|UserName/);
});
test('a failure is reported as a fixed code, never the system\'s words',()=>{
  assert.equal(fixedCode(new assert.AssertionError({message:'COST_SENDER_LOST'})),'COST_SENDER_LOST');
  assert.equal(fixedCode(Object.assign(Error('spawn C:\\private'),{code:'ENOENT'})),'ENOENT');
  assert.equal(fixedCode(Error('C:\\private is locked')),'ASSERTION_OR_COMPONENT');
});
