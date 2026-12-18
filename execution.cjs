'use strict'
const fs=require('node:fs')
const api=require('./public/exact')
const {TARGETS,configForChain}=api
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
module.exports={...api,loadExecutionConfig}
