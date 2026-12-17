const {base,bnb,reprice,unit,eligible}=require('./engine')
const primary='https://bsc-rpc.publicnode.com',secondary='https://bsc-dataseed.bnbchain.org'
const pricePair='0x16b9a82891338f9ba80e2d6970fdda79d1eb0dae'
const dexes={
 'Pancake V2':['0xca143ce32fe78f1f7019d7d551a6402fc5350c73',2500],
 'Pancake V3':['0x0bfbcf9fa4f9c56b0f40a671ad40e0805a091865',null],
 Biswap:['0x858e3312ed3a876947ea49d572a7c42de08af7ee',null],
 NomiSwap:['0xd6715a8be3944ec72738f0bfdc739d48c3c29349',null],
 ApeSwap:['0x0841bd0b734e4f5853f0dd8d7ea041c241fb0da6',2000],
 BabySwap:['0x86407bea2078ea5f5eb5a52b2caa963bc1f889da',2000],
 FstSwap:['0x9a272d734c5a0d7d84e0a892e891a553e8066dce',3000],
 KnightSwap:['0xf0bc2e21a76513aa7cc2730c7a1d6dee0790751f',2000],
 Swych:['0x80f112cd8ac529d6993090a0c9a04e01d495bfbf',2500],
 DinosaurEggs:['0x73d9f93d53505cb8c4c7f952ae42450d9e859d10',3000],
 SafeSwap:['0x4d05d0045df5562d6d52937e93de6ec1fecdad21',2000],
 Sushi:['0xc35dadb65012ec5796536bd9864ed8773abc74c4',3000]
}
const labels={fstswap:'FstSwap',knightswap:'KnightSwap',swych:'Swych',dinosaureggs:'DinosaurEggs',safemoonswap:'SafeSwap',biswap:'Biswap',nomiswap:'NomiSwap',apeswap:'ApeSwap',babyswap:'BabySwap',sushiswap:'Sushi'}
const seed=require('./seed.json')
// Recent rejection reasons only. Live pools are counted separately even if the window rolls over.
const poolMap=new Map(),found=new Map(),seenAt=new Map()
function record(id,why,now=Date.now()){
 seenAt.delete(id);seenAt.set(id,now);found.set(id,why)
 if(seenAt.size>4096){
  const first=seenAt.keys().next().value
  seenAt.delete(first);found.delete(first)
 }
}
function expire(now=Date.now()){
 for(const [id,time] of seenAt){
  if(now-time<600000)break
  seenAt.delete(id);found.delete(id)
 }
 for(const [id,p] of poolMap)if(now-p.seen>=600000){poolMap.delete(id);seenAt.delete(id);found.delete(id)}
 for(const [id,r] of risk)if(r.until<=now)risk.delete(id)
}
let cursor=0,seq=0,task,refreshAt=0,warning='',ready=false
const word=n=>BigInt(n).toString(16).padStart(64,'0')
const read=(s,i=0)=>BigInt('0x'+s.slice(2+64*i,66+64*i))
async function get(url,body){
 const r=await fetch(url,{signal:AbortSignal.timeout(12000),...(body?{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify(body)}:{})})
 if(!r.ok)throw Error('Provider HTTP '+r.status)
 return r.json()
}
async function rpc(url,method,...params){
 const r=await get(url,{method,jsonrpc:'2.0',id:++seq,params})
 if(r.error||!r.result)throw Error(r.error?.message||'Missing RPC result')
 return r.result
}
async function batch(calls,tag,url=primary){
 const tasks=[]
 for(let i=0;i<calls.length;i+=75){
  const group=calls.slice(i,i+75)
  let offset=group.length*32,heads='',tails=''
  for(const [to,data] of group){
   heads+=word(offset)
   const part=word(to)+word(64)+word(data.length/2)+data.padEnd(Math.ceil(data.length/64)*64,'0')
   tails+=part;offset+=part.length/2
  }
  const data='0xbce38bd7'+word(0)+word(64)+word(group.length)+heads+tails
  tasks.push(rpc(url,'eth_call',{to:'0xca11bde05977b3631167028862be2a173976ca11',data},tag).then(result=>{
   if(read(result,1)!==BigInt(group.length))throw Error('Incomplete multicall')
   return group.map((_,j)=>{
    const at=2+Number(read(result,j+2))/32
    if(read(result,at)!==1n)return '0x'
    const start=2+64*(at+3)
    return '0x'+result.slice(start,start+Number(read(result,at+2))*2)
   })
  }))
 }
 return (await Promise.all(tasks)).flat()
}
const address=s=>/^0x[0-9a-f]{40}$/.test(s)
const normalize=s=>String(s).toLowerCase().replace(/[^a-z0-9]/g,'')
const excluded=new Set('btc btcb wbtc eth beth weth bnb wbnb usdc xrp sol trx hype figrheloc doge ada busd dai fdusd usdt'.split(' '))
const majorAddresses=new Set([bnb,'0x2170ed0880ac9a755fd29b2688956bd959f933f8','0x7130d2a12b9bcbfae4f2634d864a1ee1ce3ead9c'])
let ranking=null,retry=0
async function updateRanks(){
 if(Date.now()<retry)return
 retry=Date.now()+120000
 try{
  const [coins,venues]=await Promise.all([
   get('https://api.coingecko.com/api/v3/coins/markets?vs_currency=usd&order=market_cap_desc&per_page=10&page=1'),
   get('https://api.llama.fi/overview/dexs/BSC?excludeTotalDataChart=true&excludeTotalDataChartBreakdown=true')
  ])
  const totals=new Map()
  for(const p of venues.protocols)if(p.category==='Dexs'&&p.total24h>0){
   const k=normalize(p.parentProtocol?.replace('parent#','')||p.name)
   totals.set(k,(totals.get(k)||0)+Number(p.total24h))
  }
  if(coins.length!==10||totals.size<10)throw Error('Incomplete ranks')
  ranking={at:Date.now(),coins:coins.map(p=>normalize(p.symbol)),venues:[...totals].sort((a,b)=>b[1]-a[1]).slice(0,10).map(x=>x[0])}
  retry=Date.now()+1800000
 }catch{warning='Market ranks unavailable'}
}
function policy(p,profiles,ranks,now){
 if(!ranks||now-ranks.at>3600000)return 'Rank data missing'
 if(!p.dex.startsWith('Pancake')&&ranks.venues.some(v=>v.startsWith(normalize(p.dex))||normalize(p.dex).startsWith(v)))return 'Top venue'
 for(const t of [p.a,p.b]){
  if(t===base||t===bnb)continue
  const symbol=normalize(p.names[t].split('·')[0])
  if(majorAddresses.has(t)||excluded.has(symbol)||ranks.coins.includes(symbol))return 'Major or excluded coin'
 }
 if(!Number.isFinite(p.created)||now-p.created<30*86400000)return 'Young or undated pool'
 for(const t of [p.a,p.b]){
  if(t===base||t===bnb)continue
  const q=profiles.get(t)
  if(!q||!(q.cap>0)||!Number.isFinite(q.change))return 'Missing cap or movement'
  if(q.cap>1e8)return 'Above $100m cap'
  if(Math.abs(q.change)>10)return 'Daily move above 10%'
 }
 return ''
}
function parse(row){
 if(row.chainId!=='bsc')return
 const dex=row.dexId==='pancakeswap'?(row.labels?.includes('v2')?'Pancake V2':row.labels?.includes('v3')?'Pancake V3':null):labels[row.dexId]
 const reject=reason=>{record(row.pairAddress.toLowerCase(),reason);return undefined}
 if(!Object.hasOwn(dexes,dex))return reject('Unsupported DEX or model')
 const id=row.pairAddress.toLowerCase(),u=row.baseToken.address.toLowerCase(),v=row.quoteToken.address.toLowerCase()
 const [a,b]=[u,v].sort()
 if(![id,a,b].every(address)||a===b)return reject('Invalid address')
 if(dex.startsWith('Pancake')&&a!==base&&b!==base)return reject('Pancake non-USDT')
 // Smaller USDT pairs may supply token metadata but cannot enter a route.
 const label=(t,z)=>t===base?'USDT':t===bnb?'WBNB':String(z).replace(/[^a-zA-Z0-9._-]/g,'').slice(0,12)+'·'+t.slice(2,6)
 const depth=Number(row.liquidity?.usd),volume=Number(row.volume?.h24)
 if(!Number.isFinite(depth)||!Number.isFinite(volume)||depth<10000||volume<1000){poolMap.delete(id);return reject(!(depth>=10000)?'Liquidity below floor or missing':'Volume below floor or missing')}
 record(id,'Factory or fee check pending/failed')
 return {token:u,created:row.pairCreatedAt,cap:row.marketCap,change:row.priceChange?.h24,dex,id,a,b,depth,volume,v3:dex==='Pancake V3',names:{[u]:label(u,row.baseToken.symbol),[v]:label(v,row.quoteToken.symbol)},seen:Date.now()}
}
async function ingest(rows){
 const list=[]
 for(const row of rows){
  if(!row.pairAddress||row.chainId!=='bsc')continue
  const p=parse(row)
  if(!p)continue
  const key=[p.id,p.a,p.b,p.dex].join('/')
  if(poolMap.get(p.id)?.key===key){
   Object.assign(poolMap.get(p.id)||{},p)
   if(poolMap.has(p.id))continue
  }
  list.push({...p,key})
 }
 if(!list.length)return
 const tag=await rpc(primary,'eth_blockNumber')
 const v3=list.filter(p=>p.v3)
 const props=await batch(v3.flatMap(p=>[[p.id,'ddca3f43'],[p.id,'d0c93a7c']]),tag)
 v3.forEach((p,i)=>{p.ppm=Number(props[2*i]);p.spacing=Number(props[2*i+1])})
 const valid=list.filter(p=>!p.v3||(p.ppm>0&&p.ppm<1000000&&p.spacing>0))
 const results=await batch(valid.map(p=>[dexes[p.dex][0],(p.v3?'1698ee82':'e6a43905')+word(p.a)+word(p.b)+(p.v3?word(p.ppm):'')]),tag)
 valid.forEach((p,i)=>{
  if(results[i]!=='0x'+word(p.id))return
  poolMap.set(p.id,p)

 })
}
const api='https://api.dexscreener.com/'
async function group(ids){
 const r=await get(api+'latest/dex/pairs/bsc/'+ids.join(','))
 for(const id of ids)if(!found.has(id))record(id,'No index record')
 if(!r.pairs?.length)return
 await ingest(r.pairs)
}
async function init(){
 for(let i=0;i<seed.pools.length;i+=25){
  try{await group(seed.pools.slice(i,i+25))}catch(e){warning=e.message}
  await new Promise(r=>setTimeout(r,300))
 }
 ready=poolMap.size>0
}
// Rotate token addresses across smaller factories, including pairs missing from token leaders.
let factoryCursor=0,turn=0

async function explore(keys){
 const calls=[]
 const hubs=[bnb,...new Set([...poolMap.values()].filter(p=>p.dex.startsWith('Pancake')).map(p=>p.a===base?p.b:p.a).filter(t=>!majorAddresses.has(t)))]
 if(!hubs.length)return
 for(let i=0;i<4;i++){
  const token=keys[factoryCursor++%keys.length]
  for(const dex of Object.values(labels))for(const hub of new Set([bnb,hubs[(factoryCursor+i)%hubs.length]])){
   if(hub!==token)calls.push([dexes[dex][0],'e6a43905'+word(token)+word(hub)])
  }
 }
 const addresses=await batch(calls,'latest')
 const ids=[...new Set(addresses.filter(x=>x.length===66&&BigInt(x)>0n).map(x=>'0x'+x.slice(-40)))].filter(id=>!poolMap.has(id))
 if(ids.length)await group(ids.slice(0,25))
}
// Enumerate complete V2 factory lists, even when a token is absent from the seeds.
const checkpoint=process.env.DATA_DIR&&require('node:path').join(process.env.DATA_DIR,'factories.json')
const scan=checkpoint&&require('fs').existsSync(checkpoint)?JSON.parse(require('fs').readFileSync(checkpoint,'utf8')):{next:0}
async function enumerate(){
 const venues=Object.values(labels)
 const venue=venues[scan.next%venues.length],factory=dexes[venue][0]
 scan.next=(scan.next+1)%venues.length
 const [length]=await batch([[factory,'574f2ba3']],'latest')
 const count=Number(length)
 if(!Number.isSafeInteger(count)||count<=0)return
 const end=Math.min(scan[venue]||count,count)
 const addresses=await batch(Array.from({length:Math.min(25,end)},(_,i)=>[factory,'1e3dd18b'+word(end-1-i)]),'latest')
 if(addresses.some(v=>v.length!==66))throw Error('Incomplete factory page')
 const ids=addresses.map(v=>'0x'+v.slice(-40))
 await group(ids)
 scan[venue]=end-ids.length
 if(checkpoint){
  fs.writeFileSync(checkpoint+'.tmp',JSON.stringify(scan))
  fs.renameSync(checkpoint+'.tmp',checkpoint)
 }
}
// Seek the missing USDT endpoints directly for new smaller-venue assets.
let endpointCursor=0
async function connect(){
 const tokens=[...new Set([...poolMap.values()].filter(p=>!p.dex.startsWith('Pancake')).flatMap(p=>[p.a,p.b]).filter(t=>t!==base&&!majorAddresses.has(t)))]
 if(!tokens.length)return
 const calls=[]
 for(let i=0;i<Math.min(5,tokens.length);i++){
  const t=tokens[endpointCursor++%tokens.length],pair=word(base)+word(t)
  calls.push([dexes['Pancake V2'][0],'e6a43905'+pair])
  for(const fee of [100,500,2500,10000])calls.push([dexes['Pancake V3'][0],'1698ee82'+pair+word(fee)])
 }
 const ids=(await batch(calls,'latest')).filter(x=>x.length===66&&BigInt(x)>0n).map(x=>'0x'+x.slice(-40)).filter(x=>!poolMap.has(x))
 if(ids.length)await group(ids)
}
// Directory entries are discovery leads only. They never authorize a new fee adapter.
const directory='https://api.geckoterminal.com/api/v2/networks/bsc/dexes'
let sources=[],attempts=new Map(),nextSource=0,directoryTask,sourcePage=1,round=0
const leads={checked:0,pairs:0,status:'Starting',venues:0,remaining:0}
async function discoverVenue(){
 if(!sources.length){
  const {data}=await get(directory+'?page='+sourcePage)
  if(!Array.isArray(data))throw Error('Invalid venue list')
  if(!data.length){sourcePage=1;round++;return}
  sources=[...new Set(data.map(p=>p.id).filter(id=>/^[a-z0-9_-]+$/i.test(id)&&!id.includes('pancake')&&!id.includes('uniswap')))]
  attempts.clear()
  Object.assign(leads,{deferred:0,venues:sources.length,checked:0,remaining:sources.length,page:sourcePage,round:round+1,pairs:0})
  sourcePage++
 }
 if(!sources.length)return
 const venue=sources[0]
 try{
  const {data}=await get(directory+'/'+venue+'/pools?page='+(1+round%3))
  if(!Array.isArray(data))throw Error('Invalid pools')
  const ids=data.map(p=>p.attributes.address?.toLowerCase()).filter(x=>address(x)&&!poolMap.has(x))
  if(ids.length){await group(ids.slice(0,25));leads.pairs+=ids.length}
  leads.checked++
  sources.shift()
  leads.remaining=sources.length
  leads.status='Active'
  return {...leads}
 }catch(e){
  // A failed page is never counted as checked. Retry it after the other venues.
  const failures=(attempts.get(venue)||0)+1
  attempts.set(venue,failures)
  sources.shift()
  if(failures>=3){leads.deferred++;leads.remaining=sources.length}
  else sources.push(venue)
  throw e
 }
}
function discover(){
 if(directoryTask||Date.now()<nextSource)return
 nextSource=Date.now()+4000
 directoryTask=discoverVenue().catch(e=>{
  leads.status=e.message+' · backing off'
  nextSource=Date.now()+(e.message.includes('429')?65000:12000)
  if(!sources.length&&e.message.includes('404')){sourcePage=1;round++}
 }).finally(()=>{directoryTask=null})
}
async function refresh(){
 const list=[...poolMap.values()].sort((a,b)=>a.seen-b.seen)
 const keys=[...new Set([...seed.tokens,...list.flatMap(p=>[p.a,p.b])])]
 if(list.length&&Date.now()-list[0].seen>180000){
  await group(list.slice(0,25).map(p=>p.id))
 }else if(++turn%7===1){
  await connect()
 }else if(turn%2===0){
  for(let i=0;i<3;i++){await enumerate();await new Promise(r=>setTimeout(r,400))}
 }else if(turn%3===0){
  await explore(keys)
 }else{
  const token=keys[cursor++%keys.length]
  await ingest(await get(api+'token-pairs/v1/bsc/'+token))
 }

 warning=''
}
async function readPools(list,tag,url){
 const calls=[]
 for(const p of list){
  calls.push([p.id,p.v3?'3850c7bd':'0902f1ac'])
  if(p.v3)calls.push([p.id,'1a686502'])
  else if(!dexes[p.dex][1])calls.push([p.id,'54cf2aeb'])
 }
 const res=await batch(calls,tag,url)
 let i=0
 const rows=[]
 for(const item of list){
  const p={...item,supported:true,fresh:Date.now()-item.seen<600000}
  const r=res[i++],extra=p.v3||!dexes[p.dex][1]?res[i++]:null
  if(r.length<194||extra==='0x')continue
  p.x=read(r)
  if(p.v3){
   if(r.length<450||read(r,6)!==1n)continue
   p.y=read(extra);p.tick=Number(BigInt.asIntN(24,read(r,1)))
  }else{
   p.y=read(r,1)
   p.ppm=dexes[p.dex][1]??(Number(extra)*1000)
  }
  if(eligible(p))rows.push(p)
 }
 return rows
}
function gasInfo(pools,price){
 const p=pools.find(p=>p.id===pricePair&&p.a===base&&p.b===bnb)
 if(!p||!price)throw Error('No BNB gas benchmark')
 return {gas:price,bnbPrice:p.x*unit/p.y}
}
const blocked=new Set(['0x85e43bf8faaf04ceddcd03d6c07438b72606a988'])
const fs=require('node:fs')
const risk=new Map()
function securityReason(t,token){
 if(!t)return 'Report unavailable'
 if(t.is_open_source!=='1')return 'Open source unconfirmed'
 if(t.is_honeypot!=='0')return 'Honeypot check failed or unknown'
 if(t.buy_tax!=='0'||t.sell_tax!=='0')return 'Tax present or unknown'
 const flags=['cannot_buy','is_blacklisted','transfer_pausable','owner_change_balance','slippage_modifiable','hidden_owner','can_take_back_ownership','selfdestruct','personal_slippage_modifiable','is_proxy']
 if(token!==base&&token!==bnb)flags.push('is_mintable')
 const active=[...flags,'cannot_sell_all','is_mintable_by_anyone'].filter(k=>t[k]==='1')
 if(active.length)return 'Flagged · '+active.join(', ')
 const missing=flags.filter(k=>t[k]!=='0')
 if(missing.length)return 'Unknown · '+missing.join(', ')
 return ''
}
function clears(t,token){return securityReason(t,token)===''}
async function screen(token){
 try{
  const r=await get('https://api.gopluslabs.io/api/v1/token_security/56?contract_addresses='+token)
  const data=r.result?.[token]
  if(!data)throw Error('No token report')
  const reason=securityReason(data,token)
  risk.set(token,{ok:!reason,reason,until:Date.now()+600000})
 }catch{
  risk.set(token,{ok:false,reason:'Report unavailable',until:Date.now()+120000})
 }
}
let screening=false
async function advance(list){
 if(screening)return
 screening=true
 try{
  const counts=new Map()
  for(const p of list)for(const t of [p.a,p.b])counts.set(t,(counts.get(t)||0)+1)
  const priority=new Set(list.filter(p=>!p.dex.startsWith('Pancake')&&p.a!==base&&p.b!==base&&p.cap>0&&p.cap<=1e8&&Math.abs(p.change)<=10).flatMap(p=>[p.a,p.b]))
  priority.add(base);priority.add(bnb)
  const todo=[...counts.keys()].filter(t=>!blocked.has(t)&&!(risk.get(t)?.until>Date.now())).sort((a,b)=>Number(priority.has(b))-Number(priority.has(a))||counts.get(b)-counts.get(a))
  for(const t of todo.slice(0,3)){
   await screen(t)
   await new Promise(r=>setTimeout(r,2400))
  }
 }finally{screening=false}
}
const good=t=>!blocked.has(t)&&risk.get(t)?.ok&&risk.get(t).until>Date.now()
async function snapshot(header){
 expire()
 if(!ranking)await updateRanks()
 else void updateRanks()
 if(!ready){
  if(await rpc(primary,'eth_chainId')!=='0x38')throw Error('Wrong chain')
  await init()
 }
 discover()
 if(!task&&Date.now()>=refreshAt){
  refreshAt=Date.now()+2500
  task=refresh().catch(e=>{warning=e.message}).finally(()=>{task=null})
 }
 const tag=header?.number||await rpc(primary,'eth_blockNumber')
 if(!poolMap.has(pricePair))await group([pricePair])
 const list=[...poolMap.values()].map(p=>({...p}))
 advance(list).catch(()=>{warning="Token report cache unavailable"})
 const [raw,price,head]=await Promise.all([readPools(list,tag,primary),rpc(primary,'eth_gasPrice'),header||rpc(primary,'eth_getBlockByNumber',tag,false)])
 if(!head.hash||Math.abs(Date.now()/1000-Number(head.timestamp))>20)throw Error('Stale chain data')
 const screened=raw.filter(p=>good(p.a)&&good(p.b))
 const profiles=new Map(),now=Date.now()
 for(const p of raw)if(!profiles.has(p.token)||profiles.get(p.token).depth<p.depth)profiles.set(p.token,p)
 const reasons=new Map(found),bridge=[]
 for(const p of list)reasons.set(p.id,'Stale or unavailable on chain')
 const pools=[]
 for(const p of raw){
  const why=!p.dex.startsWith('Pancake')&&(p.a===base||p.b===base)?(p.a===bnb||p.b===bnb?'Gas or simulation only':'Smaller DEX USDT pair'):policy(p,profiles,ranking,now)
  const pending=[p.a,p.b].some(t=>!blocked.has(t)&&!(risk.get(t)?.until>now))
  const decision=why||(pending?'Awaiting token check':!good(p.a)||!good(p.b)?'Security failed or unavailable':p.dex.startsWith('Pancake')?'Eligible endpoints':'Eligible smaller pools')
  reasons.set(p.id,decision)
  if(!p.dex.startsWith('Pancake')&&[p.a,p.b].includes(bnb)&&![p.a,p.b].includes(base)){
   const token=p.a===bnb?p.b:p.a
   const reasons=[token,bnb].filter(t=>!good(t)).map(t=>p.names[t]+' · '+(blocked.has(t)?'Blocked':risk.get(t)?.reason||'Check pending'))
   bridge.push({token:p.names[token],dex:p.dex,reason:why||reasons.join(' / ')||'Eligible'})
  }
  if(decision.startsWith('Eligible'))pools.push(p)
 }
 const breakdown={}
 for(const reason of reasons.values())breakdown[reason]=(breakdown[reason]||0)+1
 const pairs=new Map()
 for(const p of pools){
  const k=p.a+p.b
  if(!pairs.has(k))pairs.set(k,new Set())
  pairs.get(k).add(p.dex.startsWith('Pancake')?'Pancake':p.dex)
 }
 for(const p of pools)p.shared=pairs.get(p.a+p.b).size>=2
 return {bridge,leads:{...leads},received:header?.received,pools,screened,breakdown,rankedAt:ranking?.at,marketCount:raw.length,crossPairs:[...pairs.values()].filter(d=>d.size>=2).length,...gasInfo(raw,BigInt(price)),block:Number(tag),hash:head.hash,time:Number(head.timestamp)*1000,discovered:reasons.size,warning}
}
// The deployed QuoterV2 runs the actual V3 swap including initialized tick traversal.
const quoter='0xb048bbc1ee6b733fffcfb9e9cef7375518e25997'
async function exact(p,forward,n,tag,url){
 const args=[forward?p.a:p.b,forward?p.b:p.a,n,p.ppm,0]
 const data='0xc6a5026a'+args.map(word).join('')
 const result=await rpc(url,'eth_call',{to:quoter,data},tag)
 if(result.length!==258)throw Error('Malformed V3 quote')
 return read(result)
}
async function search(snap,stats){
 const {rank}=require('./engine')
 const v3=snap.pools.filter(p=>p.v3)
 // Exclude isolated V3 endpoints from the crossing work queue.
 const connected=new Set(snap.pools.filter(p=>!p.dex.startsWith('Pancake')).flatMap(p=>[p.a,p.b]))
 for(const p of v3)if(connected.has(p.a===base?p.b:p.a)){p.pending=new Map();p.exact=new Map()}
 let rows=rank(snap.pools,snap.gas,snap.bnbPrice,stats)
 stats.crossings=0;stats.unpriced=0
 // Only endpoints can be V3. A second pass can expose a crossing on the exit.
 for(let pass=0;pass<2;pass++){
  const pending=v3.flatMap(p=>[...(p.pending||[])].map(([key,q])=>({p,key,...q})))
  if(!pending.length)break
  for(const p of v3)p.pending?.clear()
  stats.unpriced+=Math.max(0,pending.length-8)
  await Promise.all(pending.slice(0,8).map(async({p,key,forward,n})=>{
   try{p.exact.set(key,await exact(p,forward,n,'0x'+snap.block.toString(16),primary));stats.crossings++}
   catch{stats.unpriced++;p.exact.set(key,0n)}
  }))
  rows=rank(snap.pools,snap.gas,snap.bnbPrice,stats)
 }
 if(v3.some(p=>p.limited||p.pending?.size))stats.truncated=true
 return rows
}
async function verify(snap,row){
 const tag='0x'+snap.block.toString(16)
 const benchmark=snap.screened.find(p=>p.id===pricePair)
 if(!benchmark||row.route.some(p=>!good(p.a)||!good(p.b)))return null
 const list=[...new Map([...row.route,benchmark].map(p=>[p.id,p])).values()]
 const [head,chain,price]=await Promise.all([rpc(secondary,'eth_getBlockByNumber',tag,false),rpc(secondary,'eth_chainId'),rpc(secondary,'eth_gasPrice')])
 if(chain!=='0x38'||head.hash!==snap.hash)throw Error('Chain disagreement')
 let current,previous
 const samples=await Promise.all([0,1,2].map(i=>readPools(list,'0x'+(snap.block-i).toString(16),secondary)))
 for(let i=0;i<3;i++){
  const pools=samples[i]
  const {gas,bnbPrice}=gasInfo(pools,BigInt(price)>snap.gas?BigInt(price):snap.gas)
  if(i===0&&list.some(p=>!pools.some(q=>q.id===p.id&&q.x===p.x&&q.y===p.y&&q.ppm===p.ppm)))throw Error('Pool disagreement')
  let token=base,n=row.start
  for(const src of row.route){
   const p=pools.find(x=>x.id===src.id)
   if(!p)return null
   const forward=p.a===token
   let amount=quote(p,forward,n)
   if(p.v3){
    const full=await exact(p,forward,n,'0x'+(snap.block-i).toString(16),secondary)
    if(amount&&amount!==full)throw Error('V3 quote divergence')
    p.exact=new Map([[forward+':'+n,full]])
    amount=full
   }
   if(!amount)return null
   n=amount;token=forward?p.b:p.a
  }
  const test=reprice(row,pools,row.start,gas,bnbPrice)
  if(!i&&test?.out!==row.out)return null
  if(!test||test.net<unit/200n||previous&&(test.net*5n<previous.net*4n||test.net*4n>previous.net*5n))return null
  if(!i)current=test
  previous=test
 }
 return Date.now()-snap.time<12000?current:null
}
module.exports={discoverVenue,securityReason,expire,search,exact,policy,clears,snapshot,verify,parse,readPools,gasInfo,batch}
const probe=require('./probe.json')
const {quote}=require('./engine')
async function simulate(snap,row){
 const seed=snap.screened.find(p=>!p.v3&&p.a===base&&p.b===bnb&&!row.route.some(q=>q.id===p.id))
 if(!seed)throw Error('No independent simulation funding pool')
 const value=seed.y*row.start*1000000n/((seed.x-row.start)*BigInt(1000000-seed.ppm))+1n
 const outputs=[]
 let flags=0n,asset=base,amount=row.start
 for(const [i,p] of row.route.entries()){
  if(p.v3)flags|=1n<<BigInt(i)
  amount=quote(p,p.a===asset,amount)
  outputs.push(amount)
  asset=p.a===asset?p.b:p.a
 }
 const paths=row.route.map(p=>p.id)
 const data=probe.selector+[seed.id,row.start,flags,160,192+32*paths.length,paths.length,...paths,outputs.length,...outputs].map(word).join('')
 const from='0x'+'a100'.padStart(40,'0'),to='0x'+'b101'.padStart(40,'0')
 const overrides={[from]:{balance:'0x'+(value+unit).toString(16)},[to]:{code:probe.code}}
 const tag='0x'+snap.block.toString(16)
 const result=await rpc(primary,'eth_call',{from,to,value:'0x'+value.toString(16),data,gas:'0x3d0900'},tag,overrides)
 const canonical=await rpc(primary,'eth_getBlockByNumber',tag,false)
 if(canonical.hash!==snap.hash||Date.now()-snap.time>12000)throw Error('Stale or reorganized simulation')
 if(result.length!==130||read(result)!==row.out)throw Error('Simulation output mismatch')
 const used=read(result,1)
 const gas=(used+95000n)*snap.gas*13n*snap.bnbPrice/(10n*unit)
 const cost=gas>row.gas?gas:row.gas
 return {gasUnits:Number(used),net:Number(row.out-row.start-cost-row.start/1000n)/1e18}
}
module.exports.simulate=simulate

// Keep at most one in-flight scan and one pending head. Reconnect on silence.
function follow(scan){
 let socket,watch,retry,busy=false,next=null,closed=false
 async function drain(header){
  if(closed)return
  if(busy){if(header)next=header;return}
  busy=true
  try{await scan(header)}finally{
   busy=false
   if(next&&!closed){const h=next;next=null;void drain(h)}
  }
 }
 function connect(){
  if(closed)return
  const ws=socket=new WebSocket('wss://bsc-rpc.publicnode.com')
  let sub
  function reset(){
   clearTimeout(watch)
   watch=setTimeout(()=>{ws.close();void drain(null)},6000)
  }
  reset()
  ws.onopen=()=>ws.send(JSON.stringify({jsonrpc:'2.0',id:1,method:'eth_subscribe',params:['newHeads']}))
  ws.onmessage=ev=>{
   if(closed||ws!==socket)return
   let r
   try{r=JSON.parse(ev.data)}catch{return}
   if(r.id===1){sub=r.result;return}
   const h=r.params?.result
   if(!sub||r.params?.subscription!==sub||!h?.hash||!h.number||!h.timestamp)return
   reset()
   void drain({...h,received:Date.now()})
  }
  ws.onerror=()=>ws.close()
  ws.onclose=()=>{
   clearTimeout(watch)
   if(!closed)retry=setTimeout(()=>{void drain(null);connect()},2500)
  }
 }
 void drain(null)
 connect()
 return ()=>{closed=true;clearTimeout(watch);clearTimeout(retry);socket?.close()}
}
module.exports.follow=follow
