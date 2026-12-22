'use strict';
const {RossTalkBridge}=require('./rosstalk-bridge.cjs');
const CODE=/^[A-Z][A-Z0-9_]{0,63}$/;
// Issue #311: the one RossTalk address of a game with several outputs. The socket, the allowed
// senders and the framing are the bridge's own, unchanged. A button is looked up in the table as
// it is now and handed to its output, whose own bridge keeps the order and lets Stop go first:
// here nothing waits for another output.
class SwitcherListener extends RossTalkBridge {
  constructor(config,{table,press,heard=()=>{},allowEphemeral=false}){
    super(config,{handleCommand:async()=>{},prioritizeStop:true,allowEphemeral});
    Object.assign(this,{table,press,heard,waiting:0});
    this.on('result',value=>{if(value.code==='SOURCE_DENIED')this.tell({refused:true});});
  }
  tell(value){try{this.heard(Object.freeze({...value,at:Date.now()}));}catch{}}
  parse(line){
    const number=/^GPI ([0-9]{1,5})$/.exec(line);
    if(!number||number[0]!==line||Number(number[1])>65535)return{ok:false,code:'MALFORMED_COMMAND'};
    const gpi=Number(number[1]),row=this.table().find(value=>value.gpi===gpi);
    if(!row){this.tell({gpi,worked:false,listed:false});return{ok:false,code:'UNMAPPED_GPI'};}
    return{ok:true,command:{gpi,action:row.action,output:row.output}};
  }
  admit(request){
    if(this.closed||this.faulted){this.rejectRequest(request,'CLOSED');return false;}
    if(request.action!=='stop'&&this.waiting>=this.config.maxQueue){this.rejectRequest(request,'BUSY');return false;}
    this.waiting++;this.accepted(request);
    let pressed;try{pressed=Promise.resolve(this.press({output:request.output,action:request.action}));}catch{pressed=Promise.resolve(null);}
    void pressed.catch(()=>null).then(value=>{
      this.waiting--;const ok=value?.ok===true;
      this.settlePriority(request,ok?'completed':'failed',ok?undefined:typeof value?.code==='string'&&CODE.test(value.code)?value.code:'HANDLER_FAILED');
      this.tell({gpi:request.gpi,worked:ok,listed:true});
    });
    return true;
  }
}
module.exports={SwitcherListener};
