'use strict'
const fs=require('node:fs'),path=require('node:path'),assert=require('node:assert/strict')
const solc=require('solc'),{spawn}=require('node:child_process'),{createInterface}=require('node:readline')
const {JsonRpcProvider,ContractFactory,Contract,keccak256,solidityPacked}=require('ethers')
const {USDC,cycles,rank}=require('./engine')
const {buildCalls,simulate,executor,router,AMOUNT,FLOOR}=require('./execution.cjs')
const {feePrices}=require('./market')
const sources=Object.fromEntries(['AreionExecutor.sol','Mock.sol'].map(file=>['contracts/'+file,{content:fs.readFileSync('contracts/'+file,'utf8')}]))
const compiled=JSON.parse(solc.compile(JSON.stringify({language:'Solidity',sources,settings:{
  optimizer:{enabled:true,runs:200},viaIR:true,evmVersion:'shanghai',
  outputSelection:{'*':{'*':['abi','evm.bytecode.object','evm.deployedBytecode.object']}}
}}),{import:p=>{try{return {contents:fs.readFileSync(path.join('node_modules',p),'utf8')}}catch{return {error:'Not found '+p}}}}))
const errors=(compiled.errors||[]).filter(e=>e.severity==='error')
if(errors.length)throw Error(errors.map(e=>e.formattedMessage).join('\n'))
const mock=compiled.contracts['contracts/Mock.sol']
const artifact=compiled.contracts['contracts/AreionExecutor.sol'].AreionExecutor
const fork=process.argv.includes('--avalanche-fork')
const chain=fork?43114:146
const cap=12_000_000_000n, reserve=1000n
// Only start a disposable, locally bound node. No external RPC or wallet
// configuration is read by this test. Never echo the node's account output.
async function localNode(id=chain){
  const arch=process.arch==='x64'?'amd64':process.arch
  const name=process.platform==='win32'?'anvil.exe':'anvil'
  const bin=require.resolve('@foundry-rs/anvil-'+process.platform+'-'+arch+'/bin/'+name)
  const upstream=fork?['--fork-url','https://api.avax.network/ext/bc/C/rpc','--no-storage-caching']:[]
  const child=spawn(bin,[...upstream,'--host','127.0.0.1','--port','0','--chain-id',String(id),
    '--hardfork','shanghai','--no-cors'],{stdio:['ignore','pipe','ignore']})
  const cleanup=()=>child.kill()
  process.once('exit',cleanup)
  try{
    const port=await new Promise((resolve,reject)=>{
      const timer=setTimeout(()=>reject(Error('Local Anvil startup timeout')),60000)
      timer.unref()
      child.once('error',reject)
      child.once('exit',()=>reject(Error('Local Anvil stopped')))
      const lines=createInterface({input:child.stdout})
      lines.on('line',line=>{
        const m=line.match(/Listening on 127\.0\.0\.1:(\d+)/)
        if(m){clearTimeout(timer);resolve(m[1])}
      })
    })
    return {url:'http://127.0.0.1:'+port,close(){process.off('exit',cleanup);cleanup()}}
  }catch(err){cleanup();throw err}
}
async function main(){
  const node=await localNode()
  const p=new JsonRpcProvider(node.url,undefined,{cacheTimeout:-1,pollingInterval:25,batchMaxCount:1})
  const rpc=(method,params=[])=>p.send(method,params)
  try{
    const owner=await p.getSigner(0),operator=await p.getSigner(1),stranger=await p.getSigner(2)
    const deploy=async (a,args=[])=>{
      const c=await new ContractFactory(a.abi,a.evm.bytecode.object,owner).deploy(...args)
      await c.waitForDeployment()
      return c
    }
    const send=async tx=>(await tx).wait()
    const usdc=USDC[chain]
    if(fork){
      const head=await p.getBlock('latest')
      assert(head.number>0 && (await p.getNetwork()).chainId===43114n)
      assert.equal(BigInt(await p.call({to:usdc,data:'0x313ce567'})),6n)
      console.log('Avalanche fork before synthetic overlays',head.number,head.hash)
    }
    await rpc('anvil_setCode',[usdc,'0x'+mock.MockToken.evm.deployedBytecode.object])
    const u=new Contract(usdc,mock.MockToken.abi,owner)
    const tokens=[u]
    for(const name of ['A','B','C','D'])tokens.push(await deploy(mock.MockToken,[name]))
    const addresses=await Promise.all(tokens.map(async t=>(await t.getAddress()).toLowerCase()))
    await assert.rejects(deploy(artifact,[addresses[1],operator.address]))
    const e=await deploy(artifact,[usdc,operator.address])
    const ex=await e.getAddress(), op=e.connect(operator)
    assert.equal(e.interface.getFunction('executeRoute').selector,executor.getFunction('executeRoute').selector)
    assert.equal(e.interface.getFunction('executionPolicy').selector,executor.getFunction('executionPolicy').selector)
    const reject=async (tx,name)=>{
      await assert.rejects(tx,err=>err.revert?.name===name||err.data?.slice?.(0,10)===e.interface.getError(name).selector,
        'Expected '+name)
    }
    await reject(e.setPaused.staticCall(false),'BadConfiguration')
    await reject(op.setFeePolicy.staticCall(cap,1n),'OwnerOnly')
    await reject(op.setOperator.staticCall(stranger.address),'OwnerOnly')
    await reject(op.setRouter.staticCall(usdc,usdc),'OwnerOnly')
    await reject(e.setFeePolicy.staticCall(0n,1n),'BadConfiguration')
    await reject(e.setFeePolicy.staticCall(cap,0n),'BadConfiguration')
    await send(e.setFeePolicy(cap,reserve))
    const config={executor:ex.toLowerCase(),operator:operator.address.toLowerCase(),maxFee:cap,
      executorCodeHash:keccak256(await p.getCode(ex)),tip:1_000_000n,maxGas:1_000_000n,routers:{}}
    const asset=i=>({id:addresses[i],symbol:['USDC','A','B','C','D'][i],dec:6,price:1,chain,name:'Sonic'})
    async function makeHop(i,j){
      const r=await deploy(mock.MockRouter,[addresses[i],addresses[j],j===0?10300:10000])
      const target=await r.getAddress(),pool=await r.pair()
      await send(tokens[j].mint(target,1_000_000_000n))
      await send(e.setRouter(target,target))
      const dexId='router_'+i+'_'+j
      config.routers[dexId]=target.toLowerCase()
      return {i,j,r,target,pool,edge:{a:asset(i),b:asset(j),dex:'Local V2',dexId,pool,gas:1e-10,
        rate:j===0?1.03:1,depth:50000,liquidityUsd:100000}}
    }
    const hops=[await makeHop(0,1),await makeHop(1,2),await makeHop(2,0)]
    const candidate=path=>{
      const graph=path.map(h=>({...h.edge,observedAt:Date.now()}))
      const rows=rank(cycles(graph)).rows
      assert.equal(rows.length,1)
      return rows[0]
    }
    const calls=buildCalls(candidate(hops),config)
    const time=async()=>Number((await p.getBlock('latest')).timestamp)
    const deadline=async()=>await time()+45
    const args=async()=>[calls,AMOUNT,FLOOR+reserve,await deadline()]
    const balanceSnapshot=async()=>Promise.all([
      ...tokens.map(t=>t.balanceOf(ex)),
      ...hops.flatMap(h=>[tokens[h.i].balanceOf(h.target),tokens[h.j].balanceOf(h.target),tokens[h.i].allowance(ex,h.target)])
    ])
    const rollback=async()=>{
      const before=await balanceSnapshot()
      await assert.rejects(send(op.executeRoute(...await args(),{gasLimit:1_000_000n})),
        err=>err.receipt?.status===0&&err.receipt.gasUsed>0n)
      assert.deepEqual(await balanceSnapshot(),before)
      console.log('Reverted receipt, unchanged balances and allowances',before.map(String).join(','))
    }
    await reject(op.executeRoute.staticCall(...await args()),'ExecutionDisabled')
    await send(e.setPaused(false))
    await reject(e.setFeePolicy.staticCall(cap,1000n),'PauseFirst')
    await reject(e.withdraw.staticCall(usdc,1n),'PauseFirst')
    await reject(e.connect(stranger).executeRoute.staticCall(...await args()),'ExecutionDisabled')
    if(!fork)await reject(op.executeRoute.staticCall(...await args()),'InsufficientUSDC')
    await send(u.mint(ex,50_000_000n))
    if(fork){
      const pair=hops.slice(0,2).map(h=>h.target)
      await send(e.startRun(operator.address,cap,reserve,FLOOR,await time()+600,3,pair,pair))
    }
    const verify=async path=>{
      const before=await balanceSnapshot()
      const fullRouteCalls=[]
      const reads=async(method,params)=>{
        assert(['eth_call','eth_estimateGas','eth_getCode','eth_getBlockByNumber','eth_chainId'].includes(method))
        if(method==='eth_call'&&params[0].data.startsWith(executor.getFunction('executeRoute').selector))fullRouteCalls.push(params)
        return rpc(method,params)
      }
      const rates=feePrices(chain,'1',{chainId:chain,address:usdc,decimals:6,priceUSD:'1'},Date.now())
      const result=await simulate(candidate(path),config,reads,rates)
      assert.deepEqual(await balanceSnapshot(),before,'Read-only simulation changed balances')
      assert.equal(fullRouteCalls.length,1)
      if(result.status==='passed'){
        assert.equal(result.output,10.3)
        assert.equal(fullRouteCalls[0][1],'0x'+result.block.toString(16))
        assert(result.net>=0.02)
      }
      return result
    }
    const verified=await verify(hops)
    assert.equal(verified.status,'passed',verified.reason)
    await reject(op.executeRoute.staticCall(calls,AMOUNT-1n,FLOOR+reserve,await deadline()),'InvalidTradeLimits')
    await reject(op.executeRoute.staticCall(calls,AMOUNT,FLOOR+reserve-1n,await deadline()),'InvalidTradeLimits')
    await reject(op.executeRoute.staticCall(calls,AMOUNT,FLOOR+reserve,(await time())-1),'InvalidDeadline')
    await reject(op.executeRoute.staticCall(calls,AMOUNT,FLOOR+reserve,(await time())+61),'InvalidDeadline')
    const checkInvalid=async (i,changes,reason)=>{
      const altered=calls.map((c,j)=>j===i?{...c,...changes}:c)
      await reject(op.executeRoute.staticCall(altered,AMOUNT,FLOOR+reserve,await deadline()),reason)
    }
    const instruction=(pool,out)=>solidityPacked(['bytes4','address','address','uint256'],[
      router.getFunction('swapExactTokensForTokens').selector,pool,out,1n])
    await checkInvalid(0,{data:'0xdeadbeef'+calls[0].data.slice(10)},'InvalidInstruction')
    await checkInvalid(0,{data:calls[0].data+'00'},'InvalidInstruction')
    await checkInvalid(0,{target:stranger.address},'UnauthorizedRouter')
    await checkInvalid(0,{data:instruction(hops[1].pool,addresses[1])},'WrongPool')
    await checkInvalid(1,{data:instruction(hops[0].pool,addresses[2])},'InvalidRoute')
    await checkInvalid(1,{data:instruction(hops[1].pool,usdc)},'InvalidRoute')
    await checkInvalid(2,{data:instruction(hops[2].pool,addresses[3])},'InvalidRoute')
    await send(e.setRouter(hops[0].target,'0x'+'0'.repeat(40)))
    await reject(op.executeRoute.staticCall(...await args()),'UnauthorizedRouter')
    await send(e.setRouter(hops[0].target,hops[0].target))

    // Local mined transaction with an effective price above the cap must revert.
    const beforeCap=await balanceSnapshot()
    await assert.rejects(send(op.executeRoute(...await args(),{gasLimit:1_000_000n,gasPrice:cap+1n})),
      err=>err.receipt?.status===0&&err.receipt.gasUsed<60000n)
    assert.deepEqual(await balanceSnapshot(),beforeCap)
    const tradeArgs=await args()
    const receipt=await send(op.executeRoute(...tradeArgs,{gasLimit:1_000_000n}))
    assert.equal(await u.balanceOf(ex),50_300_000n)
    assert.equal(await tokens[1].balanceOf(ex),0n)
    assert.equal(await tokens[2].balanceOf(ex),0n)
    for(const h of hops)assert.equal(await tokens[h.i].allowance(ex,h.target),0n)
    await send(hops[1].r.setBlocked(true))
    await reject(op.executeRoute.staticCall(...await args()),'SwapFailed')
    await rollback()
    await send(hops[1].r.setBlocked(false))
    await send(hops[2].r.setBlocked(true))
    await rollback()
    assert.equal((await verify(hops)).status,'blocked')
    await send(hops[2].r.setBlocked(false))
    await send(hops[2].r.setMultiplier(10020)) // gross +0.020000, below required gas reserve
    await rollback()
    await send(hops[2].r.setMultiplier(9990))
    await rollback()
    await send(hops[2].r.setMultiplier(10300))
    const extra=await makeHop(2,3)
    const four=[hops[0],hops[1],extra,await makeHop(3,0)]
    const five=[hops[0],hops[1],extra,await makeHop(3,4),await makeHop(4,0)]
    for(const path of [four,five]){
      const result=await verify(path)
      assert.equal(result.status,'passed',result.reason)
      console.log(path.length, "hops full eth_call",result.output,result.net)
    }
    await send(e.setPaused(true))
    await reject(op.withdraw.staticCall(usdc,1n),'OwnerOnly')
    const prev=await u.balanceOf(owner.address)
    await send(e.withdraw(usdc,50_300_000n))
    assert.equal(await u.balanceOf(owner.address),prev+50_300_000n)
    assert.equal(await u.balanceOf(ex),0n)
    console.log('Local EVM passed: end-to-end 3, 4 and 5-hop scanner calls, fee cap, access, instruction validation, withdrawal, allowance reset and rollback.')
    console.log('Three-hop test transaction gas',String(receipt.gasUsed),'calldata bytes',(executor.encodeFunctionData('executeRoute',tradeArgs).length-2)/2)
  }finally{p.destroy();node.close()}
}

async function avalancheRun(){
  const node=await localNode(43114)
  const p=new JsonRpcProvider(node.url,undefined,{cacheTimeout:-1,pollingInterval:25,batchMaxCount:1})
  try{
    const owner=await p.getSigner(0),delegate=await p.getSigner(1)
    const usdc=USDC[43114]
    await p.send('anvil_setCode',[usdc,'0x'+mock.MockToken.evm.deployedBytecode.object])
    const u=new Contract(usdc,mock.MockToken.abi,owner)
    const send=async tx=>(await tx).wait()
    const deploy=async (a,...args)=>{
      const c=await new ContractFactory(a.abi,a.evm.bytecode.object,owner).deploy(...args)
      await c.waitForDeployment()
      return c
    }
    const build=require('./compile.cjs').build()
    const e=await deploy(artifact,usdc,owner.address)
    assert.equal(keccak256(await p.getCode(e.target)),build.runtimeHash(43114,owner.address))
    assert.notEqual(build.runtimeHash(43114,delegate.address),build.runtimeHash(43114,owner.address))
    const a=await deploy(mock.MockToken,'A'),b=await deploy(mock.MockToken,'B')
    const path=[u,a,b,u],targets=[],calls=[]
    for(let i=0;i<3;i++){
      const r=await deploy(mock.MockRouter,path[i].target,path[i+1].target,i===2?10030:10000)
      targets.push(r.target)
      await send(path[i+1].mint(r.target,100000000n))
      calls.push([r.target,solidityPacked(['bytes4','address','address','uint256'],
        [router.getFunction('swapExactTokensForTokens').selector,await r.pair(),path[i+1].target,1n])])
    }
    const now=async()=>Number((await p.getBlock('latest')).timestamp)
    const two=targets.slice(0,2)
    const args=[delegate.address,cap,reserve,FLOOR+5000n,await now()+600,1,two,two]
    await assert.rejects(e.startRun.staticCall(...args))
    await send(u.mint(e.target,AMOUNT))
    await assert.rejects(e.connect(delegate).startRun.staticCall(...args))
    for(const [index,value] of [[0,owner.address],[1,0],[2,0],[3,19999],[4,await now()+4000],[5,0],[5,21]]){
      const bad=[...args];bad[index]=value
      await assert.rejects(e.startRun.staticCall(...bad))
    }
    await assert.rejects(e.startRun.staticCall(...args,{value:50000000000000001n}))
    await send(e.setRouter(targets[2],targets[2]))
    const original=await p.getBalance(delegate.address)
    await send(e.startRun(...args,{value:123456n}))
    assert.equal(await p.getBalance(delegate.address),original+123456n)
    const swap=e.connect(delegate).executeRoute
    await assert.rejects(swap.staticCall(calls,AMOUNT,FLOOR+reserve,await now()+20))
    await send(swap(calls,AMOUNT,26000n,await now()+20))
    assert.equal(await e.remaining(),0n)
    assert.equal(await u.balanceOf(e.target),10030000n)
    await assert.rejects(swap.staticCall(calls,AMOUNT,26000n,await now()+20))
    await send(e.startRun(...args))
    await p.send('evm_increaseTime',[610]);await p.send('evm_mine',[])
    await assert.rejects(swap.staticCall(calls,AMOUNT,26000n,await now()+20))
    await assert.rejects(e.connect(delegate).closeRun.staticCall())
    await send(e.closeRun())
    assert.equal(await e.paused(),true)
    assert.equal(await e.operator(),owner.address)
    assert.equal(await u.balanceOf(e.target),0n)
    assert.equal(await u.balanceOf(owner.address),10030000n)
    console.log('Avalanche session passed: code pin, gas funding, owner, expiry, floor, count and recovery.')
  }finally{p.destroy();node.close()}
}
main().then(avalancheRun).catch(e=>{console.error(e);process.exitCode=1})
