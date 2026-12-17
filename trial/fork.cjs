const {ethers:e}=require('ethers'),g=require('ganache'),assert=require('node:assert/strict'),c=require('./artifact.json')
async function main(){
 const local=g.provider({fork:{url:'https://rpc.gnosischain.com'},chain:{chainId:100,vmErrorsOnRPCResponse:true},logging:{quiet:true},wallet:{totalAccounts:2}})
 const p=new e.BrowserProvider(local),s=await p.getSigner()
 p.pollingInterval=200
 const pools=['0x7bea4af5d425f2d4485bdad1859c88617df31a67','0x8c0c36c85192204c8d782f763ff5a30f5ba0192f']
 const w=new e.Contract('0xe91d153e0b41518a2ce8dd3d7944fa863463a97d',['function deposit() payable','function transfer(address,uint) returns(bool)'],s)
 const pair=new e.Contract(pools[1],['function sync()'],s)
 const fs=require('fs'),vm=require('vm')
 const rpc=(method,...params)=>local.request({method,params})
 let prompts=0
 const nodes={}
 const ctx={ethers:e,rpc,seq:0,unit:e.parseEther('1'),reviewed:true,reviewedPools:pools,busy:false,
 localStorage:{setItem(){}},el:id=>nodes[id]??={},show:(id,msg)=>{if(id==='receipt')console.log(msg)},usd:e.formatEther,setTimeout,
 get:async(path,body)=>body?{result:await rpc(body.method,...body.params)}:c,
 window:{ethereum:{request:async({method,params})=>{
 if(method==='eth_requestAccounts')return [s.address]
 if(method==='eth_sendTransaction') {
  prompts++
  params[0].gas=await rpc('eth_estimateGas',params[0])
 }
 return rpc(method,...params)
 }}}}
 vm.runInNewContext(fs.readFileSync('execution.js','utf8')+';globalThis.readSession=()=>session',ctx)
 await ctx.openSession(()=>true)
 const {key,to}=ctx.readSession()
 const relay=new e.Contract(to,c.abi,s)
 const n=e.parseEther('4.9'),capital=e.parseEther('4.99')
 const balance=async who=>BigInt(await rpc('eth_getBalance',who,'latest'))
 assert.equal(await balance(to),capital)
 const invoke=(address,path,amount,deadline=0)=>relay.connect(new e.VoidSigner(address,p)).execute.staticCall(path,amount,deadline,10000000000n)
 const height=async()=>Number(await rpc('eth_blockNumber'))
 const op=key.address
  const initial=await Promise.allSettled([invoke(op,pools,n,await height()+2),invoke(op,[...pools].reverse(),n,await height()+2)])
 console.log('Initial static checks',initial.map(r=>r.value||r.status))
 assert(initial.some(r=>r.status==='rejected'))
 await(await w.deposit({value:e.parseEther('500')})).wait()
 await(await w.transfer(pair.target,e.parseEther('500'))).wait()
 await(await pair.sync()).wait()
 const deadline=await height()+2
 await assert.rejects(invoke(s.address,pools,n,deadline))
 await assert.rejects(invoke(op,pools,n))
 await assert.rejects(invoke(op,pools,e.parseEther('5'),deadline))
 await assert.rejects(invoke(op,[pools[0],pools[0]],n,deadline))
 await assert.rejects(rpc('eth_call',{from:op,to,data:'0x3ccfd60b'},'latest'))
 for(let i=0;i<2;i++){
  const block=await height()
  const out=BigInt(await invoke(op,pools,n,block+2))
  const row={route:pools.map(id=>({id})),start:n,out}
  const snap={time:Date.now(),block,gas:BigInt(await rpc('eth_gasPrice'))}
  const before=await balance(s.address)
  const result=await ctx.issue(row,snap,()=>true)
  assert.equal(await balance(s.address),before+result.gain)
  assert.equal(await balance(to),capital)
  assert.equal(prompts,1)
 }
 await rpc('evm_increaseTime',86401);await rpc('evm_mine')
  await assert.rejects(invoke(op,pools,n,await height()+2))
 await ctx.withdraw()
 assert.equal(prompts,2)
 assert.equal(await balance(to),0n)
 assert.equal(await balance(op),0n)
 console.log('PASS: one authorization, two trades, no trade prompts, expiry, owner withdrawal and gas refund')
}
main().then(()=>process.exit(0)).catch(e=>{console.error(e.message.slice(0,500),e.stack?.slice(-450));process.exit(1)})





