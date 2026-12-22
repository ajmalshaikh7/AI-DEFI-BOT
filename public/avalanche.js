'use strict'
;(()=>{
const id=n=>document.getElementById(n),put=(n,s)=>{id(n).textContent=s}
const check=(ok,msg)=>{if(!ok)throw Error(msg)}
const chain=43114,network='0xa86a',url='https://api.avax.network/ext/bc/C/rpc'
const usdc=window.AreionRules.USDC[chain]
const addresses={
 pangolin:'0xe54ca86531e17ef3616d22ca28b0d458b6c89106',
 traderjoe:'0x60ae616a2155ee3d9a68541ba4544862310933d4'
}
const factories=['0xefa94de7a4656d787667c749f7e1223d71e9fd88','0x9ad6c38be94206ca50bb0d90783181662f0cfa10']
const codeHashes=[
 '0xee83a8a33d8ff52d4e5309770d226c1f68d90b223e65f1038c3e561d1c7ae1cb',
 '0xff90be8179636ab85a13a2204f44673bb2261f95657baeae4bcb37b021e1d2af',
 '0xdf0a0e9b068d209812cd4357d5a6d1a01bb60a8e51de052693f64b353f368d51',
 '0x27281f857afcb1b016cbf7d6938acb0bb8097729e381aa383432b3171b532d24'
]
const delay=ms=>new Promise(r=>setTimeout(r,ms))
const min=(a,b)=>a<b?a:b
let seq=0
async function rpc(method,params=[]){
 const requestId=++seq
 const r=await fetch(url,{method:'POST',body:JSON.stringify({jsonrpc:'2.0',method,params,id:requestId}),
  headers:{'Content-Type':'application/json'},signal:AbortSignal.timeout(9000),cache:'no-store',redirect:'error'})
 check(r.ok,'Avalanche RPC unavailable')
 const reply=await r.json()
 check(reply.id===requestId&&!reply.error&&reply.result!=null,reply.error?.message||'Invalid Avalanche response')
 return reply.result
}
async function head(){
 const [cid,b]=await Promise.all([rpc('eth_chainId'),rpc('eth_getBlockByNumber',['latest',false])])
 const age=Date.now()-Number(b.timestamp)*1000
 check(Number(cid)===chain&&age>=-3000&&age<15000&&BigInt(b.baseFeePerGas)>0n,'Wrong network or stale Avalanche block')
 return b
}
const storageKey=owner=>'areion:43114:'+owner.toLowerCase()
async function gasKey(owner,create=false){
 // Only a limited gas account lives here. This is local browser storage, not
 // protection against a compromised origin. Never request the owner's key.
 const open=indexedDB.open('areion-gas',1)
 open.onupgradeneeded=()=>open.result.createObjectStore('keys')
 const db=await new Promise((resolve,reject)=>{open.onsuccess=()=>resolve(open.result);open.onerror=()=>reject(open.error)})
 function access(value){
  return new Promise((resolve,reject)=>{
   const tx=db.transaction('keys',value?'readwrite':'readonly')
   const store=tx.objectStore('keys')
   const k=storageKey(owner)
   const req=value?store.add(value,k):store.get(k)
   tx.oncomplete=()=>resolve(req.result)
   tx.onabort=()=>reject(Error('Gas account storage failed'))
  })
 }
 try{
  let record=await access()
  if(!record&&create){
   const key=await crypto.subtle.generateKey({name:'AES-GCM',length:256},false,['encrypt','decrypt'])
   const iv=crypto.getRandomValues(new Uint8Array(12))
   const bytes=crypto.getRandomValues(new Uint8Array(32))
   const data=await crypto.subtle.encrypt({name:'AES-GCM',iv},key,bytes)
   bytes.fill(0)
   await access({iv,key,data})
   record=await access()
  }
  if(!record)return null
  const raw=await crypto.subtle.decrypt({name:'AES-GCM',iv:record.iv},record.key,record.data)
  try{return new ethers.Wallet(ethers.hexlify(new Uint8Array(raw)))}finally{new Uint8Array(raw).fill(0)}
 }finally{db.close()}
}
let artifact
async function build(owner){
 if(!artifact){
  const res=await fetch('/avalanche.json',{cache:'no-store'})
  check(res.ok,'Missing contract artifact')
  artifact=await res.json()
 }
 const {abi,bytecode,offset,size,variables}=artifact
 check(ethers.keccak256(bytecode)==='0x1755532d8804fa2720ce4413f3e1d2c50637c6298c00483c1ec91af60fe906bb','Executor build mismatch')
 const bytes=ethers.getBytes('0x'+bytecode.slice(offset,offset+size))
 for(const {variable,refs} of variables){
  const value=ethers.getBytes(ethers.zeroPadValue(variable==='usdc'?usdc:owner,32))
  for(const r of refs)bytes.set(value,r.start)
 }
 const api=new ethers.Interface(abi)
 return {api,hash:ethers.keccak256(bytes),data:bytecode+api.encodeDeploy([usdc,owner]).slice(2)}
}
async function read(api,to,name,args=[],tag='latest'){
 const data=api.encodeFunctionData(name,args)
 const result=await rpc('eth_call',[{to,data},tag])
 return api.decodeFunctionResult(name,result)
}
async function venues(tag){
 const decimals=await rpc('eth_call',[{to:usdc,data:'0x313ce567'},tag])
 check(decimals===ethers.zeroPadValue('0x06',32),'Unexpected USDC decimals')
 const targets=Object.values(addresses)
 const all=[...targets,...factories]
 await Promise.all(all.map(async (a,i)=>{
  const code=await rpc('eth_getCode',[a,tag])
  check(ethers.keccak256(code)===codeHashes[i],'Venue code mismatch. Trading blocked.')
  if(i<2){
   const f=await rpc('eth_call',[{to:a,data:'0xc45a0155'},tag])
   check(f.toLowerCase()===ethers.zeroPadValue(factories[i],32),'Router factory mismatch')
  }
 }))
}
function limits(){
 const f=id('limits')
 check(f.checkValidity(),'Correct the run limits')
 const v=Object.fromEntries(new FormData(f))
 const count=Number(v.attempts),minutes=Number(v.minutes)
 const cap=ethers.parseUnits(v.cap,9),budget=ethers.parseEther(v.budget)
 const floor=ethers.parseUnits(v.floor,6),setup=ethers.parseEther(v.setup)
 check(count>=1&&count<=20&&Number.isInteger(count)&&Number.isInteger(minutes)&&minutes>=1&&minutes<=60&&
  cap>0n&&cap<=100000000000n&&budget>0n&&budget<=50000000000000000n&&floor>=20000n&&floor<=10000000n&&
  setup>0n&&setup<=200000000000000000n,'Limits outside allowed range')
 return {floor,cap,budget,count,minutes,setup}
}
function gasFees(b,c){
 const base=BigInt(b.baseFeePerGas)
 const tip=min(c.cap/50n,10000000n)
 check(base+tip<=c.cap,'Network gas exceeds your configured fee cap')
 return {price:min(c.cap,(base*120n+99n)/100n+tip),tip}
}
async function mined(hash,owner,category){
 for(let i=0;i<45;i++){
  const receipt=await rpc('eth_getTransactionReceipt',[hash]).catch(e=>{
   if(e.message==='Invalid Avalanche response')return null
   throw e
  })
  if(receipt){
   check(receipt.transactionHash.toLowerCase()===hash.toLowerCase()&&['0x0','0x1'].includes(receipt.status),'Transaction failed. Check the receipt before retrying.')
   const b=await rpc('eth_getBlockByNumber',[receipt.blockNumber,false])
   check(b.hash===receipt.blockHash,'Transaction block changed')
   const fee=BigInt(receipt.gasUsed)*BigInt(receipt.effectiveGasPrice)
   const failed=Number(receipt.status)===0
   const key=storageKey(owner)+':fees'
   const totals=JSON.parse(localStorage.getItem(key)||'{}')
   const name=category+(failed?' failed':'')
   totals[name]=String(BigInt(totals[name]||0)+fee)
   localStorage.setItem(key,JSON.stringify(totals))
   put('feeTotals',Object.entries(totals).map(([k,v])=>k+' '+ethers.formatEther(v)+' AVAX').join(' · '))
   check(!failed,'Transaction failed. Gas paid '+ethers.formatEther(fee)+' AVAX. Check receipt.')
   return receipt
  }
  await delay(1600)
 }
 throw Error('Receipt pending. Check the transaction hash before retrying.')
}
async function identity(user){
 const request=method=>user.provider.request({method})
 const [accounts,cid]=await Promise.all([request('eth_accounts'),request('eth_chainId')])
 check(Number(cid)===chain&&accounts[0]?.toLowerCase()===user.address.toLowerCase(),'Reconnect the owner on Avalanche C-Chain')
}
const gasBalance=a=>rpc('eth_getBalance',[a,'latest']).then(BigInt)
async function inspect(user,address){
 const [b,compiled]=await Promise.all([head(),build(user.address),identity(user)])
 const {api,hash}=compiled
 const token=new ethers.Interface(['function balanceOf(address) view returns(uint256)','function transfer(address,uint256) returns(bool)'])
 const [code,[owner],p,[balance],walletCode]=await Promise.all([
  rpc('eth_getCode',[address,b.number]),read(api,address,'owner',[],b.number),
  read(api,address,'executionPolicy',[],b.number),read(token,usdc,'balanceOf',[address],b.number),
  user.provider.request({method:'eth_getCode',params:[address,'latest']})])
 check(ethers.keccak256(code)===hash&&ethers.keccak256(walletCode)===hash&&owner.toLowerCase()===user.address.toLowerCase()&&
  p[0].toLowerCase()===usdc,'Wrong executor build, network, USDC or owner')
 return {api,address,token,balance,policy:p,hash,b}
}
window.AvalancheApp=(wallet,scanner)=>{
 const form=id('limits'),addr=id('executorAddress')
 let run=null,epoch=0,busy=false,trading=false,setupSpent=0n
 const say=s=>put('runInfo',s)
 const txHash=(label,h)=>put('receipt',label+' · '+h)
 const state=s=>put('runState',s)
 const show=e=>say(String(e?.shortMessage||e?.message||e).slice(0,240))
 const status=()=>run!==null
 const stop=message=>{
  epoch++
  run=null
  state('Trading off')
  put('mode','USDC ONLY · SIMULATION')
  say(message+'. No new submissions. An already submitted transaction can still settle.')
 }
 const actionIds=['deployRun','verifyRun','fundRun','armRun','closeRun','sweepRun']
 if(!window.ethers||!window.AreionExact||!window.isSecureContext||!navigator.locks){
  for(const n of actionIds)id(n).disabled=true
  say('Trading unavailable. Open the complete app over HTTPS or localhost with a compatible wallet browser.')
  form.onsubmit=e=>e.preventDefault()
  return {isActive:status,stop:()=>{},update:()=>{},connected:()=>{}}
 }
 try{
  const v=JSON.parse(localStorage.getItem('areion:runLimits')||'{}')
  for(const input of form.querySelectorAll('input'))if(Object.hasOwn(v,input.name))input.value=v[input.name]
 }catch{}
 form.oninput=()=>{stop('Limits changed');put('limitsMessage','Unsaved limits')}
 form.onreset=()=>{stop('Defaults restored');put('limitsMessage','Save to keep defaults')}
 form.onsubmit=e=>{
  e.preventDefault()
  try{
   const v=limits()
   stop('Limits saved')
   localStorage.setItem('areion:runLimits',JSON.stringify(Object.fromEntries(new FormData(form))))
   put('limitsMessage','Up to '+v.count+' attempts in '+v.minutes+' minutes')
  }catch(err){show(err)}
 }
 addr.oninput=()=>stop('Executor changed')
 function connected(){
  const u=wallet()
  stop('Wallet connected')
  const key=storageKey(u.address)
  const totals=JSON.parse(localStorage.getItem(key+':fees')||'{}')
  put('feeTotals',Object.entries(totals).map(([k,v])=>k+' '+ethers.formatEther(v)+' AVAX').join(' · '))
  addr.value=localStorage.getItem(key+':executor')||''
  setupSpent=BigInt(localStorage.getItem(key+':setup')||'0')
  put('gasAccount','')
  put('runDetails','Setup fees reserved on this device · '+ethers.formatEther(setupSpent)+' AVAX')
  if(u.chain!==chain)return say('Switch to Avalanche C-Chain and reconnect to enable capped runs.')
  say('Open Avalanche settings to verify or deploy your executor and approve a capped run.')
 }
 async function setup(user,tx,settings,tag,version){
  const b=await head()
  const {price,tip}=gasFees(b,settings)
  const request={from:user.address,chainId:network,value:'0x0',...tx,type:'0x2',maxFeePerGas:ethers.toQuantity(price),maxPriorityFeePerGas:ethers.toQuantity(tip)}
  const units=BigInt(await rpc('eth_estimateGas',[request,b.number]))
  const gas=(units*120n+99n)/100n
  const max=gas*price
  check(units>=21000n&&gas<=4000000n,'Unexpected setup gas estimate')
  const emergency=tag==='Close and withdraw'
  check(emergency||setupSpent+max<=settings.setup,'Setup gas budget reached. Review the limit before authorizing more.')
  request.gas=ethers.toQuantity(gas)
  const output=await rpc('eth_call',[request,b.number])
  if(!tx.to)check(ethers.keccak256(output)===(await build(user.address)).hash,'Deployment simulation returned unexpected code')
  if(tx.to===usdc)check(BigInt(output)===1n,'USDC transfer rejected')
  await identity(user)
  if(!emergency){
   const gate=await serverRun()
   check(gate.tradingEnabled===true&&(!tx.value||gate.running&&gate.scanId===scanner()?.scanId),'Wallet setup disabled or scan changed')
  }
  check(user===wallet()&&epoch===version,'Request cancelled')
  say(tag+' · Check your wallet. Gas allowance '+ethers.formatEther(max)+' AVAX. Value '+ethers.formatEther(request.value)+' AVAX.')
  const hash=await user.provider.request({method:'eth_sendTransaction',params:[request]})
  txHash(tag,hash)
  const key=storageKey(user.address)+':setup'
  const before=setupSpent
  if(!emergency){setupSpent+=max;localStorage.setItem(key,String(setupSpent))}
  const receipt=await mined(hash,user.address,emergency?'Recovery':'Setup')
  const sent=await rpc('eth_getTransactionByHash',[hash])
  check(sent.from.toLowerCase()===user.address.toLowerCase()&&(sent.to||'').toLowerCase()===(tx.to||'').toLowerCase()&&
   sent.input.toLowerCase()===request.data.toLowerCase()&&BigInt(sent.value)===BigInt(request.value),'Wallet changed transaction')
  if(!emergency){
   const actual=BigInt(receipt.gasUsed)*BigInt(receipt.effectiveGasPrice)
   localStorage.setItem(key,String(before+actual))
   if(user===wallet())setupSpent=before+actual
   check(actual<=max&&BigInt(sent.maxFeePerGas)<=settings.cap,'Wallet changed fees. Review transaction.')
  }
  return receipt
 }
 async function gasAccount(u,create){
  const signer=await gasKey(u.address,create)
  check(signer,'No local gas account for this wallet')
  const balance=await gasBalance(signer.address)
  put('gasAccount','Gas account '+signer.address+' · '+ethers.formatEther(balance)+' AVAX')
  return {signer,balance}
 }
 async function act(kind){
  const u=wallet()
  check(u&&u.chain===chain,'Connect the owner wallet on Avalanche C-Chain')
  check(!busy&&!trading,'Wait for the current wallet operation to finish')
  stop('Preparing wallet request')
  const version=epoch
  const c=limits()
  setupSpent=BigInt(localStorage.getItem(storageKey(u.address)+':setup')||'0')
  busy=true
  for(const n of actionIds)id(n).disabled=true
  try{
   if(restricted.includes(kind))check((await serverRun()).tradingEnabled===true,'Trading disabled on this server')
   await identity(u)
   if(kind==='sweepRun'){
    const {signer,balance}=await gasAccount(u,false)
    const {price}=gasFees(await head(),c)
    const fee=price*21000n
    check(balance>fee,'Not enough AVAX to cover a return transfer')
    const [pending,confirmed]=await Promise.all(['pending','latest'].map(t=>rpc('eth_getTransactionCount',[signer.address,t])))
    check(pending===confirmed,'Wait for the previous transaction before recovering gas')
    check(await rpc('eth_getCode',[u.address,'latest'])==='0x','Return transfer requires a regular owner account')
    const nonce=pending
    const raw=await signer.signTransaction({chainId:chain,type:0,nonce:Number(nonce),gasPrice:price,gasLimit:21000n,to:u.address,value:balance-fee})
    check(version===epoch&&wallet()===u,'Cancelled')
    const hash=await rpc('eth_sendRawTransaction',[raw])
    txHash('Return AVAX',hash)
    await mined(hash,u.address,'Recovery')
    await gasAccount(u,false)
    return say('Unused AVAX returned to owner.')
   }
   if(kind==='deployRun'){
    check(!addr.value.trim(),'Verify the existing executor first. Clear the field only to deploy another.')
    const b=await head()
    await venues(b.number)
    const contract=await build(u.address)
    const receipt=await setup(u,{data:contract.data},c,'Deploy executor',version)
    const deployed=ethers.getAddress(receipt.contractAddress)
    localStorage.setItem(storageKey(u.address)+':executor',deployed)
    check(u===wallet()&&version===epoch,'Deployment finished. Reconnect to verify.')
    addr.value=deployed
   }
   const address=ethers.getAddress(addr.value.trim())
   let x=await inspect(u,address)
   check(u===wallet()&&epoch===version,'Cancelled')
   localStorage.setItem(storageKey(u.address)+':executor',address)
   const update=()=>put('runDetails',address+' · '+ethers.formatUnits(x.balance,6)+' USDC · '+(x.policy[2]?'Paused':'Check run window')+' · Setup fees '+ethers.formatEther(setupSpent)+' AVAX')
   update()
   if(kind==='closeRun'){
    await setup(u,{to:address,data:x.api.encodeFunctionData('closeRun')},c,'Close and withdraw',version)
    x=await inspect(u,address);update()
    check(x.policy[2]&&x.balance===0n,'Closure could not be verified')
    return say('Executor paused. USDC returned to the owner.')
   }
   if(kind==='fundRun'){
    check(x.balance<10000000n,'Executor already holds at least 10 USDC')
    await venues(x.b.number)
    const amount=10000000n-x.balance
    await setup(u,{to:usdc,data:x.token.encodeFunctionData('transfer',[address,amount])},c,'Deposit '+ethers.formatUnits(amount,6)+' USDC',version)
    x=await inspect(u,address);update()
    check(x.balance>=10000000n,'USDC deposit not verified')
    return say('USDC deposit verified. No standing wallet allowance.')
   }
   if(kind!=='armRun')return say('Executor code, native USDC and ownership verified.')
   const scan=scanner()
   check(scan?.running&&scan.scanId,'Start scanning before approving a run')
   check(scan.feePrices?.chain===chain&&scan.feePrices.usdc===usdc&&scan.feePrices.time<=Date.now()&&
     scan.feePrices.time+90000>Date.now()&&Number(scan.feePrices.nativeUsd)>0&&Number(scan.feePrices.usdcUsd)>0,
     'Waiting for fresh AVAX and USDC reference prices. No gas was transferred.')
   check(x.balance>=10000000n,'Fund the executor with 10 native USDC first')
   await venues(x.b.number)
   const {signer,balance}=await gasAccount(u,true)
   const nonces=await Promise.all(['pending','latest'].map(t=>rpc('eth_getTransactionCount',[signer.address,t])))
   check(nonces[0]===nonces[1],'Wait for pending transactions before starting another run')
   const until=Number((await head()).timestamp)+c.minutes*60
   const data=x.api.encodeFunctionData('startRun',[signer.address,c.cap,1000n,c.floor,until,c.count,Object.values(addresses),factories])
   const funding=balance<c.budget?c.budget-balance:0n
   check(c.budget>=c.cap*210000n,'Budget too small at this fee cap')
   const checkRun=await serverRun()
   check(checkRun.running&&checkRun.scanId===scan.scanId,'Scan changed. Start again.')
   await setup(u,{to:address,data,value:ethers.toQuantity(funding)},c,'Approve '+c.count+' attempts for '+c.minutes+' minutes',version)
   x=await inspect(u,address);update()
   const [end,left,floor]=await Promise.all(['runUntil','remaining','runFloor'].map(n=>read(x.api,address,n,[],x.b.number).then(v=>v[0])))
   check(!x.policy[2]&&x.policy[1]===signer.address&&x.policy[3]===c.cap&&x.policy[4]===1000n&&
     Number(end)===until&&Number(left)===c.count&&floor===c.floor,'Session authorization mismatch')
   const current=await serverRun()
   check(current.running&&current.scanId===scan.scanId&&version===epoch&&wallet()===u&&Date.now()<until*1000,'Run cancelled or expired. No trades started.')
   run={u,signer,c,until,scanId:scan.scanId,version,attempts:0,spent:0n,updated:0,
    results:new Map(),cfg:{executor:address.toLowerCase(),executorCodeHash:x.hash,operator:signer.address.toLowerCase(),routers:addresses,netFloor:c.floor,maxFee:c.cap},
    api:x.api}
   state('Live · Avalanche')
   put('mode','WALLET CHAIN · USDC ONLY · LIVE SESSION')
   say('Approved. Waiting for a fresh profitable USDC route.')
  }finally{busy=false;refreshControls()}
 }
 const restricted=['deployRun','fundRun','armRun']
 function refreshControls(){
  for(const n of actionIds)id(n).disabled=restricted.includes(n)
  serverRun().then(gate=>{
   put('gateInfo',gate.tradingEnabled===true?'Wallet approval required':'Trading disabled · Verification and recovery available')
   if(!busy&&gate.tradingEnabled===true)for(const n of restricted)id(n).disabled=false
  }).catch(()=>{})
 }
 refreshControls()
 async function serverRun(){
  const r=await fetch('/run',{cache:'no-store',signal:AbortSignal.timeout(3500)})
  check(r.ok,'Scanner unavailable')
  return r.json()
 }
 function valid(s){
  return run===s&&epoch===s.version&&wallet()===s.u&&scanner()?.running&&scanner().scanId===s.scanId&&Date.now()<s.until*1000
 }
 function limitReached(s){
  return s.attempts>=s.c.count||s.spent>=s.c.budget
 }
 async function submit(s,d){
  if(!valid(s)||limitReached(s))return
  const b=await head()
  const {tip}=gasFees(b,s.c)
  const [funds,latest,nonce,remaining,operator,expires]=await Promise.all([
   gasBalance(s.signer.address),rpc('eth_getTransactionCount',[s.signer.address,'latest']),
   rpc('eth_getTransactionCount',[s.signer.address,'pending']),
   read(s.api,s.cfg.executor,'remaining'),read(s.api,s.cfg.executor,'operator'),read(s.api,s.cfg.executor,'runUntil'),identity(s.u),venues(b.number)])
  check(latest===nonce,'A previous transaction is pending')
  check(Number(expires[0])===s.until&&operator[0]===s.signer.address&&Number(remaining[0])===s.c.count-s.attempts,'Run changed on-chain')
  const fundsLeft=min(funds,s.c.budget-s.spent)
  const maxGas=min(1000000n,fundsLeft/s.c.cap)
  check(maxGas>=210000n,'Gas budget reached')
  const cfg={...s.cfg,tip,maxGas}
  for(const q of d.walletRoutes.slice(0,3)){
   if(!valid(s)||q.chain!==chain||!(q.net>0))continue
   let tx,threshold
   const sim=await AreionExact.simulate(q,cfg,rpc,d.feePrices,(data,amount)=>{tx=data;threshold=amount})
   if(!valid(s))return
   s.results.set(q.time+':'+q.pools.join(':'),sim)
   if(s.results.size>24)s.results.delete(s.results.keys().next().value)
   q.simulation=sim
   if(sim.status!=='passed')return stop('Simulation rejected · '+sim.reason)
   const worst=BigInt(tx.gas)*BigInt(tx.maxFeePerGas)
   check(worst<=fundsLeft&&threshold>=s.c.floor+1000n,'Trade exceeds budget')
   const unsigned={type:2,chainId:chain,to:tx.to,nonce:Number(nonce),gasLimit:BigInt(tx.gas),
    maxFeePerGas:BigInt(tx.maxFeePerGas),maxPriorityFeePerGas:BigInt(tx.maxPriorityFeePerGas),value:0n,data:tx.data}
   const raw=await s.signer.signTransaction(unsigned)
   const expected=ethers.keccak256(raw)
   // The last RPC check uses the signed payload fields. No awaited work is
   // permitted between the cancellation check and initiating the broadcast.
   const last=await head()
   const tag=last.number
   const [fresh,code,[owner],[left],[floor],[until],policy,pendingNonce,prior]=await Promise.all([
    rpc('eth_call',[tx,tag]),rpc('eth_getCode',[tx.to,tag]),
    ...['owner','remaining','runFloor','runUntil','executionPolicy'].map(n=>read(s.api,tx.to,n,[],tag)),
    rpc('eth_getTransactionCount',[s.signer.address,'pending']),
    rpc('eth_getBlockByNumber',[ethers.toQuantity(sim.block),false]),identity(s.u),venues(tag)])
   check(prior.hash===sim.blockHash&&pendingNonce===nonce&&ethers.keccak256(code)===s.cfg.executorCodeHash&&
    owner.toLowerCase()===s.u.address.toLowerCase()&&Number(left)===s.c.count-s.attempts&&floor===s.c.floor&&
    Number(until)===s.until&&policy[0].toLowerCase()===usdc&&policy[1]===s.signer.address&&!policy[2]&&
    policy[3]===s.c.cap&&policy[4]===1000n,'Changed block, executor or session')
   const [latestBlock,scan]=await Promise.all([head(),serverRun()])
   check(scan.tradingEnabled===true&&last.hash&&last.hash===latestBlock.hash,'Trading disabled or head changed')
   const decoded=AreionExact.executor.decodeFunctionResult('executeRoute',fresh)
   check(decoded[0]>=threshold&&BigInt(last.baseFeePerGas)+tip<=BigInt(tx.maxFeePerGas),'Changed gas or profit')
   check(Number(last.number)>=sim.block&&Date.now()<sim.expiresAt&&Number(last.timestamp)<s.until,'Simulation expired')
   check(scan.running&&scan.scanId===s.scanId&&valid(s)&&!limitReached(s),'Scan stopped')
   s.attempts++;s.spent+=worst
   const pending=rpc('eth_sendRawTransaction',[raw])
   txHash('Submitted attempt '+s.attempts,expected)
   const hash=await pending
   check(hash.toLowerCase()===expected,'Unconfirmed transaction hash')
   const receipt=await mined(hash,s.u.address,'Trading')
   const event=receipt.logs.filter(l=>l.address.toLowerCase()===tx.to)
     .map(l=>s.api.parseLog(l)).find(e=>e?.name==='RouteExecuted')
   const fee=BigInt(receipt.gasUsed)*BigInt(receipt.effectiveGasPrice)
   check(fee<=worst&&event&&event.args.operator===s.signer.address&&event.args.grossProfit>=threshold&&
     event.args.amountIn===10000000n,'Receipt did not match the intended route')
   s.spent-=worst-fee
   txHash('Confirmed · +'+ethers.formatUnits(event.args.grossProfit,6)+' USDC gross · '+ethers.formatEther(fee)+' AVAX gas',hash)
   if(valid(s)){
    if(limitReached(s))stop('Run limit reached')
    else say(s.attempts+' of '+s.c.count+' attempts · '+ethers.formatEther(s.spent)+' AVAX spent')
   }
   return
  }
 }
 function update(d){
  const s=run
  if(!s)return
  if(!valid(s)||limitReached(s))return stop('Scan stopped, expired or changed')
  for(const q of d.walletRoutes||[]){
   const prev=s.results.get(q.time+':'+q.pools.join(':'))
   q.simulation=prev&&prev.expiresAt>Date.now()?prev:{status:'not-tested',reason:'Awaiting an exact wallet simulation'}
   const at=d.routes.findIndex(r=>r.chain===chain&&r.pools.join(':')===q.pools.join(':'))
   if(at===-1)d.routes.unshift(q)
   else d.routes[at]=q
  }
  if(trading||busy||!d.updated||s.updated>=d.updated||!d.walletRoutes?.length)return
  s.updated=d.updated
  trading=true
  navigator.locks.request(storageKey(s.u.address),{ifAvailable:true},async lock=>{
   check(lock,'Another wallet operation is in progress')
   await submit(s,d)
  }).catch(e=>{
   if(run===s)stop(String(e?.message||e).slice(0,160))
  }).finally(()=>{trading=false})
 }
 for(const action of actionIds)id(action).onclick=()=>{
  const owner=wallet()?.address
  if(!owner)return say('Connect an Avalanche wallet first.')
  navigator.locks.request(storageKey(owner),{ifAvailable:true},async lock=>{
   check(lock,'Another wallet operation is in progress')
   await act(action)
  }).catch(show)
 }
 window.addEventListener('pagehide',()=>stop('Tab closed'))
 return {isActive:status,stop,connected,update}
}
})()
