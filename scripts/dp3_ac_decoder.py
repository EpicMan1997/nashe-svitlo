"""Diagnostic-only decoder for DP3 DisplayPropertyUpload.

Reference: ioBroker.ecoflow-mqtt lib/dict_data/ef_deltapro3_data.js,
DisplayPropertyUpload (cmdFunc 254, cmdId 21). Fields are optional;
never use absent fields as zero. This intentionally does not infer grid state.
"""
DECODER = r"""
function dp3AcEvidence(payload,cmdFunc,cmdId){
 if(cmdFunc!==254||cmdId!==21||!(payload instanceof Uint8Array)||
    payload.length===0||payload.length>65536)return null;
 let i=0;
 const fields=new Map();
 function varint(){
  let value=0n;
  for(let shift=0n;shift<70n&&i<payload.length;shift+=7n){
   const byte=payload[i++];
   if(shift===63n&&byte>1)throw Error('invalid_varint');
   value|=BigInt(byte&127)<<shift;
   if(!(byte&128))return value;
  }
  throw Error('invalid_varint');
 }
 function store(field,value){
  if(fields.has(field)&&!Object.is(fields.get(field),value))fields.set(field,null);
  else fields.set(field,value);
 }
 try{
  while(i<payload.length){
   const key=varint(),field=Number(key>>3n),wire=Number(key&7n);
   if(!field||field>536870911)throw Error('invalid_tag');
   if(([47,61,62,202].includes(field)&&wire!==0)||
      ([3,4,54].includes(field)&&wire!==5))store(field,null);
   if(wire===0){
    const val=varint();
    if([47,61,62,202].includes(field))store(field,val<=4294967295n?Number(val):null);
   }else if(wire===5){
    if(i+4>payload.length)throw Error('truncated_float');
    if([3,4,54].includes(field))store(field,new DataView(payload.buffer,payload.byteOffset+i,4).getFloat32(0,true));
    i+=4;
   }else if(wire===1){
    i+=8;
   }else if(wire===2){
    const len=varint();
    if(len>BigInt(payload.length-i))throw Error('invalid_length');
    i+=Number(len);
   }else throw Error('invalid_wire');
   if(i>payload.length)throw Error('truncated_field');
  }
 }catch{return null;}
 const discrete=(field,values)=>!fields.has(field)?'missing':
    fields.get(field)!==null&&Object.hasOwn(values,fields.get(field))?values[fields.get(field)]:'invalid';
 const raw=fields.get(62);
 const frequency=!fields.has(62)?'missing':raw===0?'zero':
   Number.isInteger(raw)&&raw>=45&&raw<=65?'nominal':'invalid';
 const watts=(field)=>{const value=fields.get(field);return !fields.has(field)?'missing':
   typeof value==='number'&&Number.isFinite(value)&&value>=0&&value<=20000?
   value>2?'positive':value===0?'zero':'small':'invalid';};
 const a=fields.get(3),b=fields.get(4);
 const pair=[a,b].every(v=>typeof v==='number'&&Number.isFinite(v)&&v>=0&&v<=20000)
   ?a<=10&&b-a>=50?'battery':a>=30&&a-b>=-10?'input':
      a===0&&b===0?'idle':'ambiguous':'missing';
 return {flag:discrete(61,{0:'disconnected',1:'connected'}),
   flow:discrete(47,{0:'inactive',2:'active'}),
   charger:discrete(202,{0:'off',1:'on'}),frequency,acPower:watts(54),pair};
}
"""
