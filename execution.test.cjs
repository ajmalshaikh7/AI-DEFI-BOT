const assert=require('node:assert/strict')
const {USDC}=require('./engine')
const {executor,router,oracle,buildCalls,simulate,gasToUSDC}=require('./execution.cjs')
const address=n=>'0x'+String(n).padStart(40,'0')
const c={executor:address(1),operator:address(2),routers:{v2:address(3)},maxFee:100000000n,tip:1000000n,maxGas:1000000n}
function route(chain=146){
 const u=USDC[chain],tokens=[u,address(4),address(5),u]
 return {chain,token:u,input:10,hops:3,time:Date.now(),legs:tokens.slice(0,-1).map((a,i)=>({pool:address(i+6),dex:'Test V2',dexId:'v2',tokenIn:a,tokenOut:tokens[i+1],liquidityUsd:50000}))}
}
const mock=(chain,profit=100000n,opts={})=>async(method,args)=>{
 const tag='0x123'
 if(method==='eth_chainId')return '0x'+chain.toString(16)
 if(method==='eth_getBlockByNumber')return {number:tag,timestamp:'0x'+Math.floor(Date.now()/1000).toString(16),baseFeePerGas:'0x1000'}
 if(method==='eth_estimateGas')return '0x30d40'
 if(method==='eth_call'){
  const {data}=args[0];assert.equal(args[1],tag)
  for(const [iface,names] of [[executor,['usdc','operator','paused','executeRoute']],[oracle,['getL1FeeUpperBound','getOperatorFee']]]){
   for(const name of names)if(data.startsWith(iface.getFunction(name).selector)){
    if(name==='executeRoute'){
     if(opts.revert)throw Error('execution reverted: Swap failed')
     const decoded=executor.decodeFunctionData(name,data)
     assert.equal(decoded.amountIn,10000000n)
     assert(decoded.minProfit>=20000n)
     return executor.encodeFunctionResult(name,[profit])
    }
    const values={usdc:USDC[chain],operator:c.operator,paused:!!opts.paused,getL1FeeUpperBound:10000000n,getOperatorFee:10000000n}
    return iface.encodeFunctionResult(name,[values[name]])
   }
  }
 }
 throw Error('Unexpected RPC '+method)
}
;(async()=>{
 const q=route(),calls=buildCalls(q,c,123)
 assert.equal(calls.length,3)
 assert.equal(router.decodeFunctionData('swapExactTokensForTokens',calls[0].data).amountIn,0n)
 assert.throws(()=>buildCalls({...q,token:address(5)},c,123))
 assert.throws(()=>buildCalls(q,{...c,routers:{}},123))
 assert(gasToUSDC(1000000000000000n,1,1)>1000n)
 assert.equal((await simulate(q,c,mock(146),1,1)).status,'passed')
 assert.equal((await simulate(q,c,mock(146,100n),1,1)).status,'blocked')
 assert.equal((await simulate(q,c,mock(146,100000n,{revert:true}),1,1)).status,'blocked')
 assert.equal((await simulate(q,c,mock(146,100000n,{paused:true}),1,1)).status,'blocked')
 assert.equal((await simulate(route(8453),c,mock(8453,1000000n),100,1)).status,'passed')
 assert.equal((await simulate(q,null,mock(146),1,1)).status,'blocked')
 console.log('Exact eth_call gate tests passed (mock RPC)')
})().catch(e=>{console.error(e);process.exitCode=1})
