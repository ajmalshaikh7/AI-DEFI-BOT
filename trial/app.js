const el=id=>document.getElementById(id)
const show=(id,text)=>el(id).textContent=text
const usd=n=>(Number(n)/1e18).toFixed(5)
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
let gate=null,lockTimer,busy=false
function lock(){
 clearTimeout(lockTimer);gate=null;
 show('balance',armed?'Automatic trading enabled':'Automatic trading off')
}
function unlock(r,snap){
 lock()
 gate={r,snap};
 show('balance','Trial quote · '+r.label+' · '+usd(r.start)+' in · '+usd(r.net)+' estimated net')
 lockTimer=setTimeout(lock,Math.max(0,snap.time+15000-Date.now()))
}
let generation=0,timer,records=[]
function stop(message='Paused'){
 arm(false);lock();generation++;clearTimeout(timer);show('status',message);el('stop').disabled=true;el('arm').disabled=true
}
function table(id,data){
 const body=el(id);body.replaceChildren()
 for(const row of data){
  const tr=body.insertRow()
  for(const value of row)tr.insertCell().textContent=value
 }
}
function run(demo=false){
 stop();const gen=generation
 el('stop').disabled=false;el('arm').disabled=demo||busy||!reviewed
 let streak=new Map(),previous=0,count=0
 show('access','');table('markets',[]);records=[];table('history',[]);table('routes',[])
 show('mode',demo?'Synthetic replay':reviewed?'Gnosis · trial available':'Gnosis · paper only')
 for(const k of ['pools','quotes','best'])show(k,'—')
 show('status','Reading pools…')
 async function tick(){
  try{
   const snap=demo?{pools:fixture(),gas:1000000000n,block:previous+1}:await snapshot()
   if(gen!==generation)return
   const {pools,gas,block}=snap
   if(block>previous){
    const rows=rank(pools,gas)
    const next=new Map()
    for(const r of rows.filter(q=>q.net>=unit/200n)){
     const id=r.key+'@'+r.start
     const last=streak.get(id)
     const stable=last&&block===previous+1&&r.net*5n>=last.net*4n&&r.net*4n<=last.net*5n
     next.set(id,{net:r.net,n:stable?last.n+1:1})
    }
    streak=next
    const picks=choose(rows.filter(r=>streak.get(r.key+'@'+r.start)?.n>=3&&(!armed||r.route.every(p=>reviewedPools.includes(p.id)))))
    let event=next.size?'Watching':'No signal',chosen=[]
    if(!busy||!picks.length||gate?.r.key!==picks[0].key||gate?.r.start!==picks[0].start)lock()
    if(picks.length){
     if(demo){event='Demo only';chosen=picks}
     else{
      const checked=await verify(snap,picks[0])
      if(gen!==generation)return
      event='Quote checked';chosen=[checked]
      if(armed&&!busy){
       busy=true;arm(true);unlock(checked,snap)
       const current=gate
       const active=()=>armed&&gen===generation&&gate===current&&Date.now()-snap.time<15000
       show('receipt','Simulating session route…')
       issue(checked,snap,active).catch(e=>{
        if(session.last){session.failed=true;arm(false)}
        show('receipt',(session.failed?'Execution halted · '+session.last+' · ':'Skipped · ')+e.message)
       }).finally(()=>{
        busy=false;streak.clear();lock();arm(armed)
        if(el('stop').disabled||el('mode').textContent==='Synthetic replay')el('arm').disabled=true
       })
      }
     }
    }
    table('markets',(demo?pools:registry).map(p=>[p.dex,p.a+' / '+p.b,p.depth.toFixed(2),p.volume.toFixed(2),pools.some(q=>q.id===p.id)?'Eligible':'Filtered']))
    const result=chosen.reduce((v,r)=>v+r.net,0n)
    records.unshift([new Date().toISOString(),block,event,chosen.length,chosen.length?usd(result):'—',chosen.map(r=>r.key+' @ '+usd(r.start)).join(' | ')])
    records.length=Math.min(records.length,2000)
    table('history',records.slice(0,8).map(r=>[r[0].slice(11,19),...r.slice(1,5)]))
    previous=block;count+=rows.length
    show('pools',pools.length);show('quotes',count.toLocaleString());show('best',rows.length?usd(rows[0].net):'—')
    table('routes',rows.slice(0,6).map(r=>[r.label,r.route.map(p=>p.dex).join(' / '),usd(r.start),usd(r.out),usd(r.gas),usd(r.net)]))
    show('status',demo?'Synthetic block '+block:'Block '+block+' · '+registry.length+' discovered · '+(rows.length?event:'No eligible cycle'))
    if(demo&&block===3)return stop('Replay complete · hypothetical results only')
   }
  }catch(e){
   if(gen!==generation)return
   lock();streak.clear();table('routes',[]);show('best','—');show('pools','—')
   show('status','Paused for data · '+e.message+' · retrying in 15s')
   timer=setTimeout(tick,15000);return
  }
  timer=setTimeout(tick,demo?900:1800)
 }
 tick()
}
el('arm').onclick=async()=>{
 if(!reviewed||busy||el('arm').disabled)return
 const gen=generation
 if(session){arm(!armed);lock();return}
 try{await openSession(()=>gen===generation)}
 catch(e){show('receipt','Check deployment status before retrying · '+e.message)}
}
el('vault').value=globalThis.localStorage?.getItem('relay13-vault')||''
el('withdraw').onclick=async()=>{
 if(busy||opening)return show('receipt','Wait for the pending transaction')
 el('withdraw').disabled=true
 try{await withdraw()}
 catch(e){show('receipt','Check withdrawal and gas refund status · '+e.message)}
 finally{el('withdraw').disabled=false}
}
el('scan').onclick=()=>run()
el('demo').onclick=()=>run(true)
el('stop').onclick=()=>stop()
el('export').onclick=()=>{
 const a=document.createElement('a')
 a.href=URL.createObjectURL(new Blob([['UTC,block,event,route_count,estimated_net,paths_and_sizes',...records.map(r=>r.join(','))].join('\n')],{type:'text/csv'}))
 a.download=(el('mode').textContent.startsWith('Synthetic')?'demo':'gnosis')+'-trial.csv';a.click();setTimeout(()=>URL.revokeObjectURL(a.href),5000)
}

run()
