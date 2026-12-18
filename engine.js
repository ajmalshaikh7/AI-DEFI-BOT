const sizes=[.01,.1,.333,1,3,5,8,10]
const defaults={maxSwaps:12,maxUsd:10,feeBps:30,gasPerSwap:120000,interval:8,crossChain:true}
function settings(x){
 if(!x||typeof x!=='object'||Array.isArray(x)||Object.keys(x).some(k=>!(Object.hasOwn(defaults,k))))throw Error('Unexpected settings')
 const v={...defaults,...x}
 for(const [k,min,max] of [['maxSwaps',2,20],['maxUsd',0,10000],['feeBps',0,1000],['gasPerSwap',10000,2000000],['interval',3,30]]){
  if(!Number.isFinite(v[k])||v[k]<min||v[k]>max||(k==='maxUsd'?v[k]===0:!Number.isInteger(v[k])))throw Error('Invalid '+k)
 }
 if(typeof v.crossChain!=='boolean')throw Error('Invalid bridge setting')
 return v
}
const family=id=>id.toLowerCase().replace(/_(v\d.*|dlmm|lb|slipstream.*|exchange|stableswap|tricrypto)$/,'')
function venues(list){
 const totals=new Map()
 for(const d of list){
  const k=family(d.dex_id)
  totals.set(k,(totals.get(k)||0)+(+d.volume_usd_24h||0))
 }
 const top=[...totals.keys()].sort((a,b)=>totals.get(b)-totals.get(a)).slice(0,2)
 return {top,others:list.filter(d=>!top.includes(family(d.dex_id)))}
}
const address=/^0x[0-9a-f]{40}$/
function edges(p,d,net){
 const rate=+p.priceNative,usd=+p.priceUsd
 if(!(rate>0&&usd>0&&p.liquidity?.base>0&&p.liquidity?.quote>0))return []
 function token(t,price){
  const id=t.address.toLowerCase(),info=d.tokens.find(x=>x.id.toLowerCase()===id)
  if(!address.test(id)||!Number.isInteger(info?.decimals)||info.decimals<0||info.decimals>36)return
  return {id,price,symbol:String(t.symbol).slice(0,18),dec:info.decimals,chain:net.chain,name:net.name,coin:net.coins?.get(net.platform+':'+id)}
 }
 const a=token(p.baseToken,usd),b=token(p.quoteToken,usd/rate)
 if(!a||!b||a.id===b.id)return []
 const base={pool:d.id,dex:d.dex_name,gas:net.gas}
 return [{...base,a,b,rate,depth:p.liquidity.base},{...base,a:b,b:a,rate:1/rate,depth:p.liquidity.quote}]
}
function reconcile(edges){
 const prices=new Map()
 for(const e of edges){
  if(!prices.has(e.a.id))prices.set(e.a.id,[])
  prices.get(e.a.id).push(e.a.price)
 }
 const marks=new Map()
 for(const [id,p] of prices){
  p.sort((a,b)=>a-b)
  marks.set(id,p[Math.floor((p.length-1)/2)])
 }
 return edges.map(e=>{
  const a={...e.a,price:marks.get(e.a.id)},b={...e.b,price:marks.get(e.b.id)}
  const ratio=e.rate*b.price/a.price
  return {...e,a,b,conflict:ratio>1.1||ratio<1/1.1}
 })
}
// Check closing edges at every depth. Rotate adjacency order to explore beyond a fixed prefix.
function cycles(edges,hold,round=0,config=defaults){
 const by=new Map(),to=new Map(),out=[]
 for(const e of edges){
  if(e.conflict)continue
  if(!by.has(e.a.id))by.set(e.a.id,[])
  by.get(e.a.id).push(e)
  if(!to.has(e.b.id))to.set(e.b.id,new Map())
  const ends=to.get(e.b.id)
  if(!ends.has(e.a.id))ends.set(e.a.id,[])
  ends.get(e.a.id).push(e)
 }
 const starts=[...by.keys()].filter(id=>to.has(id)&&(!hold||hold[id]>0))
 const cap=4000
 let budget=120000
 for(let i=0;i<starts.length&&out.length<cap&&budget>0;i++){
  const start=starts[(i+round)%starts.length],ends=to.get(start)
  const path=[],used=new Set(),visited=new Set([start])
  let left=Math.max(80,Math.ceil(budget/(starts.length-i)))
  const stop=Math.min(cap,out.length+Math.max(24,Math.ceil((cap-out.length)/(starts.length-i))))
  function walk(id){
   if(path.length)for(const close of ends.get(id)||[]){
    if(out.length>=stop)return
    if(!used.has(close.pool))out.push([...path,close])
   }
   if(path.length>=config.maxSwaps-1)return
   const next=by.get(id)||[]
   for(let j=0;j<next.length;j++){
    if(out.length>=stop||--left<0||--budget<0)return
    const e=next[(j+round+path.length)%next.length]
    if(visited.has(e.b.id)||used.has(e.pool))continue
    visited.add(e.b.id);used.add(e.pool);path.push(e)
    walk(e.b.id)
    path.pop();used.delete(e.pool);visited.delete(e.b.id)
   }
  }
  walk(start)
 }
 return out
}
const floor=(n,d)=>Math.floor(n*10**d)/10**d
function swap(e,n,config=defaults){
 const x=n*(e.feeIncluded?1:1-config.feeBps/10000)
 return floor(x*e.rate/(1+x/e.depth),e.b.dec)
}
function result(path,input,output,gas,cross=false){
 const a=path[0].a
 if(!(input>0&&output>0&&gas>0&&Number.isFinite(gas+input+output+a.price)))return
 const net=(output-input)*a.price-gas
 return {hops:path.length,pools:path.map(e=>e.pool),chain:a.chain,name:cross?a.name+' ↔ '+path[1].a.name:a.name,token:a.id,symbol:a.symbol,path:[a.symbol,...path.map(e=>e.b.symbol)].join(' → '),dex:path.map(e=>e.dex).join(' → '),input,output,gas,net,usd:input*a.price,cross,time:Date.now()}
}
// Composing the modeled legs gives A*x/(1+B*x). Probe near its peak and at both boundaries.
function amounts(path,hold,config=defaults){
 const a=path[0].a
 const limit=Math.min(config.maxUsd/a.price,hold?hold[a.id]||0:Infinity)
 let A=1,B=0,unit=10**(-a.dec)
 for(const e of path){
  const fee=e.feeIncluded?1:1-config.feeBps/10000
  B+=A*fee/e.depth
  A*=fee*e.rate
  unit=Math.max(unit,10**(-e.b.dec)/A)
 }
 const peak=A>1&&B>0?Math.min(limit,(Math.sqrt(A)-1)/B):0
 const inputs=[limit,unit,unit*2,limit/10000,limit/1000,peak,peak*.95,peak*1.05,...sizes.map(n=>n/a.price)]
 return new Set(inputs.filter(n=>n>0&&n<=limit).map(n=>floor(n,a.dec)))
}
function rank(paths,hold,config=defaults){
 const rows=[],lengths={}
 let count=0,positive=0,winning=0
 for(const path of paths){
  const a=path[0].a
  const gas=path[0].gas*(60000+config.gasPerSwap*path.length)
  if(!(gas>0&&Number.isFinite(gas)))continue
  let best=-Infinity,amount=0,out=0
  for(const input of amounts(path,hold,config)){
   if(!input||hold&&!(hold[a.id]>=input))continue
   let output=input
   for(const e of path){output=swap(e,output,config);if(!output)break}
   if(!(output>0&&Number.isFinite(output)))continue
   const net=(output-input)*a.price-gas
   count++
   if(net>0)positive++
   if(net>best){best=net;amount=input;out=output}
  }
  if(!amount)continue
  lengths[path.length]=(lengths[path.length]||0)+1
  if(best>0)winning++
  if(rows.length===15&&best<=rows[14].net)continue
  const q=result(path,amount,out,gas)
  if(q){rows.push(q);rows.sort((a,b)=>b.net-a.net);if(rows.length>15)rows.pop()}
 }
 return {rows,count,positive,winning,lengths}
}
function matches(all,scope){
 const pairs=[],by=new Map()
 for(const e of all){
  if(e.conflict||!e.a.coin||!e.b.coin||e.a.coin===e.b.coin)continue
  const k=e.b.coin+':'+e.a.coin
  if(!by.has(k))by.set(k,[])
  by.get(k).push(e)
 }
 for(const x of all){
  if(x.conflict||scope&&(scope.chain!==x.a.chain||!scope.balances[x.a.id]))continue
  for(const y of by.get(x.a.coin+':'+x.b.coin)||[])if(x.a.chain!==y.a.chain)pairs.push([x,y])
 }
 return pairs
}
async function bridge(x,y,amount,get){
 const units=BigInt(Math.floor(amount*10**x.dec)).toString()
 if(units==='0')throw Error('Below token precision')
 const q=await get({fromChain:x.chain,toChain:y.chain,fromToken:x.id,toToken:y.id,fromAmount:units,allowDestinationCall:false,slippage:.003,fromAddress:'0x000000000000000000000000000000000000dEaD'})
 const {action:r,estimate:e}=q
 if(r?.fromChainId!==x.chain||r.toChainId!==y.chain||r.fromAmount!==units||r.fromToken.address.toLowerCase()!==x.id||r.toToken.address.toLowerCase()!==y.id||!(e.toAmountMin>0)||!e.gasCosts?.length||!Array.isArray(e.feeCosts)||e.feeCosts.some(f=>!f.included)||!q.includedSteps?.length||q.includedSteps.some(s=>s.type!=='cross'))throw Error('No direct bridge quote')
 const gas=e.gasCosts.reduce((sum,g)=>sum+(g.amountUSD!=null&&+g.amountUSD>=0?+g.amountUSD:NaN),0)
 if(!Number.isFinite(gas))throw Error('Missing bridge gas')
 return {amount:Number(e.toAmountMin)/10**y.dec,gas}
}
async function cross([x,y],size,scope,get,config=defaults){
 const start=Date.now(),input=floor(size/x.a.price,x.a.dec)
 if(!input||scope&&!(scope.balances[x.a.id]>=input))return
 const first=await bridge(x.b,y.a,swap(x,input,config),get)
 const last=await bridge(y.b,x.a,swap(y,first.amount,config),get)
 if(Date.now()-start>30000)return
 return result([x,y],input,last.amount,first.gas+last.gas+(x.gas+y.gas)*(60000+config.gasPerSwap),true)
}
if(typeof module!=='undefined')module.exports={amounts,defaults,settings,reconcile,sizes,venues,edges,cycles,rank,matches,cross,address}
