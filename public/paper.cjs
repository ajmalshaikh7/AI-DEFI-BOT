'use strict'
// Server only. Included in the deployment archive, never in the HTTP allowlist.
const {USDC,eligible,cycleKey}=require('../engine')
const sizes=[.1,.2,.3,.333,.4,.5,.6,.7,.8,.9,1,2,3,4,5,6,7,8,9,10]
const eth='0x4200000000000000000000000000000000000006'
const wrapped={10:eth,8453:eth,42161:'0x82af49447d8a07e3bd95bd0d56f35241523fbab1',43114:'0xb31f66aa3c1e785363f0875a1b74e27b85fd66c7'}
const second={43114:'https://avalanche-c-chain-rpc.publicnode.com',8453:'https://base-rpc.publicnode.com',10:'https://optimism-rpc.publicnode.com',42161:'https://arbitrum-one-rpc.publicnode.com',137:'https://polygon.drpc.org',146:'https://sonic.drpc.org'}
function search(edges,round,visit){
 const chain=edges[0]?.a.chain
 if(!USDC[chain])return
 const by=new Map()
 for(const e of edges){
  if(!eligible(e)||e.a.chain!==chain)continue
  if(!by.has(e.a.id))by.set(e.a.id,[])
  by.get(e.a.id).push(e)
 }
 // A and B share the same traversal. C requires a major settlement leg and a smaller venue.
 for(const [wide,start] of [[false,USDC[chain]],[true,USDC[chain]],[true,wrapped[chain]]]){
  if(!start)continue
  const path=[],used=new Set(),seen=new Set([start])
  let budget=wide?35000:120000,left=wide?2000:4000
  function walk(id){
   const next=by.get(id)||[]
   for(let i=0;i<next.length&&budget>0&&left>0;i++){
    budget--
    const e=next[(i+round+path.length)%next.length],close=e.b.id===start
    if(e.major&&(!wide||(!close&&path.length)))continue
    if(used.has(e.pool)||(!close&&seen.has(e.b.id)))continue
    if(path.length&&path.at(-1).b.dec!==e.a.dec)continue
    if(!path.length&&e.a.dec!==(start===USDC[chain]?6:18))continue
    if(close){
     if(!path.length||e.b.dec!==path[0].a.dec)continue
     const p=path.concat(e)
     if(wide&&(!p.some(l=>l.major)||!p.some(l=>!l.major)))continue
     left--;visit(p,wide)
    }else if(path.length<(wide?7:4)){
     path.push(e);used.add(e.pool);seen.add(e.b.id)
     walk(e.b.id)
     seen.delete(e.b.id);used.delete(e.pool);path.pop()
    }
   }
  }
  walk(start)
 }
}
function price(path,usd,fee,gasUnits){
 const a=path[0].a,stable=a.id===USDC[a.chain],unit=stable?1:a.price
 const input=stable?usd:usd/unit
 let n=input
 for(const e of path){
  const x=n*(e.feeIncluded?1:1-fee/10000)
  n=Math.floor(x*e.rate/(1+x/e.depth)*10**e.b.dec)/10**e.b.dec
 }
 const gas=path[0].gas*(60000+gasUnits*path.length)
 return {input,usd,net:(n-input)*unit-gas,gas}
}
function kind(e){
 if(/^traderjoe_v2_[12]$/.test(e.dexId))return 2
 if(/v3|slipstream|algebra/i.test(e.dexId)&&!e.dexId.includes('v4'))return 1
 if(/^(traderjoe|pangolin|sushiswap|uniswap_v2|pancakeswap_v2|quickswap|spookyswap)$/.test(e.dexId))return 0
 return -1
}
function check(ok,reason){if(!ok)throw Error(reason)}
const sandbox='0x111111111111111111111111111111111111aa11'
async function verify(q,signal){
 const {path,market:m}=q,chain=m.chain,start=path[0].a
 check(second[chain]&&m.rpc!==second[chain],'No second RPC')
 check(path.every(e=>kind(e)>=0),'Unsupported pool')
 const f=m.feePrices
 check(f?.chain===chain&&f.usdc===USDC[chain]&&Date.now()-f.time<90000&&+f.nativeUsd>0&&+f.usdcUsd>0,'Missing price')
 const E=require('ethers'),artifact=require('./paper.json'),api=new E.Interface(artifact.abi)
 const stable=start.id===USDC[chain]
 check(stable||start.id===wrapped[chain],'Settlement')
 const amount=E.parseUnits(q.input.toFixed(stable?6:18),start.dec)
 const data=api.encodeFunctionData('run',[start.id,amount,path.map(e=>[e.pool,e.b.id,kind(e)])])
 const slot=E.keccak256(E.AbiCoder.defaultAbiCoder().encode(['address','uint256'],[sandbox,stable?9:3]))
 const overrides={[sandbox]:{code:artifact.code},[start.id]:{stateDiff:{[slot]:E.toBeHex(amount,32)}}}
 const rpc=url=>async(method,params=[])=>{
  const r=await fetch(url,{method:'POST',signal,headers:{'content-type':'application/json'},body:JSON.stringify({jsonrpc:'2.0',id:1,method,params})})
  check(r.ok,'RPC unavailable')
  const j=await r.json()
  check(j.id===1&&!j.error&&j.result!=null,method==='eth_call'?'Call reverted or unavailable':'RPC unavailable')
  return j.result
 }
 const providers=[rpc(m.rpc),rpc(second[chain])]
 const heads=await Promise.all(providers.map(r=>r('eth_blockNumber')))
 const tag=E.toQuantity(Math.min(...heads.map(Number))-1)
 const results=await Promise.all(providers.map(async r=>{
  const [cid,b,g]=await Promise.all([r('eth_chainId'),r('eth_getBlockByNumber',[tag,false]),r('eth_gasPrice')])
  check(Number(cid)===chain&&b.number===tag&&E.isHexString(b.hash,32),'Wrong chain or block')
  const raw=await r('eth_call',[{to:sandbox,data,gas:'0x4c4b40'},tag,overrides])
  const [out,spent]=api.decodeFunctionResult('run',raw)
  check(spent>0n&&out>0n&&BigInt(g)>0n,'Missing execution data')
  const units=(spent+40000n+16n*BigInt(E.dataLength(data)))*12n/10n
  const gasPrice=BigInt(g)>BigInt(b.baseFeePerGas||0)?BigInt(g):BigInt(b.baseFeePerGas)
  let cost=units*gasPrice
  const bytes=BigInt(E.dataLength(data)+160)
  if(chain===8453||chain===10){
   const oracle=require('./exact').oracle
   for(const [name,arg] of [['getL1FeeUpperBound',bytes],['getOperatorFee',units]]){
    const value=await r('eth_call',[{to:'0x420000000000000000000000000000000000000f',data:oracle.encodeFunctionData(name,[arg])},tag])
    cost+=oracle.decodeFunctionResult(name,value)[0]*12n/10n
   }
  }
  if(chain===42161){
   const raw=await r('eth_call',[{to:'0x000000000000000000000000000000000000006c',data:E.id('getPricesInWei()').slice(0,10)},tag])
   const [base,byte]=E.AbiCoder.defaultAbiCoder().decode(['uint256','uint256'],raw)
   check(byte>0n,'Posting cost unavailable')
   cost+=(base+byte*bytes)*12n/10n
  }
  check((await r('eth_getBlockByNumber',[tag,false])).hash===b.hash,'Block changed')
  return {hash:b.hash,time:Number(b.timestamp)*1000,out,cost}
 }))
 const [a,b]=results,now=Date.now()
 check(a.hash===b.hash&&a.out===b.out,'RPC disagreement')
 check(results.every(v=>now-v.time<15000&&now>=v.time-3000)&&now-f.time<90000&&path.every(e=>now-e.observedAt<30000),'Expired')
 const gross=Number(E.formatUnits(a.out-amount,start.dec))*(stable?+f.usdcUsd:+f.nativeUsd)
 const gas=Number(E.formatEther(a.cost>b.cost?a.cost:b.cost))*Number(f.nativeUsd)
 check(Number.isFinite(gross+gas)&&gas>0,'Missing fee')
 return {block:Number(tag),hash:a.hash,gross,gas,net:gross-gas}
}
module.exports={search,price,verify,kind,sizes,second,wrapped}

function league(checkRoute=verify){
 let epoch=0,totals
 return async (groups,round,config,signal)=>{
  const now=Date.now()
  if(now-epoch>=3600000||!totals){
   epoch=now
   totals=['A','B','C'].map(()=>({wins:new Set(),calls:0,checked:0,blocked:{},positiveChecks:0}))
  }
  const rows=['A','B','C'].map(id=>({id,paths:0,quotes:0,positive:0,ready:0,best:null,options:[],skips:{}}))
  function accept(index,path,market,best){
   const r=rows[index]
   if(!Number.isFinite(best.net)||!(best.gas>0))return
   r.paths++
   if(best.net>0)r.positive++
   if(!r.best||best.net>r.best.net)r.best=describe(path,market,best)
   const reason=!second[market.chain]?'No second RPC':path.some(l=>kind(l)<0)?'Unsupported pool':
    path.some(l=>now-l.observedAt>=30000)?'Stale leg':!market.feePrices?'No reference price':''
   if(reason){r.skips[reason]=(r.skips[reason]||0)+1;return}
   r.ready++
   if(r.options.length<12||best.net>r.options.at(-1).net){
    r.options.push({...best,path,market})
    r.options.sort((x,y)=>y.net-x.net)
    if(r.options.length>12)r.options.pop()
   }
  }
  for(const {edges,market} of groups)search(edges,round,(path,wide)=>{
   let best
   for(const usd of sizes){
    const q=price(path,usd,config.feeBps,config.gasPerSwap)
    rows[wide?2:1].quotes++
    if(!best||q.net>best.net)best=q
    if(!wide&&usd===10&&path.length>=3){rows[0].quotes++;accept(0,path,market,q)}
   }
   accept(wide?2:1,path,market,best)
  })
  // Equal per-strategy budget. Include loss controls to measure coverage.
  const window=AbortSignal.any([signal,AbortSignal.timeout(7000)])
  const results=await Promise.all(rows.map(async(r,i)=>{
   const t=totals[i],options=r.options
   delete r.options
   const n=options.filter(o=>o.net>0).length||options.length
   const q=options[round%2===0?round/2%Math.max(1,n):0]
   if(q){
    t.calls++
    r.trial=describe(q.path,q.market,q)
    try{
     const result=await checkRoute(q,window)
     window.throwIfAborted()
     t.checked++
     r.result=result
     if(result.net>0){
      t.positiveChecks++
      t.wins.add(cycleKey(q.path))
      t.last={...r.trial,...result}
     }
    }catch(err){
     r.error=window.aborted?'Timeout':String(err.message).slice(0,70)
     const k=/^[A-Za-z ]+$/.test(r.error)?r.error:'RPC or ABI error'
     t.blocked[k]=(t.blocked[k]||0)+1
    }
   }
   return {...r,calls:t.calls,checked:t.checked,blocked:t.blocked,verified:t.wins.size,last:t.last,positiveChecks:t.positiveChecks}
  }))
  return {since:epoch,rows:results}
 }
}
function describe(path,m,q){
 return {...q,path:[path[0].a.symbol,...path.map(e=>e.b.symbol)].join(' → '),chain:m.name,
  pools:path.map(e=>e.pool),dex:path.map(e=>e.dex).join(' → ')}
}
module.exports.league=league
