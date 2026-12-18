const assert=require('node:assert/strict')
const {quote,reject,screened,sizes,routes}=require('./engine')
const networks=require('./seed.json')
assert(networks.every(([,id])=>![1,56,1151111081099710].includes(id)))
assert.equal(sizes.length,20)
assert(sizes.includes(.333)&&sizes.at(-1)===10)
const p={priceUsd:1,marketCap:1e6,liquidity:{usd:2000},priceChange:{h24:-5},volume:{h24:1000},dexId:'small'}
assert(!reject(p,['uni']))
for(const bad of [{marketCap:null},{marketCap:1000001},{liquidity:{usd:2001}},{priceChange:{}},{priceChange:{h24:5.01}},{volume:{h24:999}},{dexId:'uniswap'}])assert(reject({...p,...bad},['uniswap']))
assert(!screened({is_open_source:'1'}))
const a={chain:137,token:'a',usdt:'u',coin:'abc',price:2},b={...a,chain:10,price:3,token:'b',usdt:'v'}
assert.equal(routes([a,b]).length,1)
assert(!routes([a,{...b,coin:'other'}]).length)
assert(!routes([a,{...b,chain:a.chain}]).length)
async function test(){
 let legs=[]
 const mock=async r=>{
  legs.push([r.fromToken,r.toToken,r.fromAmount])
  return {action:{...r,fromChainId:r.fromChain,toChainId:r.toChain,fromToken:{address:r.fromToken},toToken:{address:r.toToken}},estimate:{feeCosts:[],gasCosts:[{amountUSD:'0.01'}],toAmountMin:String(+r.fromAmount+1000)}}
 }
 const q=await quote(a,b,.333,mock)
 assert.deepEqual(legs,[['u','a','333000'],['a','b','334000'],['b','v','335000'],['v','u','336000']])
 assert(Math.abs(q.net+.036)<1e-9)
 await assert.rejects(quote(a,b,1,async r=>{const q=await mock(r);delete q.estimate.gasCosts;return q}))
 console.log('Paper scan checks passed')
}
test().catch(e=>{console.error(e);process.exitCode=1})
