const tokens={
 WXDAI:'0xe91d153e0b41518a2ce8dd3d7944fa863463a97d',
 GNO:'0x9c58bacc331c9aa871afd802db6379a98e80cedb',
 WETH:'0x6a023ccd1ff6f2045c3309768ead9e68f978f6e1',
 HNY:'0x71850b7e9ee3f13ab46d67167341e4bdc905eef9'
}
const factories={Honeyswap:'0xa818b4f111ccac7aa31d0bcc0806d64f2e0737d7',Sushi:'0xc35dadb65012ec5796536bd9864ed8773abc74c4'}
const unit=10n**18n, base='WXDAI'
const eligible=p=>p.depth>=10000&&p.volume>=1000&&p.x>0n&&p.y>0n
function rank(pools,price,explore=false){
 const graph=new Map()
 for(const p of pools){
  if(!explore&&!eligible(p)||p.x<=0n||p.y<=0n||p.supported===false)continue
  for(const token of [p.a,p.b]){
   if(!graph.has(token))graph.set(token,[])
   graph.get(token).push(p)
  }
 }
 const rows=[]
 function visit(asset,n,start,path,seen){
  for(const pool of graph.get(asset)||[]){
   if(path.some(p=>p.id===pool.id))continue
   const {a,b,x,y}=pool
   if(a!==asset&&b!==asset)continue
   const [next,r,s]=a===asset?[b,x,y]:[a,y,x]
   if(seen.includes(next)&&next!==base)continue
   const after=n*(10000n-BigInt(pool.fee??30))
   const out=after*s/(10000n*r+after)
   if(!out)continue
   const route=[...path,pool]
   if(next===base){
    const gas=price*(95000n+95000n*BigInt(route.length))*13n/10n
    const net=out-start-gas-start/1000n
    rows.push({route,start,out,net,gas,label:[...seen,next].map((t,i)=>route[i]?.names?.[t]||t).join(' → '),key:route.map(p=>p.id).join('/')})
   }else if(route.length<4&&out>0n)visit(next,out,start,route,[...seen,next])
  }
 }
 for(const tenth of [5,10,20,30,49])visit(base,unit*BigInt(tenth)/10n,unit*BigInt(tenth)/10n,[],[base])
 return rows.sort((a,b)=>a.net>b.net?-1:a.net<b.net?1:0)
}
function choose(rows,prior=new Set()){
 const used=new Set(), picks=[]
 let remaining=499n*unit/100n
 for(const r of rows){
  if(r.net<unit/200n||r.start>remaining||prior.has(r.key)||r.route.some(p=>used.has(p.id)))continue
  picks.push(r);remaining-=r.start
  for(const p of r.route)used.add(p.id)
 }
 return picks
}
function fixture(){
 const pool=(dex,a,b,x,y)=>({id:dex+a+b,dex,a,b,x:BigInt(x)*unit,y:BigInt(y)*unit,depth:20000,volume:2500})
 return [pool('Honeyswap',base,'GNO',10000,100),pool('Sushi',base,'GNO',10200,100),pool('Sushi',base,'WETH',10000,5),pool('Honeyswap','GNO','WETH',100,5)]
}
if(typeof module!=='undefined')module.exports={rank,choose,fixture,unit,tokens,factories}
