'use strict';
// What the weather page shows inside the crop, read in the page itself, and what may be believed of it.
// ADR: docs/adr/weather-delay.md
// A countdown may be this far from the clock (a slow look, whole seconds). Farther once may be a
// correction by its service; twice within SLIP_MS it runs at another speed, and has to run right for STRICT_MS first.
const TICK_MS=5000,OFF_S=2.5,STRICT_MS=10000,SLIP_MS=20000;
/** Runs in the page, in a world of its own: the page's scripts can't see or change it. Reads only; never a typed value. */
function lookInPage(crop){
  const inside=r=>r.width>0&&r.height>0&&r.left>=crop.x-1&&r.top>=crop.y-1&&r.right<=crop.x+crop.width+1&&r.bottom<=crop.y+crop.height+1;
  const COLON=/^\D*?(?:(\d{1,2}):)?(\d{1,3}):([0-5]\d)(\D*)$/,WORDS=/^\D*?(?:(\d{1,2})h(?:rs?|ours?)?)?(\d{1,3})m(?:ins?|inutes?)?([0-5]?\d)s(?:ecs?|econds?)?(\D*)$/i;
  const read=el=>{const t=(el.textContent||'').replace(/\s+/g,'');if(t.length>80)return null;const m=COLON.exec(t)||WORDS.exec(t);return m&&!/^[ap]\.?m/i.test(m[4])?Number(m[1]||0)*3600+Number(m[2])*60+Number(m[3]):null;};
  const top=(x,y)=>{let el=document.elementFromPoint(x,y);while(el?.shadowRoot){const deeper=el.shadowRoot.elementFromPoint(x,y);if(!deeper||deeper===el)break;el=deeper;}return el;};
  const up=el=>el.parentElement||el.getRootNode().host||null,within=(a,b)=>{for(let el=b;el;el=up(el))if(el===a)return true;return false;};
  const timers=[];let password=false,words='',seen=0;
  const walk=root=>{for(const el of root.children){
    if(++seen>20000)return;
    if(['script','style','noscript','template'].includes(el.localName))continue;
    const rect=el.getBoundingClientRect();
    const meets=rect.right>crop.x&&rect.left<crop.x+crop.width&&rect.bottom>crop.y&&rect.top<crop.y+crop.height;
    if(meets)for(const node of el.childNodes)if(node.nodeType===3)words+=' '+node.data;
    const seconds=inside(rect)?read(el):null;
    if(seconds!==null&&![...el.children].some(child=>read(child)!==null)){
      const x=rect.left+rect.width/2,y=rect.top+rect.height/2,over=top(x,y);
      if(el.checkVisibility({opacityProperty:true,visibilityProperty:true})&&over&&(within(over,el)||within(el,over)))timers.push({seconds,x:Math.round(x-crop.x),y:Math.round(y-crop.y)});
    }
    walk(el);if(el.shadowRoot)walk(el.shadowRoot);
  }};
  // A sign-in in a frame is seen too, but no countdown is taken from one. A frame of another site can't be read at all.
  const signIn=root=>{for(const el of root.querySelectorAll('*')){if(el.localName==='input'&&el.type==='password'&&el.getClientRects().length)password=true;if(el.shadowRoot)signIn(el.shadowRoot);if(el.localName==='iframe'&&el.getClientRects().length)try{if(el.contentDocument)signIn(el.contentDocument);}catch{/* Another site's. */}}};
  signIn(document);
  if(document.body)walk(document.body);
  const grid=[];for(let row=0;row<4;row++)for(let column=0;column<6;column++){let el=top(crop.x+crop.width*(column+.5)/6,crop.y+crop.height*(row+.5)/4),way='';for(;el;el=up(el))way+=el.localName+'/';grid.push(way);}
  return{address:location.origin+location.pathname,password,timers:timers.slice(0,20),allClear:(words.replace(/\s+/g,' ').match(/all[\s-]*clear/gi)||[]).length,grid,online:navigator.onLine,born:performance.timeOrigin,scrolled:scrollX!==0||scrollY!==0};
}
/** Which of the page's times counts down with the clock: the only proof that a number is a live countdown. */
function createTicking(){
  let rows=[];
  return{
    clear(){rows=[];},
    see(timers,at){
      const old=rows,used=new Set(),here=timers.map(timer=>{
        const was=old.find(row=>!used.has(row)&&Math.abs(row.x-timer.x)<=40&&Math.abs(row.y-timer.y)<=12)||{ticked:null,from:null,start:null,strict:0,slip:null};used.add(was);
        const drop=was.from?was.from.seconds-timer.seconds:0,passed=was.from?(at-was.from.at)/1000:0;
        // After a new strike it starts again higher up; its last tick still counts for TICK_MS, and by then it has to tick again.
        const ticks=drop>0&&drop<=Math.ceil(passed)+1&&drop>=Math.floor(passed)-2;
        let {ticked,start,strict,slip}=was;
        if(!start||drop<0)start={seconds:timer.seconds,at};
        else if(Math.abs(start.seconds-timer.seconds-(at-start.at)/1000)>OFF_S){
          // One that never ran yet, such as the page's first number while it loads, has nothing to answer for.
          if(ticked!==null||strict>at){if(slip!==null&&at-slip<=SLIP_MS)strict=at+STRICT_MS;slip=at;}
          start={seconds:timer.seconds,at};ticked=null;
        }
        if(ticks&&at>=strict)ticked=at;
        return{start,strict,slip,x:timer.x,y:timer.y,seconds:timer.seconds,seen:at,ticked,from:!was.from||drop!==0?{seconds:timer.seconds,at}:was.from};
      });
      // A flashing countdown is gone for a moment: what is known of it is kept, but it does not count as there.
      rows=[...here,...old.filter(row=>!used.has(row)&&at-row.seen<=TICK_MS)];
      return here.filter(row=>row.ticked!==null&&at-row.ticked<=TICK_MS&&row.seconds>0);
    }
  };
}
/** Whether a picture still shows what the crew agreed to: the countdown in the same place, and no new parts of the page. */
function sameView(now,agreed,crop){
  const near=Math.abs(now.timer.x-agreed.timer.x)<=Math.max(24,crop.width*.08)&&Math.abs(now.timer.y-agreed.timer.y)<=Math.max(10,crop.height*.08);
  const same=now.grid.filter((way,index)=>way===agreed.grid[index]).length;
  return near&&same>=Math.ceil(agreed.grid.length*2/3)&&now.allClear<=agreed.allClear;
}
module.exports={lookInPage,createTicking,sameView,TICK_MS};
