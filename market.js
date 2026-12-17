const {tokens,factories,rank,unit}=require('./engine')
let seq=0,registry=[]
async function get(url,body){
 const r=await fetch(url,{signal:AbortSignal.timeout(12000),...(body?{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body)}:{})})
 if(!r.ok)throw Error('Data provider HTTP '+r.status)
 return r.json()
}
async function rpc(method,...params){
 const r=await get('https://rpc.gnosischain.com',{jsonrpc:'2.0',id:++seq,method,params})
 if(r.error||!r.result)throw Error(r.error?.message||'RPC unavailable')
 return r.result
}
const venues={
 honeyswap:['Honeyswap',factories.Honeyswap],sushiswap_xdai:['Sushi',factories.Sushi],
 swapr_xdai:['Swapr','0x5d48c95adffd4b40c1aaadc4e08fc44117e02179'],
 elk_finance_xdai:['Elk','0xcb018587da9590a18f49ffe2b85314c33af3ad3b'],
 levinswap_xdai:['Levinswap','0x965769c9cea8a7667246058504dcdcdb1e2975a5'],
 bao_finance:['Bao','0x45de240fbe2077dd3e711299538a09854fae9c9b']
}
const byDex=Object.fromEntries(Object.values(venues))
const symbols=new Map(Object.entries(tokens).map(([name,address])=>[address,name]))
const address=t=>/^0x[a-f0-9]{40}$/.test(t)
function pair(dex,id,u,v,x,y){
 if(!byDex[dex]||![id,u,v].every(address)||u===v)return
 const [a,b]=[u,v].sort()
 const key=t=>t===tokens.WXDAI?'WXDAI':t
 const label=(t,name)=>symbols.get(t)||String(name||'Token').replace(/[^A-Za-z0-9._-]/g,'').slice(0,12)+'·'+t.slice(2,6)
 return {id,dex,a:key(a),b:key(b),ta:a,tb:b,names:{[key(u)]:label(u,x),[key(v)]:label(v,y)},supported:['Honeyswap','Sushi','Swapr'].includes(dex),depth:0,volume:0,seen:0}
}
const api='https://api.geckoterminal.com/api/v2/networks/xdai/'
const batch=async(calls,block)=>{
 const chunks=[]
 for(let i=0;i<calls.length;i+=50){
  const req=calls.slice(i,i+50).map(([to,data])=>({jsonrpc:'2.0',method:'eth_call',id:++seq,params:[{to,data},block]}))
  chunks.push(get('https://rpc.gnosischain.com',req).then(response=>{
  if(!Array.isArray(response))throw Error('RPC batch unavailable')
  const map=new Map(response.map(v=>[v.id,v.result]))
  return req.map(v=>map.get(v.id))
  }))
 }
 return (await Promise.all(chunks)).flat()
}
const lookup=p=>[byDex[p.dex],'0xe6a43905'+[p.ta,p.tb].map(t=>t.slice(2).padStart(64,'0')).join('')]
async function validate(list,block){
 const res=await batch(list.map(lookup),block)
 return list.filter((p,i)=>res[i]?.toLowerCase()==='0x'+p.id.slice(2).padStart(64,'0'))
}
let cursor=0,nextPage=0,task,available=[],lastError=''
const score=p=>Date.now()-p.seen>=600000?0:Math.min(10000,p.depth,10*p.volume)+Math.log1p(p.depth)
function select(){
 registry=available.slice().sort((a,b)=>score(b)-score(a)).slice(0,100)
}
async function metadata(url,block){
 const info=await get(api+url)
 if(!info.data?.length)throw Error('No metadata')
 const fresh=[]
 for(const item of info.data){
  const m=item.attributes,r=item.relationships
  const id=m.address.toLowerCase()
  const dex=venues[r.dex.data.id]?.[0]
  if(!dex)continue
  const p=pair(dex,id,...[r.base_token,r.quote_token].map(v=>v.data.id.split('_').pop().toLowerCase()),...m.name.split(' / '))
  if(!p)continue
  const depth=Number(m.reserve_in_usd),volume=Number(m.volume_usd?.h24)
  if(!Number.isFinite(depth)||!Number.isFinite(volume)||depth<0||volume<0)continue
  Object.assign(p,{depth,volume,seen:Date.now()})
  const old=available.find(q=>q.id===id)
  if(!old)fresh.push(p)
  else if(old.dex===dex&&old.ta===p.ta&&old.tb===p.tb)Object.assign(old,{depth,volume,seen:p.seen})
 }
 if(fresh.length){
  const valid=await validate(fresh,block)
  for(const p of valid)if(!available.some(q=>q.id===p.id))available.push(p)
 }
 lastError=''
 select()
}
const updateGroup=(items,block)=>metadata('pools/multi/'+items.map(p=>p.id).join(','),block)
async function init(block){
 const seeds=require('./seed.json').map(v=>pair(...v)).filter(Boolean)
 available=await validate([...new Map(seeds.map(p=>[p.id,p])).values()],block)
 if(available.length<100)throw Error('Incomplete factory response')
 select()
 const initial=registry.slice()
 for(let i=0;i<100;i+=25){
  try{await updateGroup(initial.slice(i,i+25),block)}catch(e){lastError=e.message;break}
 }
 nextPage=Date.now()+30000
}
async function refresh(block){
 const dexes=Object.keys(venues)
 const slot=cursor++%6
 if(slot<4)await updateGroup(registry.slice().sort((a,b)=>a.seen-b.seen).slice(0,25),block)
 else{
  const dex=dexes[(Math.floor((cursor-1)/6)*2+slot-4)%dexes.length]
  await metadata('dexes/'+dex+'/pools?page=1',block)
 }
}
async function snapshot(){
 if(await rpc('eth_chainId')!=='0x64')throw Error('Unexpected RPC network')
 if(!registry.length)await init(await rpc('eth_blockNumber'))
 const block=await rpc('eth_blockNumber')
 if(!task&&Date.now()>nextPage){
  nextPage=Date.now()+30000
  task=refresh(block).catch(e=>{lastError=e.message}).finally(()=>{task=null})
 }
 const all=registry.map(p=>({...p}))
 const swapr=all.filter(p=>p.dex==='Swapr')
 const [price,results,head]=await Promise.all([
  rpc('eth_gasPrice'),
  batch([...all.map(p=>[p.id,'0x0902f1ac']),...swapr.map(p=>[p.id,'0x54cf2aeb'])],block),
  rpc('eth_getBlockByNumber',block,false)
 ])
 const gas=BigInt(price)
 if(gas<=0n||!head.hash||Math.abs(Date.now()/1000-Number(head.timestamp))>30)throw Error('Stale block or gas unavailable')
 swapr.forEach((p,i)=>p.fee=Number(results[all.length+i]))
 const observed=[]
 all.forEach((p,i)=>{
  const r=results[i]
  if(!/^0x[0-9a-f]{192}$/i.test(r))return
  p.x=BigInt(r.slice(0,66));p.y=BigInt('0x'+r.slice(66,130))
  if(p.dex==='Swapr'&&!(Number.isInteger(p.fee)&&p.fee>=0&&p.fee<10000))p.supported=false
  p.fresh=Date.now()-p.seen<600000
  observed.push(p)
 })
 if(!observed.length)throw Error('No valid reserve reads')
 const pools=observed.filter(p=>p.supported&&p.fresh&&p.depth>=10000&&p.volume>=1000&&p.x&&p.y)
 return {pools,observed,all,discovered:available.length,warning:lastError,block:Number(block),gas,hash:head.hash,time:Number(head.timestamp)*1000}
}
async function verify(snap,row){
 const other=async(method,...params)=>{
  const r=await get('https://gnosis-rpc.publicnode.com',{jsonrpc:'2.0',id:++seq,method,params})
  if(!r.result)throw Error('Secondary RPC unavailable')
  return r.result
 }
 const tag='0x'+snap.block.toString(16)
 if(await other('eth_chainId')!=='0x64'||!snap.hash||(await other('eth_getBlockByNumber',tag,false)).hash!==snap.hash)throw Error('RPC disagreement')
 const price=BigInt(await other('eth_gasPrice'))
 if(price<=0n)throw Error('Gas unavailable')
 const pools=await Promise.all(row.route.map(async p=>{
  const read=data=>other('eth_call',{to:p.id,data},tag)
  const [a,b,r]=await Promise.all(['0x0dfe1681','0xd21220a7','0x0902f1ac'].map(read))
  if(!a.toLowerCase().endsWith(p.ta.slice(2))||!b.toLowerCase().endsWith(p.tb.slice(2))||BigInt(r.slice(0,66))!==p.x||BigInt('0x'+r.slice(66,130))!==p.y)throw Error('Pool disagreement')
  if(p.dex==="Swapr"&&Number(await read("0x54cf2aeb"))!==p.fee)throw Error("Fee disagreement")
  return p
 }))
 const check=rank(pools,price>snap.gas?price:snap.gas).find(q=>q.key===row.key&&q.start===row.start)
 if(!check||check.net<unit/200n||Date.now()-snap.time>15000||pools.some(p=>Date.now()-p.seen>=600000))throw Error('Stale or insufficient margin')
 return check
}
module.exports={snapshot,verify,registry:()=>registry}
