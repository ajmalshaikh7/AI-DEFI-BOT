const USDC=Object.freeze({
 137:'0x3c499c542cef5e3811e1192ce70d8cc03d5c3359',
 43114:'0xb97ef9ef8734c71904d8002f8b6bc66dd9c48a6e',
 10:'0x0b2c639c533813f4aa9d7837caf62653d097ff85',
 146:'0x29219dd400f2bf60e5a23d13be72b486d4038894',
 59144:'0x176211869ca2b568f2a7d4ee941e073a821ee1ff',
 42220:'0xceba9300f2b948710d2653dd7b07f33a8b32118c',
 25:'0x3d7f2c478aafdb65542bcb44bceec05849999d2d',
 324:'0x1d17cbcf0d6d143135ae902365d2e5e2a16538d4',
 42161:'0xaf88d065e77c8cc2239327c5edb3a432268e5831',
 8453:'0x833589fcd6edb6e08f4c7c32d4f71b54bda02913'
})
const INPUT=10,MIN_LIQUIDITY=10000,NET_FLOOR=.02,sizes=[INPUT]
const defaults={maxSwaps:5,feeBps:30,gasPerSwap:120000,interval:8}
function settings(x){
 if(!x||typeof x!=='object'||Array.isArray(x)||Object.keys(x).some(k=>!Object.hasOwn(defaults,k)))throw Error('Unexpected settings')
 const v={...defaults,...x}
 for(const [k,min,max] of [['maxSwaps',3,5],['feeBps',0,1000],['gasPerSwap',10000,2000000],['interval',3,30]])
  if(!Number.isInteger(v[k])||v[k]<min||v[k]>max)throw Error('Invalid '+k)
 return v
}
function migrateSettings(x={}){
 const v={}
 for(const k of Object.keys(defaults))if(Object.hasOwn(x,k))v[k]=x[k]
 if(v.maxSwaps!=null)v.maxSwaps=Math.max(3,Math.min(5,v.maxSwaps))
 try{return settings(v)}catch{return {...defaults}}
}
const family=id=>id.toLowerCase().replace(/_(v\d.*|dlmm|lb|slipstream.*|exchange|stableswap|tricrypto)$/,'')
function venues(list){
 const totals=new Map()
 for(const d of list){const k=family(d.dex_id);totals.set(k,(totals.get(k)||0)+(+d.volume_usd_24h||0))}
 const top=[...totals.keys()].sort((a,b)=>totals.get(b)-totals.get(a)).slice(0,2)
 return {top,others:list.filter(d=>!top.includes(family(d.dex_id)))}
}
const address=/^0x[0-9a-f]{40}$/
function edges(p,d,net){
 const rate=+p.priceNative,usd=+p.priceUsd,liquidityUsd=+p.liquidity?.usd
 if(![rate,usd,+p.liquidity?.base,+p.liquidity?.quote,liquidityUsd].every(v=>Number.isFinite(v)&&v>0))return []
 if(!p.baseToken?.address||!p.quoteToken?.address||!Array.isArray(d.tokens))return []
 function token(t,price){
  const id=t.address.toLowerCase(),info=d.tokens.find(x=>x.id.toLowerCase()===id)
  if(!address.test(id)||id==="0x"+"0".repeat(40)||!Number.isInteger(info?.decimals)||info.decimals<0||info.decimals>36)return
  return {id,price,symbol:String(t.symbol).slice(0,18),dec:info.decimals,chain:net.chain,name:net.name}
 }
 const a=token(p.baseToken,usd),b=token(p.quoteToken,usd/rate)
 if(!a||!b||a.id===b.id)return []
 const base={pool:d.id,dex:d.dex_name,dexId:d.dex_id,gas:net.gas,liquidityUsd}
 return [{...base,a,b,rate,depth:p.liquidity.base},{...base,a:b,b:a,rate:1/rate,depth:p.liquidity.quote}]
}
function reconcile(edges){
 const prices=new Map()
 for(const e of edges){if(!prices.has(e.a.id))prices.set(e.a.id,[]);prices.get(e.a.id).push(e.a.price)}
 const marks=new Map()
 for(const [id,p] of prices){p.sort((a,b)=>a-b);marks.set(id,p[Math.floor((p.length-1)/2)])}
 return edges.map(e=>{
  const a={...e.a,price:marks.get(e.a.id)},b={...e.b,price:marks.get(e.b.id)}
  const ratio=e.rate*b.price/a.price
  return {...e,a,b,conflict:ratio>1.1||ratio<1/1.1}
 })
}
function eligible(e){return !e.conflict&&Number.isFinite(e.liquidityUsd)&&e.liquidityUsd>=MIN_LIQUIDITY&&e.a.chain===e.b.chain}
function simulationStatus(sim,now=Date.now()){
 if(sim?.status!=='passed')return sim?.status||'not-tested'
 return Number.isSafeInteger(sim.expiresAt)&&sim.expiresAt>now?'passed':'expired'
}
function validPath(path){
 if(!Array.isArray(path)||path.length<3||path.length>5)return false
 const chain=path[0].a.chain,usdc=USDC[chain]
 if(!usdc||path[0].a.id!==usdc||path[0].a.dec!==6||path.at(-1).b.id!==usdc||path.at(-1).b.dec!==6)return false
 const pools=new Set(),tokens=new Set([usdc])
 for(let i=0;i<path.length;i++){
  const e=path[i]
  if(!eligible(e)||e.a.chain!==chain||pools.has(e.pool)||(i&&(path[i-1].b.id!==e.a.id||path[i-1].b.dec!==e.a.dec)))return false
  if(i<path.length-1&&tokens.has(e.b.id))return false
  pools.add(e.pool);tokens.add(e.b.id)
 }
 return true
}
function cycles(edges,hold=null,round=0,config=defaults){
 const chain=edges[0]?.a.chain,start=USDC[chain]
 if(!start||hold&&!(hold[start]>=INPUT))return []
 const by=new Map(),out=[]
 for(const e of edges){
  if(!eligible(e)||e.a.chain!==chain)continue
  if(!by.has(e.a.id))by.set(e.a.id,[])
  by.get(e.a.id).push(e)
 }
 let budget=120000
 const path=[],used=new Set(),visited=new Set([start])
 function walk(id){
  const next=by.get(id)||[]
  for(let j=0;j<next.length&&budget>0&&out.length<4000;j++){
   budget--
   const e=next[(j+round+path.length)%next.length]
   if(used.has(e.pool))continue
   if(e.b.id===start){
    if(path.length>=2&&validPath([...path,e]))out.push([...path,e])
    continue
   }
   if(path.length>=config.maxSwaps-1||visited.has(e.b.id))continue
   visited.add(e.b.id);used.add(e.pool);path.push(e)
   walk(e.b.id)
   path.pop();used.delete(e.pool);visited.delete(e.b.id)
  }
 }
 walk(start);return out
}
const floor=(n,d)=>Math.floor(n*10**d)/10**d
function swap(e,n,config=defaults){
 const x=n*(e.feeIncluded?1:1-config.feeBps/10000)
 return floor(x*e.rate/(1+x/e.depth),e.b.dec)
}
// Ignore the starting leg and trade size. Preserve direction and chain.
function cycleKey(path){
 const legs=path.map(e=>[e.a.chain,e.pool,e.a.id,e.b.id].map(v=>String(v).toLowerCase()))
 return legs.map((_,i)=>JSON.stringify(legs.slice(i).concat(legs.slice(0,i)))).sort()[0]
}
function rank(paths,hold,config=defaults,canSimulate){
 const rows=[],lengths={};const winners=new Set();let count=0,positive=0
 for(const path of paths){
  if(!validPath(path)||path.length>config.maxSwaps||hold&&!(hold[path[0].a.id]>=INPUT))continue
  const a=path[0].a,gas=path[0].gas*(60000+config.gasPerSwap*path.length)
  if(!(gas>0&&Number.isFinite(gas)))continue
  let output=INPUT
  const amounts=[]
  for(const e of path){
   const input=output
   output=swap(e,input,config)
   amounts.push({input,output,feeBps:e.feeIncluded?null:config.feeBps})
   if(!output)break
  }
  if(!(output>0&&Number.isFinite(output)))continue
  const net=output-INPUT-gas
  count++;if(net>0){positive++;winners.add(cycleKey(path))}
  lengths[path.length]=(lengths[path.length]||0)+1
  rows.push({hops:path.length,pools:path.map(e=>e.pool),legs:path.map((e,i)=>({...amounts[i],chain:e.a.chain,observedAt:e.observedAt,pool:e.pool,dex:e.dex,dexId:e.dexId,tokenIn:e.a.id,tokenOut:e.b.id,from:e.a.symbol,to:e.b.symbol,liquidityUsd:e.liquidityUsd})),chain:a.chain,name:a.name,token:a.id,symbol:'USDC',path:['USDC',...path.map((e,i)=>i===path.length-1?'USDC':e.b.symbol)].join(' → '),dex:path.map(e=>e.dex).join(' → '),input:INPUT,output,gas,net,time:Date.now(),simulation:{status:'not-tested',reason:'Indicative screening only'}})
 }
 rows.sort((a,b)=>b.net-a.net)
 // Preserve the top estimates and up to three eligible alternatives when
 // unsupported venues or stale pools occupy the per-chain leaders.
 const leaders=rows.slice(0,15)
 if(canSimulate){
  let found=0
  for(const q of rows){
   if(q.net<=0||found>=3)break
   if(!canSimulate(q))continue
   if(!leaders.includes(q))leaders.push(q)
   found++
  }
 }
 return {rows:leaders,count,positive,winning:winners.size,lengths}
}
if(typeof window!=='undefined')window.AreionRules=Object.freeze({USDC,INPUT,MIN_LIQUIDITY,NET_FLOOR})
if(typeof module!=='undefined')module.exports={family,cycleKey,USDC,INPUT,MIN_LIQUIDITY,NET_FLOOR,defaults,settings,migrateSettings,reconcile,sizes,venues,edges,cycles,rank,address,eligible,validPath,simulationStatus}
