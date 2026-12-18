const el=id=>document.getElementById(id)
const set=(id,text)=>el(id).textContent=text
let active=false,busy=false
async function refresh(action){
 if(busy)return
 busy=true
 if(action)el('toggle').disabled=true
 try{
  const res=await fetch('/api/'+(action||'state'),{method:action?'POST':'GET',headers:{'x-relay':'console'},signal:AbortSignal.timeout(8000)})
  if(!res.ok)throw Error()
  const data=await res.json()
  active=data.running
  set('phase',data.phase)
  set('toggle',active?'Stop scan':'Start scan')
  el('toggle').disabled=false
  set('note',active?'Checking '+data.networks.length+' networks. No money moves.':'Start a scan to compare prices without spending money.')
  for(const id of ['seen','eligible','quotes','positive'])set(id,data[id])
  set('time',data.updated?'Updated '+new Date(data.updated).toLocaleTimeString():'')
  set('sizes','Test amounts in USDT · '+data.sizes.join(', '))
  const q=data.estimate
  set('trip',q?q.coin+' · '+q.path+' · '+q.size+' USDT · estimated net '+q.net.toFixed(5)+' USDT':!active?'Scan stopped.':data.paths?data.paths+' possible trips. Checking prices.':'Waiting for the same token to pass on two networks.')
  set('detail',data.issue?'Quote unavailable · '+data.issue:q?'Gas estimate $'+q.gas.toFixed(5)+' · '+q.legs.join(' → '):'')
  for(const name of data.networks){
   let box=el(name)
   if(!box){
    box=document.createElement('details')
    box.id=name
    box.append(document.createElement('summary'),document.createElement('div'))
    el('chains').append(box)
   }
   const row=data.chains.find(r=>r.name===name)
   const label=document.createElement('span')
   label.textContent=!active?'Paused':!row?'Waiting':row.error?'Retrying':row.pools.length+' of '+row.seen+' passed'
   box.firstChild.replaceChildren(label,name)
   box.lastChild.textContent=row?.error||(!row?.seen?'No current matches.':[...Object.entries(row.reasons).map(([reason,count])=>count+' '+reason),...row.pools.map(p=>p.symbol+' on '+p.dex+' · '+(p.coin||'No cross-chain match'))].join('  •  '))
  }
 }catch{
  set('phase','Offline')
  for(const id of ['seen','eligible','quotes','positive','trip','detail','time','chains'])set(id,'—')
  el('chains').replaceChildren()
  el('toggle').disabled=true
  set('note','Connection lost. Checking again soon.')
 }finally{busy=false}
}
el('toggle').onclick=()=>refresh(active?'stop':'start')
el('wallet').onclick=async()=>{
 if(!window.ethereum)return set('wallet','Wallet unavailable')
 try{
  const [address]=await window.ethereum.request({method:'eth_requestAccounts'})
  set('wallet',address.slice(0,6)+'…'+address.slice(-4))
 }catch{set('wallet','Connect wallet')}
}
window.ethereum?.on?.('accountsChanged',()=>set('wallet','Connect wallet'))
refresh()
setInterval(()=>refresh(),4000)
