let session=null,armed=false,opening=false
const hex=n=>'0x'+BigInt(n).toString(16)
const limit=700000n
const wait=ms=>new Promise(resolve=>setTimeout(resolve,ms))
function check(ok,msg){if(!ok)throw Error(msg)}
function arm(value){
 armed=!!(value&&session&&!session.failed)
 el('arm').disabled=!reviewed||opening||busy||!!session?.failed
 show('arm',armed?'Pause automatic trades':session?'Resume session':'Authorize 5 xDAI session')
 show('balance',armed?'Trading enabled · session signer only':'Automatic trading off')
}
async function receipt(hash){
 for(let i=0;i<60;i++){
  const result=await get('https://rpc.gnosischain.com',{jsonrpc:'2.0',id:++seq,method:'eth_getTransactionReceipt',params:[hash]})
  const r=result.result
  if(r){
   check(r.status==='0x1'&&r.transactionHash.toLowerCase()===hash.toLowerCase(),'Transaction failed · '+hash)
   return r
  }
  await wait(2000)
 }
 throw Error('Receipt unresolved · do not retry · '+hash)
}
async function request(method,...params){
 check(window.ethereum,'Browser wallet missing')
 return window.ethereum.request({method,params})
}
async function verifyVault(to,owner,art){
 check(await rpc('eth_chainId')==='0x64','Wrong RPC chain')
 const [code,who]=await Promise.all([rpc('eth_getCode',to,'latest'),rpc('eth_call',{to,data:'0x8da5cb5b'},'latest')])
 check(code==='0x'+art.evm.deployedBytecode.object&&BigInt(who)===BigInt(owner),'Vault code or owner mismatch')
}
async function openSession(active){
 check(reviewed&&!session&&!opening,'Session unavailable')
 opening=true;arm(false)
 try{
  const art=await get('/artifact.json')
  const key=ethers.Wallet.createRandom()
  const [owner]=await request('eth_requestAccounts')
  check(await request('eth_chainId')==='0x64'&&active(),'Select Gnosis Chain and restart')
  const factory=new ethers.ContractFactory(art.abi,art.evm.bytecode.object)
  const {data}=await factory.getDeployTransaction(key.address,reviewedPools)
  const tx={from:owner,data,value:hex(5n*unit)}
  await request('eth_estimateGas',tx)
  check(active(),'Cancelled')
  const hash=await request('eth_sendTransaction',tx)
  show('receipt','Deployment pending · '+hash)
  localStorage.setItem('relay13-deploy',hash)
  const r=await receipt(hash)
  const to=r.contractAddress
  check(ethers.isAddress(to),'Missing vault address')
  localStorage.setItem('relay13-vault',to)
  el('vault').value=to
  await verifyVault(to,owner,art)
  check(BigInt(await rpc('eth_call',{to,data:'0x570ca735'},'latest'))===BigInt(key.address),'Operator mismatch')
  session={key,to,owner,art}
  show('receipt','Session vault · '+to)
 }finally{opening=false;arm(!!session&&active())}
}
async function issue(row,snap,active){
 const {key,to,owner,art}=session
 check(row.route.every(p=>reviewedPools.includes(p.id)),'Unapproved pool')
 await verifyVault(to,owner,art)
 const address=key.address
 const [price,bal,nonce,pending]=await Promise.all([rpc('eth_gasPrice'),rpc('eth_getBalance',address,'latest'),rpc('eth_getTransactionCount',address,'latest'),rpc('eth_getTransactionCount',address,'pending')])
 const rate=(BigInt(price)>snap.gas?BigInt(price):snap.gas)*13n/10n+1n
 check(nonce===pending&&rate<=10000000000n&&BigInt(bal)>=rate*limit,'Gas reserve, price or pending transaction limit')
 const floor=row.start+unit/200n+row.start/1000n+limit*rate
 check(row.start<=499n*unit/100n&&row.out>=floor,'Insufficient margin')
 const abi=new ethers.Interface(art.abi)
 const data=abi.encodeFunctionData('execute',[row.route.map(p=>p.id),row.start,snap.block+3,rate])
 const tx={from:address,to,data,gas:hex(limit),gasPrice:hex(rate)}
 const [out,gas]=await Promise.all([rpc('eth_call',tx,'latest'),rpc('eth_estimateGas',tx)])
 check(BigInt(out)>=floor&&BigInt(gas)*11n<=limit*10n,'Simulation failed')
 const raw=await key.signTransaction({chainId:100,type:0,to,data,gasPrice:rate,gasLimit:limit,nonce:Number(nonce),value:0n})
 const head=Number(await rpc('eth_blockNumber'))
 check(active()&&head>=snap.block&&head<snap.block+3&&Date.now()-snap.time<15000,'Expired or paused')
 const hash=ethers.keccak256(raw)
 show('receipt','Submitting · '+hash)
 session.last=hash
 check(await rpc('eth_sendRawTransaction',raw)===hash,'Submission uncertain · '+hash)
 const r=await receipt(hash)
 const logs=r.logs.filter(l=>l.address.toLowerCase()===to.toLowerCase()).map(l=>abi.parseLog(l))
 const settled=logs.find(l=>l?.name==='Settled')
 check(settled&&settled.args.input===row.start&&settled.args.output>=floor,'Verify receipt · '+hash)
 const gain=settled.args.output-row.start
 const fee=BigInt(r.gasUsed)*BigInt(r.effectiveGasPrice)
 show('receipt','Paid owner '+usd(gain)+' xDAI · net '+usd(gain-fee)+' · '+hash)
 session.last=null
 return {gain,fee}
}
async function withdraw(){
 arm(false)
 const to=el('vault').value.trim()
 check(ethers.isAddress(to),'Check vault address')
 const [from]=await request('eth_requestAccounts')
 check(await request('eth_chainId')==='0x64','Select Gnosis Chain')
 await verifyVault(to,from,await get('/artifact.json'))
 const hash=await request('eth_sendTransaction',{from,to,data:'0x3ccfd60b'})
 await receipt(hash)
 show('receipt','Closed · principal withdrawn · '+hash)
 if(session?.to.toLowerCase()===to.toLowerCase()){
  session.failed=true
  const key=session.key
  const bal=BigInt(await rpc('eth_getBalance',key.address,'latest'))
  const gasPrice=BigInt(await rpc('eth_gasPrice'))*2n+1n
  if(bal>gasPrice*21000n&&await rpc('eth_getCode',from,'latest')==='0x'){
   const nonce=Number(await rpc('eth_getTransactionCount',key.address,'pending'))
   const raw=await key.signTransaction({chainId:100,type:0,to:from,gasLimit:21000n,gasPrice,nonce,value:bal-gasPrice*21000n})
   await receipt(await rpc('eth_sendRawTransaction',raw))
   show('receipt','Closed · principal and remaining gas returned · '+hash)
  }
 }
}
