const $=id=>document.getElementById(id)
function put(id,value){$(id).textContent=value}
function tag(name,value,cls=''){const n=document.createElement(name);n.className=cls;n.textContent=value;return n}
const time=t=>new Date(t).toLocaleTimeString()
const fmt=n=>Number(n).toFixed(6)
const dollars=n=>n?'$'+n.toLocaleString('en-US',{maximumFractionDigits:0}):'—'
let state,expanded=false,account='',revision=0
function tab(name){
 document.querySelectorAll('section').forEach(n=>n.hidden=n.id!==name)
 document.querySelectorAll('nav button').forEach(n=>n.classList.toggle('selected',n.dataset.tab===name))
 put('title',{monitor:'Intelligence',pools:'Pools',activity:'Activity',settings:'Settings',about:'The Immortal Stride'}[name])
 scrollTo(0,0)
}
document.querySelectorAll('nav button').forEach(n=>n.onclick=()=>tab(n.dataset.tab))
$('logs').onclick=()=>tab('activity')
function line(label,detail,stamp){
 const n=tag('div','','entry');n.append(tag('b',label),tag('span',detail))
 if(stamp)n.append(tag('small',stamp))
 return n
}
$('rules').replaceChildren(...[['Universe','PancakeSwap USDT endpoints · WBNB allowed in transit · other major coins and top BSC DEX groups excluded'],['Small coins','Reported cap ≤ $100m · absolute 24h move ≤ 10% · pool age ≥ 30 days'],['Liquidity','≥ $10,000 per pool'],['Volume','≥ $1,000 over 24 hours'],['Sizes','0.5, 1, 2, 3 and 4.9 USDT'],['Swap fee','Pancake V2 0.25% · V3 on-chain fee · ApeSwap and BabySwap 0.20% · Biswap and NomiSwap read swapFee · KnightSwap and SafeSwap 0.20% · Swych 0.25% · DinosaurEggs, FstSwap and Sushi 0.30%'],['Net floor','0.005 USDT after gas and 0.1% buffer'],['Token screen','GoPlus · open source, zero reported buy and sell taxes, no known honeypot'],['Stability','3 consecutive blocks · 80–125% of previous net'],['Validation','Independent BSC RPC checks the best qualifying quote over three blocks']].map(a=>line(...a)))
function graph(points){
 const svg=$('chart');svg.replaceChildren()
 function path(d,stroke,width=1){
  const p=document.createElementNS(svg.namespaceURI,'path')
  for(const [k,v] of Object.entries({d,stroke,fill:'none','stroke-width':width,'stroke-linejoin':'round'}))p.setAttribute(k,v)
  svg.append(p)
 }
 for(let y=8;y<110;y+=30)path('M0 '+y+'H440','#ffffff24')
 put('samples',points.length+(points.length===1?' sample':' samples'));put('first',points.length?time(points[0].time):'');put('last',points.length?time(points.at(-1).time):'')
 if(!points.length)return
 const vals=points.map(p=>p.net),min=Math.min(...vals),max=Math.max(...vals)
 const d=vals.map((v,i)=>(i?'L':'M')+(i*440/Math.max(vals.length-1,1))+' '+(max===min?53:98-(v-min)*90/(max-min))).join(' ')
 path(d+(vals.length===1?'h4':''),'#ffca62',3)
}
function empty(body,text,cols){
 const td=body.insertRow().insertCell();td.colSpan=cols;td.textContent=text
}
function detail(r){
 $('detail').replaceChildren(tag('h3',r.label),tag('p',r.venues.join(' → ')),...[
  ['Input',r.input],['Output',r.output],['Gas budget',r.gas],['Buffer',r.input/1000],['Net',r.net]
 ].map(([k,v])=>line(k,fmt(v)+' USDT')),tag('p','Block '+state.block+' · '+r.streak+' qualifying blocks. Estimates only.'))
 for(const id of r.ids)$('detail').append(tag('p',id))
 document.querySelector('dialog').showModal()
}
$('close').onclick=()=>document.querySelector('dialog').close()
function routes(){
 const t=$('routes');t.replaceChildren()
 const items=state.routes
 for(const r of items.slice(0,expanded?undefined:3)){
  const row=t.insertRow(),cell=row.insertCell(),b=tag('button',r.label)
  b.onclick=()=>detail(r);cell.append(b,tag('div',r.venues.join(' → '),'sub'))
  for(const n of [r.input,r.output,r.gas,r.net])row.insertCell().textContent=fmt(n)
  row.cells[4].className=r.net<0?'bad':'good'
  row.insertCell().textContent=r.streak===3?'3 blocks':r.streak?'Candidate':'Below floor'
 }
 if(!t.rows.length)empty(t,'No matching routes in the current sample',6)
 put('all',expanded?'Show top 3':'Show '+items.length+' quotes')
 $('all').disabled=items.length<=3
}

$('all').onclick=()=>{expanded=!expanded;routes()}
function markets(){
 const t=$('markets');t.replaceChildren()
 for(const p of (state?.pools||[]).filter(p=>(p.pair+p.dex+p.id).toLowerCase().includes($('search').value.trim().toLowerCase())).sort((a,b)=>b.depth-a.depth)){
  const row=t.insertRow()
  for(const val of [p.pair,p.dex,dollars(p.depth),dollars(p.volume),p.used?'In a route':'No cycle',p.fee+'%',p.shared?'Yes':'No'])row.insertCell().textContent=val
  row.cells[4].className=p.used?'good':'sub';row.title=p.id
 }
 if(!t.rows.length)empty(t,'No matching pools',7)
}
$('search').oninput=markets
function render(s){
 state=s
 put('status',s.phase);$('status').className=s.phase==='Scanning'?'live':''
 $('toggle').disabled=false;put('toggle',s.running?'Stop scanner':'Start scanner')
 put('net',s.routes.length?fmt(s.routes[0].net):'—')
 put('message',s.message)
 put('block',s.block?'Block '+s.block.toLocaleString()+' · '+time(s.updated):'Paper estimates · no transactions')
 put('gas',s.gas?fmt(s.gas)+' gwei':'—')
 put('eligible',s.coverage?s.coverage.small+' / 100':'—')
 put('quotes',s.quotes.toLocaleString())
 const c=s.coverage
 const box=$('coverage')
 if(c){
  box.replaceChildren(
   line('Venue search','10 factories · directory page '+(c.leads?.page||1)+' · '+(c.leads?.checked||0)+' / '+(c.leads?.venues||0)+' venues checked this pass · '+(c.leads?.deferred||0)+' deferred · '+(c.leads?.status||'Starting')),
   line('Block feed',c.feed+(c.elapsed!=null?' · '+c.elapsed+' ms from receipt to result':'')+' · '+s.totals.missed.toLocaleString()+' skipped heights · '+s.totals.errors+' scan errors'),
   line('Route lengths',Object.entries(c.lengths).map(([h,n])=>h+' swaps × '+n).join(' · ')||'Waiting for a closed cycle'),
   line('Search', (c.truncated?'Work budget reached':'Within work budget')+' · '+c.crossings+' crossing quotes · '+c.unpriced+' unavailable'),
   line('Pools',c.monitored+' eligible · '+c.small+' on smaller DEXs · '+c.participating+' in a USDT cycle'),
   line('Cross-DEX',c.crossPairs+' token pairs on multiple venues · '+c.marketCount+' pools before token screening'),
   line('All routes',c.paths.toLocaleString()+' paths · '+c.strict.toLocaleString()+' size quotes · '+c.positive+' positive · '+c.qualified+' clear the floor'),
   line('Discovery',c.smallUsed+' smaller pools in cycles · '+(c.monitored-c.small)+' PancakeSwap endpoints · '+Math.max(0,100-c.small)+' more smaller pools needed'),
   line('Sizing',c.refined+' shortlisted paths optimized from 0.50 to 4.90 USDT'),
   line('Signals',s.totals.checked+' stability checks · '+s.totals.simulated+' simulations · '+s.totals.verified+' distinct passes in '+s.totals.blocks.toLocaleString()+' blocks · '+c.discovered.toLocaleString()+' recent pair records')
  )
  const bridge=$('bridges')
  const candidates=[...(c.bridge||[])].sort((a,b)=>Number(b.reason==='Eligible')-Number(a.reason==='Eligible')||a.reason.localeCompare(b.reason))
  bridge.replaceChildren(...candidates.map(p=>line(p.token,p.reason,p.dex)))
  if(!candidates.length)bridge.textContent='No smaller WBNB pairs have cleared liquidity, volume and factory checks yet.'
  const audit=$('audit')
  audit.replaceChildren(...Object.entries(c.breakdown||{}).sort((a,b)=>b[1]-a[1]).map(([why,count])=>line(why,count.toLocaleString())))
  if(!c.rankedAt||Date.now()-c.rankedAt>3600000)box.append(line('Rank check','Unavailable · eligibility paused'))
  const sim=s.simulation
  if(sim)box.append(line('Live simulation',sim.ok?sim.label+' · '+fmt(sim.net)+' USDT net · '+sim.gasUnits.toLocaleString()+' swap gas':sim.reason,'Block '+sim.block))
  put('wideNote',(c.warning?c.warning+' · ':'')+'Every route starts and ends on PancakeSwap and uses a smaller DEX. Only smaller DEXs can connect the two USDT endpoints. Size quotes repeat. Matching signal directions within two blocks count once. Simulation uses a temporary balance. Nothing is broadcast.')
 }else{$('bridges').replaceChildren();$('audit').replaceChildren();box.textContent='Waiting for a fresh block';put('wideNote','')}
 graph(s.points);routes();markets()
 for(const [id,n] of [['latest',3],['history',12]]){
  const rows=s.events.slice(0,n).map(e=>line(e.type,e.detail,new Date(e.time).toLocaleString()))
  $(id).replaceChildren(...(rows.length?rows:[line('Ready','No activity recorded')]))
 }
}
async function sync(action='state'){
 const id=++revision
 try{
  const res=await fetch('/api/'+action,{method:action==='state'?'GET':'POST',headers:{'X-Relay':'console'},signal:AbortSignal.timeout(3000)})
  if(!res.ok)throw Error('HTTP '+res.status)
  const data=await res.json()
  if(id!==revision)return
  put('alert','');render(data)
 }catch(e){if(id===revision){put('alert','Dashboard offline. Last data may be stale. The worker may still be running.');put('status','Offline');$('toggle').disabled=true}}
}
$('toggle').onclick=()=>{$('toggle').disabled=true;sync(state.running?'stop':'start')}
$('export').onclick=()=>{
 const a=tag('a','')
 const rows=state.events.map(e=>[new Date(e.time).toISOString(),e.type,e.detail].map(v=>'"'+v.replace(/^[=+@-]/,"'"+v[0]).replaceAll('"','""')+'"').join(','))
 a.href=URL.createObjectURL(new Blob([['UTC,Event,Details',...rows].join('\n')],{type:'text/csv'}));a.download='areion-events.csv';a.click();setTimeout(()=>URL.revokeObjectURL(a.href),1000)
}
const provider=window.ethereum
function detach(){
 account='';put('account','No wallet connected');put('attach','Connect wallet');put('balance','Detached')
}
$('detach').onclick=detach
for(const k of ['chainChanged','accountsChanged','disconnect'])provider?.on?.(k,detach)
$('attach').onclick=async()=>{
 if(account)return tab('settings')
 try{
  if(!provider)throw Error('Open this console in a browser with a wallet extension.')
  if(await provider.request({method:'eth_chainId'})!=='0x38')throw Error('Select BNB Smart Chain (56) and reconnect.')
  const [address]=await provider.request({method:'eth_requestAccounts'})
  const balance=await provider.request({method:'eth_getBalance',params:[address,'latest']})
  if(await provider.request({method:'eth_chainId'})!=='0x38')throw Error('Network changed. Reconnect on BNB Smart Chain.')
  account=address;put('balance',(Number(BigInt(balance))/1e18).toFixed(4)+' BNB');put('account',address+' · balance at connection');put('attach',address.slice(0,6)+'…'+address.slice(-4))
 }catch(e){detach();put('account',e.message);tab('settings')}
}
sync();setInterval(()=>sync(),3500)
