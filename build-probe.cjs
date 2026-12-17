const solc=require('solc'),fs=require('node:fs')
if(!solc.version().startsWith('0.8.30+'))throw Error('Use solc 0.8.30')
const input={language:'Solidity',sources:{'Probe.sol':{content:fs.readFileSync('Probe.sol','utf8').replaceAll('\r','')}},settings:{viaIR:true,optimizer:{enabled:true,runs:200},evmVersion:'shanghai',outputSelection:{'*':{'*':['evm.deployedBytecode.object','evm.methodIdentifiers']}}}}
const result=JSON.parse(solc.compile(JSON.stringify(input)))
if(result.errors?.length)console.log(result.errors.map(e=>e.formattedMessage))
const c=result.contracts['Probe.sol'].Probe.evm
fs.writeFileSync('probe.json',JSON.stringify({code:'0x'+c.deployedBytecode.object,selector:'0x'+c.methodIdentifiers['probe(address,uint256,uint256,address[],uint256[])']})+'\n')

