# 在酒館前面架一個本機 HTTP/2 轉接（Caddy），解除瀏覽器 HTTP/1.1 的 6 條連線上限。
# 只在本機 127.0.0.1 監聽；不修改酒館的任何檔案。
param(
    [switch]$Remove,
    [int]$StPort = 0,
    [int]$ProxyPort = 8443
)
$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'

$Version = '2.11.9'
$Sha512 = @{
    amd64 = '98753d5d42650383d00619ac70917a217141f9e92314185bf6c1b8b439cfcfdf8393da0ebb4675c8cb3b23d29a19aabe99dc5aca64fa1bfc3a1ba22509b06871'
    arm64 = 'db5993910787c83ddb4b42b39c01d987b929f25bbf3b9a497090f2722ec96d140203c17ae8bbaceef2528195c31ebe8a52e043d25448e453b8e98153670eb9c8'
}
$Home2 = Join-Path $env:LOCALAPPDATA 'st-concurrent-h2'
$Exe = Join-Path $Home2 'caddy.exe'
$Config = Join-Path $Home2 'Caddyfile'
# 憑證與設定都放在同一個資料夾，移除時一起清掉
$env:XDG_DATA_HOME = Join-Path $Home2 'data'
$env:XDG_CONFIG_HOME = Join-Path $Home2 'config'
$RootCert = Join-Path $env:XDG_DATA_HOME 'caddy\pki\authorities\local\root.crt'

function Test-Port([int]$Port) {
    $client = New-Object Net.Sockets.TcpClient
    try { $client.Connect('127.0.0.1', $Port); return $true } catch { return $false } finally { $client.Close() }
}

if ($Remove) {
    if (Test-Port $ProxyPort) { throw "連接埠 $ProxyPort 還在使用中。請先關掉「啟用高併發」的黑色視窗。" }
    if ((Test-Path $Exe) -and (Test-Path $RootCert)) {
        Write-Host '正在移除本機憑證（若跳出確認視窗請按「是」）…'
        & $Exe untrust --cert $RootCert
        if ($LASTEXITCODE -ne 0) { throw '移除憑證失敗，資料夾保留不刪。請把上面的訊息回報。' }
    }
    if (Test-Path $Home2) { Remove-Item -Recurse -Force $Home2 }
    Write-Host '已移除。之後照原本的 http://127.0.0.1:8000 開酒館即可。'
    return
}

# 酒館的連接埠：沒指定就從 config.yaml 讀（往上層找），讀不到用 8000
if ($StPort -eq 0) {
    $StPort = 8000
    $dir = $PSScriptRoot
    while ($dir) {
        $yaml = Join-Path $dir 'config.yaml'
        if ((Test-Path $yaml) -and (Test-Path (Join-Path $dir 'server.js'))) {
            $line = Select-String -Path $yaml -Pattern '^port:\s*(\d+)' | Select-Object -First 1
            if ($line) { $StPort = [int]$line.Matches[0].Groups[1].Value }
            break
        }
        $dir = Split-Path $dir -Parent
    }
}

$Url = "https://localhost:$ProxyPort"
if (Test-Port $ProxyPort) {
    Write-Host "連接埠 $ProxyPort 已經有程式在用（可能高併發已經啟用）。直接開啟 $Url"
    Start-Process $Url
    return
}

New-Item -ItemType Directory -Force -Path $Home2 | Out-Null

if (-not (Test-Path $Exe)) {
    $arch = if ($env:PROCESSOR_ARCHITECTURE -eq 'ARM64') { 'arm64' } else { 'amd64' }
    $zip = Join-Path $Home2 'caddy.zip'
    $source = "https://github.com/caddyserver/caddy/releases/download/v$Version/caddy_${Version}_windows_$arch.zip"
    Write-Host "第一次使用，下載 Caddy $Version（約 17 MB）…"
    [Net.ServicePointManager]::SecurityProtocol = [Net.ServicePointManager]::SecurityProtocol -bor [Net.SecurityProtocolType]::Tls12
    Invoke-WebRequest -Uri $source -OutFile $zip -UseBasicParsing
    if ((Get-FileHash $zip -Algorithm SHA512).Hash -ne $Sha512[$arch]) {
        Remove-Item $zip
        throw '下載的檔案校驗不符，已刪除。請重試。'
    }
    $unpack = Join-Path $Home2 'unpack'
    Expand-Archive $zip -DestinationPath $unpack -Force
    Move-Item (Join-Path $unpack 'caddy.exe') $Exe -Force
    Remove-Item -Recurse -Force $unpack, $zip
}

# 不要加 flush_interval -1：串流本來就會即時送出
$caddyfile = @"
{
    admin off
    auto_https disable_redirects
    servers {
        protocols h1 h2
    }
    log {
        level ERROR
    }
}
$Url {
    bind 127.0.0.1
    tls internal
    reverse_proxy 127.0.0.1:$StPort {
        transport http {
            keepalive off
        }
    }
}
"@
[IO.File]::WriteAllText($Config, $caddyfile)   # 不能帶 BOM

if (-not (Test-Port $StPort)) {
    Write-Host "提醒：酒館（連接埠 $StPort）目前沒有回應，記得先啟動酒館。" -ForegroundColor Yellow
}
Write-Host '第一次啟動會跳出「安全性警告」要你安裝憑證，這是本機自簽的憑證，請按「是」。'

$caddy = Start-Process -FilePath $Exe -ArgumentList 'run', '--config', "`"$Config`"", '--adapter', 'caddyfile' -NoNewWindow -PassThru
try {
    for ($i = 0; $i -lt 120 -and -not $caddy.HasExited -and -not (Test-Port $ProxyPort); $i++) { Start-Sleep -Seconds 1 }
    if ($caddy.HasExited -or -not (Test-Port $ProxyPort)) { throw 'Caddy 沒有成功啟動，請把這個視窗的訊息回報。' }
    Write-Host ''
    Write-Host "高併發已啟用，請改用這個網址開酒館：$Url" -ForegroundColor Green
    Write-Host '這個視窗要保持開著（可以最小化）；關掉就停用。'
    Start-Process $Url
    $caddy.WaitForExit()
} finally {
    if (-not $caddy.HasExited) { $caddy.Kill() }
}
