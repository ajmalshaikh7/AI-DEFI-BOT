'use strict'
const fs = require('node:fs')
const path = require('node:path')
const solc = require('solc')
const {ContractFactory, Interface, getAddress, keccak256, zeroPadValue} = require('ethers')
const {USDC} = require('./engine')
const file = 'contracts/AreionExecutor.sol'
let compiled
function build() {
  if (compiled) return compiled
  const input = {language:'Solidity',sources:{[file]:{content:fs.readFileSync(path.join(__dirname,file),'utf8')}},
    settings:{optimizer:{enabled:true,runs:200},viaIR:true,evmVersion:'shanghai',
      outputSelection:{'*':{'*':['abi','evm.bytecode.object','evm.deployedBytecode.object',
        'evm.deployedBytecode.immutableReferences'],'':['ast']}}}}
  const result = JSON.parse(solc.compile(JSON.stringify(input),{import:name=>{
    if (!/^@openzeppelin\/contracts\/[A-Za-z0-9_/]+\.sol$/.test(name)) return {error:'Unknown dependency'}
    return {contents:fs.readFileSync(path.join(__dirname,'node_modules',name),'utf8')}
  }}))
  const errors = (result.errors||[]).filter(e=>e.severity==='error')
  if (errors.length) throw Error(errors.map(e=>e.formattedMessage).join('\n'))
  const artifact = result.contracts[file].AreionExecutor
  const declarations = result.sources[file].ast.nodes.find(n=>n.name==='AreionExecutor').nodes
  const runtime = artifact.evm.deployedBytecode
  // Resolve both immutables from the local compiler output. Do not learn trusted
  // bytecode from a deployment address supplied by an RPC.
  const variables = Object.entries(runtime.immutableReferences).map(([k,refs])=>{
    const variable = declarations.find(n=>n.id===Number(k))?.name
    if (!['owner','usdc'].includes(variable)||refs.some(r=>r.length!==32)) throw Error('Unexpected immutable')
    return {variable,refs}
  })
  if (variables.length!==2) throw Error('Missing immutable')
  const bytecode='0x'+artifact.evm.bytecode.object
  const abi=new Interface(artifact.abi)
  const factory=new ContractFactory(abi,bytecode)
  compiled = {abi,bytecode,runtime:"0x"+runtime.object,variables,initData(chain,operator) {
    if (![43114,42161,8453,146].includes(chain)) throw Error('Unsupported chain')
    return bytecode+factory.interface.encodeDeploy([USDC[chain],getAddress(operator)]).slice(2)
  },runtimeHash(chain,owner) {
    const buf=Buffer.from(runtime.object,'hex')
    for(const {variable,refs} of variables){
      const val=Buffer.from(zeroPadValue(getAddress(variable==='usdc'?USDC[chain]:owner),32).slice(2),'hex')
      for (const r of refs) val.copy(buf,r.start)
    }
    return keccak256(buf)
  }}
  return compiled
}
if (require.main===module) {
  const {bytecode}=build()
  const client=require('node:zlib').gunzipSync(fs.readFileSync(path.join(__dirname,'public','ethers.umd.min.js.gz')))
  const installed=fs.readFileSync(path.join(__dirname,'node_modules/ethers/dist/ethers.umd.min.js'))
  if(!client.equals(installed))throw Error('Wallet library does not match npm lockfile')
  const digest=require('node:crypto').createHash('sha384').update(client).digest('base64')
  if(!fs.readFileSync(path.join(__dirname,'public/index.html'),'utf8').includes('integrity="sha384-'+digest+'"'))throw Error('Missing wallet integrity check')
  const artifact=JSON.stringify(browserArtifact())+'\n'
  const out=path.join(__dirname,'public','avalanche.json')
  if(process.argv.includes('--write'))fs.writeFileSync(out,artifact)
  else if(fs.readFileSync(out,'utf8')!==artifact)throw Error('Executor artifact is stale')
  console.log('Solidity',solc.version(),'creation code hash',keccak256(bytecode))
}
function browserArtifact() {
  const b=build()
  const offset=b.bytecode.indexOf(b.runtime.slice(2))
  if(offset<=0)throw Error('Unknown runtime layout')
  return {abi:b.abi.format(),bytecode:b.bytecode,offset,size:b.runtime.length-2,variables:b.variables}
}
module.exports={build,browserArtifact}
