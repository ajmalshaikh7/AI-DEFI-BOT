const solc=require('solc'),fs=require('fs')
const sources={'Relay.sol':{content:fs.readFileSync('Relay.sol','utf8').replaceAll('\r','')}}
const result=JSON.parse(solc.compile(JSON.stringify({language:'Solidity',sources,settings:{optimizer:{enabled:true,runs:200},evmVersion:'shanghai',outputSelection:{'*':{'*':['abi','evm.bytecode','evm.deployedBytecode','evm.methodIdentifiers']}}}})))
if(result.errors)console.log(result.errors.map(x=>x.formattedMessage))
const c=result.contracts['Relay.sol'].Relay
fs.writeFileSync('artifact.json',JSON.stringify(c))
console.log(c.evm.methodIdentifiers)
