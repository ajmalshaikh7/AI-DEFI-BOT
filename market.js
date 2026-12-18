const {reconcile,sizes,venues,edges,cycles,rank,eligible,USDC}=require('./engine')
const {simulate,loadExecutionConfig}=require('./execution.cjs')
const networks=require('./seed.json')
async function scan(signal,config){
 const cache=new Map()
 let round=0,backoff=0
 let execution={},executionError=""
 try{execution=loadExecutionConfig()}catch{executionError="Executor configuration invalid; simulation disabled"}
 async function get(url,opts={}){
  const r=await fetch(url,{...opts,signal:AbortSignal.any([signal,AbortSignal.timeout(7000)])})
  if(r.status===429&&url.includes('dexpaprika'))backoff=Date.now()+1000*Math.max(30,Number(r.headers.get('retry-after'))||0)
  if(!r.ok)throw Error(new URL(url).hostname+' '+r.status)
  return r.json()
 }
 async function memo(url,ttl,fn){
  const old=cache.get(url)
  if(old?.until>Date.now())return old.data
  const data=fn(await get(url))
  cache.set(url,{data,until:Date.now()+ttl})
  return data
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

 const ttl=120000
 const markets=networks.map(([name,chain,slug,platform,rpc])=>({
  name,chain,slug,platform,rpc,root:'https://api.dexpaprika.com/networks/'+slug,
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
  try{
   prices=await memo('https://li.quest/v1/chains',55000,j=>new Map(j.chains.map(c=>[c.id,+c.nativeToken.priceUSD])))
   prices.time=Date.now()
  }catch{}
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
    r.venues=others.sort((a,b)=>b.pools_count-a.pools_count).map(d=>({id:d.dex_id,next:0,pass:0,volume:d.pools_count}))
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
    if(p.chain!==r.slug||p.dex_id!==d.id||p.tokens.length!==2||!/^0x[0-9a-f]{40,64}$/i.test(p.id))continue
    const id=p.id.toLowerCase()
    const old=r.catalog.get(id)
    r.catalog.set(id,{...old,id,dex_id:p.dex_id,dex_name:p.dex_name,tokens:p.tokens.map(t=>({id:t.id,decimals:t.decimals})),found:now,checked:old?.checked||0})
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
   const due=[...candidate.catalog.values()].filter(p=>!p.busy&&(!p.checked||p.checked<now-(p.edges?.length?40000:180000)))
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
  for(const [k,v] of cache)if(v.until<Date.now())cache.delete(k)
  const chains=[],routes=[],lengths={}
  let paths=0,quotes=0,positive=0,winning=0,discovered=0
  round++
  for(const r of markets){
   const fresh=[]
   for(const [id,p] of r.catalog){
    if(p.found<Date.now()-3600000){r.catalog.delete(id);continue}
    if(p.time>Date.now()-ttl&&p.edges?.length)for(const e of p.edges)fresh.push({...e,gas:r.gas})
   }
   discovered+=r.catalog.size
   const usable=reconcile(fresh)
   const poolList=[...new Map(usable.map(e=>[e.pool,{pool:e.pool,dex:e.dex,pair:e.a.symbol+" / "+e.b.symbol,liquidityUsd:e.liquidityUsd,eligible:eligible(e)}])).values()]
   const tracked=new Set(usable.map(e=>e.pool)).size
   const hasGas=r.gas>0&&r.gasTime>Date.now()-ttl
   const error=r.error||r.dataError||(tracked&&!hasGas?'Waiting for gas':!r.rankTime?'Discovering venues':'')
   chains.push({name:r.name,chain:r.chain,top:r.top,tracked,conflicts:usable.filter(e=>e.conflict).length,pools:poolList,usdc:USDC[r.chain]||null,executorConfigured:!!execution[r.chain],error,dex:r.catalog.size+' discovered',age:r.tick})
   if(!hasGas)continue
   if(scope&&scope.chain!==r.chain)continue
   const list=cycles(usable,scope?.balances,round,config)
   const ranked=rank(list,scope?.balances,config)
   for(const [n,count] of Object.entries(ranked.lengths))lengths[n]=(lengths[n]||0)+count
   quotes+=ranked.count
   positive+=ranked.positive
   winning+=ranked.winning
   paths+=list.length
   routes.push(...ranked.rows)
  }
  routes.sort((a,b)=>b.net-a.net)
  const shortlist=routes.slice(0,25)
  for(const q of shortlist){
   q.simulation={status:'blocked',reason:execution[q.chain]?'Below shortlist threshold or awaiting exact simulation':(executionError||'No reviewed executor configured on this chain')}
  }
  // Budget RPC calls: at most three promising, configured routes per scan.
  const candidates=shortlist.filter(q=>q.net>0&&execution[q.chain]).slice(0,3)
  await Promise.all(candidates.map(async q=>{
   const r=markets.find(x=>x.chain===q.chain)
   const call=async(method,params)=>{
    const answer=await get(r.rpc,{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({jsonrpc:'2.0',id:1,method,params})})
    if(answer.error||answer.result==null)throw Error(String(answer.error?.message||'Missing RPC result').slice(0,120))
    return answer.result
   }
   q.simulation=await simulate(q,execution[q.chain],call,prices?.time>Date.now()-120000?prices.get(q.chain):null,
    r.catalog.get(q.pools[0])?.edges?.find(e=>e.a.id===q.token)?.a.price)
  }))
  return {chains,winning,lengths,discovered,seen:chains.reduce((n,r)=>n+r.tracked,0),paths,routes:shortlist,quotes,positive,simulated:shortlist.filter(q=>q.simulation.status==='passed').length,updated:Date.now()}
 }
}
module.exports={scan,networks,sizes}
