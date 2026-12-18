const el=id=>document.getElementById(id)
const set=(id,text)=>el(id).textContent=text
const line=(parent,text)=>{const div=document.createElement('div');div.textContent=text;parent.append(div)}
const clock=t=>new Date(t).toLocaleTimeString()
const fmt=n=>Number(n.toPrecision(7)).toString()
const money=n=>(n<0?'−':n>0?'+':'')+'$'+Math.abs(n).toFixed(7)
let active=false,busy=false,expanded=false,historyRows=[],session=null,version=0
function detach(){
 session=null;version++;historyRows=[]
 set('wallet','Connect wallet');set('account','Detached')
 set('notice','');refresh()
}
const rpc=(method,params=[])=>window.ethereum.request({method,params})
el('wallet').onclick=async()=>{
 if(session)return detach()
 if(!window.ethereum)return set('notice','No browser wallet detected.')
 try{
  const [address]=await rpc('eth_requestAccounts')
  const chain=Number(await rpc('eth_chainId'))
  if(!/^0x[0-9a-f]{40}$/i.test(address))throw Error()
  session={address,chain}
  version++;historyRows=[]
  set('wallet','Detach wallet');set('account',address.slice(0,6)+'…'+address.slice(-4))
  refresh()
 }catch{set('notice','Wallet connection unavailable.')}
}
for(const ev of ['accountsChanged','chainChanged','disconnect'])window.ethereum?.on?.(ev,detach)
async function local(data,user){
 const row=data.chains.find(r=>r.chain===user.chain)
 const balances=Object.create(null)
 const tokens=row?.tokens||[]
 let errors=0
 for(let i=0;i<tokens.length;i+=5){
  if(user!==session)return
  await Promise.all(tokens.slice(i,i+5).map(async t=>{
   try{
    const hex=await rpc('eth_call',[{to:t.id,data:'0x70a08231'+user.address.slice(2).padStart(64,'0')},'latest'])
    if(!/^0x[0-9a-f]{64}$/i.test(hex))throw Error()
    balances[t.id]=Number(BigInt(hex))/10**t.dec
   }catch{errors++}
  }))
 }
 const list=cycles(row?.graph||[],balances)
 const ranked=rank(list,balances)
 const q=data.bridgeQuote
 if(q&&q.chain===user.chain&&balances[q.token]>=q.input){
  ranked.rows.push(q);ranked.count++
  if(q.net>0)ranked.positive++
 }
 Object.assign(data,{paths:list.length,seen:row?.tracked||0,quotes:ranked.count,positive:ranked.positive,routes:ranked.rows.sort((a,b)=>b.net-a.net),bridges:null})
 return !row?'Waiting for this network. Check the Pools tab for supported networks.':errors?errors+' token balances unavailable.':!list.length?'No round trip found for your available ERC-20 balances.':''
}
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
 ctx.strokeStyle='#9affdc';ctx.lineWidth=4
 ctx.beginPath()
 for(const [x,y] of xy)ctx.lineTo(x,y)
 ctx.stroke()
 const [x,y]=xy.at(-1)
 ctx.lineTo(x,180);ctx.lineTo(6,180)
 const g=ctx.createLinearGradient(0,0,0,180)
 g.addColorStop(0,'#5affc766');g.addColorStop(1,'#5affc700')
 ctx.fillStyle=g;ctx.fill()
 ctx.beginPath();ctx.arc(x,y,6,0,Math.PI*2);ctx.fillStyle='white';ctx.fill()
}
function render(d){
 active=d.running
 set('phase',d.phase);set('toggle',active?'Stop scan':'Start scan')
 el('toggle').disabled=false
 set('mode',(session?'WALLET BALANCES':'ALL NETWORKS')+' · PAPER MODE')
 for(const id of ['seen','paths','quotes','positive'])set(id,d[id])
 set('sizes',d.sizes.join(' · '))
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
 for(const q of d.routes.slice(0,expanded?25:6)){
  const tr=el('results').insertRow()
  const first=tr.insertCell()
  first.textContent=q.path;line(first,q.dex)
  first.title=q.token
  for(const v of [fmt(q.input)+' '+q.symbol,fmt(q.output)+' '+q.symbol,'$'+q.gas.toFixed(7),money(q.net),q.name])tr.insertCell().textContent=v
  tr.cells[4].className=q.net>0?'up':'down'
 }
 set('empty',best?'':active?'No current estimate. See Pools for data coverage.':'Start a scan to compare routes.')
 el('more').hidden=d.routes.length<=6
 set('more',expanded?'Show less':'Show all ('+d.routes.length+')')
 set('bridge',d.bridges==null?'':d.bridges+' cross-chain candidates'+(d.issue?' · Bridge pricing unavailable · '+d.issue:''))
 el('chains').replaceChildren()
 for(const name of d.networks){
  const r=d.chains.find(x=>x.name===name)
  line(el('chains'),name+' · '+(r?r.tracked+' priced · '+r.conflicts+' conflicting directions · '+(r.error||r.dex||'Waiting for volume data')+' · Excluded '+r.top.join(', '):'Waiting'))
 }
 el('events').replaceChildren()
 for(const e of [...historyRows].reverse())line(el('events'),clock(e.time)+' · '+e.paths+' paths · '+e.quotes+' sizes · '+(e.best==null?'No estimate':money(e.best)))
}
async function refresh(action){
 if(busy)return
 busy=true
 const id=version
 try{
  const res=await fetch('/api/'+(action||'state'+(session?'?chain='+session.chain:'')),{method:action?'POST':'GET',headers:{'x-relay':'console'},signal:AbortSignal.timeout(8000)})
  if(!res.ok)throw Error()
  const d=await res.json()
  if(id!==version)return
  const notice=session&&d.running?await local(d,session):''
  if(id!==version)return
  set('notice',notice);render(d)
 }catch{
  render({phase:'Offline',networks:[],chains:[],sizes:[],routes:[],seen:'—',paths:'—',quotes:'—',positive:'—'})
  el('toggle').disabled=true;set('notice','Connection lost. Retrying…')
 }finally{busy=false;if(id!==version)refresh()}
}
el('toggle').onclick=()=>refresh(active?'stop':'start')
el('more').onclick=()=>{expanded=!expanded;refresh()}
document.querySelectorAll('#tabs button').forEach((b,i)=>b.onclick=()=>{
 document.querySelector('[aria-current]').removeAttribute('aria-current')
 b.setAttribute('aria-current','page');set('title',b.textContent)
 document.querySelectorAll('article').forEach((a,j)=>a.hidden=i!==j)
})
refresh()
setInterval(()=>refresh(),5000)
