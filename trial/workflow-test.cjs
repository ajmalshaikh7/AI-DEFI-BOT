const vm=require('node:vm'),fs=require('node:fs'),assert=require('node:assert/strict')
const nodes={},events={},calls=[]
const element=id=>nodes[id]??={replaceChildren(){},insertRow(){return {insertCell(){return {}}}}}
let chain='0x64',block=100,callback,mismatch=false
const address=i=>'0x'+i.toString(16).padStart(40,'0')
const word=i=>BigInt(i).toString(16).padStart(64,'0')
const context={document:{getElementById:element},window:{ethereum:{on:(k,v)=>events[k]=v,request:async({method})=>{
 calls.push(method)
 return {eth_chainId:chain,eth_requestAccounts:[address(1)],eth_getBalance:'0x0',eth_call:'0x0'}[method]
}}},setTimeout:cb=>callback=cb,clearTimeout(){},AbortSignal,fetch:async(url,opts)=>{
 let result
 if(!opts.body)return Response.json({data:[1,2].map(i=>({attributes:{address:address(i),volume_usd:{h24:2000},reserve_in_usd:20000}}))})
 const {method,params}=JSON.parse(opts.body)
 if(method==='eth_call'){
  const {data,to}=params[0]
  if(data.startsWith('0xe6a43905'))result='0x'+word(data.includes('9c58bacc')&&data.includes('e91d153e')?(to.startsWith('0xa8')?1:2):0)
  else if(data==='0x0dfe1681')result='0x'+word('0x9c58bacc331c9aa871afd802db6379a98e80cedb')
  else if(data==='0xd21220a7')result='0x'+word('0xe91d153e0b41518a2ce8dd3d7944fa863463a97d')
  else result='0x'+word(100n*10n**18n)+word((to===address(1)?10000n:10200n)*10n**18n)+word(0)
 }else result={eth_chainId:'0x64',eth_gasPrice:'0x3b9aca00',eth_blockNumber:'0x'+block.toString(16),eth_getBlockByNumber:{hash:mismatch&&url.includes("publicnode")?"bad":"ok",timestamp:Date.now()/1000}}[method]
 return Response.json({result})
}}
vm.runInNewContext(['engine.js','config.js','execution.js','app.js'].map(f=>fs.readFileSync(f,'utf8')).join('\n'),context)
async function test(){
 const flush=()=>new Promise(r=>setImmediate(r))
 await flush()
 assert.equal(nodes.pools.textContent,2)
 assert(nodes.arm.disabled)
 block++;await callback()
 block+=2;await callback()
 assert.match(nodes.status.textContent,/Watching/)
 block++;await callback();block++;await callback()
 assert.match(nodes.status.textContent,/Quote checked/)
 assert.deepEqual(calls,[])
 mismatch=true;block++;await callback()
 assert.match(nodes.status.textContent,/disagreement/)
 assert.deepEqual(calls,[])
 nodes.stop.onclick()
 nodes.demo.onclick();await callback();await callback()
 assert.match(nodes.status.textContent,/Replay complete/)
 assert(nodes.arm.disabled)
 assert.deepEqual(calls,[])
 console.log('Paper mode, missed blocks, RPC mismatch, no wallet access and demo passed')
}
test().catch(e=>{console.error(e);process.exitCode=1})
