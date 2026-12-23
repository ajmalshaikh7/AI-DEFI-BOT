const {family,reconcile,sizes,venues,edges,cycles,rank,eligible,USDC,simulationStatus}=require('./engine')
// Older EC2 images copy only the scanner and public assets. On such images
// wallet simulation runs in the browser. Server simulation must fail closed.
let executionModule
try {executionModule=require('./execution.cjs')}catch(e){
 if(e.code!=='MODULE_NOT_FOUND')throw e
 executionModule={loadExecutionConfig:()=>({}),PRICE_TTL:90000,POOL_TTL:30000}
}
const {simulate,loadExecutionConfig,buildCalls,routeExpiry,PRICE_TTL,POOL_TTL}=executionModule
const {league,kind}=require('./public/paper.cjs')
const networks=require('./seed.json')
// Use an address-checked reference external to the candidate pool for fee conversion.
function feePrices(chain,native,token,time){
 if(token?.chainId!==chain||token.address?.toLowerCase()!==USDC[chain]||token.decimals!==6||
    ![native,token.priceUSD].every(p=>Number.isFinite(Number(p))&&Number(p)>0))throw Error('Invalid gas price reference')
 return {chain,usdc:USDC[chain],nativeUsd:native,usdcUsd:token.priceUSD,time}
}
function selectForSimulation(routes,execution,markets,configError){
 const candidates=[]
 for(const q of routes){
  const config=execution[q.chain],market=markets.find(x=>x.chain===q.chain)
  q.simulation={status:'not-tested',reason:'Outside the simulation budget for this scan'}
  if(!config||config.error){
   q.simulation={status:'blocked',reason:config?.error||configError||'No reviewed executor configured on this chain'}
   continue
  }
  if(!(q.net>0)){q.simulation.reason='Non-positive screening estimate';continue}
  if(candidates.length>=3)continue
  try{
   buildCalls(q,config)
   routeExpiry(q,market?.feePrices)
   candidates.push(q)
  }catch(e){
   q.simulation={status:'blocked',reason:e.message.slice(0,140)}
   // Discovery rotates more slowly than the 30s verification window. Schedule
   // fresh quotes for stale legs without treating a new ranking as a new price.
   for(const leg of q.legs){
    const pool=market?.catalog?.get(leg.pool)
    if(pool&&!pool.busy&&pool.time<=Date.now()-POOL_TTL&&pool.checked<Date.now()-10000)pool.checked=0
   }
  }
 }
 return candidates
}
function visibleRoutes(rows,candidates){
 const selected=new Set(candidates)
 return [...candidates,...rows.filter(q=>!selected.has(q)).slice(0,25-selected.size)].sort((a,b)=>b.net-a.net)
}
async function scan(signal,config){
 let round=0,backoff=0
 let execution={},executionError=""
 try{execution=loadExecutionConfig()}catch{executionError="Executor configuration invalid; simulation disabled"}
 async function get(url,opts={}){
  const r=await fetch(url,{...opts,signal:AbortSignal.any([signal,opts.signal,AbortSignal.timeout(7000)].filter(Boolean))})
  if(r.status===429&&url.includes('dexpaprika'))backoff=Date.now()+1000*Math.max(30,Number(r.headers.get('retry-after'))||0)
  if(!r.ok)throw Error(new URL(url).hostname+' '+r.status)
  return r.json()
 }
 async function contractRates(edges,rpc,equalizer){
  // SyncSwap and Equalizer have different getAmountOut signatures.
  const checked=[]
  for(let i=0;i<edges.length;i+=10){
   const batch=edges.slice(i,i+10)
   const units=batch.map(e=>BigInt(Math.max(1,Math.floor((equalizer ? 0.01 : 1)*10**e.a.dec/e.a.price))))
   const requests=batch.map((e,j)=>{
    const token=e.a.id.slice(2).padStart(64,'0'),amount=units[j].toString(16).padStart(64,'0')
    const data=equalizer?'0xf140a35a'+amount+token:'0xff9c8ac6'+token+amount+'0'.repeat(64)
    return {jsonrpc:'2.0',id:j+1,method:'eth_call',params:[{to:e.pool,data},'latest']}
   })
   const answers=await get(rpc,{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify(requests)})
   if(!Array.isArray(answers))throw Error('No pool RPC batch')
   for(const [j,e] of batch.entries()){
    const hex=answers.find(v=>v.id===j+1)?.result
    if(!/^0x[0-9a-f]{64}$/i.test(hex))continue
    const rate=Number(BigInt(hex))/10**e.b.dec/(Number(units[j])/10**e.a.dec)
    if(rate>0)checked.push({...e,rate,feeIncluded:true})
   }
  }
  return checked
 }

 const paper=league()
 const ttl=120000
 const markets=networks.map(([name,chain,slug,platform,rpc])=>({
  name,chain,slug,platform,rpc,visited:chain===43114?-1:0,root:'https://api.dexpaprika.com/networks/'+slug,
  top:[],venues:[],catalog:new Map(),gasTime:0,rankTime:0
 }))
 let prices
 function later(fn,delay){
  if(signal.aborted)return
  const timer=setTimeout(()=>{signal.removeEventListener('abort',cancel);if(!signal.aborted)fn()},delay)
  function cancel(){clearTimeout(timer)}
  signal.addEventListener('abort',cancel,{once:true})
 }
 async function metadata(){
  const time=Date.now()
  try{
   const {chains}=await get('https://li.quest/v1/chains')
   prices=new Map(chains.map(c=>[c.id,c.nativeToken.priceUSD]))
   prices.time=time
   await Promise.all(markets.filter(r=>USDC[r.chain]).map(async r=>{
    try{
     const token=await get('https://li.quest/v1/token?'+new URLSearchParams({chain:r.chain,token:USDC[r.chain]}))
     r.feePrices=feePrices(r.chain,prices.get(r.chain),token,time)
    }catch{r.feePrices=null}
   }))
  }catch{
   for(const r of markets)r.feePrices=null
  }
  later(metadata,60000)
 }
 async function discover(){
  const now=Date.now()
  const ready=markets.filter(r=>!r.rankTime||r.rankTime<now-1800000||r.venues.some(d=>d.next<=now))
  if(!ready.length||now<backoff){later(discover,5000);return}
  const r=ready.sort((a,b)=>(a.visited||0)-(b.visited||0))[0]
  try{
   r.visited=now
   if(!r.rankTime||r.rankTime<now-1800000){
    const j=await get(r.root+'/dexes?limit=100')
    const {top,others}=venues(j.dexes)
    r.top=top
    const preferred=d=>r.chain===43114&&['pangolin','traderjoe'].includes(d.dex_id)?1:0
    r.venues=others.sort((a,b)=>preferred(b)-preferred(a)||b.pools_count-a.pools_count).map(d=>({id:d.dex_id,next:0,pass:0,volume:d.pools_count}))
    const priority=d=>d.dex_id==='uniswap_v3'?2:Number(kind({dexId:d.dex_id})>=0)
    const majors=top.flatMap(name=>j.dexes.filter(d=>!others.includes(d)&&family(d.dex_id)===name)
     .sort((a,b)=>priority(b)-priority(a)||b.volume_usd_24h-a.volume_usd_24h).slice(0,2))
    majors.sort((a,b)=>priority(b)-priority(a))
    for(const [i,d] of majors.slice(0,4).entries())r.venues.splice(1+i*3,0,{id:d.dex_id,next:0,pass:0,major:true})
    r.majors=new Set(majors.map(d=>d.dex_id))
    for(const [id,p] of r.catalog)if(!r.venues.some(d=>d.id===p.dex_id))r.catalog.delete(id)
    r.rankTime=now
    r.error=r.venues.length?'':'No other venues listed'
    // Alternate venues and orderings as new results arrive.
    if(!r.venues.length)return
   }
   const d=r.venues.sort((a,b)=>a.next-b.next)[0]
   d.next=now+20000
   const query=new URLSearchParams({limit:100,detailed:true,dex_name:d.id})
   if(d.pass%4===1)query.set('order_by','liquidity_usd')
   if(d.pass%4===2)query.set('order_by','txns_24h')
   if(d.pass%4===3)query.set('order_by','volume_usd_30d')
   const page=await get(r.root+'/pools/search?'+query)
   for(const p of page.results){
    if(p.chain!==r.slug||p.dex_id!==d.id||!Array.isArray(p.tokens)||p.tokens.length!==2||!/^0x[0-9a-f]{40,64}$/i.test(p.id))continue
    const id=p.id.toLowerCase()
    const old=r.catalog.get(id)
    const changed=old&&(old.dex_id!==p.dex_id||p.tokens.some(t=>!old.tokens.some(prev=>prev.id===t.id&&prev.decimals===t.decimals)))
    r.catalog.set(id,{...(changed?{}:old),id,dex_id:p.dex_id,dex_name:p.dex_name,tokens:p.tokens.map(t=>({id:t.id,decimals:t.decimals})),found:now,checked:changed?0:old?.checked||0})
   }
   d.pass++
   d.next=now+(page.has_next_page&&d.pass%4?45000:900000)
   r.error=''
   // Retain recently priced pairs ahead of unpriced leads. All metadata is memory-only.
   if(r.catalog.size>700){
    const discard=[...r.catalog.values()].sort((a,b)=>((a.time||0)-(b.time||0))||a.found-b.found)
    for(const p of discard.slice(0,r.catalog.size-700))r.catalog.delete(p.id)
   }
  }catch(e){r.error=e.message.slice(0,90)}
  finally{later(discover,6300)}
 }
 async function gasLoop(){
  for(const r of markets){
   if(signal.aborted)return
   if(!r.catalog.size)continue
   try{
    const gas=await get(r.rpc,{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({jsonrpc:'2.0',method:'eth_gasPrice',params:[],id:1})})
    if(prices?.time>Date.now()-120000&&Number(gas.result)>0&&prices.get(r.chain)>0){
     r.gas=Number(gas.result)*prices.get(r.chain)/1e18
     r.gasTime=Date.now()
    }
   }catch{}
  }
  later(gasLoop,markets.some(r=>r.catalog.size)?30000:4000)
 }
 async function priceLoop(){
  const now=Date.now()
  let r,selected
  for(const candidate of [...markets].sort((a,b)=>(a.tick||0)-(b.tick||0))){
   if(now<candidate.cooldown)continue
   const due=[...candidate.catalog.values()].filter(p=>!p.busy&&(!p.checked||p.checked<now-(p.edges?.length?22000:180000)))
   if(!due.length)continue
   due.sort((a,b)=>a.checked-b.checked)
   const kind=p=>p.dex_id.startsWith('syncswap')?'syncswap':p.dex_id==='equalizer'?'equalizer':'spot'
   const type=kind(due[0])
   selected=due.filter(p=>kind(p)===type).slice(0,type==='spot'?25:15)
   r=candidate
   break
  }
  if(!r){later(priceLoop,1000);return}
  r.tick=now
  for(const p of selected){p.checked=now;p.busy=true}
  try{
   const data=await get('https://api.dexscreener.com/latest/dex/pairs/'+r.slug+'/'+selected.map(p=>p.id).join(','))
   let batch=[]
   for(const d of selected){
    const p=data.pairs?.find(p=>p.chainId===r.slug&&p.pairAddress.toLowerCase()===d.id)
    if(p)batch.push(...edges(p,d,r))
   }
   const eq=selected[0].dex_id==='equalizer'
   if(batch.length&&(eq||selected[0].dex_id.startsWith('syncswap')))batch=await contractRates(batch,r.rpc,eq)
   for(const p of selected){
    p.edges=batch.filter(e=>e.pool===p.id)
    p.time=now
   }
   r.dataError=''
  }catch(e){
   r.dataError=e.message.slice(0,90)
   r.cooldown=Date.now()+10000
   for(const p of selected)p.checked=now-25000
  }finally{
   for(const p of selected)p.busy=false
   later(priceLoop,750)
  }
 }
 metadata();discover();gasLoop();priceLoop();later(priceLoop,450)
 return async function tick(scope){
  const groups=[],chains=[],routes=[],lengths={}
  let paths=0,quotes=0,positive=0,winning=0,discovered=0
  round++
  for(const r of markets){
   const fresh=[]
   for(const [id,p] of r.catalog){
    if(p.found<Date.now()-3600000){r.catalog.delete(id);continue}
    if(p.time>Date.now()-ttl&&p.edges?.length)for(const e of p.edges)fresh.push({...e,major:r.majors?.has(e.dexId),observedAt:p.time,gas:r.gas/(r.feePrices?.time>Date.now()-PRICE_TTL?Number(r.feePrices.usdcUsd):1)})
   }
   discovered+=r.catalog.size
   if(r.gas>0&&r.gasTime>Date.now()-ttl)groups.push({edges:reconcile(fresh),market:{name:r.name,chain:r.chain,rpc:r.rpc,feePrices:r.feePrices}})
   const usable=reconcile(fresh.filter(e=>!e.major))
   const poolList=[...new Map(usable.map(e=>[e.pool,{pool:e.pool,dex:e.dex,pair:e.a.symbol+" / "+e.b.symbol,liquidityUsd:e.liquidityUsd,eligible:eligible(e)}])).values()]
   const tracked=new Set(usable.map(e=>e.pool)).size
   const hasGas=r.gas>0&&r.gasTime>Date.now()-ttl
   const error=r.error||r.dataError||(tracked&&!hasGas?'Waiting for gas':!r.rankTime?'Discovering venues':'')
   chains.push({name:r.name,chain:r.chain,top:r.top,tracked,conflicts:usable.filter(e=>e.conflict).length,pools:poolList,usdc:USDC[r.chain]||null,executorConfigured:!!execution[r.chain]&&!execution[r.chain].error,error,dex:r.catalog.size+' discovered',age:r.tick})
   if(!hasGas)continue
   if(scope&&scope.chain!==r.chain)continue
   const list=cycles(usable,scope?.balances,round,config)
   const cfg=execution[r.chain]
   const freshCandidate=r.chain===43114?q=>q.legs.every(l=>['pangolin','traderjoe'].includes(l.dexId)&&l.observedAt>Date.now()-POOL_TTL):cfg&&!cfg.error&&r.feePrices?q=>q.legs.every(leg=>
    leg.observedAt>Date.now()-POOL_TTL&&Object.hasOwn(cfg.routers,leg.dexId)&&/^0x[0-9a-f]{40}$/.test(leg.pool)):null
   const ranked=rank(list,scope?.balances,config,freshCandidate)
   for(const [n,count] of Object.entries(ranked.lengths))lengths[n]=(lengths[n]||0)+count
   quotes+=ranked.count
   positive+=ranked.positive
   winning+=ranked.winning
   paths+=list.length
   routes.push(...ranked.rows)
  }
  routes.sort((a,b)=>b.net-a.net)
  const candidates=selectForSimulation(routes,execution,markets,executionError)
  const shortlist=visibleRoutes(routes,candidates)
  // One bounded window prevents a slow RPC from holding the entire scanner open.
  const window=AbortSignal.timeout(10000)
  const sharedReads=new Map()
  await Promise.all(candidates.map(async q=>{
   const r=markets.find(x=>x.chain===q.chain)
   const call=(method,params)=>{
    const key=JSON.stringify([r.chain,method,params])
    // Always refresh heads and canonicality checks. Share identical pinned reads.
    const share=method!=='eth_getBlockByNumber'&&method!=='eth_estimateGas'
    if(share&&sharedReads.has(key))return sharedReads.get(key)
    const request=get(r.rpc,{method:'POST',headers:{'content-type':'application/json'},signal:window,
     body:JSON.stringify({jsonrpc:'2.0',id:1,method,params})}).then(answer=>{
      if(answer.id!==1||answer.error||answer.result==null)
       throw Error(String(answer.error?.message||'Missing or mismatched RPC result').slice(0,120))
      return answer.result
     })
    if(share)sharedReads.set(key,request)
    return request
   }
   q.simulation=await simulate(q,execution[q.chain],call,r.feePrices)
  }))
  const avalanche=markets.find(r=>r.chain===43114)
  const walletRoutes=routes.filter(q=>q.chain===43114&&q.net>0&&q.legs.every(l=>
    ['pangolin','traderjoe'].includes(l.dexId)&&l.observedAt>Date.now()-POOL_TTL)).slice(0,3)
  const comparison=await paper(groups,round,config,signal)
  return {comparison,walletRoutes,feePrices:avalanche?.feePrices||null,chains,winning,lengths,discovered,seen:chains.reduce((n,r)=>n+r.tracked,0),paths,routes:shortlist,quotes,positive,simulated:shortlist.filter(q=>simulationStatus(q.simulation)==='passed').length,updated:Date.now()}
 }
}
module.exports={scan,networks,sizes,feePrices,selectForSimulation,visibleRoutes}
