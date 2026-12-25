param(
  [string]$KeyPath = $env:BILI_PET_DEPLOY_KEY_PATH,
  [string]$User = $env:BILI_PET_DEPLOY_USER,
  [string]$RemoteHost = $env:BILI_PET_DEPLOY_HOST,
  [string]$RemoteAppDir = "/opt/bilibili-electronic-pet",
  [string]$ApiContainer = "bilibili-electronic-pet_api_1",
  [string]$ComposeFile = "/opt/bilibili-electronic-pet/docker-compose.deploy.yml",
  [switch]$AllowImageSourceChange,
  [switch]$SkipBuild,
  [switch]$SkipPersistImage,
  [switch]$SkipRecreate,
  [string]$PublicBaseUrl = $env:BILI_PET_PUBLIC_BASE_URL,
  [bool]$VerifyPublic = $true
)

[Console]::InputEncoding = [Text.UTF8Encoding]::new($false)
[Console]::OutputEncoding = [Text.UTF8Encoding]::new($false)
chcp 65001 > $null
$ErrorActionPreference = "Stop"

function Assert-RequiredValue {
  param(
    [Parameter(Mandatory = $true)][string]$Name,
    [AllowEmptyString()][string]$Value,
    [Parameter(Mandatory = $true)][string]$Hint
  )

  if (-not $Value) {
    throw "$Name is required. $Hint"
  }
}

function Assert-SafeToken {
  param(
    [Parameter(Mandatory = $true)][string]$Name,
    [Parameter(Mandatory = $true)][string]$Value,
    [Parameter(Mandatory = $true)][string]$Pattern
  )

  if ($Value -notmatch $Pattern) {
    throw "$Name contains unsupported characters: $Value"
  }
}

function Invoke-RemoteScript {
  param(
    [Parameter(Mandatory = $true)][string]$Remote,
    [Parameter(Mandatory = $true)][string]$TempKey,
    [Parameter(Mandatory = $true)][string]$Script,
    [string[]]$Arguments = @()
  )

  $normalizedScript = ($Script -replace "`r`n", "`n").Replace("`r", "`n")
  $localScript = Join-Path $env:TEMP ("bili-pet-admin-remote-" + [guid]::NewGuid().ToString("N") + ".sh")
  $remoteScriptPath = "/tmp/bili-pet-admin-remote-$([guid]::NewGuid().ToString('N')).sh"
  $sshArgs = @('-o', 'BatchMode=yes', '-o', 'StrictHostKeyChecking=accept-new', '-o', 'ConnectTimeout=30', '-i', $TempKey)
  try {
    [System.IO.File]::WriteAllText($localScript, $normalizedScript, [Text.UTF8Encoding]::new($false))
    & scp @sshArgs $localScript "${Remote}:$remoteScriptPath"
    if ($LASTEXITCODE -ne 0) {
      throw "remote script upload failed"
    }

    $quotedArgs = ($Arguments | ForEach-Object { "'" + $_.Replace("'", "'`"'`"'") + "'" }) -join ' '
    $remoteCmd = if ($quotedArgs) {
      "bash '$remoteScriptPath' $quotedArgs; code=`$?; rm -f '$remoteScriptPath'; exit `$code"
    } else {
      "bash '$remoteScriptPath'; code=`$?; rm -f '$remoteScriptPath'; exit `$code"
    }
    & ssh @sshArgs $Remote $remoteCmd
    if ($LASTEXITCODE -ne 0) {
      throw "remote script execution failed"
    }
  } finally {
    if (Test-Path -LiteralPath $localScript) {
      Remove-Item -LiteralPath $localScript -Force
    }
  }
}

Assert-RequiredValue -Name 'KeyPath' -Value $KeyPath -Hint 'Pass -KeyPath or set BILI_PET_DEPLOY_KEY_PATH.'
Assert-RequiredValue -Name 'User' -Value $User -Hint 'Pass -User or set BILI_PET_DEPLOY_USER.'
Assert-RequiredValue -Name 'RemoteHost' -Value $RemoteHost -Hint 'Pass -RemoteHost or set BILI_PET_DEPLOY_HOST.'
Assert-SafeToken -Name 'ApiContainer' -Value $ApiContainer -Pattern '^[A-Za-z0-9._-]+$'
Assert-SafeToken -Name 'ComposeFile' -Value $ComposeFile -Pattern '^[A-Za-z0-9._/@:-]+$'
if ($VerifyPublic) {
  Assert-RequiredValue -Name 'PublicBaseUrl' -Value $PublicBaseUrl -Hint 'Pass -PublicBaseUrl or set BILI_PET_PUBLIC_BASE_URL.'
  $PublicBaseUrl = $PublicBaseUrl.TrimEnd('/')
}
if (-not (Test-Path -LiteralPath $KeyPath)) {
  throw "KeyPath does not exist: $KeyPath"
}

$repoRoot = $PSScriptRoot
$adminDir = Join-Path $repoRoot "backend-ts/public/admin"
$indexPath = Join-Path $adminDir "index.html"

if (-not $SkipBuild) {
  Write-Output "[deploy-admin] building frontend bundle"
  & npm.cmd --prefix (Join-Path $repoRoot "frontend") run build
  if ($LASTEXITCODE -ne 0) {
    throw "frontend build failed"
  }
}

if (-not (Test-Path -LiteralPath $indexPath)) {
  throw "missing admin bundle: $indexPath"
}

$indexHtml = Get-Content -LiteralPath $indexPath -Raw
$scriptRefs = [regex]::Matches($indexHtml, '/assets/[^"]+\.js') | ForEach-Object { $_.Value.TrimStart('/') }
$styleRefs = [regex]::Matches($indexHtml, '/assets/[^"]+\.css') | ForEach-Object { $_.Value.TrimStart('/') }
$assetRefs = @(@($scriptRefs) + @($styleRefs) | Select-Object -Unique)
if ($assetRefs.Count -eq 0) {
  throw "no admin assets found in index.html"
}

foreach ($asset in $assetRefs) {
  $localAsset = Join-Path $adminDir ($asset -replace '^assets/', 'assets\')
  if (-not (Test-Path -LiteralPath $localAsset)) {
    throw "missing local asset referenced by index.html: $localAsset"
  }
}

$assetsDir = Join-Path $adminDir "assets"
if (-not (Test-Path -LiteralPath $assetsDir)) {
  throw "missing admin assets directory: $assetsDir"
}
$allBundleFiles = @(Get-ChildItem -LiteralPath $adminDir -Recurse -File)
$allAssetFiles = @(Get-ChildItem -LiteralPath $assetsDir -Recurse -File)
if ($allAssetFiles.Count -lt $assetRefs.Count) {
  throw "admin assets directory has fewer files ($($allAssetFiles.Count)) than index.html references ($($assetRefs.Count))"
}

$tmpKey = Join-Path $env:TEMP ("bili-pet-admin-deploy-key-" + [guid]::NewGuid().ToString("N"))
$archivePath = Join-Path $env:TEMP ("bili-admin-bundle-" + [guid]::NewGuid().ToString("N") + ".tar.gz")
Copy-Item -LiteralPath $KeyPath -Destination $tmpKey -Force
icacls $tmpKey /inheritance:r | Out-Null
icacls $tmpKey /grant:r "$env:USERNAME`:(F)" | Out-Null

$remote = "$User@$RemoteHost"
$remoteArchive = "/tmp/bili-admin-bundle-$([guid]::NewGuid().ToString('N')).tar.gz"

try {
  Write-Output "[deploy-admin] checking current remote api image source"
  $currentApiImage = (& ssh -o BatchMode=yes -o StrictHostKeyChecking=accept-new -i $tmpKey $remote "sudo -n docker inspect --format '{{.Config.Image}}' '$ApiContainer' 2>/dev/null || true").Trim()
  if ($LASTEXITCODE -ne 0) {
    throw "remote image source probe failed"
  }
  if ($currentApiImage) {
    Write-Output "[deploy-admin] current api image $currentApiImage"
  }

  $wouldUseLocalImagePath = (-not $SkipPersistImage) -or (-not $SkipRecreate)
  if (-not $AllowImageSourceChange -and $wouldUseLocalImagePath -and $currentApiImage -like 'ghcr.io/*') {
    throw "live api is running from GHCR image $currentApiImage. Refusing to persist or recreate via local-image compose. Use ./deploy-remote.ps1 -Mode ghcr -GitRef origin/master, or rerun with -AllowImageSourceChange if you intentionally want to switch runtime source."
  }

  Write-Output ("[deploy-admin] packaging full admin dist directory ({0} files, {1} assets including lazy chunks)" -f $allBundleFiles.Count, $allAssetFiles.Count)
  & tar.exe -czf $archivePath -C $adminDir .
  if ($LASTEXITCODE -ne 0) {
    throw "admin bundle archive creation failed"
  }

  Write-Output "[deploy-admin] uploading full admin dist archive"
  & scp -o BatchMode=yes -o StrictHostKeyChecking=accept-new -i $tmpKey $archivePath "${remote}:$remoteArchive"
  if ($LASTEXITCODE -ne 0) {
    throw "admin bundle archive upload failed"
  }

  $persistFlag = if ($SkipPersistImage) { "0" } else { "1" }
  $recreateFlag = if ($SkipRecreate) { "0" } else { "1" }

  $remoteScript = @'
set -euo pipefail
remote_archive="$1"
api_container="$2"
compose_file="$3"
persist_flag="$4"
recreate_flag="$5"
expected_min_assets="$6"

remote_bundle_dir="$(mktemp -d /tmp/bili-admin-bundle.XXXXXX)"
cleanup() {
  rm -rf "$remote_bundle_dir" "$remote_archive"
}
trap cleanup EXIT

tar -xzf "$remote_archive" -C "$remote_bundle_dir"
if [ ! -f "$remote_bundle_dir/index.html" ] || [ ! -d "$remote_bundle_dir/assets" ]; then
  echo "extracted admin archive missing index.html or assets/" >&2
  exit 1
fi
extracted_assets="$(find "$remote_bundle_dir/assets" -type f | wc -l | tr -d ' ')"
echo "extracted_admin_assets=$extracted_assets"
if [ "$extracted_assets" -lt "$expected_min_assets" ]; then
  echo "extracted asset count ($extracted_assets) below expected ($expected_min_assets)" >&2
  exit 1
fi

sudo -n docker exec -u 0 "$api_container" sh -lc 'mkdir -p /app/public/admin && rm -rf /app/public/admin/*'
sudo -n docker cp "$remote_bundle_dir/." "${api_container}:/app/public/admin/"
if [ "$persist_flag" = "1" ]; then
  sudo -n docker commit "$api_container" bilibili-electronic-pet_api:latest >/tmp/bili-admin-commit.out
fi
if [ "$recreate_flag" = "1" ]; then
  sudo -n docker-compose -f "$compose_file" up -d --force-recreate api
else
  sudo -n docker restart "$api_container"
fi
for i in 1 2 3 4 5 6 7 8 9 10 11 12; do
  status="$(sudo -n docker inspect --format '{{.State.Health.Status}}' "$api_container" 2>/dev/null || echo missing)"
  echo "api_health=$status"
  if [ "$status" = "healthy" ]; then
    break
  fi
  sleep 5
done
[ "$(sudo -n docker inspect --format '{{.State.Health.Status}}' "$api_container")" = "healthy" ]
sudo -n docker exec "$api_container" sh -lc 'grep -o "/assets/index-[A-Za-z0-9_-]*\.js" /app/public/admin/index.html | head -n 1'
curl -fsS http://127.0.0.1:18000/health
'@

  Write-Output "[deploy-admin] applying full admin bundle on remote container"
  Invoke-RemoteScript -Remote $remote -TempKey $tmpKey -Script $remoteScript -Arguments @(
    $remoteArchive,
    $ApiContainer,
    $ComposeFile,
    $persistFlag,
    $recreateFlag,
    [string]$allAssetFiles.Count
  )

  if ($VerifyPublic) {
    $expectedAsset = "/" + ($scriptRefs | Select-Object -First 1)
    Write-Output "[deploy-admin] verifying public admin asset $expectedAsset"
    $verified = $false
    for ($i = 0; $i -lt 12; $i++) {
      $bust = [DateTimeOffset]::UtcNow.ToUnixTimeSeconds()
      $html = curl.exe -fsSL -H "Cache-Control: no-cache" -H "Pragma: no-cache" "$PublicBaseUrl/admin?bust=$bust"
      if ($html -match [regex]::Escape($expectedAsset)) {
        $verified = $true
        break
      }
      Start-Sleep -Seconds 5
    }
    if (-not $verified) {
      throw "public verification failed for asset $expectedAsset"
    }

    & curl.exe -fsS "$PublicBaseUrl/health"
    if ($LASTEXITCODE -ne 0) {
      throw "public health verification failed"
    }
  }
} finally {
  if (Test-Path -LiteralPath $archivePath) {
    Remove-Item -LiteralPath $archivePath -Force
  }
  if (Test-Path -LiteralPath $tmpKey) {
    Remove-Item -LiteralPath $tmpKey -Force
  }
}
