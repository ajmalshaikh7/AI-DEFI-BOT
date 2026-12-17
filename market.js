const {tokens,factories,rank,unit}=require('./engine')
let seq=0,registry=[],expiry=0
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
async function discover(block){
 const items=[]
 const keys=Object.keys(tokens)
 for(const [dex,f] of Object.entries(factories)){
  for(let i=0;i<keys.length;i++)for(let j=i+1;j<keys.length;j++){
   const [a,b]=[keys[i],keys[j]].sort((u,v)=>tokens[u]<tokens[v]?-1:1)
   items.push({dex,f,a,b})
  }
 }
 const found=[]
 for(let i=0;i<items.length;i+=4)await Promise.all(items.slice(i,i+4).map(async p=>{
  const data='0xe6a43905'+[p.a,p.b].map(t=>tokens[t].slice(2).padStart(64,'0')).join('')
  const res=await rpc('eth_call',{to:p.f,data},block)
  if(/^0x[0-9a-f]{64}$/i.test(res)&&BigInt(res))found.push({...p,id:'0x'+res.slice(-40).toLowerCase()})
 }))
 if(!found.length)throw Error('No pairs returned by either factory')
 const info=await get('https://api.geckoterminal.com/api/v2/networks/xdai/pools/multi/'+found.map(p=>p.id).sort().join(','))
 if(!info.data?.length)throw Error('No pool metadata')
 return found.map(p=>{
  const m=info.data.find(t=>t.attributes.address.toLowerCase()===p.id)?.attributes
  return {...p,depth:Number(m?.reserve_in_usd||0),volume:Number(m?.volume_usd?.h24||0)}
 })
}
async function snapshot(){
 if(await rpc('eth_chainId')!=='0x64')throw Error('Unexpected RPC network')
 if(Date.now()>expiry){
  registry=await discover(await rpc('eth_blockNumber'));expiry=Date.now()+300000
 }
 const block=await rpc('eth_blockNumber')
 const gas=BigInt(await rpc('eth_gasPrice'))
 if(gas<=0n)throw Error('Invalid gas price')
 const pools=await Promise.all(registry.filter(p=>p.depth>=10000&&p.volume>=1000).map(async p=>{
  const r=await rpc('eth_call',{to:p.id,data:'0x0902f1ac'},block)
  if(!/^0x[0-9a-f]{192}$/i.test(r))throw Error('Invalid reserves')
  return {...p,x:BigInt(r.slice(0,66)),y:BigInt('0x'+r.slice(66,130))}
 }))
 const head=await rpc('eth_getBlockByNumber',block,false)
 if(Math.abs(Date.now()/1000-Number(head.timestamp))>30)throw Error('Stale block or clock mismatch')
 return {pools,block:Number(block),gas,hash:head.hash,time:Number(head.timestamp)*1000}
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
  if(!a.toLowerCase().endsWith(tokens[p.a].slice(2))||!b.toLowerCase().endsWith(tokens[p.b].slice(2))||BigInt(r.slice(0,66))!==p.x||BigInt('0x'+r.slice(66,130))!==p.y)throw Error('Pool disagreement')
  return p
 }))
 const check=rank(pools,price>snap.gas?price:snap.gas).find(q=>q.key===row.key&&q.start===row.start)
 if(!check||check.net<unit/200n||Date.now()-snap.time>15000||Date.now()>expiry)throw Error('Stale or insufficient margin')
 return check
}
module.exports={snapshot,verify,registry:()=>registry}
