'use strict'
const fs=require('node:fs')
const {Interface,Transaction, getAddress, toQuantity}=require('ethers')
const {USDC,INPUT,MIN_LIQUIDITY,NET_FLOOR}=require('./engine')
const executor=new Interface(['function executeRoute((address target,address pool,bytes data)[] calls,uint256 amountIn,uint256 minProfit,uint256 deadline) returns(uint256 profit)','function usdc() view returns(address)','function paused() view returns(bool)','function operator() view returns(address)'])
const router=new Interface(['function swapExactTokensForTokens(uint256 amountIn,uint256 amountOutMin,address[] path,address to,uint256 deadline) returns(uint256[])'])
const oracle=new Interface(['function getL1FeeUpperBound(uint256) view returns(uint256)','function getOperatorFee(uint256) view returns(uint256)'])
const TARGETS=new Set([42161,8453,146])
const AMOUNT=10_000_000n,FLOOR=20_000n
const addr=x=>getAddress(x).toLowerCase()
function loadExecutionConfig(file=process.env.EXECUTOR_CONFIG){
 if(!file)return {}
 const raw=JSON.parse(fs.readFileSync(file,'utf8')),config={}
 for(const [id,c] of Object.entries(raw)){
  const chain=Number(id)
  if(!TARGETS.has(chain)||!c||typeof c.routers!=='object')throw Error('Invalid executor chain')
  const maxFee=BigInt(c.maxFeePerGasWei),tip=BigInt(c.maxPriorityFeePerGasWei)
  const maxGas=BigInt(c.maxGasLimit)
  if(maxFee<=0n||tip<0n||tip>maxFee||maxGas<21000n||maxGas>3000000n)throw Error('Invalid fee cap')
  config[chain]={executor:addr(c.executor),operator:addr(c.operator),routers:Object.fromEntries(Object.entries(c.routers).map(([dex,r])=>[dex,addr(r)])),maxFee,tip,maxGas}
 }
 return config
}
function buildCalls(q,c,deadline){
 if(!USDC[q.chain]||q.token!==USDC[q.chain]||q.input!==INPUT||q.legs?.length!==q.hops||q.hops<3||q.hops>5)throw Error('Not an exact native USDC cycle')
 let expected=USDC[q.chain]
 const pools=new Set(),tokens=new Set([expected])
 return q.legs.map((leg,i)=>{
  const pool=addr(leg.pool),a=addr(leg.tokenIn),b=addr(leg.tokenOut)
  if(a!==expected||a===b||pools.has(pool)||!(leg.liquidityUsd>=MIN_LIQUIDITY))throw Error('Invalid route leg')
  if(i===q.legs.length-1?b!==USDC[q.chain]:tokens.has(b))throw Error('Invalid USDC exit or repeated token')
  const target=c.routers[leg.dexId]
  if(!target)throw Error('No reviewed adapter for '+leg.dex)
  pools.add(pool);tokens.add(b);expected=b
  // Exact actual hop input is injected by executor; final balance enforces net floor.
  return {target,pool,data:router.encodeFunctionData('swapExactTokensForTokens',[0,1,[a,b],c.executor,deadline])}
 })
}
function gasToUSDC(wei,nativeUsd,usdcUsd){
 if(!(nativeUsd>0&&usdcUsd>0&&Number.isFinite(nativeUsd+usdcUsd)))throw Error('Live native/USDC price unavailable')
 const micros=Math.ceil(Number(wei)/1e18 * nativeUsd/usdcUsd * 1e6 * 1.05)
 if(!Number.isSafeInteger(micros)||micros<0)throw Error('Invalid gas conversion')
 return BigInt(micros)
}
async function simulate(q,c,rpc,nativeUsd,usdcUsd){
 const failure=reason=>({status:'blocked',reason})
 if(!c)return failure('No reviewed executor configured on this chain')
 if(!TARGETS.has(q.chain))return failure('Executor not supported on this chain')
 try{
  if(Date.now()-q.time>30000)throw Error('Stale candidate')
  const chain=Number(await rpc('eth_chainId',[]))
  if(chain!==q.chain)throw Error('Wrong RPC network')
  const block=await rpc('eth_getBlockByNumber',['latest',false])
  const blockTime=Number(BigInt(block.timestamp))
  if(Math.abs(Date.now()/1000-blockTime)>60)throw Error('Stale or invalid block')
  const tag=block.number,deadline=blockTime+30
  const onchain=async(name,args=[])=>executor.decodeFunctionResult(name,await rpc('eth_call',[{to:c.executor,data:executor.encodeFunctionData(name,args)},tag]))[0]
  if(addr(await onchain('usdc'))!==USDC[q.chain]||addr(await onchain('operator'))!==c.operator||await onchain('paused'))throw Error('Executor identity mismatch or paused')
  const base=BigInt(block.baseFeePerGas??await rpc('eth_gasPrice',[]))
  if(base+c.tip>c.maxFee)throw Error('Live network fee exceeds configured cap')
  const calls=buildCalls(q,c,deadline)
  const dataFor=floor=>executor.encodeFunctionData('executeRoute',[calls,AMOUNT,floor,deadline])
  const txFor=(data,gas)=>({from:c.operator,to:c.executor,data,gas:toQuantity(gas),maxFeePerGas:toQuantity(c.maxFee),maxPriorityFeePerGas:toQuantity(c.tip)})
  const estimate=BigInt(await rpc('eth_estimateGas',[txFor(dataFor(FLOOR),c.maxGas),tag]))
  const limit=(estimate*120n+99n)/100n
  if(limit>c.maxGas||limit<21000n)throw Error('Gas limit exceeds cap')
  let extra=0n
  if(q.chain===8453){
   // Conservative L1 size estimate using exact ABI payload plus worst-case nonce width.
   const unsigned=Transaction.from({type:2,chainId:q.chain,nonce:Number.MAX_SAFE_INTEGER,to:c.executor,data:dataFor(FLOOR),gasLimit:limit,maxFeePerGas:c.maxFee,maxPriorityFeePerGas:c.tip}).unsignedSerialized
   const fee=async(name,args)=>BigInt(oracle.decodeFunctionResult(name,await rpc('eth_call',[{to:'0x420000000000000000000000000000000000000F',data:oracle.encodeFunctionData(name,args)},tag]))[0])
   extra=(await fee('getL1FeeUpperBound',[(unsigned.length-2)/2])+await fee('getOperatorFee',[limit]))*120n/100n+1n
  }
  // Arbitrum's eth_estimateGas includes its parent-chain data cost in gas units.
  const gasWei=limit*c.maxFee+extra,gasUnits=gasToUSDC(gasWei,nativeUsd,usdcUsd)
  const minProfit=gasUnits+FLOOR
  const tx=txFor(dataFor(minProfit),limit)
  const finalEstimate=BigInt(await rpc('eth_estimateGas',[tx,tag]))
  if(finalEstimate>limit)throw Error('Final gas estimate exceeds cap')
  const profit=BigInt(executor.decodeFunctionResult('executeRoute',await rpc('eth_call',[tx,tag]))[0])
  if(profit<minProfit)throw Error('Simulated profit below gas + 0.02 USDC')
  if(Date.now()/1000>=deadline-5)throw Error('Simulation expired')
  return {status:'passed',reason:'Exact executor eth_call passed; broadcast disabled',block:Number(BigInt(tag)),checkedAt:Date.now(),expiresAt:deadline*1000,output:Number(AMOUNT+profit)/1e6,gas:Number(gasUnits)/1e6,net:Number(profit-gasUnits)/1e6,minProfit:Number(minProfit)/1e6,gasLimit:String(limit),maxFeePerGasWei:String(c.maxFee)}
 }catch(e){return failure(String(e.shortMessage||e.message||'Simulation failed').slice(0,160))}
}
module.exports={loadExecutionConfig,buildCalls,gasToUSDC,simulate,TARGETS,executor,router,oracle,FLOOR}
