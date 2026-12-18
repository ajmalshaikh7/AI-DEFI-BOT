const sizes=[.004,.01,.05,.1,.2,.3,.333,.4,.5,.6,.7,.8,.9,1,2,3,4,5,6,7,8,9,10]
const family=id=>id.toLowerCase().replace(/_(v\d.*|dlmm|lb|slipstream|exchange)$/,'')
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
function cycles(edges,hold){
 const by=new Map(),out=[]
 for(const e of edges){
  if(!by.has(e.a.id))by.set(e.a.id,[])
  by.get(e.a.id).push(e)
 }
 let budget=30000
 const starts=[...by.keys()].filter(id=>!hold||hold[id]>0)
 for(const start of starts){
  let left=Math.max(50,Math.floor(budget/starts.length))
  function walk(id,path){
   for(const e of by.get(id)||[]){
    if(--left<0||--budget<0||out.length>=1500)return
    if(e.conflict||path.some(p=>p.pool===e.pool||p.a.id===id))continue
    if(e.b.id===start)out.push([...path,e])
    else if(path.length<4)walk(e.b.id,[...path,e])
   }
  }
  walk(start,[])
 }
 return out
}
const floor=(n,d)=>Math.floor(n*10**d)/10**d
function swap(e,n){
 const x=n*(e.feeIncluded?1:.997)
 return floor(x*e.rate/(1+x/e.depth),e.b.dec)
}
function result(path,input,output,gas,cross=false){
 const a=path[0].a
 if(!(input>0&&output>0&&gas>0&&Number.isFinite(gas+input+output+a.price)))return
 const net=(output-input)*a.price-gas
 return {chain:a.chain,name:cross?a.name+' ↔ '+path[1].a.name:a.name,token:a.id,symbol:a.symbol,path:[a.symbol,...path.map(e=>e.b.symbol)].join(' → '),dex:path.map(e=>e.dex).join(' → '),input,output,gas,net,usd:input*a.price,cross,time:Date.now()}
}
function rank(paths,hold){
 const rows=[]
 let count=0,positive=0
 for(const path of paths){
  const a=path[0].a
  const gas=path[0].gas*(60000+120000*path.length)
  let best
  for(const size of sizes){
   const input=floor(size/a.price,a.dec)
   if(!input||hold&&!(hold[a.id]>=input))continue
   const q=result(path,input,path.reduce((n,e)=>swap(e,n),input),gas)
   if(!q)continue
   count++
   if(q.net>0)positive++
   if(!best||q.net>best.net)best=q
  }
  if(best)rows.push(best)
 }
 return {rows:rows.sort((a,b)=>b.net-a.net).slice(0,15),count,positive}
}
function matches(all,scope){
 const pairs=[]
 for(const x of all){
  if(x.conflict)continue
  if(!x.a.coin||!x.b.coin||x.a.coin===x.b.coin||scope&&(scope.chain!==x.a.chain||!scope.balances[x.a.id]))continue
  for(const y of all)if(!y.conflict&&x.a.chain!==y.a.chain&&x.a.coin===y.b.coin&&x.b.coin===y.a.coin)pairs.push([x,y])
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
async function cross([x,y],size,scope,get){
 const start=Date.now(),input=floor(size/x.a.price,x.a.dec)
 if(!input||scope&&!(scope.balances[x.a.id]>=input))return
 const first=await bridge(x.b,y.a,swap(x,input),get)
 const last=await bridge(y.b,x.a,swap(y,first.amount),get)
 if(Date.now()-start>30000)return
 return result([x,y],input,last.amount,first.gas+last.gas+(x.gas+y.gas)*180000,true)
}
if(typeof module!=='undefined')module.exports={reconcile,sizes,venues,edges,cycles,rank,matches,cross,address}
