const http=require('node:http'),fs=require('node:fs'),path=require('node:path')
http.createServer((req,res)=>{
 const file={'/':'index.html','/engine.js':'engine.js','/app.js':'app.js','/ethers.js':'ethers.js','/execution.js':'execution.js','/config.js':'config.js','/artifact.json':'artifact.json'}[req.url]
 if(typeof file!=='string'||req.headers.host!=='127.0.0.1:8793'){res.writeHead(404);return res.end()}
 res.writeHead(200,{'Content-Type':file.endsWith('json')?'application/json':file.endsWith('js')?'text/javascript; charset=utf-8':'text/html; charset=utf-8','Cache-Control':'no-store','Content-Security-Policy':"default-src 'none'; script-src 'self'; style-src 'unsafe-inline'; connect-src 'self' https://rpc.gnosischain.com https://api.geckoterminal.com https://gnosis-rpc.publicnode.com; frame-ancestors 'none'"})
 res.end(fs.readFileSync(path.join(__dirname,file)))
}).listen(8793,'127.0.0.1',()=>console.log('Open http://127.0.0.1:8793   Ctrl+C stops the app'))


