const fs=require('node:fs'),vm=require('node:vm'),assert=require('node:assert/strict')
const {test}=require('node:test')
const ethers=require('ethers')
const source=fs.readFileSync('public/avalanche.js','utf8')
const usdc=require('./engine').USDC[43114]
for(const mode of ['local stop','remote stop','duplicate update']){
 test(mode+' during final simulation',async()=>{
  const u={address:'owner'},scan={running:true,scanId:1}
  const nodes={},get=id=>nodes[id]??={querySelectorAll:()=>[]}
  const until=Math.floor(Date.now()/1000)+600
  const cap=12000000000n,code='0x6001'
  const session={u,version:0,scanId:1,until,c:{floor:20000n,cap,budget:10000000000000000n,count:3},
   attempts:0,spent:0n,updated:0,results:new Map(),cfg:{executorCodeHash:ethers.keccak256(code)},
   signer:{address:'op',signTransaction:async()=>code}}
  let sent=0,checks=0,work,gate=true,entered,release
  const started=new Promise(r=>entered=r),delay=new Promise(r=>release=r)
  const mocks={
   rpc:async(method)=>{
    if(method==='eth_getBalance')return '0x2386f26fc10000'
    if(method==='eth_getTransactionCount')return '0x0'
    if(method==='eth_getCode')return code
    if(method==='eth_getBlockByNumber')return {hash:'block'}
    if(method==='eth_call'){checks++;entered();await delay;return [30000n]}
    if(method==='eth_sendRawTransaction'){sent++;throw Error('uncertain receipt')}
    throw Error(method)
   },
   read:async(_,a,k)=>({owner:['owner'],remaining:[3n],runFloor:[20000n],runUntil:[until],operator:['op'],executionPolicy:[usdc,'op',false,cap,1000n]})[k],
   head:async()=>({number:'0x1',baseFeePerGas:'1',timestamp:until-600,hash:'block'})}
  const exact={simulate:async(q,c,r,p,cb)=>{
   cb({gas:300000n,maxFeePerGas:cap,maxPriorityFeePerGas:1n},21000n)
   return {status:'passed',expiresAt:Date.now()+5000,block:1,blockHash:'block'}
  },executor:{decodeFunctionResult:(_,x)=>x}}
  const window={ethers,AreionRules:{USDC:{43114:usdc}},AreionExact:exact,isSecureContext:true,addEventListener(){}}
  vm.runInNewContext(source.replace("window.addEventListener('pagehide'",`
    run=session;rpc=mocks.rpc;read=mocks.read;head=mocks.head;identity=venues=async()=>{}
    window.addEventListener('pagehide'`),{window,mocks,ethers,session,AreionExact:exact,AbortSignal,
    document:{getElementById:get},localStorage:{getItem:()=>null},
    fetch:async()=>({ok:true,json:async()=>({...scan,running:gate,tradingEnabled:true})}),
    navigator:{locks:{request:(_,o,fn)=>work=fn(true)}}})
  const app=window.AvalancheApp(()=>u,()=>scan)
  const d={updated:1,walletRoutes:[{chain:43114,pools:['a'],net:1}],routes:[]}
  app.update(d)
  await Promise.race([started,work.then(()=>assert.fail('missing final call'))])
  app.update(d)
  if(mode==='local stop')app.stop('Scan stopped')
  if(mode==='remote stop')gate=false
  release()
  await work.catch(()=>{})
  await new Promise(r=>setImmediate(r))
  app.update(d)
  assert.equal(checks,1)
  assert.equal(sent,mode==='duplicate update'?1:0)
  assert.equal(app.isActive(),false)
  console.log(mode,'mock sends',sent)
 })
}
