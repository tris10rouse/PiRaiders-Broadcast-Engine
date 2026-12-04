'use strict';
// Q-106: the approval store compacts itself. Every identity, label and window
// below is synthetic test data; every test removes its own temp folder.
const fs=require('node:fs/promises'),path=require('node:path'),os=require('node:os'),crypto=require('node:crypto'),cp=require('node:child_process');
const {createExchangeApprovalStore,EXCHANGE_APPROVAL_STORE_LIMITS:LIMITS}=require('../scripts/lib/exchange-approval-store.cjs');
const {canonicalExchangeJSON}=require('../scripts/lib/exchange-fingerprints.cjs');
const STORE='00000000-0000-4000-8000-000000000001',FEED='00000000-0000-4000-8000-000000000002',SNAP='00000000-0000-4000-8000-000000000003';
const RECORD=/^[0-9]{12}\.json$/;
const name=n=>String(n).padStart(12,'0')+'.json';
const tuple=(label,event='EV-SYNTHETIC')=>['2026-2027',event,'BOARD-SYNTHETIC','event',label];
function confirm(label,{epoch=1,provider='school-feed',event,start='2026-11-17T12:00:00-06:00',end='2026-11-17T14:00:00-06:00',policy='a'.repeat(64),offline=null}={}){
  return{type:'confirm',providerId:provider,machinePolicyFingerprint:policy,binding:{feedId:FEED,epoch},identityTuple:tuple(label,event),
    productionWindow:{start,end,prewarmMinutes:15},offline,confirmation:true};
}
function revoke(label,{epoch=1,provider='school-feed',event}={}){return{type:'revoke',providerId:provider,binding:{feedId:FEED,epoch},identityTuple:tuple(label,event),confirmation:true};}
const cas=head=>({expectedStoreId:STORE,expectedRevision:head.revision,expectedHeadSha256:head.headSha256});

if(process.argv[2]==='--compact-child'){
  // A compaction that stops dead (the parent kills it) at the n-th time it reaches `phase`.
  const [dir,phase,count]=process.argv.slice(3);let seen=0;
  const store=createExchangeApprovalStore({phase:async p=>{if(p===phase&&++seen===Number(count)){process.send({type:'barrier'});await new Promise(()=>{});}}});
  (async()=>{const head=await store.open(dir,STORE);const r=await store.compact(dir,cas(head),{after:0});process.send({type:'result',result:r},()=>process.disconnect());})();
}else{
  const test=require('node:test'),assert=require('node:assert/strict');
  async function fixture(t){
    const parent=await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(),'piraiders-compaction-')));
    t.after(()=>fs.rm(parent,{recursive:true,force:true,maxRetries:10,retryDelay:100}));
    return{parent,directory:path.join(parent,'approvals')};
  }
  async function write(store,dir,head,approval){const next=await store.append(dir,{...cas(head),approval});assert.equal(next.ok,true,next.code);return next;}
  async function records(dir){return(await fs.readdir(dir)).filter(n=>RECORD.test(n)).sort();}
  async function temps(dir){return(await fs.readdir(dir)).filter(n=>n.startsWith('.tmp-'));}
  // What the store answers for every selection: confirmed online, offline
  // pinned, revoked, window moved, policy changed, never seen, in this epoch,
  // another epoch and another provider.
  const LABELS=['online','pinned','revoked','moved','policy','gone','never'];
  function answers(head){
    assert.equal(head.ok,true,head.code);const out={};
    for(const provider of ['school-feed','other-feed'])for(const epoch of [1,2])for(const label of LABELS){
      const found=head.approvals.filter(a=>a.providerId===provider&&a.binding.feedId===FEED&&a.binding.epoch===epoch&&canonicalExchangeJSON(a.identityTuple)===canonicalExchangeJSON(tuple(label)));
      out[provider+'/'+epoch+'/'+label]=found.length?canonicalExchangeJSON(found):null;
    }
    return out;
  }
  const HISTORY=[confirm('online'),confirm('pinned'),confirm('pinned',{offline:{snapshotId:SNAP,playbackFingerprint:'b'.repeat(64)}}),
    confirm('revoked'),revoke('revoked'),confirm('moved'),confirm('moved',{end:'2026-11-17T15:00:00-06:00'}),
    confirm('policy'),confirm('policy',{policy:'c'.repeat(64)}),confirm('online',{epoch:2}),confirm('gone',{epoch:2}),revoke('gone',{epoch:2}),
    confirm('online',{provider:'other-feed'})];
  async function rich(t,options){
    const f=await fixture(t),store=createExchangeApprovalStore(options);let head=await store.initialize(f.directory,STORE);assert.equal(head.ok,true,head.code);
    for(const approval of HISTORY)head=await write(store,f.directory,head,approval);
    return{...f,store,head};
  }
  function rejected(v,code){assert.equal(v.ok,false);assert.deepEqual(v,{ok:false,scope:'exchange-approval-store',ready:false,code});}

  test('compaction never changes what the store answers, for every kind of record; revisions only grow; history goes',async t=>{
    const f=await rich(t),before=answers(f.head),live=f.head.approvals.length;
    assert.equal(live,6,'online, pinned, moved, policy, another epoch, another provider');
    assert.equal((await records(f.directory)).length,HISTORY.length+1);
    const c=await f.store.compact(f.directory,cas(f.head),{after:0});
    assert.equal(c.ok,true,c.code);assert.equal(c.compacted,true);assert.equal(c.changed,false);assert.equal(c.committed,true);
    assert.equal(c.removed,HISTORY.length+1);assert.equal(c.revision,f.head.revision+1+live,'a checkpoint and one carry per approval, after the old head');
    assert.deepEqual(answers(c),before);assert.deepEqual(c.approvals,f.head.approvals);
    const reopened=await createExchangeApprovalStore().open(f.directory,STORE);
    assert.deepEqual(answers(reopened),before);assert.equal(reopened.headSha256,c.headSha256);assert.equal(reopened.revision,c.revision);
    assert.deepEqual(await records(f.directory),Array.from({length:1+live},(_,i)=>name(f.head.revision+1+i)));
    assert.deepEqual(await temps(f.directory),[],'no temp file left');
    // The store goes on as before: a revocation, then compacted again.
    const next=await write(f.store,f.directory,reopened,revoke('online'));
    assert.equal(answers(next)['school-feed/1/online'],null);
    const again=await f.store.compact(f.directory,cas(next),{after:0});assert.equal(again.ok,true,again.code);
    assert.deepEqual(answers(again),answers(next));assert.equal((await records(f.directory)).length,1+next.approvals.length);
    // A compacted store with nothing after its block has nothing to do.
    const idle=await f.store.compact(f.directory,cas(again),{after:0});
    assert.equal(idle.ok,true);assert.equal(idle.compacted,false);assert.equal(idle.revision,again.revision);
    rejected(await f.store.open(f.directory,FEED),'APPROVAL_INVALID');
  });

  test('it runs only once enough superseded history stands: an eighth of the record limit by default',async t=>{
    const f=await fixture(t),store=createExchangeApprovalStore({limits:{...LIMITS,records:64}});
    let head=await store.initialize(f.directory,STORE);head=await write(store,f.directory,head,confirm('online'));
    for(let i=1;i<=7;i++)head=await write(store,f.directory,head,confirm('online',{end:'2026-11-17T14:'+String(i).padStart(2,'0')+':00-06:00'}));
    let c=await store.compact(f.directory,cas(head));
    assert.equal(c.ok,true);assert.equal(c.compacted,false,'7 superseded of a 64-record store: not yet');assert.equal((await records(f.directory)).length,9);
    head=await write(store,f.directory,head,confirm('online',{end:'2026-11-17T14:30:00-06:00'}));
    assert.equal((await store.compact(f.directory,cas(head),{after:9})).compacted,false,'a caller may ask for more');
    c=await store.compact(f.directory,cas(head));assert.equal(c.compacted,true,'8 superseded: compacted');
    assert.deepEqual(c.approvals,head.approvals);assert.equal((await records(f.directory)).length,2);
  });

  test('a stale head or bad arguments write nothing',async t=>{
    const f=await rich(t),names=await records(f.directory);
    rejected(await f.store.compact(f.directory,{...cas(f.head),expectedRevision:f.head.revision-1},{after:0}),'APPROVAL_CONFLICT');
    rejected(await f.store.compact(f.directory,{...cas(f.head),expectedHeadSha256:'0'.repeat(64)},{after:0}),'APPROVAL_CONFLICT');
    for(const bad of [[cas(f.head),{after:-1}],[cas(f.head),{after:LIMITS.records+1}],[cas(f.head),{proceed:true}],[cas(f.head),{other:1}],[{...cas(f.head),approval:null},{}],[{...cas(f.head),expectedRevision:'1'},{}]])
      rejected(await f.store.compact(f.directory,...bad),'APPROVAL_ARGUMENT_INVALID');
    assert.deepEqual(await records(f.directory),names);assert.deepEqual(await temps(f.directory),[]);
  });

  test('the hold is asked before every write: stopped midway leaves an abandoned block that changes nothing',async t=>{
    const f=await rich(t),before=answers(f.head),names=await records(f.directory);
    for(const no of [async()=>false,async()=>1,async()=>{throw Error('PRIVATE');},()=>undefined]){
      const r=await f.store.compact(f.directory,cas(f.head),{after:0,proceed:no});
      rejected(r,'APPROVAL_COMPACTION_HELD');assert.ok(!JSON.stringify(r).includes('PRIVATE'));
    }
    assert.deepEqual(await records(f.directory),names,'held before the first write: nothing written');
    let asked=0;
    rejected(await f.store.compact(f.directory,cas(f.head),{after:0,proceed:async()=>++asked<=3}),'APPROVAL_COMPACTION_HELD');
    assert.equal(asked,4);assert.equal((await records(f.directory)).length,names.length+3,'a checkpoint and two carries');
    let head=await f.store.open(f.directory,STORE);assert.deepEqual(answers(head),before);assert.equal(head.revision,f.head.revision+3);
    // The store takes writes after an abandoned block, and a later compaction finishes the job.
    head=await write(f.store,f.directory,head,confirm('never'));
    // Enough records after it that the checkpoint's count fits: it is still not a base (its carries were interrupted).
    for(let i=1;i<=6;i++)head=await write(f.store,f.directory,head,confirm('never',{end:'2026-11-17T14:0'+i+':00-06:00'}));
    const after=answers(head);
    for(const [k,v] of Object.entries(before))if(!k.endsWith('/never'))assert.equal(after[k],v,'every approval of before is still there: '+k);
    assert.notEqual(after['school-feed/1/never'],null);
    assert.deepEqual(answers(await createExchangeApprovalStore().open(f.directory,STORE)),after);
    const c=await f.store.compact(f.directory,cas(head),{after:0});assert.equal(c.ok,true,c.code);
    assert.deepEqual(answers(c),after);assert.equal((await records(f.directory)).length,1+head.approvals.length);
  });

  test('the hold is asked before every removal too: history left below the block is removed by the next compaction',async t=>{
    const f=await rich(t),before=answers(f.head),live=f.head.approvals.length;let asked=0;
    rejected(await f.store.compact(f.directory,cas(f.head),{after:0,proceed:async()=>++asked<=1+live+2}),'APPROVAL_COMPACTION_HELD');
    const names=await records(f.directory);assert.equal(names[0],name(2),'two removed, lowest first');
    // A gap among that history (a listing that caught a removal midway sees the same) changes nothing.
    await fs.unlink(path.join(f.directory,name(6)));
    const once=createExchangeApprovalStore({io:{...fs,async opendir(d){if(opened++)throw Object.assign(Error('read twice'),{code:'EIO'});return fs.opendir(d);}}});let opened=0;
    const read=await once.open(f.directory,STORE);assert.deepEqual(answers(read),before,'read once, the gap below the base ignored');
    const c=await f.store.compact(f.directory,cas(read),{after:0});
    assert.equal(c.ok,true,c.code);assert.equal(c.revision,read.revision,'no new block: only the rest of the history goes');
    assert.equal(c.removed,HISTORY.length+1-3);assert.deepEqual(answers(c),before);assert.equal((await records(f.directory)).length,1+live);
  });

  test('history a held compaction leaves on disk never blocks a write: revocations and confirmations still go in',async t=>{
    // Review of #220: 20 live approvals and 40 superseded records in an 80-record store; the block written, removal held.
    const f=await fixture(t),store=createExchangeApprovalStore({limits:{...LIMITS,records:80,approvals:32}});
    let head=await store.initialize(f.directory,STORE);
    for(let i=0;i<20;i++)head=await write(store,f.directory,head,confirm('m'+i));
    for(let i=0;i<40;i++)head=await write(store,f.directory,head,confirm('m'+(i%20),{end:'2026-11-17T14:'+String(1+Math.floor(i/20)).padStart(2,'0')+':00-06:00'}));
    let asked=0;
    rejected(await store.compact(f.directory,cas(head),{after:0,proceed:async()=>++asked<=21}),'APPROVAL_COMPACTION_HELD');
    assert.equal((await records(f.directory)).length,82,'the whole old history and the new block');
    head=await store.open(f.directory,STORE);
    head=await write(store,f.directory,head,revoke('m0'));
    head=await write(store,f.directory,head,confirm('new'));
    assert.equal(head.approvals.length,20);
    // The next compaction removes the old history first (so the disk never holds three generations), then compacts the rest.
    const phases=[],next=createExchangeApprovalStore({limits:{...LIMITS,records:80,approvals:32},phase:async p=>{phases.push(p);}});
    const c=await next.compact(f.directory,cas(head),{after:0});assert.equal(c.ok,true,c.code);
    assert.deepEqual(phases.slice(0,62),[...Array(61).fill('before-remove'),'created'],'the 61 old records go before the new block is written');
    assert.deepEqual(c.approvals,head.approvals);assert.equal((await records(f.directory)).length,1+20);
  });

  test('a temp file that goes while a read lists the folder is skipped; a read-back that fails removes nothing',async t=>{
    const f=await rich(t),before=answers(f.head),gone={name:'.tmp-'+crypto.randomUUID(),isFile:()=>true};
    const io={...fs,async opendir(dir){const entries=[gone];for await(const entry of await fs.opendir(dir))entries.push(entry);return(async function*(){yield*entries;})();}};
    assert.deepEqual(answers(await createExchangeApprovalStore({io}).open(f.directory,STORE)),before,'read once, no error');
    let listings=0;
    const failing={...fs,async opendir(dir){if(++listings===2)throw Object.assign(Error('io'),{code:'EIO'});return fs.opendir(dir);}};
    rejected(await createExchangeApprovalStore({io:failing}).compact(f.directory,cas(f.head),{after:0}),'APPROVAL_COMMIT_UNCERTAIN');
    assert.equal((await records(f.directory))[0],name(0),'nothing removed');
    assert.deepEqual(answers(await f.store.open(f.directory,STORE)),before);
  });

  // A real process killed in the middle: the store still answers as before.
  function child(t,dir,phase,count){
    const p=cp.fork(__filename,['--compact-child',dir,phase,String(count)],{stdio:['ignore','ignore','ignore','ipc'],execArgv:[]});
    const exit=new Promise(resolve=>p.once('exit',(code,signal)=>resolve({code,signal})));
    t.after(async()=>{if(p.exitCode===null&&p.signalCode===null)p.kill('SIGKILL');await exit;});
    const first=new Promise((resolve,reject)=>{p.once('message',resolve);setTimeout(()=>reject(Error('no message')),20000).unref();});
    return{p,exit,first};
  }
  for(const [phase,count,what] of [['synced',2,'a carry written and synced, not linked'],['before-link',4,'mid-block'],['published',1,'the checkpoint linked, its temp not yet removed'],
    ['published',7,'the whole block linked, before the read-back'],['before-remove',3,'two history records removed']]){
    test('a crash during compaction ('+what+') leaves the store answering exactly as before',async t=>{
      const f=await rich(t),before=answers(f.head),{p,exit,first}=child(t,f.directory,phase,count);
      const message=await first;assert.equal(message.type,'barrier','the child reached '+phase);p.kill('SIGKILL');await exit;
      const head=await createExchangeApprovalStore().open(f.directory,STORE);assert.deepEqual(answers(head),before);
      assert.ok(head.revision>=f.head.revision,'revisions never go back');
      const c=await createExchangeApprovalStore().compact(f.directory,cas(head),{after:0});assert.equal(c.ok,true,c.code);
      assert.deepEqual(answers(c),before);assert.equal((await records(f.directory)).length,1+f.head.approvals.length);
    });
  }

  test('a full disk midway writes no half record and leaves the store answering as before; so does a failed removal',async t=>{
    const f=await rich(t),before=answers(f.head);let opened=0;
    const io={...fs,async open(...args){const handle=await fs.open(...args);if(args[1]!=='wx'||++opened!==3)return handle;
      return{stat:handle.stat.bind(handle),sync:handle.sync.bind(handle),close:handle.close.bind(handle),
        async writeFile(bytes){await handle.writeFile(bytes.subarray(0,7));throw Object.assign(Error('no space'),{code:'ENOSPC'});}};}};
    rejected(await createExchangeApprovalStore({io}).compact(f.directory,cas(f.head),{after:0}),'APPROVAL_IO_FAILED');
    // No half record: the partial bytes stay only in a private temp (as for any failed write, never collected by guess).
    assert.ok((await temps(f.directory)).length<=1);assert.equal((await records(f.directory)).length,HISTORY.length+1+2);
    let head=await f.store.open(f.directory,STORE);assert.deepEqual(answers(head),before);
    head=await write(f.store,f.directory,head,confirm('never'));const now=answers(head);
    let unlinks=0;
    const failing={...fs,async unlink(target){if(RECORD.test(path.basename(target))&&++unlinks===2)throw Object.assign(Error('io'),{code:'EIO'});return fs.unlink(target);}};
    rejected(await createExchangeApprovalStore({io:failing}).compact(f.directory,cas(head),{after:0}),'APPROVAL_IO_FAILED');
    head=await f.store.open(f.directory,STORE);assert.deepEqual(answers(head),now);
    const c=await f.store.compact(f.directory,cas(head),{after:0});assert.equal(c.ok,true,c.code);assert.deepEqual(answers(c),now);
  });

  test('a write by another writer during compaction wins; the compaction stops with a conflict and removes nothing',async t=>{
    const f=await fixture(t);let fired=false;const other=createExchangeApprovalStore();
    const store=createExchangeApprovalStore({phase:async p=>{
      if(p!=='published'||fired)return;fired=true;
      const h=await other.open(f.directory,STORE);await write(other,f.directory,h,confirm('never'));
    }});
    let head=await other.initialize(f.directory,STORE);
    for(const approval of HISTORY)head=await write(other,f.directory,head,approval);
    const names=await records(f.directory);
    rejected(await store.compact(f.directory,cas(head),{after:0}),'APPROVAL_CONFLICT');
    const now=await other.open(f.directory,STORE);
    assert.notEqual(now.approvals.find(a=>a.identityTuple[4]==='never'),undefined,'the other write stands');
    assert.deepEqual((await records(f.directory)).slice(0,names.length),names,'nothing removed');
  });

  test('the block is read back before any history goes: a write after it, or other bytes read back, remove nothing',async t=>{
    // Another writer right after the last carry: nothing removed.
    const f=await fixture(t),other=createExchangeApprovalStore();let head=await other.initialize(f.directory,STORE);
    for(const approval of HISTORY)head=await write(other,f.directory,head,approval);
    const live=head.approvals.length;let published=0;
    const racing=createExchangeApprovalStore({phase:async p=>{if(p==='published'&&++published===1+live){const h=await other.open(f.directory,STORE);await write(other,f.directory,h,confirm('never'));}}});
    rejected(await racing.compact(f.directory,cas(head),{after:0}),'APPROVAL_CONFLICT');
    assert.equal((await records(f.directory))[0],name(0),'nothing removed');
    // The read-back reads other bytes than were written (the last carry, another window): nothing removed.
    const g=await rich(t),last=path.join(g.directory,name(g.head.revision+1+live)),substitute=path.join(g.parent,'substitute.json');
    let done=0,swap=false;
    const io={...fs,
      async opendir(dir){if(done===1+live)swap=true;return fs.opendir(dir);},
      async lstat(p,o){if(swap&&p===last){if(!await fs.stat(substitute).catch(()=>null))await forge();return fs.lstat(substitute,o);}return fs.lstat(p,o);},
      async open(p,...rest){if(swap&&p===last)return fs.open(substitute,...rest);return fs.open(p,...rest);}};
    async function forge(){const r=JSON.parse(await fs.readFile(last,'utf8'));r.approval.productionWindow.end=r.approval.productionWindow.end.replace(':00.000Z',':01.000Z');
      await fs.writeFile(substitute,canonicalExchangeJSON(r)+'\n');}
    const swapping=createExchangeApprovalStore({io,phase:async p=>{if(p==='published')done++;}});
    rejected(await swapping.compact(g.directory,cas(g.head),{after:0}),'APPROVAL_CONFLICT');
    assert.equal(swap,true);assert.equal((await records(g.directory))[0],name(0),'nothing removed');
  });

  test('history is removed only in the store\'s own folder, and a record already gone is skipped',async t=>{
    const f=await rich(t);let moved=false;
    const store=createExchangeApprovalStore({phase:async p=>{
      if(p!=='before-remove'||moved)return;moved=true;
      await fs.rename(f.directory,f.directory+'-moved');await fs.cp(f.directory+'-moved',f.directory,{recursive:true});
    }});
    rejected(await store.compact(f.directory,cas(f.head),{after:0}),'APPROVAL_INVALID');
    assert.equal((await records(f.directory))[0],name(0),'the folder now at that name is untouched');
    const g=await rich(t),live=g.head.approvals.length;let gone=false;
    const skipping=createExchangeApprovalStore({phase:async p=>{if(p==='before-remove'&&!gone){gone=true;await fs.unlink(path.join(g.directory,name(0)));}}});
    const c=await skipping.compact(g.directory,cas(g.head),{after:0});assert.equal(c.ok,true,c.code);
    assert.equal(c.removed,HISTORY.length);assert.equal((await records(g.directory)).length,1+live);assert.deepEqual(answers(c),answers(g.head));
  });

  test('a read that listed records a compaction then removed reads again and answers the same',async t=>{
    const f=await rich(t),before=answers(f.head);let once=false;
    const io={...fs,async opendir(dir){
      const entries=[];for await(const entry of await fs.opendir(dir))entries.push(entry);
      if(!once){once=true;const c=await createExchangeApprovalStore().compact(f.directory,cas(f.head),{after:0});assert.equal(c.ok,true,c.code);}
      return(async function*(){yield*entries;})();
    }};
    assert.deepEqual(answers(await createExchangeApprovalStore({io}).open(f.directory,STORE)),before);assert.equal(once,true);
    // A listing that caught a removal midway (a gap) reads again too; a gap that stays fails closed.
    let gaps=1;
    const gapped={...fs,async opendir(dir){const entries=[];for await(const entry of await fs.opendir(dir))entries.push(entry);
      const sorted=entries.filter(e=>RECORD.test(e.name)).sort((a,b)=>a.name<b.name?-1:1),drop=gaps-->0&&sorted.length>2?sorted[1].name:null;
      return(async function*(){for(const e of entries)if(e.name!==drop)yield e;})();}};
    const g=await rich(t),gBefore=answers(g.head);
    assert.deepEqual(answers(await createExchangeApprovalStore({io:gapped}).open(g.directory,STORE)),gBefore);
    await fs.unlink(path.join(g.directory,name(3)));
    rejected(await g.store.open(g.directory,STORE),'APPROVAL_INVALID');
  });

  // Records written by hand, to show each on-disk rule fails closed.
  function bytesOf(record){return Buffer.from(canonicalExchangeJSON(record)+'\n');}
  async function chain(dir,from,parent,list){
    for(const [i,part] of list.entries()){
      const record={schemaVersion:1,storeId:STORE,revision:from+i,parentSha256:parent,approval:null,...part},bytes=bytesOf(record);
      await fs.writeFile(path.join(dir,name(from+i)),bytes);parent=crypto.createHash('sha256').update(bytes).digest('hex');
    }
  }
  test('blocks on disk are checked: counts, order, matching carries, kinds and where a base may stand',async t=>{
    const cases={
      'an abandoned checkpoint whose count is not the live count':(h,a)=>[{kind:'checkpoint',carried:a.length+1},{kind:'carry',approval:a[0]},{kind:'approval',approval:revoke('online')}],
      'an abandoned carry that is not the live approval':(h,a)=>[{kind:'checkpoint',carried:a.length},{kind:'carry',approval:a[1]}],
      'base carries out of key order':(h,a)=>[{kind:'checkpoint',carried:2},{kind:'carry',approval:a[1]},{kind:'carry',approval:a[0]}],
      'a base carrying one approval twice':(h,a)=>[{kind:'checkpoint',carried:2},{kind:'carry',approval:a[0]},{kind:'carry',approval:a[0]}],
      'a carry with no checkpoint':(h,a)=>[{kind:'carry',approval:a[0]}],
      'a carry of a revocation':(h,a)=>[{kind:'checkpoint',carried:1},{kind:'carry',approval:revoke('online')}],
      'a checkpoint carrying an approval field':(h,a)=>[{kind:'checkpoint',carried:0,approval:a[0]}],
      'a checkpoint over the approval limit':()=>[{kind:'checkpoint',carried:LIMITS.approvals+1}],
      'a second genesis, with no parent':()=>[{kind:'genesis',parentSha256:null}],
    };
    for(const [what,make] of Object.entries(cases)){
      const f=await rich(t),a=[...f.head.approvals].sort((x,y)=>{const k=v=>canonicalExchangeJSON([v.providerId,v.binding.feedId,v.binding.epoch,v.identityTuple]);return k(x)<k(y)?-1:1;});
      await chain(f.directory,f.head.revision+1,f.head.headSha256,make(f.head,a));
      rejected(await f.store.open(f.directory,STORE),'APPROVAL_INVALID');void what;
    }
    // A complete base carrying more approvals than the store allows.
    const big=await fixture(t),full=createExchangeApprovalStore();let b=await full.initialize(big.directory,STORE);
    for(const label of ['v','w','x','y','z'])b=await write(full,big.directory,b,confirm(label));
    const small=createExchangeApprovalStore({limits:{...LIMITS,approvals:4}});
    await chain(big.directory,b.revision+1,b.headSha256,[{kind:'checkpoint',carried:5},...b.approvals.map(approval=>({kind:'carry',approval}))]);
    assert.equal((await full.open(big.directory,STORE)).ok,true);rejected(await small.open(big.directory,STORE),'APPROVAL_INVALID');
    // History removed with no complete base above it fails closed.
    const g=await rich(t);await fs.unlink(path.join(g.directory,name(0)));rejected(await g.store.open(g.directory,STORE),'APPROVAL_INVALID');
    // A hand-written block that is complete and right reads as the base, and the history below it is not read.
    const h=await rich(t),sorted=[...h.head.approvals].sort((x,y)=>{const k=v=>canonicalExchangeJSON([v.providerId,v.binding.feedId,v.binding.epoch,v.identityTuple]);return k(x)<k(y)?-1:1;});
    await chain(h.directory,h.head.revision+1,h.head.headSha256,[{kind:'checkpoint',carried:sorted.length},...sorted.map(approval=>({kind:'carry',approval}))]);
    await fs.writeFile(path.join(h.directory,name(1)),'superseded, never read\n');
    assert.deepEqual(answers(await h.store.open(h.directory,STORE)),answers(h.head));
  });

  test('a store too full to take another write still compacts, and then takes writes again',async t=>{
    const f=await fixture(t),store=createExchangeApprovalStore({limits:{...LIMITS,records:8,approvals:4}});
    let head=await store.initialize(f.directory,STORE);
    for(const label of ['a','b','c'])head=await write(store,f.directory,head,confirm(label));
    for(let i=1;i<=4;i++)head=await write(store,f.directory,head,confirm('a',{end:'2026-11-17T14:0'+i+':00-06:00'}));
    rejected(await store.append(f.directory,{...cas(head),approval:revoke('b')}),'APPROVAL_CAPACITY_EXCEEDED');
    const c=await store.compact(f.directory,cas(head),{after:0});assert.equal(c.ok,true,c.code);assert.deepEqual(c.approvals,head.approvals);
    const next=await write(store,f.directory,c,revoke('b'));assert.equal(next.approvals.length,2,'the revocation now fits');
  });

  // A season the way Game Day writes it (the acceptance pass's own rules and
  // order: compaction first and only while no game is on, then revocations,
  // then confirmations). Every write replays the store, so the test runs on a
  // store a 64th of the real size (64 records, 32 approvals) with a season of
  // 16 events: 320 writes, five times what that store holds without
  // compaction (for the real store: a 100-event season of 5 media with every
  // window moved six times, or three seasons of the row's example).
  const {planAcceptance,heldAt}=require('../scripts/lib/game-day-acceptance.cjs');
  test('a season many times the store\'s size fits: 16 events with 5 media each, every window moved twice, every event finished and revoked',async t=>{
    const f=await fixture(t),limits={...LIMITS,records:LIMITS.records/64,approvals:LIMITS.approvals/64},store=createExchangeApprovalStore({limits});
    let head=await store.initialize(f.directory,STORE);
    const POLICY='a'.repeat(64),HOUR=3600000,DAY=24*HOUR,T0=Date.parse('2026-08-28T00:00:00Z'),EVENTS=16,MEDIA=5;
    // Event i plays on day i, 19:00 to 22:00 UTC; the day before, its window moves by 30 minutes at 10:00 and again at 11:00.
    const moves=(i,now)=>now>=T0+(i-1)*DAY+11*HOUR?2:now>=T0+(i-1)*DAY+10*HOUR?1:0;
    const iso=ms=>new Date(ms).toISOString();
    function catalog(now){
      const events=[];
      for(let i=0;i<EVENTS;i++){
        if(now<T0+(i-2)*DAY+9*HOUR||now>=T0+(i+2)*DAY)continue;// listed from two days before until two days after
        const shift=moves(i,now)*30*60000;
        events.push({eventKey:'EV-'+i,eligibility:{eligible:true,reasonCodes:[]},
          timingProposal:{broadcastWindow:{startsAt:iso(T0+i*DAY+19*HOUR+shift),endsAt:iso(T0+i*DAY+22*HOUR+shift)}},
          selections:Array.from({length:MEDIA},(_,k)=>({selectionId:'s-'+i+'-'+k,identityTuple:tuple('media-'+k,'EV-'+i),manifestState:'complete'}))});
      }
      return events;
    }
    const counts={writes:0,compactions:0,heldPasses:0,maxRecords:0,maxLive:0};
    async function pass(now){
      const records=head.approvals.filter(a=>a.type==='confirm');
      const plan=planAcceptance({events:catalog(now),records,policyFingerprint:POLICY,nowMs:now});
      const windows=[...[...plan.windowsByEvent.values()].flat(),...records.map(a=>a.productionWindow)];
      if(heldAt(windows,now))counts.heldPasses++;
      else if(typeof store.compact==='function'){
        const c=await store.compact(f.directory,cas(head),{proceed:async()=>!heldAt(windows,now)});assert.equal(c.ok,true,c.code);
        if(c.compacted){counts.compactions++;assert.deepEqual(c.approvals,head.approvals,'nothing confirmed or revoked changes');}head=c;
      }
      const binding={feedId:FEED,epoch:1};
      for(const item of plan.revoke){head=await write(store,f.directory,head,{type:'revoke',providerId:'school-feed',binding,identityTuple:item.identityTuple,confirmation:true});counts.writes++;}
      for(const item of plan.confirm){head=await write(store,f.directory,head,{type:'confirm',providerId:'school-feed',machinePolicyFingerprint:POLICY,binding,
        identityTuple:item.identityTuple,productionWindow:item.productionWindow,offline:item.offline,confirmation:true});counts.writes++;}
      counts.maxRecords=Math.max(counts.maxRecords,(await records_(f.directory)).length);counts.maxLive=Math.max(counts.maxLive,head.approvals.length);
    }
    const records_=records;
    for(let day=-2;day<EVENTS+2;day++)for(const hour of [9,10,11,20,23.5])await pass(T0+day*DAY+hour*HOUR);
    assert.equal(counts.writes,EVENTS*MEDIA*4,'each media confirmed, moved twice and revoked');
    assert.deepEqual(head.approvals,[],'every event finished and revoked');
    assert.ok(counts.heldPasses>=EVENTS,'a pass during every game, held');
    assert.ok(counts.compactions>0);
    assert.ok(counts.maxRecords<=limits.records,'never more records than the store takes: '+counts.maxRecords);
    assert.ok(counts.maxRecords<=1+counts.maxLive+limits.records/8+2*MEDIA*2,'history stays small: '+counts.maxRecords);
  });
}
