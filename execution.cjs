'use strict'
const fs = require('node:fs')
const {
  Interface, Transaction, ZeroAddress, getAddress, keccak256, parseUnits,
  solidityPacked, toQuantity
} = require('ethers')
const {USDC, INPUT, MIN_LIQUIDITY, NET_FLOOR} = require('./engine')

const executor = new Interface([
  'function executeRoute((address target,bytes data)[] calls,uint256 amountIn,uint256 minProfit,uint256 deadline) returns(uint256 profit)',
  'function executionPolicy() view returns(address usdc,address operator,bool paused,uint64 maxGasPriceWei,uint24 minGasReserve)'
])
const router = new Interface(['function swapExactTokensForTokens(uint256,uint256,address[],address,uint256) returns(uint256[])'])
const oracle = new Interface(['function getL1FeeUpperBound(uint256) view returns(uint256)', 'function getOperatorFee(uint256) view returns(uint256)'])
const BASE_ORACLE = '0x420000000000000000000000000000000000000F'
const TARGETS = new Set([42161, 8453, 146])
const AMOUNT = parseUnits(String(INPUT), 6)
const FLOOR = parseUnits(String(NET_FLOOR), 6)
const POOL_TTL = 30_000, PRICE_TTL = 90_000, BLOCK_TTL = 15_000
const hash32 = /^0x[0-9a-f]{64}$/i
const ceilDiv = (a,b) => (a + b - 1n) / b
const min = (a,b) => a < b ? a : b
const max = (a,b) => a > b ? a : b
const blocked = reason => ({status:'blocked', reason})
function addr(value) {
  const a = getAddress(value).toLowerCase()
  if (a === ZeroAddress) throw Error('Zero address')
  return a
}
function integer(value) {
  if (typeof value !== 'string' || !/^(0|[1-9][0-9]{0,19})$/.test(value)) throw Error('Use unsigned decimal strings for fee limits')
  return BigInt(value)
}
function configForChain(id, c) {
  if (!TARGETS.has(id) || !c || !c.routers || typeof c.routers !== 'object' || Array.isArray(c.routers) ||
      !Object.keys(c.routers).length || !hash32.test(c.executorCodeHash)) throw Error('Invalid executor configuration')
  const maxFee = integer(c.maxFeePerGasWei)
  const tip = integer(c.maxPriorityFeePerGasWei)
  const maxGas = integer(c.maxGasLimit)
  if (!maxFee || maxFee >= (1n << 64n) || tip > maxFee || maxGas < 21_000n || maxGas > 3_000_000n)
    throw Error('Invalid fee cap')
  const routers = Object.fromEntries(Object.entries(c.routers).map(([dex,r]) => [dex,addr(r)]))
  return {executor:addr(c.executor), executorCodeHash:c.executorCodeHash.toLowerCase(),
    operator:addr(c.operator), routers, maxFee, tip, maxGas}
}
function loadExecutionConfig(file = process.env.EXECUTOR_CONFIG) {
  if (!file) return {}
  const raw = JSON.parse(fs.readFileSync(file,'utf8')), config = {}
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw Error('Invalid executor configuration')
  for (const [id,c] of Object.entries(raw)) {
    if (!TARGETS.has(Number(id)) || String(Number(id)) !== id) throw Error('Invalid executor chain')
    try { config[id] = configForChain(Number(id),c) }
    catch { config[id] = {error:'Invalid fee policy, code hash or router configuration on this chain'} }
  }
  return config
}
function buildCalls(q, c) {
  if (!TARGETS.has(q.chain) || q.token !== USDC[q.chain] || q.input !== INPUT || !Array.isArray(q.legs) ||
      q.legs.length !== q.hops || q.hops < 3 || q.hops > 5 || q.pools?.length !== q.hops)
    throw Error('Expected one native USDC cycle at the fixed input')
  let expected = q.token
  const pools = new Set(), tokens = new Set([expected])
  return q.legs.map((leg,i) => {
    const pool = addr(leg.pool), a = addr(leg.tokenIn), b = addr(leg.tokenOut)
    if (leg.chain !== q.chain || a !== expected || a === b || pools.has(pool) || addr(q.pools[i]) !== pool ||
        !Number.isFinite(leg.liquidityUsd) || leg.liquidityUsd < MIN_LIQUIDITY) throw Error('Mismatched or illiquid route leg')
    if (i === q.hops-1 ? b !== q.token : tokens.has(b)) throw Error('Invalid USDC exit or repeated token')
    if (typeof leg.dexId !== 'string' || !Object.hasOwn(c.routers,leg.dexId)) throw Error('No approved router for '+leg.dex)
    pools.add(pool)
    tokens.add(b)
    expected = b
    const target = addr(c.routers[leg.dexId])
    // One atomic cycle. The executor enforces the economic floor on the last leg
    // and measures actual intermediate token deltas instead of trusting quotes.
    const data = solidityPacked(['bytes4','address','address','uint256'],
      [router.getFunction('swapExactTokensForTokens').selector, pool, b, 1n])
    return {target, data}
  })
}
function price(value) {
  if (!['string','number'].includes(typeof value) || !/^\d{1,12}(\.\d{1,18})?$/.test(String(value))) throw Error('Invalid price')
  const n = parseUnits(String(value),18)
  if (n <= 0n) throw Error('Invalid price')
  return n
}
function gasToUSDC(wei, nativeUsd, usdcUsd) {
  if (typeof wei !== 'bigint' || wei <= 0n) throw Error('Missing gas cost')
  // 5% conversion buffer. Round up only once, to micro-USDC.
  return ceilDiv(wei * price(nativeUsd) * 1_000_000n * 105n, 10n**18n * price(usdcUsd) * 100n)
}
function expires(time, ttl, label, now = Date.now()) {
  if (!Number.isSafeInteger(time) || time > now || time+ttl <= now) throw Error('Stale or missing '+label)
  return time+ttl
}
function routeExpiry(q, prices) {
  const now = Date.now()
  if (prices?.chain !== q.chain || prices.usdc !== USDC[q.chain]) throw Error('Missing or mismatched gas conversion prices')
  price(prices.nativeUsd)
  price(prices.usdcUsd)
  return Math.min(expires(q.time, POOL_TTL, 'candidate', now),
    expires(prices.time, PRICE_TTL, 'gas conversion prices', now),
    ...q.legs.map(leg => expires(leg.observedAt,POOL_TTL,'pool observation',now)))
}
function quantity(hex) {
  if (typeof hex !== 'string' || !/^0x[\da-f]{1,64}$/i.test(hex)) throw Error('Missing or invalid RPC quantity')
  return BigInt(hex)
}
function validBlock(block) {
  const timestamp = Number(quantity(block?.timestamp)) * 1000
  const now = Date.now()
  if (!hash32.test(block.hash) || !Number.isSafeInteger(timestamp) || timestamp > now+3000 ||
      timestamp + BLOCK_TTL <= now || quantity(block.number) === 0n || !quantity(block.baseFeePerGas))
    throw Error('Stale or invalid block')
  return block
}
async function readPolicy(rpc, c, chain, tag) {
  const [code, raw] = await Promise.all([
    rpc('eth_getCode',[c.executor,tag]),
    rpc('eth_call',[{to:c.executor, data:executor.encodeFunctionData('executionPolicy')},tag])
  ])
  if (code === '0x' || keccak256(code) !== c.executorCodeHash) throw Error('Executor bytecode mismatch')
  const p = executor.decodeFunctionResult('executionPolicy',raw)
  if (addr(p.usdc) !== USDC[chain] || addr(p.operator) !== c.operator || p.paused ||
      !p.maxGasPriceWei || !p.minGasReserve) throw Error('Executor identity mismatch, paused or missing fee policy')
  return p
}
function feeCap(chain, block, c, p) {
  const base = quantity(block.baseFeePerGas)
  const cap = min(c.maxFee, p.maxGasPriceWei)
  // Sonic requires headroom above the base fee for admission.
  const required = (chain === 146 ? ceilDiv(base*110n,100n) : base) + c.tip
  if (required > cap) throw Error('Network fee exceeds configured cap')
  return min(cap,ceilDiv(base*120n,100n)+c.tip)
}
async function baseExtras(rpc, tag, tx) {
  const unsigned = Transaction.from({
    type:2, chainId:8453, nonce:Number.MAX_SAFE_INTEGER, to:tx.to, data:tx.data,
    gasLimit:tx.gas, maxFeePerGas:tx.maxFeePerGas, maxPriorityFeePerGas:tx.maxPriorityFeePerGas
  }).unsignedSerialized
  const fee = async (name,arg) => {
    const result = await rpc('eth_call',[{to:BASE_ORACLE,data:oracle.encodeFunctionData(name,[arg])},tag])
    return oracle.decodeFunctionResult(name,result)[0]
  }
  // Reserve the remaining byte to cover the full uint64 nonce range. The final
  // uint256 minProfit always has the same uncompressed ABI length as the probe.
  const [l1,operator] = await Promise.all([fee('getL1FeeUpperBound',(unsigned.length-2)/2+1),fee('getOperatorFee',tx.gas)])
  if (!l1) throw Error('Missing Base L1 data fee')
  return ceilDiv((l1+operator)*120n,100n)
}
async function simulate(q,c,rpc,prices) {
  if (!c || c.error) return blocked(c?.error || 'No reviewed executor configured on this chain')
  try {
    const calls = buildCalls(q,c)
    const expiry = routeExpiry(q,prices)
    const [id,head] = await Promise.all([rpc('eth_chainId',[]),rpc('eth_getBlockByNumber',['latest',false])])
    if (quantity(id) !== BigInt(q.chain)) throw Error('Wrong RPC network')
    validBlock(head)
    const initialPolicy = await readPolicy(rpc,c,q.chain,head.number)
    const deadline = quantity(head.timestamp)+30n
    const txFor = (floor,limit,cap) => ({
      from:c.operator, to:c.executor, type:'0x2', value:'0x0',
      data:executor.encodeFunctionData('executeRoute',[calls,AMOUNT,floor,deadline]),
      gas:toQuantity(limit), maxFeePerGas:toQuantity(cap), maxPriorityFeePerGas:toQuantity(c.tip)
    })
    const probe = txFor(FLOOR+initialPolicy.minGasReserve,c.maxGas,feeCap(q.chain,head,c,initialPolicy))
    let estimate
    try {
      estimate = quantity(await rpc('eth_estimateGas',[probe,head.number]))
    } catch (error) {
      // A blocked sell can already fail sizing. Ask the executor directly for
      // a route-specific error. An inconclusive estimate always blocks a pass.
      await rpc('eth_call',[probe,head.number])
      throw error
    }
    const limit = ceilDiv(estimate*120n,100n)
    if (estimate < 21000n || limit > c.maxGas) throw Error('Gas estimate outside limits')

    // Fetch the latest state again after sizing. Use a single block for the
    // final policy, rollup fees, exact calldata estimate and full eth_call.
    const block = validBlock(await rpc('eth_getBlockByNumber',['latest',false]))
    const tag = block.number
    if (quantity(tag) < quantity(head.number) || (tag === head.number && block.hash !== head.hash))
      throw Error('RPC head moved backwards or reorganized')
    const p = tag === head.number ? initialPolicy : await readPolicy(rpc,c,q.chain,tag)
    const cap = feeCap(q.chain,block,c,p)
    // Arbitrum already accounts for parent-chain posting inside estimated gas.
    const extra = q.chain === 8453 ? await baseExtras(rpc,tag,txFor(FLOOR+p.minGasReserve,limit,cap)) : 0n
    const gas = gasToUSDC(limit*cap+extra,prices.nativeUsd,prices.usdcUsd)
    const reserve = max(gas,p.minGasReserve)
    const minProfit = FLOOR + reserve
    const tx = txFor(minProfit,limit,cap)
    const [result,finalGas] = await Promise.all([
      rpc('eth_call',[tx,tag]), rpc('eth_estimateGas',[tx,tag])
    ])
    const units = quantity(finalGas)
    if (units < 21000n || units > limit) throw Error('Final gas estimate outside limits')
    const [profit] = executor.decodeFunctionResult('executeRoute',result)
    if (profit < minProfit) throw Error('Simulated return below gas plus 0.02 USDC')
    const canonical = validBlock(await rpc('eth_getBlockByNumber',[tag,false]))
    if (canonical.hash !== block.hash || canonical.number !== tag) throw Error('Simulation block reorganized')
    const checkedAt = Date.now()
    const expiresAt = Math.min(expiry,Number(deadline)*1000-5000,Number(quantity(block.timestamp))*1000+BLOCK_TTL)
    if (expiresAt <= checkedAt) throw Error('Simulation expired')
    if (profit+AMOUNT > BigInt(Number.MAX_SAFE_INTEGER)) throw Error('Invalid simulated balance')
    return {
      status:'passed',reason:'Full route simulated. Broadcasting is disabled.',
      block:Number(quantity(tag)),blockHash:block.hash,checkedAt,expiresAt,
      output:Number(AMOUNT+profit)/1e6, gas:Number(gas)/1e6, net:Number(profit-gas)/1e6,
      minProfit:Number(minProfit)/1e6, gasLimit:String(limit), maxFeePerGasWei:String(cap),
      maxPriorityFeePerGasWei:String(c.tip), extraFeeBudgetWei:String(extra)
    }
  } catch (e) {
    return blocked(String(e.shortMessage || e.message || 'Simulation failed').slice(0,160))
  }
}
module.exports={loadExecutionConfig,configForChain,buildCalls,gasToUSDC,simulate,executor,router,oracle,FLOOR,AMOUNT,POOL_TTL,PRICE_TTL,routeExpiry}
