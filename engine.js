const unit=10n**18n
const base='0x55d398326f99059ff775485246999027b3197955'
const bnb='0xbb4cdb9cbd36b01bd1cbaebf2de08d9173bc095c'
const anchor=p=>p.dex==='Pancake V2'||p.dex==='Pancake V3'
const eligible=p=>p.supported&&p.fresh&&p.depth>=10000&&p.volume>=1000&&p.x>0n&&p.y>0n&&Number.isInteger(p.ppm)&&p.ppm>=0&&p.ppm<1000000
// Limit by gas available to the simulation, with 0.8M reserved for funding and overhead.
const gasBudget=3200000n
const hopGas=p=>p.v3?155000n:95000n
const Q=1n<<96n
// V3 exact-input math bounded to the active tick-spacing interval.
// Skip the quote if a possible initialized tick would be crossed.
function quote(p,forward,n){
 const m=n*BigInt(1000000-p.ppm)
 if(!p.v3){
  const [r,s]=forward?[p.x,p.y]:[p.y,p.x]
  return m*s/(1000000n*r+m)
 }
 const dx=m/1000000n,L=p.y,start=p.x
 const ceil=(x,y)=>(x+y-1n)/y
 const end=forward?ceil(L*Q*start,L*Q+dx*start):start+dx*Q/L
 const lower=Math.floor(p.tick/p.spacing)*p.spacing
 const t=Math.log(Number(end)/Number(Q))*2/Math.log(1.0001)
 if(!Number.isFinite(t)||t<=lower+1e-6||t>=lower+p.spacing-1e-6){
  const key=forward+':'+n
  if(p.exact?.has(key))return p.exact.get(key)
  if(p.pending?.size<12)p.pending.set(key,{forward,n})
  else if(p.pending)p.limited=true
  return 0n
 }
 return forward?L*(start-end)/Q:L*Q*(end-start)/end/start
}
function reprice(row,pools,start,gasPrice,bnbPrice){
 let asset=base,out=start
 const route=[]
 for(const old of row.route){
  const p=pools.find(t=>t.id===old.id)
  if(!p||!eligible(p)||!(p.a===asset||p.b===asset))return null
  const forward=asset===p.a
  out=quote(p,forward,out)
  if(!out)return null
  asset=forward?p.b:p.a
  route.push(p)
 }
 if(asset!==base||route.length<3||route.some((p,i)=>anchor(p)!==(i===0||i===route.length-1)))return null
 const gasUnits=route.reduce((a,t)=>a+(t.v3?155000n:95000n),95000n)
 const gas=(gasPrice*gasUnits*13n*bnbPrice+10n*unit-1n)/(10n*unit)
 return {...row,route,start,out,gas,net:out-start-gas-start/1000n}
}
function refine(row,gasPrice,bnbPrice){
 let best=row,left=50,right=490
 const sample=cents=>{
  const q=reprice(row,row.route,BigInt(cents)*unit/100n,gasPrice,bnbPrice)
  if(q&&q.net>best.net)best=q
  return q?.net??(-10n*unit)
 }
 while(right-left>8){
  const gap=Math.floor((right-left)/3)
  if(sample(left+gap)<sample(right-gap))left+=gap
  else right-=gap
 }
 for(let i=left;i<=right;i++)sample(i)
 return best
}
function rank(pools,gasPrice,bnbPrice,stats={},limit=80){
 Object.assign(stats,{quotes:0,positive:0,qualified:0,smallerOnly:0,smallerPositive:0})
 const paths=new Set(),used=new Set(),smallPaths=new Set()
 const smaller=[]
 let work=0
 stats.truncated=false
 stats.lengths={}
 const graph=new Map()
 for(const p of pools.filter(eligible)){
  for(const t of [p.a,p.b]){
   if(!graph.has(t))graph.set(t,[])
   graph.get(t).push(p)
  }
 }
 // Shortest remaining distance to a Pancake exit, ignoring used edges.
 const dist=new Map(),front=[]
 for(const p of graph.get(base)||[])if(anchor(p)){
  const t=p.a===base?p.b:p.a
  if(!dist.has(t)){dist.set(t,1);front.push(t)}
 }
 for(const t of front)for(const p of graph.get(t)||[]){
  const u=t===p.a?p.b:p.a
  if(u!==base&&!dist.has(u)){dist.set(u,dist.get(t)+1);front.push(u)}
 }
 const rows=[]
 function visit(asset,n,start,path,seen,spent){
  for(const p of graph.get(asset)||[]){
   if(++work>30000){stats.truncated=true;return}
   if(path.some(edge=>edge.id===p.id))continue
   const nextGas=spent+hopGas(p)
   if(nextGas>gasBudget)continue
   const next=p.a===asset?p.b:p.a
   if(anchor(p)!==(path.length===0||next===base))continue
   if(next===base){
    if(path.length<2||!anchor(p)||!path.some(t=>!anchor(t)))continue
   }else if((seen.includes(next)&&(next!==bnb||seen.indexOf(next)!==seen.lastIndexOf(next)))||!dist.has(next)||nextGas+BigInt(dist.get(next))*95000n>gasBudget)continue
   const out=quote(p,asset===p.a,n)
   if(out<=0n)continue
   const route=[...path,p]
   if(next!==base){visit(next,out,start,route,[...seen,next],nextGas);continue}
   const gasUnits=route.reduce((a,t)=>a+(t.v3?155000n:95000n),95000n)
   const gas=(gasPrice*gasUnits*13n*bnbPrice+10n*unit-1n)/(10n*unit)
   const net=out-start-gas-start/1000n
   const key=route.map(q=>q.id).join('/')
   const direct=route.slice(1,-1).every(q=>!anchor(q))
   if(!paths.has(key)){
    paths.add(key);stats.lengths[route.length]=(stats.lengths[route.length]||0)+1
    for(const q of route)used.add(q.id)
    if(direct)smallPaths.add(key)
   }
   stats.quotes++
   if(net>0n)stats.positive++
   if(net>=unit/200n)stats.qualified++
   if(direct){stats.smallerOnly++;if(net>0n)stats.smallerPositive++}
   const smallBest=direct&&(smaller.length<12||net>smaller.at(-1).net)
   if(!smallBest&&rows.length>=limit&&net<=rows[rows.length-1].net)continue
   const row={route,start,out,net,gas,key,direct,label:[...seen.map((t,i)=>route[i].names[t]),'USDT'].join(' → ')}
   if(smallBest){smaller.push(row);smaller.sort((a,b)=>a.net>b.net?-1:a.net<b.net?1:0);smaller.length=Math.min(12,smaller.length)}
   const pos=rows.findIndex(other=>other.net<net)
   if(pos<0)rows.push(row)
   else rows.splice(pos,0,row)
   if(rows.length>limit)rows.pop()
  }
 }
 for(const n of [5n,10n,20n,30n,49n]){
  work=0
  visit(base,n*unit/10n,n*unit/10n,[],[base],95000n)
 }
 for(const r of smaller)if(!rows.includes(r))rows.push(r)
 Object.assign(stats,{paths:paths.size,smallPaths:smallPaths.size,used})
 const refined=new Map()
 for(const row of rows){
  if(refined.has(row.key))continue
  const best=refine(row,gasPrice,bnbPrice)
  refined.set(best.key,best)
 }
 const ranked=[...refined.values()].sort((a,b)=>a.net>b.net?-1:a.net<b.net?1:0)
 stats.refined=ranked.length
 return ranked
}
module.exports={rank,base,bnb,anchor,unit,quote,eligible,reprice,refine}
