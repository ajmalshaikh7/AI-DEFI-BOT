const {test} = require('node:test')
const assert = require('node:assert/strict')
const {keccak256, solidityPacked} = require('ethers')
const {USDC,simulationStatus} = require('./engine')
const {feePrices,selectForSimulation,visibleRoutes} = require('./market')
const {executor,router,oracle,buildCalls,simulate,gasToUSDC,configForChain,AMOUNT,FLOOR} = require('./execution.cjs')
const address = n => '0x'+String(n).padStart(40,'0')
const code = '0x60006000', hash = '0x'+'11'.repeat(32)
const raw = {
  executor:address(1),operator:address(2),routers:{v2:address(3)},executorCodeHash:keccak256(code),
  maxFeePerGasWei:'100000000',maxPriorityFeePerGasWei:'1000000',maxGasLimit:'1000000'
}
const config = configForChain(146,raw)
function route(chain=146) {
  const u=USDC[chain],tokens=[u,address(4),address(5),u]
  const legs=tokens.slice(0,-1).map((a,i)=>({
    chain,pool:address(i+6),dex:'Test V2',dexId:'v2',tokenIn:a,tokenOut:tokens[i+1],liquidityUsd:50000,observedAt:Date.now()
  }))
  return {chain,token:u,input:10,hops:3,time:Date.now(),legs,pools:legs.map(l=>l.pool),net:.1}
}
function prices(chain=146) {
  return feePrices(chain,'2000',{chainId:chain,decimals:6,address:USDC[chain],priceUSD:'1'},Date.now())
}
const hex=n=>'0x'+BigInt(n).toString(16)
function mock(chain, opts={}) {
  let reads=0,estimates=0
  const calls=[]
  const rpc=async(method,args)=>{
    calls.push({method,args})
    if(method==='eth_chainId')return hex(opts.wrongChain?1:chain)
    if(method==='eth_getBlockByNumber'){
      const latest=args[0]==='latest'
      if(latest)reads++
      const number=reads===1||!opts.advance?'0x123':'0x124'
      return {number,hash:!latest&&opts.reorg?'0x'+'cc'.repeat(32):hash,
        timestamp:hex(Math.floor(Date.now()/1000)-(opts.age??0)),
        baseFeePerGas:hex(reads>1&&opts.spike?200000000:opts.base??5000000)}
    }
    if(method==='eth_getCode')return opts.code??code
    if(method==='eth_estimateGas'){
      estimates++
      return hex(estimates>1&&opts.grow?250000:opts.units??200000)
    }
    assert.equal(method,'eth_call')
    const [tx,tag]=args
    if(tx.to===config.executor){
      const call=executor.parseTransaction({data:tx.data})
      if(call.name==='executionPolicy'){
        return executor.encodeFunctionResult(call.name,[opts.usdc||USDC[chain],opts.operator||config.operator,
          !!opts.paused,opts.cap??config.maxFee,opts.reserve??1n])
      }
      assert.equal(call.name,'executeRoute')
      if(opts.revert)throw Error('execution reverted: Sell blocked')
      assert.equal(tag,opts.advance?'0x124':'0x123')
      assert.equal(call.args.amountIn,AMOUNT)
      assert.equal(call.args.calls.length,3)
      assert(call.args.minProfit>FLOOR)
      return executor.encodeFunctionResult('executeRoute',[opts.profit??100000n])
    }
    assert.equal(chain,8453)
    if(opts.oracleFailure)throw Error('Oracle unavailable')
    const call=oracle.parseTransaction({data:tx.data})
    return oracle.encodeFunctionResult(call.name,[call.name==='getL1FeeUpperBound'?opts.l1??1000000000000n:opts.operatorFee??100000000000n])
  }
  return {rpc,calls}
}
async function evaluate(opts={},chain=146,c=config) {
  const {rpc,calls}=mock(chain,opts)
  const result=await simulate(route(chain),c,rpc,prices(chain))
  return {result,calls}
}
test('Address checks run before RPC and keep variable intermediate tokens',async()=>{
  const q=route()
  const calls=buildCalls(q,config)
  assert.equal(calls[0].data,solidityPacked(['bytes4','address','address','uint256'],[
    router.getFunction('swapExactTokensForTokens').selector,q.pools[0],address(4),1]))
  const inputs=[
    x=>x.input=10.01, x=>x.token=address(5), x=>x.legs[2].tokenOut=address(91),
    x=>x.legs[1].tokenIn=address(100), x=>x.legs[1].chain=8453,
    x=>x.legs[1].pool=x.pools[1]=x.pools[0], x=>x.legs[1].liquidityUsd=9999,
    x=>x.legs[0].tokenOut=x.legs[1].tokenIn=USDC[146],x=>x.legs[1].dexId='constructor',
    x=>x.legs[1].observedAt-=31000,x=>x.legs[0].observedAt+=60000,x=>delete x.legs[1].observedAt,
    x=>x.time-=31000,x=>x.pools[0]=address(55)
  ]
  for(const change of inputs){
    const x=route(), {rpc,calls}=mock(146)
    change(x)
    assert.equal((await simulate(x,config,rpc,prices())).status,'blocked',String(change))
    assert.equal(calls.length,0)
  }
})
test('Invalid config, missing or stale quotes and invalid token identity fail closed',async()=>{
  for(const override of [{maxFeePerGasWei:'0'},{maxGasLimit:'19999'},{maxPriorityFeePerGasWei:'100000001'},
    {executorCodeHash:null},{operator:address(0)},{routers:{}},{maxFeePerGasWei:1e14}])
    assert.throws(()=>configForChain(146,{...raw,...override}))
  assert.throws(()=>feePrices(146,'1',{chainId:146,address:address(31),decimals:6,priceUSD:'1'},Date.now()))
  assert.throws(()=>feePrices(146,'1',{chainId:8453,address:USDC[146],decimals:6,priceUSD:'1'},Date.now()))
  const {rpc,calls}=mock(146)
  for(const rates of [null,{...prices(),time:Date.now()-91000},{...prices(),nativeUsd:0},{...prices(),usdcUsd:'NaN'},prices(8453)])
    assert.equal((await simulate(route(),config,rpc,rates)).status,'blocked')
  assert.equal((await simulate(route(),null,rpc,prices())).status,'blocked')
  assert.equal(calls.length,0)
})
test('Wei conversion rounds upward to a micro-USDC even at very small fees',()=>{
  assert.equal(gasToUSDC(1n,'0.1234','1'),1n)
  assert.equal(gasToUSDC(10n**15n,'1','1'),1050n)
  assert.equal(gasToUSDC(10n**15n,'1','0.99'),1061n)
  assert.equal(gasToUSDC(10n**18n+1n,'1','1'),1050001n)
  assert.throws(()=>gasToUSDC(-1n,'1','1'))
})
test('Positive estimates with unsupported or stale legs cannot use the simulation budget',()=>{
  const good=route(),stale=route(),bad=route()
  stale.legs[1].observedAt-=31000
  bad.legs[0].dexId='missing'
  const pool={time:Date.now()-32000,checked:Date.now()-32000}
  const markets=[{chain:146,feePrices:prices(),catalog:new Map([[stale.pools[1],pool]])}]
  const rows=[stale,...Array.from({length:26},()=>structuredClone(bad)),good]
  const accepted=selectForSimulation(rows,{146:config},markets)
  assert.deepEqual(accepted,[good])
  assert.equal(pool.checked,0)
  assert.equal(visibleRoutes(rows,accepted).length,25)
  assert(visibleRoutes(rows,accepted).includes(good))
})
test('Final eth_call and estimation use identical capped data at the refreshed block',async()=>{
  const {result,calls}=await evaluate({advance:true})
  assert.equal(result.status,'passed',result.reason)
  assert.equal(result.block,0x124)
  assert.equal(result.maxFeePerGasWei,'7000000')
  assert.equal(result.gasLimit,'240000')
  assert.equal(result.gas,0.003528)
  assert.equal(result.net,0.096472)
  const final=calls.find(x=>x.method==='eth_call'&&x.args[0].data.startsWith(executor.getFunction('executeRoute').selector))
  assert.deepEqual(final.args,calls.filter(x=>x.method==='eth_estimateGas').at(-1).args)
  assert.equal(final.args[0].from,config.operator)
  assert.equal(final.args[0].to,config.executor)
  assert.equal(BigInt(final.args[0].maxFeePerGas),7000000n)
  assert.equal(BigInt(final.args[0].maxPriorityFeePerGas),config.tip)
  assert.equal(executor.decodeFunctionData('executeRoute',final.args[0].data).minProfit,23528n)
  assert.equal(simulationStatus(result,result.expiresAt-1),'passed')
  assert.equal(simulationStatus(result,result.expiresAt),'expired')
  assert.equal(simulationStatus({status:'passed'}),'expired')
})
test('Net floor includes owner reserve and handles the last micro-USDC',async()=>{
  assert.equal((await evaluate({profit:23528n})).result.status,'passed')
  assert.equal((await evaluate({profit:23527n})).result.status,'blocked')
  assert.equal((await evaluate({profit:25000n,reserve:6000n})).result.status,'blocked')
  assert.equal((await evaluate({cap:6600000n})).result.maxFeePerGasWei,'6600000')
  assert.equal((await evaluate({cap:6400000n})).result.status,'blocked')
})
test('Base budgets both extra charges and Arbitrum does not double count them',async()=>{
  const base=(await evaluate({},8453)).result
  assert.equal(base.status,'passed',base.reason)
  assert.equal(base.extraFeeBudgetWei,'1320000000000')
  assert.equal(base.gas,0.0063)
  assert.equal((await evaluate({profit:25000n},8453)).result.status,'blocked')
  assert.equal((await evaluate({oracleFailure:true},8453)).result.status,'blocked')
  assert.equal((await evaluate({l1:0n},8453)).result.status,'blocked')
  const arb=(await evaluate({profit:25000n},42161)).result
  assert.equal(arb.status,'passed')
  assert.equal(arb.extraFeeBudgetWei,'0')
})
test('No pass on fee spike, RPC mismatch, reorg, pause, sell failure or bad gas data',async()=>{
  for(const opts of [{spike:true,advance:true},{base:100000000},{age:30},{age:-10},{reorg:true},
    {wrongChain:true},{code:'0x6001'},{paused:true},{reserve:0n},{usdc:address(5)},{operator:address(6)},
    {grow:true},{units:1},{units:1000001},{revert:true},{base:0}]){
    const {result}=await evaluate(opts)
    assert.equal(result.status,'blocked',String(Object.keys(opts)))
  }
})
test('Positive discovery results reach the executor with their original pool timestamps',async t=>{
  const {scan,networks}=require('./market')
  const {defaults}=require('./engine')
  const fs=require('node:fs'),os=require('node:os'),path=require('node:path')
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'areion-test-'))
  const previous=process.env.EXECUTOR_CONFIG
  const controller=new AbortController()
  const [sonic]=networks.filter(n=>n[1]===146)
  const old=networks.splice(0,networks.length,sonic)
  t.after(()=>{
    controller.abort()
    networks.splice(0,networks.length,...old)
    if(previous===undefined)delete process.env.EXECUTOR_CONFIG
    else process.env.EXECUTOR_CONFIG=previous
    fs.rmSync(dir,{recursive:true,force:true})
  })
  process.env.EXECUTOR_CONFIG=path.join(dir,'config.json')
  fs.writeFileSync(process.env.EXECUTOR_CONFIG,JSON.stringify({146:raw}))
  const {rpc,calls}=mock(146), q=route()
  const json=result=>({ok:true,status:200,json:async()=>result})
  t.mock.method(globalThis,'fetch',async (url,options)=>{
    const u=new URL(url)
    if(url===sonic[4]){
      const {method,params}=JSON.parse(options.body)
      return json({id:1,result:method==='eth_gasPrice'?'0x1000':await rpc(method,params)})
    }
    if(u.pathname==='/v1/chains')return json({chains:[{id:146,nativeToken:{priceUSD:'2000'}}]})
    if(u.pathname==='/v1/token'){
      assert.equal(u.searchParams.get('token'),USDC[146])
      return json({chainId:146,address:USDC[146],decimals:6,priceUSD:'1'})
    }
    if(u.pathname.endsWith('/dexes'))return json({dexes:['aa','bb','v2'].map((dex_id,i)=>({dex_id,volume_usd_24h:3-i,pools_count:3}))})
    if(u.pathname.endsWith('/pools/search'))return json({results:q.legs.map(l=>({
      id:l.pool,chain:'sonic',dex_id:'v2',dex_name:l.dex,tokens:[l.tokenIn,l.tokenOut].map(id=>({id,decimals:6}))
    }))})
    if(u.hostname==='api.dexscreener.com')return json({pairs:q.legs.map((l,i)=>({
      chainId:'sonic',pairAddress:l.pool,baseToken:{address:l.tokenIn,symbol:'T'+i},
      quoteToken:{address:l.tokenOut,symbol:'T'+(i+1)},priceNative:i===2?'1.04':'1',priceUsd:'1',
      liquidity:{base:100000,quote:100000,usd:200000}
    }))})
    throw Error('Unexpected network request in fixture')
  })
  const tick=await scan(controller.signal,defaults)
  // Wait for the regular discovery, price and gas loops without any live endpoints.
  let data,until=Date.now()+9000
  do {
    await new Promise(resolve=>setTimeout(resolve,100))
    data=await tick()
  }while(!data.routes.length&&Date.now()<until)
  assert.equal(data.paths,2) // Both directions are screened
  assert.equal(data.winning,1)
  assert.equal(data.simulated,1,JSON.stringify(data.routes[0]?.simulation))
  assert.deepEqual(data.routes[0].pools,q.pools)
  assert(data.routes[0].legs.every(leg=>leg.observedAt<data.routes[0].time))
  assert(calls.some(c=>c.method==='eth_call'&&c.args[0].data.startsWith(executor.getFunction('executeRoute').selector)))
})
test('LFJ V2.1 cannot use a legacy router even if configured',()=>{
  const q=route()
  q.legs[0].dexId='lfj-v2.1'
  assert.throws(()=>buildCalls(q,{...config,routers:{...config.routers,'lfj-v2.1':address(3)}}),/Liquidity Book/)
})
