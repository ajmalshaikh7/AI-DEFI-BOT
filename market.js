const {reconcile,sizes,venues,edges,cycles,rank,matches,cross}=require('./engine')
const networks=require('./seed.json')
async function scan(signal){
 const cache=new Map(),rows=new Map()
 let cursor=0,turn=0,last=0
 async function get(url,opts={}){
  const r=await fetch(url,{...opts,signal:AbortSignal.any([signal,AbortSignal.timeout(7000)])})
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
 async function syncRates(edges,rpc){
  // SyncSwap getAmountOut(address,uint256,address) for one indicative input per direction.
  const checked=[]
  for(let i=0;i<edges.length;i+=10){
   const batch=edges.slice(i,i+10)
   const units=batch.map(e=>BigInt(Math.max(1,Math.floor(10**e.a.dec/e.a.price))))
   const requests=batch.map((e,j)=>{
    const data='0xff9c8ac6'+e.a.id.slice(2).padStart(64,'0')+units[j].toString(16).padStart(64,'0')+'0'.repeat(64)
    return {jsonrpc:'2.0',id:j+1,method:'eth_call',params:[{to:e.pool,data},'latest']}
   })
   const answers=await get(rpc,{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify(requests)})
   if(!Array.isArray(answers))throw Error('No SyncSwap RPC batch')
   for(const [j,e] of batch.entries()){
    const hex=answers.find(v=>v.id===j+1)?.result
    if(!/^0x[0-9a-f]{64}$/i.test(hex))continue
    const rate=Number(BigInt(hex))/10**e.b.dec/(Number(units[j])/10**e.a.dec)
    if(rate>0)checked.push({...e,rate,feeIncluded:true})
   }
  }
  return checked
 }
 async function read([name,chain,slug,platform,rpc],round){
  const root='https://api.dexpaprika.com/networks/'+slug
  const row={name,chain,seen:0,edges:[],time:Date.now(),top:[]}
  try{
   const {top,others}=await memo(root+'/dexes?limit=100',1800000,j=>venues(j.dexes))
   row.top=top
   if(!others.length){row.error='No other venues listed';return}
   others.sort((a,b)=>b.volume_usd_24h-a.volume_usd_24h)
   const dex=others[round%others.length]
   const pools=await get(root+'/pools/search?limit=100&detailed=true&dex_name='+encodeURIComponent(dex.dex_id))
   const batch=pools.results.filter(p=>p.chain===slug&&p.dex_id===dex.dex_id&&p.tokens.length===2)
   const start=(Math.floor(round/others.length)*25)%Math.max(1,batch.length)
   const selected=batch.slice(start).concat(batch.slice(0,start)).slice(0,25)
   row.seen=selected.length
   if(!row.seen){row.error='No pairs returned';return}
   const [pairs,price,gas,coins]=await Promise.all([
    get('https://api.dexscreener.com/latest/dex/pairs/'+slug+'/'+selected.map(p=>p.id).join(',')),
    memo('https://li.quest/v1/chains',60000,j=>new Map(j.chains.map(c=>[c.id,+c.nativeToken.priceUSD]))).catch(()=>null),
    get(rpc,{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({jsonrpc:'2.0',method:'eth_gasPrice',params:[],id:1})}).catch(()=>null),
    memo('https://api.coingecko.com/api/v3/coins/list?include_platform=true',3600000,list=>{
     const map=new Map()
     for(const c of list)for(const [, , ,platform] of networks){
      const id=c.platforms?.[platform]?.toLowerCase()
      if(!id)continue
      const k=platform+':'+id
      map.set(k,map.has(k)?null:c.id)
     }
     return map
    }).catch(()=>null)
   ])
   row.gas=Number(gas?.result)*price?.get(chain)/1e18
   if(!(row.gas>0))row.error='Gas unavailable'
   row.bridgeIds=!!coins
   for(const d of selected){
    const p=pairs.pairs?.find(p=>p.chainId===slug&&p.pairAddress.toLowerCase()===d.id.toLowerCase())
    if(p)row.edges.push(...edges(p,d,{chain,name,platform,coins,gas:row.gas}))
   }
   if(dex.dex_id.startsWith('syncswap')){
    const pending=row.edges
    row.edges=[]
    row.edges=await syncRates(pending,rpc)
   }
   if(!row.edges.length)row.error='No pair prices for this batch'
   row.dex=dex.dex_name
   row.other=others.map(d=>d.dex_id)
  }catch(e){row.error=e.message.slice(0,80)}
  finally{
   const old=rows.get(chain)
   if(old&&old.time>Date.now()-150000&&row.top.join()===old.top.join()){
    const fresh=new Set(row.edges.map(e=>e.pool))
    for(const e of row.edges)e.time=row.time
    row.edges.push(...old.edges.filter(e=>!fresh.has(e.pool)&&e.time>Date.now()-150000).map(e=>({...e,gas:row.gas})))
    row.edges=row.edges.slice(0,200)
   }
   for(const e of row.edges)e.time??=row.time
   rows.set(chain,row)
  }
 }
 return async function tick(scope){
  for(const [k,v] of cache)if(v.until<Date.now())cache.delete(k)
  const n=cursor++
  await read(networks[n%networks.length],Math.floor(n/networks.length))
  const chains=[],all=[],routes=[]
  let paths=0,quotes=0,positive=0
  for(const r of rows.values()){
   const usable=reconcile(r.edges.filter(e=>Date.now()-e.time<150000))
   const tokens=[...new Map(usable.map(e=>[e.a.id,{id:e.a.id,symbol:e.a.symbol,dec:e.a.dec}])).values()]
   const tracked=new Set(usable.map(e=>e.pool)).size
   chains.push({name:r.name,chain:r.chain,top:r.top,tracked,conflicts:usable.filter(e=>e.conflict).length,tokens,graph:r.gas>0&&Date.now()-r.time<=120000?usable:[],error:r.error,dex:r.dex,age:r.time})
   if(!(r.gas>0)||Date.now()-r.time>120000)continue
   all.push(...usable)
   if(scope&&scope.chain!==r.chain)continue
   const list=cycles(usable,scope?.balances)
   const ranked=rank(list,scope?.balances)
   quotes+=ranked.count
   positive+=ranked.positive
   paths+=list.length
   routes.push(...ranked.rows)
  }
  const pairs=matches(all,scope)
  let issue=''
  if(pairs.length&&Date.now()-last>15000){
   last=Date.now()
   const i=turn++
   try{
    const q=await cross(pairs[i%pairs.length],sizes[Math.floor(i/Math.min(4,pairs.length))%sizes.length],scope,args=>get('https://li.quest/v1/quote?'+new URLSearchParams(args)))
    if(q){routes.push(q);quotes++;if(q.net>0)positive++}
   }catch(e){issue=e.message.slice(0,85)}
  }
  routes.sort((a,b)=>b.net-a.net)
  return {chains,seen:chains.reduce((n,r)=>n+r.tracked,0),paths,bridges:pairs.length,bridgeQuote:routes.find(q=>q.cross),routes:routes.slice(0,25),quotes,positive,issue,updated:Date.now()}
 }
}
module.exports={scan,networks,sizes}
