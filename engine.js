const sizes=[0.1,0.2,0.3,0.333,0.4,0.5,0.6,0.7,0.8,0.9,1,2,3,4,5,6,7,8,9,10]
const key=s=>String(s).toLowerCase().replace(/[^a-z0-9]/g,'').replace(/v[0-9]+$/,'')
function reject(p,top){
 const d=key(p.dexId)
 if(!d||top.some(t=>d.startsWith(t)||t.startsWith(d)))return 'Leading exchange'
 const l=p.liquidity?.usd
 if(!(l>0&&l<=2000))return 'Liquidity missing or above $2,000'
 if(!(p.volume?.h24>=1000))return 'Volume below $1,000 or missing'
 if(!(p.marketCap>0&&p.marketCap<=1000000))return 'Market cap missing or above $1M'
 const change=p.priceChange?.h24
 if(!Number.isFinite(change)||Math.abs(change)>5)return 'Daily move missing or over 5%'
 if(!(Number(p.priceUsd)>0))return 'Price missing'
}
function screened(t){
 return t?.is_open_source==='1'&&['is_honeypot','is_proxy','is_mintable','is_blacklisted','cannot_sell_all','transfer_pausable','owner_change_balance','hidden_owner','slippage_modifiable','buy_tax','sell_tax'].every(k=>t[k]==='0')
}
function routes(pools){
 const out=[]
 for(const a of pools)for(const b of pools){
  if(a.coin&&a.coin===b.coin&&a.chain!==b.chain&&a.price<b.price)out.push([a,b])
 }
 return out.sort(([a,b],[c,d])=>d.price/c.price-b.price/a.price)
}
async function quote(a,b,size,get){
 const start=Date.now()
 let amount=String(Math.round(size*1e6)),gas=0
 const legs=[]
 for(const [x,y,from,to] of [[a,a,a.usdt,a.token],[a,b,a.token,b.token],[b,b,b.token,b.usdt],[b,a,b.usdt,a.usdt]]){
  const q=await get({fromChain:x.chain,toChain:y.chain,fromToken:from,toToken:to,fromAmount:amount,slippage:'0.003',fromAddress:'0x000000000000000000000000000000000000dEaD'})
  const {action:r,estimate:e}=q
  if(r?.fromChainId!==x.chain||r.toChainId!==y.chain||r.fromAmount!==amount||r.fromToken.address.toLowerCase()!==from||r.toToken.address.toLowerCase()!==to||!/^\d+$/.test(e.toAmountMin)||BigInt(e.toAmountMin)<=0n||!e.gasCosts?.length||!Array.isArray(e.feeCosts)||e.feeCosts.some(f=>!f.included))throw Error('Incomplete quote')
  for(const g of e.gasCosts){
   if(!g.amountUSD||!Number.isFinite(+g.amountUSD)||+g.amountUSD<0)throw Error('Unknown gas')
   gas+=+g.amountUSD
  }
  legs.push(q.tool)
  amount=e.toAmountMin
 }
 if(Date.now()-start>30000)throw Error('Stale estimate')
 return {path:a.name+' → '+b.name+' → '+a.name,coin:a.coin,size,gas,legs,net:Number(amount)/1e6-size-gas,time:Date.now()}
}
module.exports={sizes,key,reject,screened,routes,quote}
