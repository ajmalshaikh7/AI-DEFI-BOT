const {key,reject,screened,routes,quote,sizes}=require('./engine')
const networks=require('./seed.json')
const addr=/^0x[0-9a-f]{40}$/i
async function scan(signal){
 const cache=new Map(),rows=new Map()
 let cursor=0,step=0,attempt=0
 async function get(url){
  const response=await fetch(url,{signal:AbortSignal.any([signal,AbortSignal.timeout(10000)])})
  if(!response.ok)throw Error(new URL(url).hostname+' '+response.status)
  return response.json()
 }
 async function memo(url,ttl,transform){
  const old=cache.get(url)
  if(old?.until>Date.now())return old.data
  const data=transform(await get(url))
  cache.set(url,{until:Date.now()+ttl,data})
  return data
 }
 function ranking(x){
  const totals=new Map()
  for(const p of x.protocols){
   const name=key(p.parentProtocol?.replace('parent#','')||p.name)
   if(name&&p.total24h>0)totals.set(name,(totals.get(name)||0)+p.total24h)
  }
  const top=[...totals].sort((a,b)=>b[1]-a[1]).slice(0,2).map(([n])=>n)
  if(top.length<2)throw Error('Missing exchange ranking')
  return top
 }
 async function read([name,chain,slug,platform,stable]){
  const usdt=stable.toLowerCase()
  const row={name,seen:0,pools:[],reasons:{},time:Date.now()}
  const skip=(why,n=1)=>row.reasons[why]=(row.reasons[why]||0)+n
  try{
   const data=await get('https://api.dexpaprika.com/networks/'+slug+'/pools/search?limit=100&volume_usd_24h_min=100&liquidity_usd_max=2000')
   const ids=[...new Set(data.results.filter(p=>p.chain===slug&&p.liquidity_usd>0&&p.liquidity_usd<=2000).map(p=>p.id.toLowerCase()).filter(id=>addr.test(id)))]
   row.seen=ids.length
   if(!ids.length)return
   const top=await memo('https://api.llama.fi/overview/dexs/'+(slug==='zksync'?'zksync-era':name)+'?excludeTotalDataChart=true&excludeTotalDataChartBreakdown=true',1800000,ranking)
   row.top=top
   for(let i=0;i<ids.length;i+=25){
    const batch=ids.slice(i,i+25)
    const dex=slug==='avalanche'?'avalanche':slug
    const {pairs}=await get('https://api.dexscreener.com/latest/dex/pairs/'+dex+'/'+batch.join(','))
    for(const id of batch){
     const p=pairs?.find(p=>p.chainId===dex&&p.pairAddress.toLowerCase()===id)
     if(!p){skip('Missing second source');continue}
     const why=reject(p,top)
     if(why){skip(why);continue}
     const token=p.baseToken.address.toLowerCase()
     if(!addr.test(token)||token===usdt){skip('Invalid target');continue}
     const risk=await get('https://api.gopluslabs.io/api/v1/token_security/'+chain+'?contract_addresses='+token)
     if(!screened(risk.result?.[token])){skip('Token flags or missing checks');continue}
     const coins=await memo('https://api.coingecko.com/api/v3/coins/list?include_platform=true',3600000,list=>{
      const map=new Map()
      for(const c of list)for(const [network,address] of Object.entries(c.platforms||{})){
       if(!addr.test(address))continue
       const k=network+':'+address.toLowerCase()
       map.set(k,map.has(k)?null:c.id)
      }
      return map
     })
     const coin=coins.get(platform+':'+token)
     row.pools.push({id,name,chain,token,coin,usdt,symbol:p.baseToken.symbol,dex:p.dexId,price:+p.priceUsd,liquidity:p.liquidity.usd})
    }
   }
  }catch(e){row.error=e.message.slice(0,80);row.pools=[]}
  finally{rows.set(name,row)}
 }
 return async function tick(){
  for(const [k,v] of cache)if(v.until<Date.now())cache.delete(k)
  await Promise.all(Array.from({length:3},()=>read(networks[cursor++%networks.length])))
  for(const [k,v] of rows)if(Date.now()-v.time>120000)rows.delete(k)
  const chains=[...rows.values()],pools=chains.flatMap(r=>r.pools)
  const paths=routes(pools)
  let estimate=null,issue=''
  if(paths.length){
   const [a,b]=paths[attempt++%paths.length]
   const size=sizes[step%sizes.length]
   if(attempt%paths.length===0)step++
   try{estimate=await quote(a,b,size,args=>get('https://li.quest/v1/quote?'+new URLSearchParams(args)))}
   catch(e){issue=e.message.slice(0,90)}
  }
  return {chains,eligible:pools.length,seen:chains.reduce((n,r)=>n+r.seen,0),paths:paths.length,estimate,issue,updated:Date.now()}
 }
}
module.exports={scan,networks,sizes}
