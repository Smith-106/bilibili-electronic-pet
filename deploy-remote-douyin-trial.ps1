param(
  [ValidateSet('plan', 'apply', 'status', 'smoke', 'full')]
  [string]$Mode = 'plan',
  [string]$KeyPath = $env:BILI_PET_DEPLOY_KEY_PATH,
  [string]$User = $env:BILI_PET_DEPLOY_USER,
  [string]$RemoteHost = $env:BILI_PET_DEPLOY_HOST,
  [string]$PublicBaseUrl = $env:BILI_PET_PUBLIC_BASE_URL,
  [string]$RemoteEnvFile = '/etc/bilibili-pet/pre-release.env',
  [string]$RemoteAppDir = '/opt/bilibili-electronic-pet',
  [string]$ApiContainer = 'bilibili-electronic-pet_api_1',
  [string]$BaseComposeFile = '/opt/bilibili-electronic-pet/docker-compose.deploy.yml',
  [string]$GhcrComposeFile = '/opt/bilibili-electronic-pet/docker-compose.deploy.ghcr.yml',
  [string]$WebhookUrl = '',
  [string]$WebhookToken = '',
  [string]$PublishSource = 'douyin-sidecar-trial',
  [string]$ApiKey = $env:BILI_PET_API_KEY,
  [string]$GatewayToken = $env:BILI_PET_GATEWAY_TOKEN,
  [string]$GatewayHmacSecret = $env:BILI_PET_GATEWAY_HMAC_SECRET,
  [string]$CommentId = '',
  [string]$ReplyText = 'douyin trial smoke publish',
  [switch]$SkipSmoke
)

[Console]::InputEncoding = [Text.UTF8Encoding]::new($false)
[Console]::OutputEncoding = [Text.UTF8Encoding]::new($false)
chcp 65001 > $null
$ErrorActionPreference = 'Stop'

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

function ConvertTo-Utf8Base64 {
  param([AllowEmptyString()][string]$Value)

  $text = if ($null -eq $Value) { '' } else { $Value }
  return [Convert]::ToBase64String([Text.UTF8Encoding]::new($false).GetBytes($text))
}

function New-ScopedKeyCopy {
  param([Parameter(Mandatory = $true)][string]$SourcePath)

  $tempKey = Join-Path $env:TEMP ("bili-pet-douyin-key-" + [guid]::NewGuid().ToString("N"))
  Copy-Item -LiteralPath $SourcePath -Destination $tempKey -Force
  icacls $tempKey /inheritance:r | Out-Null
  icacls $tempKey /grant:r "$env:USERNAME`:(F)" | Out-Null
  return $tempKey
}

function Invoke-Remote {
  param(
    [Parameter(Mandatory = $true)][string]$Remote,
    [Parameter(Mandatory = $true)][string]$TempKey,
    [Parameter(Mandatory = $true)][string]$Script,
    [string[]]$Arguments = @()
  )

  $normalizedScript = ($Script -replace "`r`n", "`n").Replace("`r", "`n")
  $localScript = Join-Path $env:TEMP ("bili-pet-douyin-remote-" + [guid]::NewGuid().ToString("N") + ".sh")
  $remoteScriptPath = "/tmp/bili-pet-douyin-remote-$([guid]::NewGuid().ToString('N')).sh"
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
    $output = & ssh @sshArgs $Remote $remoteCmd
    if ($LASTEXITCODE -ne 0) {
      throw "remote command failed"
    }
    return $output
  } finally {
    if (Test-Path -LiteralPath $localScript) {
      Remove-Item -LiteralPath $localScript -Force
    }
  }
}

function Show-Plan {
  Write-Output "[douyin-trial] mode=plan"
  Write-Output "[douyin-trial] remote env file: $RemoteEnvFile"
  Write-Output "[douyin-trial] required env keys:"
  Write-Output "  - PLATFORM_DOUYIN_ENABLED=true"
  Write-Output "  - PLATFORM_DOUYIN_WEBHOOK_URL=<verified endpoint>"
  Write-Output "  - PLATFORM_DOUYIN_PUBLISH_SOURCE=$PublishSource"
  Write-Output "  - PLATFORM_DOUYIN_WEBHOOK_TOKEN=<token> (optional unless downstream requires bearer auth)"
  Write-Output "[douyin-trial] smoke publish uses full Gateway auth (x-api-key + Authorization Bearer + x-timestamp + HMAC x-signature when configured)."
  if ($WebhookUrl) {
    Write-Output "[douyin-trial] planned webhook url: $WebhookUrl"
  }
}

function Invoke-Status {
  Write-Output "[douyin-trial] running remote status"
  & (Join-Path $PSScriptRoot 'deploy-remote-status.ps1') `
    -KeyPath $KeyPath `
    -User $User `
    -RemoteHost $RemoteHost `
    -PublicBaseUrl $PublicBaseUrl `
    -VerifyPublic:$true
  if ($LASTEXITCODE -ne 0) {
    throw "deploy-remote-status failed"
  }
}

function Invoke-Apply {
  param(
    [Parameter(Mandatory = $true)][string]$Remote,
    [Parameter(Mandatory = $true)][string]$TempKey
  )

  if (-not $WebhookUrl) {
    throw "WebhookUrl is required for apply/full modes."
  }

  $remoteScript = @'
set -euo pipefail
remote_env_file="$(printf '%s' "$1" | base64 -d)"
webhook_url="$(printf '%s' "$2" | base64 -d)"
webhook_token="$(printf '%s' "$3" | base64 -d)"
publish_source="$(printf '%s' "$4" | base64 -d)"
remote_app_dir="$(printf '%s' "$5" | base64 -d)"
api_container="$(printf '%s' "$6" | base64 -d)"
base_compose_file="$(printf '%s' "$7" | base64 -d)"
ghcr_compose_file="$(printf '%s' "$8" | base64 -d)"

backup_path="${remote_env_file}.douyin-backup-$(date +%Y%m%dT%H%M%S)"
sudo -n cp "$remote_env_file" "$backup_path"

sudo -n env \
  BILI_REMOTE_ENV_FILE="$remote_env_file" \
  BILI_WEBHOOK_URL="$webhook_url" \
  BILI_WEBHOOK_TOKEN="$webhook_token" \
  BILI_PUBLISH_SOURCE="$publish_source" \
  python3 - <<'PY'
import os
from pathlib import Path

env_path = Path(os.environ["BILI_REMOTE_ENV_FILE"])
webhook_url = os.environ["BILI_WEBHOOK_URL"]
webhook_token = os.environ["BILI_WEBHOOK_TOKEN"]
publish_source = os.environ["BILI_PUBLISH_SOURCE"]

for name, value in (
    ("BILI_WEBHOOK_URL", webhook_url),
    ("BILI_WEBHOOK_TOKEN", webhook_token),
    ("BILI_PUBLISH_SOURCE", publish_source),
):
    if "\n" in value or "\r" in value:
        raise ValueError(f"{name} must not contain newline characters")

lines = env_path.read_text(encoding="utf-8").splitlines()
updates = {
    "PLATFORM_DOUYIN_ENABLED": "true",
    "PLATFORM_DOUYIN_WEBHOOK_URL": webhook_url,
    "PLATFORM_DOUYIN_PUBLISH_SOURCE": publish_source,
}
if webhook_token:
    updates["PLATFORM_DOUYIN_WEBHOOK_TOKEN"] = webhook_token

seen = set()
result = []
for line in lines:
    if "=" not in line or line.lstrip().startswith("#"):
        result.append(line)
        continue
    key, _ = line.split("=", 1)
    key = key.strip()
    if key in updates:
        result.append(f"{key}={updates[key]}")
        seen.add(key)
    else:
        result.append(line)

for key, value in updates.items():
    if key not in seen:
        result.append(f"{key}={value}")

env_path.write_text("\n".join(result) + "\n", encoding="utf-8")
PY

cd "$remote_app_dir"
current_api_image="$(sudo -n docker inspect --format '{{.Config.Image}}' "$api_container" 2>/dev/null || true)"
if [[ "$current_api_image" == ghcr.io/* ]] && [[ -f "$ghcr_compose_file" ]]; then
  echo "preserving_ghcr_image=${current_api_image}"
  sudo -n env GHCR_IMAGE_REF="$current_api_image" docker-compose -f "$base_compose_file" -f "$ghcr_compose_file" up -d --force-recreate api worker
else
  sudo -n docker-compose -f "$base_compose_file" up -d --force-recreate api worker
fi
echo "backup_path=$backup_path"
'@

  $result = Invoke-Remote -Remote $Remote -TempKey $TempKey -Script $remoteScript -Arguments @(
    (ConvertTo-Utf8Base64 $RemoteEnvFile),
    (ConvertTo-Utf8Base64 $WebhookUrl),
    (ConvertTo-Utf8Base64 $WebhookToken),
    (ConvertTo-Utf8Base64 $PublishSource),
    (ConvertTo-Utf8Base64 $RemoteAppDir),
    (ConvertTo-Utf8Base64 $ApiContainer),
    (ConvertTo-Utf8Base64 $BaseComposeFile),
    (ConvertTo-Utf8Base64 $GhcrComposeFile)
  )
  $result | Write-Output
}

function Invoke-Smoke {
  param(
    [Parameter(Mandatory = $true)][string]$Remote,
    [Parameter(Mandatory = $true)][string]$TempKey
  )

  if (-not $ApiKey) {
    throw "ApiKey is required for smoke/full modes."
  }

  $actualCommentId = if ($CommentId) { $CommentId } else { "douyin-trial-smoke-" + [guid]::NewGuid().ToString("N").Substring(0, 8) }

  $remoteScript = @'
set -euo pipefail
api_key="$(printf '%s' "$1" | base64 -d)"
gateway_token="$(printf '%s' "$2" | base64 -d)"
gateway_hmac_secret="$(printf '%s' "$3" | base64 -d)"
comment_id="$(printf '%s' "$4" | base64 -d)"
reply_text="$(printf '%s' "$5" | base64 -d)"
remote_env_file="$(printf '%s' "$6" | base64 -d)"

tmp_dir="$(mktemp -d /tmp/bili-douyin-smoke.XXXXXX)"
chmod 700 "$tmp_dir"
cleanup() {
  sudo -n rm -rf "$tmp_dir" >/dev/null 2>&1 || rm -rf "$tmp_dir" >/dev/null 2>&1 || true
}
trap cleanup EXIT

payload_file="$tmp_dir/payload.json"
curl_cfg_file="$tmp_dir/curl.cfg"

sudo -n env \
  BILI_API_KEY="$api_key" \
  BILI_GATEWAY_TOKEN="$gateway_token" \
  BILI_GATEWAY_HMAC_SECRET="$gateway_hmac_secret" \
  BILI_COMMENT_ID="$comment_id" \
  BILI_REPLY_TEXT="$reply_text" \
  BILI_REMOTE_ENV_FILE="$remote_env_file" \
  BILI_PAYLOAD_FILE="$payload_file" \
  BILI_CURL_CFG_FILE="$curl_cfg_file" \
  python3 - <<'PY'
import hashlib
import hmac
import json
import os
import time
from pathlib import Path

def read_env_map(path_str: str) -> dict[str, str]:
    values: dict[str, str] = {}
    env_path = Path(path_str)
    if not path_str or not env_path.is_file():
        return values
    for raw_line in env_path.read_text(encoding="utf-8").splitlines():
        line = raw_line.strip()
        if not line or line.startswith("#") or "=" not in line:
            continue
        key, val = line.split("=", 1)
        val = val.strip()
        if len(val) >= 2 and val[0] == val[-1] and val[0] in ('"', "'"):
            val = val[1:-1]
        values[key.strip()] = val
    return values

def escape_curl_value(text: str) -> str:
    if "\r" in text or "\n" in text:
        raise ValueError("HTTP header value must not contain newline characters")
    return text.replace("\\", "\\\\").replace('"', '\\"')

env_map = read_env_map(os.environ.get("BILI_REMOTE_ENV_FILE", ""))
api_key = os.environ["BILI_API_KEY"].strip()
gateway_token = os.environ.get("BILI_GATEWAY_TOKEN", "").strip() or env_map.get("GATEWAY_TOKEN", "").strip()
gateway_hmac_secret = os.environ.get("BILI_GATEWAY_HMAC_SECRET", "").strip() or env_map.get("GATEWAY_HMAC_SECRET", "").strip()
comment_id = os.environ["BILI_COMMENT_ID"]
reply_text = os.environ["BILI_REPLY_TEXT"]

payload = {
    "comment_id": comment_id,
    "force_publish": False,
    "reply_text": reply_text,
    "source": "bili-pet-bot",
    "trace_id": comment_id,
}
canonical = json.dumps(payload, sort_keys=True, separators=(",", ":"), ensure_ascii=False)
Path(os.environ["BILI_PAYLOAD_FILE"]).write_text(canonical, encoding="utf-8")

timestamp = str(int(time.time()))
headers = [
    "Content-Type: application/json",
    "Accept: application/json",
    f"x-api-key: {api_key}",
    f"x-timestamp: {timestamp}",
    f"x-trace-id: {comment_id}",
]
if gateway_token:
    headers.append(f"Authorization: Bearer {gateway_token}")
if gateway_hmac_secret:
    signature_payload = {
        **payload,
        "platform": "douyin",
        "timestamp": timestamp,
    }
    signature_canonical = json.dumps(
        signature_payload,
        sort_keys=True,
        separators=(",", ":"),
        ensure_ascii=False,
    )
    signature = hmac.new(
        gateway_hmac_secret.encode("utf-8"),
        signature_canonical.encode("utf-8"),
        hashlib.sha256,
    ).hexdigest()
    headers.append(f"x-signature: {signature}")

cfg_lines = [f'header = "{escape_curl_value(h)}"' for h in headers]
cfg_path = Path(os.environ["BILI_CURL_CFG_FILE"])
cfg_path.write_text("\n".join(cfg_lines) + "\n", encoding="utf-8")
os.chmod(cfg_path, 0o600)
PY

sudo -n curl -fsS -X POST \
  -K "$curl_cfg_file" \
  --data-binary "@$payload_file" \
  http://127.0.0.1:18000/gateway/publish/douyin
'@

  $result = Invoke-Remote -Remote $Remote -TempKey $TempKey -Script $remoteScript -Arguments @(
    (ConvertTo-Utf8Base64 $ApiKey),
    (ConvertTo-Utf8Base64 $GatewayToken),
    (ConvertTo-Utf8Base64 $GatewayHmacSecret),
    (ConvertTo-Utf8Base64 $actualCommentId),
    (ConvertTo-Utf8Base64 $ReplyText),
    (ConvertTo-Utf8Base64 $RemoteEnvFile)
  )
  $result | Write-Output
}

$remote = "$User@$RemoteHost"
$tempKey = $null

try {
  if ($Mode -eq 'plan') {
    Show-Plan
    return
  }

  Assert-RequiredValue -Name 'KeyPath' -Value $KeyPath -Hint 'Pass -KeyPath or set BILI_PET_DEPLOY_KEY_PATH.'
  Assert-RequiredValue -Name 'User' -Value $User -Hint 'Pass -User or set BILI_PET_DEPLOY_USER.'
  Assert-RequiredValue -Name 'RemoteHost' -Value $RemoteHost -Hint 'Pass -RemoteHost or set BILI_PET_DEPLOY_HOST.'
  Assert-RequiredValue -Name 'PublicBaseUrl' -Value $PublicBaseUrl -Hint 'Pass -PublicBaseUrl or set BILI_PET_PUBLIC_BASE_URL.'
  if (-not (Test-Path -LiteralPath $KeyPath)) {
    throw "KeyPath does not exist: $KeyPath"
  }

  $tempKey = New-ScopedKeyCopy -SourcePath $KeyPath

  switch ($Mode) {
    'status' {
      Invoke-Status
    }
    'apply' {
      Invoke-Apply -Remote $remote -TempKey $tempKey
      Invoke-Status
    }
    'smoke' {
      Invoke-Smoke -Remote $remote -TempKey $tempKey
    }
    'full' {
      Invoke-Apply -Remote $remote -TempKey $tempKey
      Invoke-Status
      if (-not $SkipSmoke) {
        Invoke-Smoke -Remote $remote -TempKey $tempKey
      }
    }
  }
} finally {
  if ($tempKey -and (Test-Path -LiteralPath $tempKey)) {
    Remove-Item -LiteralPath $tempKey -Force
  }
}
