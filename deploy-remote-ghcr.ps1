param(
  [string]$KeyPath = $env:BILI_PET_DEPLOY_KEY_PATH,
  [string]$User = $env:BILI_PET_DEPLOY_USER,
  [string]$RemoteHost = $env:BILI_PET_DEPLOY_HOST,
  [string]$RemoteAppDir = "/opt/bilibili-electronic-pet",
  [string]$BaseComposeFile = "/opt/bilibili-electronic-pet/docker-compose.deploy.yml",
  [string]$GhcrComposeFile = "/opt/bilibili-electronic-pet/docker-compose.deploy.ghcr.yml",
  [string]$GhcrUsername = $env:BILI_PET_GHCR_USERNAME,
  [string]$ImageRef = $env:BILI_PET_GHCR_IMAGE_REF,
  [string]$GhcrRepository = $env:BILI_PET_GHCR_REPOSITORY,
  [string]$GitRef = "",
  [string]$GhcrToken = "",
  [switch]$PersistLogin,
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

function Invoke-RemoteScriptWithStdin {
  param(
    [Parameter(Mandatory = $true)][string]$Remote,
    [Parameter(Mandatory = $true)][string]$TempKey,
    [Parameter(Mandatory = $true)][string]$Script,
    [Parameter(Mandatory = $true)][string]$StdinText,
    [string[]]$Arguments = @()
  )

  # Strip CR so embedded Linux bash scripts always use strict LF line endings.
  $normalizedScript = ($Script -replace "`r`n", "`n").Replace("`r", "`n")
  $sanitizedStdin = ($StdinText -replace "[\r\n]", "")
  $localScript = Join-Path $env:TEMP ("bili-pet-ghcr-remote-" + [guid]::NewGuid().ToString("N") + ".sh")
  $remoteScriptPath = "/tmp/bili-pet-ghcr-remote-$([guid]::NewGuid().ToString('N')).sh"
  $sshArgs = @('-o', 'BatchMode=yes', '-o', 'StrictHostKeyChecking=accept-new', '-o', 'ConnectTimeout=30', '-i', $TempKey)
  try {
    [System.IO.File]::WriteAllText($localScript, $normalizedScript, [Text.UTF8Encoding]::new($false))
    & scp @sshArgs $localScript "${Remote}:$remoteScriptPath"
    if ($LASTEXITCODE -ne 0) {
      throw "remote GHCR script upload failed"
    }

    $quotedArgs = ($Arguments | ForEach-Object { "'" + $_.Replace("'", "'`"'`"'") + "'" }) -join ' '
    $remoteCmd = "bash '$remoteScriptPath' $quotedArgs; code=`$?; rm -f '$remoteScriptPath'; exit `$code"
    $output = $sanitizedStdin | & ssh @sshArgs $Remote $remoteCmd
    if ($LASTEXITCODE -ne 0) {
      throw "remote GHCR deploy failed"
    }
    return $output
  } finally {
    if (Test-Path -LiteralPath $localScript) {
      Remove-Item -LiteralPath $localScript -Force
    }
  }
}

Assert-RequiredValue -Name 'KeyPath' -Value $KeyPath -Hint 'Pass -KeyPath or set BILI_PET_DEPLOY_KEY_PATH.'
Assert-RequiredValue -Name 'User' -Value $User -Hint 'Pass -User or set BILI_PET_DEPLOY_USER.'
Assert-RequiredValue -Name 'RemoteHost' -Value $RemoteHost -Hint 'Pass -RemoteHost or set BILI_PET_DEPLOY_HOST.'
Assert-RequiredValue -Name 'GhcrUsername' -Value $GhcrUsername -Hint 'Pass -GhcrUsername or set BILI_PET_GHCR_USERNAME.'
if ($VerifyPublic) {
  Assert-RequiredValue -Name 'PublicBaseUrl' -Value $PublicBaseUrl -Hint 'Pass -PublicBaseUrl or set BILI_PET_PUBLIC_BASE_URL.'
  $PublicBaseUrl = $PublicBaseUrl.TrimEnd('/')
}
if (-not (Test-Path -LiteralPath $KeyPath)) {
  throw "KeyPath does not exist: $KeyPath"
}

$repoRoot = $PSScriptRoot
$overridePath = Join-Path $repoRoot "docker-compose.deploy.ghcr.yml"
if (-not (Test-Path -LiteralPath $overridePath)) {
  throw "missing GHCR deploy override: $overridePath"
}

if ($GitRef) {
  $resolver = Join-Path $repoRoot "resolve-ghcr-image-ref.ps1"
  if (-not (Test-Path -LiteralPath $resolver)) {
    throw "missing GHCR resolver: $resolver"
  }
  Assert-RequiredValue -Name 'GhcrRepository' -Value $GhcrRepository -Hint 'Pass -GhcrRepository or set BILI_PET_GHCR_REPOSITORY.'
  $ImageRef = (& $resolver -GitRef $GitRef -Repository $GhcrRepository).Trim()
}

if (-not $GhcrToken) {
  $GhcrToken = (& gh auth token).Trim()
}
if (-not $GhcrToken) {
  throw "GHCR token is required"
}
if (-not $ImageRef) {
  throw "ImageRef is required"
}

Assert-SafeToken -Name 'GhcrUsername' -Value $GhcrUsername -Pattern '^[A-Za-z0-9._-]+$'
Assert-SafeToken -Name 'ImageRef' -Value $ImageRef -Pattern '^[A-Za-z0-9._/:@-]+$'
Assert-SafeToken -Name 'RemoteAppDir' -Value $RemoteAppDir -Pattern '^[A-Za-z0-9._/@:-]+$'
Assert-SafeToken -Name 'BaseComposeFile' -Value $BaseComposeFile -Pattern '^[A-Za-z0-9._/@:-]+$'
Assert-SafeToken -Name 'GhcrComposeFile' -Value $GhcrComposeFile -Pattern '^[A-Za-z0-9._/@:-]+$'

$remote = "$User@$RemoteHost"
$tmpKey = Join-Path $env:TEMP ("bili-pet-ghcr-key-" + [guid]::NewGuid().ToString("N"))
Copy-Item -LiteralPath $KeyPath -Destination $tmpKey -Force
icacls $tmpKey /inheritance:r | Out-Null
icacls $tmpKey /grant:r "$env:USERNAME`:(F)" | Out-Null

try {
  Write-Output "[deploy-ghcr] uploading GHCR compose override"
  & scp -o BatchMode=yes -o StrictHostKeyChecking=accept-new -i $tmpKey $overridePath "${remote}:$GhcrComposeFile"
  if ($LASTEXITCODE -ne 0) {
    throw "override upload failed"
  }

  $persistFlag = if ($PersistLogin) { "1" } else { "0" }

  $remoteDeploy = @'
set -euo pipefail
ghcr_username="$1"
image_ref="$2"
remote_app_dir="$3"
base_compose_file="$4"
ghcr_compose_file="$5"
persist_login="$6"

tmp_docker_cfg="$(mktemp -d /tmp/bili-ghcr-docker-config.XXXXXX)"
chmod 700 "$tmp_docker_cfg"
cleanup() {
  sudo -n rm -rf "$tmp_docker_cfg" >/dev/null 2>&1 || true
}
trap cleanup EXIT

# Strip any trailing CR/LF from piped token before authenticating.
tr -d '\r\n' | sudo -n env DOCKER_CONFIG="$tmp_docker_cfg" docker login ghcr.io -u "$ghcr_username" --password-stdin

if [ "$persist_login" = "1" ]; then
  sudo -n mkdir -p /root/.docker
  sudo -n cp -f "$tmp_docker_cfg/config.json" /root/.docker/config.json
  sudo -n chmod 600 /root/.docker/config.json
fi

cd "$remote_app_dir"

# Record currently running image refs/IDs before mutating runtime containers for rollback.
prev_api_image="$(sudo -n docker inspect --format '{{.Config.Image}}' bilibili-electronic-pet_api_1 2>/dev/null || true)"
prev_api_image_id="$(sudo -n docker inspect --format '{{.Image}}' bilibili-electronic-pet_api_1 2>/dev/null || true)"
prev_worker_image="$(sudo -n docker inspect --format '{{.Config.Image}}' bilibili-electronic-pet_worker_1 2>/dev/null || true)"
prev_worker_image_id="$(sudo -n docker inspect --format '{{.Image}}' bilibili-electronic-pet_worker_1 2>/dev/null || true)"
echo "previous_api_image=${prev_api_image:-none}"
echo "previous_api_image_id=${prev_api_image_id:-none}"
echo "previous_worker_image=${prev_worker_image:-none}"
echo "previous_worker_image_id=${prev_worker_image_id:-none}"
if [ -n "$prev_api_image" ]; then
  {
    echo "recorded_at=$(date -u +%Y-%m-%dT%H:%M:%SZ)"
    echo "previous_api_image=$prev_api_image"
    echo "previous_api_image_id=${prev_api_image_id:-none}"
    echo "previous_worker_image=${prev_worker_image:-none}"
    echo "previous_worker_image_id=${prev_worker_image_id:-none}"
  } | sudo -n tee "$remote_app_dir/.last-ghcr-image-ref" >/dev/null
fi

export GHCR_IMAGE_REF="$image_ref"
sudo -n env DOCKER_CONFIG="$tmp_docker_cfg" GHCR_IMAGE_REF="$image_ref" docker-compose -f "$base_compose_file" -f "$ghcr_compose_file" pull migrate api worker
sudo -n env DOCKER_CONFIG="$tmp_docker_cfg" GHCR_IMAGE_REF="$image_ref" docker-compose -f "$base_compose_file" -f "$ghcr_compose_file" run --rm migrate
sudo -n env DOCKER_CONFIG="$tmp_docker_cfg" GHCR_IMAGE_REF="$image_ref" docker-compose -f "$base_compose_file" -f "$ghcr_compose_file" up -d --force-recreate api worker

wait_container_healthy() {
  local container="$1"
  local label="$2"
  local status="missing"
  for i in 1 2 3 4 5 6 7 8 9 10 11 12; do
    status="$(sudo -n docker inspect --format '{{if .State.Health}}{{.State.Health.Status}}{{else}}{{.State.Status}}{{end}}' "$container" 2>/dev/null || echo missing)"
    echo "${label}_health=${status}"
    if [ "$status" = "healthy" ]; then
      return 0
    fi
    sleep 5
  done
  echo "${label}_health_failed=${status}" >&2
  if [ -n "$prev_api_image" ]; then
    echo "rollback_previous_image=${prev_api_image}" >&2
  fi
  return 1
}

wait_container_healthy "bilibili-electronic-pet_api_1" "api"
wait_container_healthy "bilibili-electronic-pet_worker_1" "worker"

echo "ghcr_image_ref=$image_ref"
sudo -n docker ps --format '{{.Names}} {{.Image}} {{.Status}}' | grep '^bilibili-electronic-pet_'
'@

  Write-Output "[deploy-ghcr] logging in, pulling, migrating, and verifying api & worker health"
  $remoteOutput = Invoke-RemoteScriptWithStdin `
    -Remote $remote `
    -TempKey $tmpKey `
    -Script $remoteDeploy `
    -StdinText $GhcrToken `
    -Arguments @(
      $GhcrUsername,
      $ImageRef,
      $RemoteAppDir,
      $BaseComposeFile,
      $GhcrComposeFile,
      $persistFlag
    )
  $remoteOutput | Write-Output

  if ($VerifyPublic) {
    Write-Output "[deploy-ghcr] verifying public health and admin"
    $asset = & curl.exe -fsSL -H "Cache-Control: no-cache" -H "Pragma: no-cache" "$PublicBaseUrl/admin?bust=$([DateTimeOffset]::UtcNow.ToUnixTimeSeconds())" | Select-String -Pattern '/assets/index-[A-Za-z0-9_-]+\.js' -AllMatches | ForEach-Object { $_.Matches.Value } | Select-Object -First 1
    if (-not $asset) {
      throw "public admin asset verification failed"
    }
    & curl.exe -fsS "$PublicBaseUrl/health"
    if ($LASTEXITCODE -ne 0) {
      throw "public health verification failed"
    }
    Write-Output "[deploy-ghcr] public admin asset $asset"
  }
} finally {
  if (Test-Path -LiteralPath $tmpKey) {
    Remove-Item -LiteralPath $tmpKey -Force
  }
}
