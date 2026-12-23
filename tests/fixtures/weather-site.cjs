'use strict';
// A made-up weather page, with a countdown that can be reset, frozen, moved, signed out or cut off. No real service is asked.
const http=require('node:http');
const page=`<!doctype html><title>Made-up weather</title><style>body{margin:0;font:16px Arial;background:#eee}#zone{position:absolute;left:100px;top:200px;width:400px;height:160px;background:#b00;color:#fff}
#label{font-size:20px;padding:16px}#time{font-size:64px;padding:0 16px}#clock{position:absolute;left:300px;top:20px}#other{position:absolute;left:600px;top:200px}</style>
<div id="zone"><div id="label">Lightning delay</div><div id="time"><span>--</span></div><div id="clock"></div></div><div id="other">Staff phone list (made up)</div>
<script>let end=0,state={};const pad=n=>String(n).padStart(2,'0');
async function poll(){try{state=await(await fetch('/api/now',{cache:'no-store'})).json();end=performance.now()+state.left*1000}catch{}}
function draw(){const zone=document.getElementById('zone');if(state.signedOut){document.body.innerHTML='<h1>Sign in</h1><input type="password">';return}
zone.style.left=(state.moved?700:100)+'px';const left=Math.max(0,Math.ceil((end-performance.now())/1000));document.getElementById('clock').textContent='7:42 PM';
const text=pad(Math.floor(left/60))+':'+pad(left%60);if(!state.frozen&&state.left!==undefined)document.getElementById('time').innerHTML=left?'<span>'+text.slice(0,2)+'</span>:<span>'+text.slice(3)+'</span>':'ALL CLEAR';
if(state.framed&&!document.querySelector('iframe')){const f=document.createElement('iframe');f.srcdoc='<input type="password">';f.style='position:absolute;left:700px;top:500px';document.body.append(f)}
if(state.covered&&!document.getElementById('note')){const n=document.createElement('div');n.id='note';n.textContent='A message for staff';n.style='position:absolute;left:0;top:0;width:1280px;height:900px;background:#fff';document.body.append(n)}}
poll().then(()=>{draw();setInterval(draw,200);if(!state.quiet)setInterval(poll,1000)});</script>`;
async function weatherSite(){
  const state={left:0,signedOut:false,moved:false,frozen:false,covered:false,quiet:false,framed:false,login:false,empty:false},asked=[];let until=0,down=false;const sockets=new Set();
  const server=http.createServer((req,res)=>{
    if(down)return req.socket.destroy();asked.push({url:req.url,cookie:req.headers.cookie||null});
    if(req.url==='/api/now')return res.setHeader('content-type','application/json'),res.end(JSON.stringify({...state,left:Math.max(0,(until-Date.now())/1000)}));
    if(req.url==='/login')return res.setHeader('content-type','text/html'),res.end('<h1>Sign in</h1><input type="email">');
    if(req.url==='/lightning'&&state.empty)return res.statusCode=204,res.end();
    if(req.url==='/lightning'&&state.login)return res.statusCode=302,res.setHeader('location','/login'),res.end();
    if(req.url==='/lightning')return res.setHeader('content-type','text/html'),res.end(page);
    res.statusCode=404;res.end();
  });
  server.on('connection',socket=>{sockets.add(socket);socket.on('close',()=>sockets.delete(socket));});
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
  return{url:'http://127.0.0.1:'+server.address().port+'/lightning',crop:{x:100,y:200,width:400,height:160},state,asked,strike:seconds=>{until=Date.now()+seconds*1000;},
    cut(value=true){down=value;if(value)for(const socket of sockets)socket.destroy();},close:()=>new Promise(resolve=>{for(const socket of sockets)socket.destroy();server.close(resolve);})};
}
module.exports={weatherSite};
