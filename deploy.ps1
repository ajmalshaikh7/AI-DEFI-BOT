param([Parameter(Mandatory)][string]$Target,[string]$KeyPath)
$ErrorActionPreference='Stop'
if($Target -notmatch '^[a-zA-Z0-9][a-zA-Z0-9_.@-]+$'){throw 'Provide a trusted SSH alias or user@hostname'}
$options=@('-o','BatchMode=yes','-o','StrictHostKeyChecking=yes')
if($KeyPath){$options+=@('-i',(Resolve-Path -LiteralPath $KeyPath).Path)}
Push-Location $PSScriptRoot
try {
  $revision=git rev-parse --short=12 HEAD
  if($LASTEXITCODE -or $revision -notmatch '^[0-9a-f]{12}$'){throw 'Commit required'}
  $release="relay-console/releases/$revision"
  ssh @options $Target "set -eu; docker compose version; docker info >/dev/null; mkdir -p $release"
  if($LASTEXITCODE){throw 'SSH preflight failed'}
  $tar="relay-$revision.tar"
  git archive -o $tar HEAD Dockerfile compose.yaml .dockerignore server.cjs engine.js market.js execution.cjs package.json package-lock.json seed.json public
  if($LASTEXITCODE){throw 'Archive failed'}
  scp @options $tar "${Target}:$release/release.tar"
  if($LASTEXITCODE){throw 'Upload failed'}
  ssh @options $Target "set -eu; cd $release; tar xf release.tar; docker compose config -q; docker compose up --build -d --wait --wait-timeout 100; curl --fail http://127.0.0.1:8794/health"
  if($LASTEXITCODE){throw 'Deployment or health check failed'}
  Write-Output "Release $revision is healthy. Use SSH forwarding to reach 127.0.0.1:8794."
} finally { Pop-Location }
