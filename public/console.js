const el=id=>document.getElementById(id)
const set=(id,text)=>el(id).textContent=text
const line=(parent,text)=>{const div=document.createElement('div');div.textContent=text;parent.append(div)}
const clock=t=>new Date(t).toLocaleTimeString()
const fmt=n=>Number(n.toPrecision(7)).toString()
const money=n=>(n<0?'−':n>0?'+':'')+Math.abs(n).toFixed(6)+' USDC'
let currentLogs=[],walletLogs=[],initial=false,factory,model,appGeneration=0
const form=el('options')
function fill(config){
 for(const [k,v] of Object.entries(config)){
  const f=form.elements.namedItem(k)
  if(f.type==='checkbox')f.checked=v
  else f.value=v
 }
}
el('defaults').onclick=()=>{fill(factory);set('saved','Save to apply defaults.')}
form.oninput=()=>set('saved','Unsaved changes')
form.onsubmit=async ev=>{
 ev.preventDefault()
 const data={}
 for(const k of Object.keys(factory)){
  const f=form.elements.namedItem(k)
  data[k]=f.type==='checkbox'?f.checked:f.valueAsNumber
 }
 el('save').disabled=true
 try{
  settings(data)
  trading?.stop('Scanner settings changed')
  const r=await fetch('/api/settings',{method:'POST',headers:{'content-type':'application/json','x-relay':'console'},body:JSON.stringify(data)})
  if(!r.ok)throw Error()
  appGeneration++;historyRows=[];walletLogs=[]
  set('saved','Saved · applies on the next scan')
  refresh()
 }catch{set('saved','Could not save. Check the values and connection.')}
 finally{el('save').disabled=false}
}
function comparison(rows){
 const root=el('bars')
 root.replaceChildren()
 if(!rows.length){line(root,'Waiting for route estimates.');return}
 const top=rows.slice(0,6),max=Math.max(...top.map(q=>Math.abs(q.net)))||1
 for(const [i,q] of top.entries()){
  const bar=document.createElement('div'),name=document.createElement('span'),track=document.createElement('div'),c=document.createElement('canvas'),value=document.createElement('b')
  bar.className='bar';track.className='track'
  name.textContent=(i+1)+' · '+q.name+' · '+q.path
  name.title=q.path+' · '+q.dex
  c.width=900;c.height=64
  const ctx=c.getContext('2d')
  ctx.fillStyle=q.net>0?'#68edff':'#ff69b7'
  ctx.fillRect(450,19,Math.sign(q.net)*Math.max(2,444*Math.abs(q.net)/max),26)
  value.className=q.net>0?'up':'down';value.textContent=money(q.net)
  track.append(c);bar.append(name,track,value);root.append(bar)
 }
}
function logRows(data){
 if(session&&data.updated&&walletLogs[0]?.stamp!==data.updated){
  walletLogs.unshift(...data.routes.slice(0,5).map(q=>({...q,stamp:data.updated})))
  walletLogs=walletLogs.slice(0,150)
 }
 currentLogs=session?walletLogs:data.logs||[]
 set('logInfo',currentLogs.length+' of 150 recent estimates · Top five each scan')
 el('events').replaceChildren()
 for(const q of currentLogs){
  const tr=el('events').insertRow()
  const first=tr.insertCell();first.textContent=clock(q.time);line(first,q.name)
  const p=tr.insertCell();p.textContent=q.path;line(p,q.dex)
  for(const v of [fmt(q.input)+' '+q.symbol,fmt(q.output)+' '+q.symbol,q.gas.toFixed(6),money(q.net)])tr.insertCell().textContent=v
  tr.cells[5].className=q.net>0?'up':'down';tr.insertCell().textContent=q.simulation?.status==='passed'?'Passed at block '+q.simulation.block:q.simulation?.status||'not tested'
 }
 el('download').disabled=!currentLogs.length
}
el('download').onclick=()=>{
 const field=v=>typeof v==='number'?String(v):'"'+String(v).replace(/^[\s=+@-]/,m=>"'"+m).replaceAll('"','""')+'"'
 const rows=currentLogs.map(q=>[new Date(q.time).toISOString(),q.name,q.path,q.dex,q.pools.join(' '),q.input,q.output,q.gas,q.net,q.simulation?.status||'not-tested',q.simulation?.net??'',q.simulation?.reason||'',q.simulation?.block??'',q.simulation?.gas??'',q.simulation?.minProfit??'',q.simulation?.maxFeePerGasWei??''].map(field).join(','))
 const a=document.createElement('a')
 a.href=URL.createObjectURL(new Blob([['Time,Network,Path,Venues,Pools,Input,Output,GasUSDC,NetEstimateUSDC,HistoricalSimulation,SimulatedNetUSDC,Reason,Block,GasBudgetUSDC,MinGrossProfitUSDC,MaxFeePerGasWei',...rows].join('\r\n')],{type:'text/csv'}))
 a.download='areion-routes.csv';a.click();setTimeout(()=>URL.revokeObjectURL(a.href),1000)
}
let active=false,busy=false,expanded=false,historyRows=[],session=null,version=0
const providers=[]
function addProvider(provider,name){
 if(!provider?.request||providers.some(p=>p.provider===provider))return
 const o=document.createElement('option')
 o.value=String(providers.length);o.textContent=String(name).slice(0,42)
 providers.push({provider,name})
 el('providers').append(o)
 el('providers').hidden=providers.length<2
}
window.addEventListener('eip6963:announceProvider',e=>addProvider(e.detail?.provider,e.detail?.info?.name||'Browser wallet'))
window.dispatchEvent(new Event('eip6963:requestProvider'))
for(const p of window.ethereum?.providers||[])addProvider(p,'Browser wallet '+(providers.length+1))
if(!providers.length)addProvider(window.ethereum,'Browser wallet')
const trading=window.AvalancheApp?.(()=>session,()=>model)
el('runSettings').onclick=()=>document.querySelectorAll('#tabs button')[3].click()
function detach(){
 trading?.stop('Wallet disconnected')
 session?.provider.removeListener?.('accountsChanged',detach)
 session?.provider.removeListener?.('chainChanged',detach)
 session?.provider.removeListener?.('disconnect',detach)
 el('providers').disabled=false
 session=null;version++;walletLogs=[];historyRows=[]
 set('wallet','Connect wallet');set('account','Detached')
 set('notice','');refresh()
}
const rpc=(method,params=[])=>session.provider.request({method,params})
el('wallet').onclick=async()=>{
 if(session)return detach()
 if(!providers.length)addProvider(window.ethereum,'Browser wallet')
 const provider=providers[Number(el('providers').value)]?.provider
 if(!provider)return set('notice','Open in a wallet browser or install a browser wallet that supports Ethereum accounts.')
 try{
  const [address]=await provider.request({method:'eth_requestAccounts'})
  const chain=Number(await provider.request({method:'eth_chainId'}))
  if(!/^0x[0-9a-f]{40}$/i.test(address))throw Error()
  session={address,chain,provider}
  el('providers').disabled=true
  for(const ev of ['accountsChanged','chainChanged','disconnect'])provider.on?.(ev,detach)
  trading?.connected()
  version++;walletLogs=[];historyRows=[]
  set('wallet','Detach wallet');set('account',address.slice(0,6)+'…'+address.slice(-4))
  refresh()
 }catch{set('notice','Wallet connection unavailable.')}
}

async function local(data,user){
 const row=data.chains.find(r=>r.chain===user.chain)
 data.routes=data.routes.filter(q=>q.chain===user.chain)
 if(!row?.usdc)return 'No supported native-USDC market on this chain.'
 try{
  const hex=await rpc('eth_call',[{to:row.usdc,data:'0x70a08231'+user.address.slice(2).padStart(64,'0')},'latest'])
  if(!/^0x[0-9a-f]{64}$/i.test(hex))throw Error()
  return 'Wallet USDC: '+fmt(Number(BigInt(hex))/1e6)+' · Executor funding is separate.'
 }catch{return 'Wallet balance unavailable; route results are unchanged.'}
}
let selectedKey='',poolData=[],poolPage=0,inspected,shownRoutes=[]
function renderVerification(){
 const live=shownRoutes.filter(q=>simulationStatus(q.simulation)==='passed')
 const best=live.sort((a,b)=>b.simulation.net-a.simulation.net)[0]
 set('verified',best?live.length+' passed · best simulated net '+money(best.simulation.net):'No current passing simulations')
 for(const cell of document.querySelectorAll('#results [data-check]')){
  const sim=shownRoutes[Number(cell.dataset.check)]?.simulation
  const status=simulationStatus(sim)
  cell.textContent=status==='passed'?'Passed · '+money(sim.net):status==='expired'?'Expired':status==='blocked'?'Blocked':'Not tested'
 }
 if(!inspected)return
 const sim=inspected.simulation||{},status=simulationStatus(sim)
 set('routeState',status==='passed'?'ETH_CALL PASSED':status==='expired'?'EXPIRED':'NOT VERIFIED')
 const detail=status==='passed'?'Block '+sim.block+' · Output '+sim.output.toFixed(6)+' USDC · Gas budget '+sim.gas.toFixed(6)+' USDC · Net '+money(sim.net)+' · Fee cap '+sim.maxFeePerGasWei+' wei/gas'
  :status==='expired'?'Simulation expired. Wait for a fresh check.':sim.reason||'Exact simulation not completed.'
 set('simulationReason',detail)
}
const routeKey=q=>q.chain+':'+q.pools.join(':')
function inspector(q){
 inspected=q;renderVerification()
 const root=el('routeHops');root.replaceChildren()
 if(!q){set('routeState','No route selected');set('routeSummary','Select a route above to inspect its pools.');set('simulationReason','');return}
 selectedKey=routeKey(q)
 set('routeSummary',q.name+' · '+q.path+' · '+q.hops+' pools · 10 native USDC input')
 for(const [i,leg] of (q.legs||[]).entries()){
  const item=document.createElement('div');item.className='hop'
  const num=document.createElement('b');num.textContent=i+1
  const content=document.createElement('div')
  const title=document.createElement('strong');title.textContent=leg.from+' → '+leg.to+' · '+leg.dex
  content.append(title)
  line(content,leg.pool)
  if(Number.isFinite(leg.input))line(content,'Estimate · '+leg.input+' '+leg.from+' → '+leg.output+' '+leg.to+' · '+(leg.feeBps==null?'Fee included in quote':leg.feeBps+' bps assumed'))
  const amount=document.createElement('b');amount.textContent=leg.liquidityUsd.toLocaleString('en-US',{style:'currency',currency:'USD',maximumFractionDigits:0})
  item.append(num,content,amount);root.append(item)
 }
}
function showPools(){
 const chain=el('poolNetwork').value,query=el('poolSearch').value.toLowerCase()
 const row=poolData.find(r=>String(r.chain)===chain)
 const rows=(row?.pools||[]).filter(p=>[p.pool,p.dex,p.pair].some(x=>String(x).toLowerCase().includes(query))).sort((a,b)=>b.liquidityUsd-a.liquidityUsd)
 const pages=Math.max(1,Math.ceil(rows.length/50));poolPage=Math.min(poolPage,pages-1)
 set('poolCount',rows.length+' priced pools · minimum $10,000 liquidity for route screening')
 set('poolPage',(poolPage+1)+' / '+pages)
 el('poolPrev').disabled=poolPage===0;el('poolNext').disabled=poolPage>=pages-1
 el('poolRows').replaceChildren()
 for(const p of rows.slice(poolPage*50,poolPage*50+50)){
  const tr=el('poolRows').insertRow(),td=tr.insertCell()
  td.textContent=p.pair;line(td,p.pool)
  for(const v of [p.dex,p.liquidityUsd.toLocaleString('en-US',{style:'currency',currency:'USD',maximumFractionDigits:0}),p.eligible?'Screenable':'Excluded'])tr.insertCell().textContent=v
 }
}
el('poolNetwork').onchange=el('poolSearch').oninput=()=>{poolPage=0;showPools()}
el('poolPrev').onclick=()=>{poolPage--;showPools()}
el('poolNext').onclick=()=>{poolPage++;showPools()}
function plot(){
 const c=el('chart'),ctx=c.getContext('2d')
 ctx.clearRect(0,0,c.width,c.height)
 const points=historyRows.filter(x=>x.best!=null)
 set('samples',points.length+' samples')
 set('since',points.length?clock(points[0].time):'')
 if(!points.length)return
 const values=points.map(x=>x.best)
 const lo=Math.min(...values),hi=Math.max(...values)
 const xy=values.map((v,i)=>[6+i*888/Math.max(1,values.length-1),hi===lo?90:160-140*(v-lo)/(hi-lo)])
 ctx.strokeStyle='#68edff';ctx.lineWidth=4
 ctx.beginPath()
 for(const [x,y] of xy)ctx.lineTo(x,y)
 ctx.stroke()
 const [x,y]=xy.at(-1)
 ctx.lineTo(x,180);ctx.lineTo(6,180)
 const g=ctx.createLinearGradient(0,0,0,180)
 g.addColorStop(0,'#4adfff70');g.addColorStop(1,'#9564ff00')
 ctx.fillStyle=g;ctx.fill()
 ctx.beginPath();ctx.arc(x,y,6,0,Math.PI*2);ctx.fillStyle='white';ctx.fill()
}
function renderTrials(c){
 const root=el('trials'),open=[...root.children].map(n=>n.open)
 root.replaceChildren()
 if(!c){set('winner','Waiting for prices');set('period','');return}
 const high=Math.max(...c.rows.map(r=>r.verified))
 const leaders=c.rows.filter(r=>r.verified===high).map(r=>r.id)
 set('winner',!high?'No verified winner':(leaders.length>1?'Tie · ':'Most verified · ')+leaders.join(' / '))
 set('period','Since '+new Date(c.since).toLocaleTimeString()+' · Resets hourly or on restart. Screening counts are per scan.')
 const names=['Fixed · 10 USDC','Optimized · USDC','Mixed venues · USDC or wrapped gas token']
 const usd=n=>'$'+n.toFixed(5)
 for(const [i,r] of c.rows.entries()){
  const card=document.createElement('details'),label=document.createElement('summary')
  card.open=!!open[i]
  label.textContent=r.id+' · '+names[i]
  const add=(tag,msg)=>{const e=document.createElement(tag);e.textContent=msg;label.append(e)}
  add('b',r.verified+' verified profitable')
  add('span',r.checked+' completed / '+r.calls+' attempts')
  add('span',['3–5','2–5','2–8'][i]+' swaps · '+r.paths+' routes · '+r.positive+' positive estimates')
  add('span',r.result?'Last check '+usd(r.result.net):r.error||'No check this scan')
  const desc=document.createElement('pre')
  const route=q=>q.chain+' · '+q.path+'\n'+q.dex+'\nInput '+usd(q.usd)+' · Estimated net '+usd(q.net)
  const counts=o=>Object.entries(o).map(([k,v])=>k+' '+v).join(', ')||'None'
  desc.textContent=[r.quotes+' size estimates · '+r.ready+' ready for checks',
    r.best&&'Best estimate\n'+route(r.best),
    r.trial&&'Attempted\n'+route(r.trial),
    r.result&&'Block '+r.result.block+' · Gross '+usd(r.result.gross)+' · Gas '+usd(r.result.gas),
    'Skipped this scan · '+counts(r.skips),'Failed checks this hour · '+counts(r.blocked),
    r.last&&'Last verified positive · '+r.last.chain+' · '+r.last.path+' · '+usd(r.last.net)+' · Block '+r.last.block
  ].filter(Boolean).join('\n\n')
  card.append(label,desc);root.append(card)
 }
}
function render(d){
 renderTrials(d.comparison)
 model=d;active=d.running
 trading?.update(d)
 set('phase',d.phase);set('toggle',active?'Stop scan':'Start scan')
 el('toggle').disabled=false
 set('mode',(session?'WALLET CHAIN':'ALL NETWORKS')+' · V3 · '+(trading?.isActive()?'LIVE SESSION' :'PAPER MODE'))
 for(const id of ['seen','paths','quotes','positive'])set(id,d[id])
 if(!initial&&d.config){initial=true;factory=d.defaults;fill(d.config)}
 set('winning',d.winning??'—')
 const counts=Object.entries(d.lengths||{})
 set('depth',(session?'Wallet view':(d.discovered||0)+' discovered · '+d.seen+' / 1,000 priced')+' · '+(counts.length?'Longest tested route · '+counts.at(-1)[0]+' swaps':'Looking for paths'))
 set('coverage',(d.discovered||0)+' discovered · '+(counts.length?counts.map(([n,v])=>n+' swaps ('+v+')').join(' · '):'Waiting for quotes'))
 comparison(d.routes)
 logRows(d)
 const best=d.routes[0]
 set('best',best?money(best.net):'—')
 set('bestRoute',best?best.name+' · '+best.path:'')
 set('note',best?fmt(best.input)+' '+best.symbol+' in · '+fmt(best.output)+' out':active?'Waiting for a priced round trip':'Scanner paused')
 set('time',d.updated?clock(d.updated):'')
 if(!active)historyRows=[]
 if(d.updated&&historyRows.at(-1)?.time!==d.updated)historyRows.push({time:d.updated,best:best?.net,paths:d.paths,quotes:d.quotes})
 historyRows=historyRows.slice(-30)
 plot()
 el('results').replaceChildren()
 shownRoutes=[...d.routes].sort((a,b)=>{
  const pa=simulationStatus(a.simulation)==='passed',pb=simulationStatus(b.simulation)==='passed'
  return pa&&pb?b.simulation.net-a.simulation.net:Number(pb)-Number(pa)
 })
 for(const [index,q] of shownRoutes.slice(0,expanded?25:6).entries()){
  const tr=el('results').insertRow()
  const first=tr.insertCell()
  first.textContent=q.path;line(first,q.dex)
  first.title=q.token
  for(const v of [fmt(q.input)+' '+q.symbol,fmt(q.output)+' '+q.symbol,q.gas.toFixed(6),money(q.net),q.name])tr.insertCell().textContent=v
  tr.cells[4].className=q.net>0?'up':'down'
  tr.insertCell().dataset.check=String(index)
  const btn=document.createElement('button');btn.textContent='View '+q.hops+' pools';btn.className='routeButton';btn.onclick=()=>{inspector(q);el('routeInspector').scrollIntoView({block:'nearest'})};first.append(btn)
 }
 set('empty',best?'':active?'No current estimate. See Pools for data coverage.':'Start a scan to compare routes.')
 el('more').hidden=d.routes.length<=6
 set('more',expanded?'Show less':'Show all ('+d.routes.length+')')
 inspector(shownRoutes.find(q=>routeKey(q)===selectedKey)||shownRoutes[0])
 poolData=d.chains;const old=el('poolNetwork').value;el('poolNetwork').replaceChildren();for(const r of poolData){const opt=document.createElement('option');opt.value=r.chain;opt.textContent=r.name;el('poolNetwork').append(opt)}if(poolData.some(r=>String(r.chain)===old))el('poolNetwork').value=old;showPools()
 el('chains').replaceChildren()
 for(const name of d.networks){
  const r=d.chains.find(x=>x.name===name)
  line(el('chains'),name+' · '+(r?r.tracked+' priced · '+r.conflicts+' conflicting directions · '+(r.error||r.dex||'Waiting for volume data')+' · Excluded '+r.top.join(', '):'Waiting'))
 }
}
async function refresh(action){
 if(busy)return
 busy=true
 const id=version,generation=appGeneration
 try{
  const res=await fetch('/api/'+(action||'state'+(session?'?chain='+session.chain:'')),{method:action?'POST':'GET',headers:{'x-relay':'console'},signal:AbortSignal.timeout(8000)})
  if(!res.ok)throw Error()
  const d=await res.json()
  if(id!==version||generation!==appGeneration)return
  if(!d.running&&trading?.isActive())trading.stop('Remote scan stopped')
  const notice=session&&d.running?await local(d,session):''
  if(id!==version||generation!==appGeneration)return
  set('notice',notice);render(d)
 }catch{
  render({phase:'Offline',networks:[],chains:[],sizes:[],routes:[],seen:'—',paths:'—',quotes:'—',positive:'—'})
  el('toggle').disabled=true;set('notice','Connection lost. Retrying…')
 }finally{busy=false;if(id!==version||generation!==appGeneration)refresh()}
}
el('toggle').onclick=async()=>{
 if(active){
  trading?.stop('Scan stopped')
  appGeneration++
  // Never discard a Stop click while the regular refresh is still in flight.
  try{
   const r=await fetch('/api/stop',{method:'POST',headers:{'x-relay':'console'},signal:AbortSignal.timeout(6000)})
   if(!r.ok)throw Error()
   render(await r.json())
  }catch{set('notice','Local trading stopped. Server stop unconfirmed.')}
 }else refresh('start')
}
el('more').onclick=()=>{expanded=!expanded;refresh()}
document.querySelectorAll('#tabs button').forEach((b,i)=>b.onclick=()=>{
 document.querySelector('[aria-current]').removeAttribute('aria-current')
 b.setAttribute('aria-current','page');set('title',b.textContent)
 document.querySelectorAll('article').forEach((a,j)=>a.hidden=i!==j)
})
refresh()
setInterval(()=>refresh(),5000)
setInterval(renderVerification,1000)
