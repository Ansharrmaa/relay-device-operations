param(
    [ValidateSet('up','down','start','status','restart','verify')][string]$Action='status',
    [switch]$Auth
)
$ErrorActionPreference='Stop'
Set-Location $PSScriptRoot
$settings='.local/compose.env'
if (!(Test-Path $settings)) {
    if ($Action -ne 'up') {throw 'Use .\docker-local.ps1 up first.'}
    New-Item -Force -ItemType Directory .local | Out-Null
    $lines=@(
        "OPS_PASSWORD=$([guid]::NewGuid().ToString('N'))",
        "API_PORT=8106",
        "UI_PORT=5183",
        "OPS_DEMO=true"
    )
    if ($Auth) {
        $lines+=@(
            "OPS_AUTH_ENABLED=true",
            "OPS_ADMIN_PASSWORD=$([guid]::NewGuid().ToString('N'))",
            "OPS_OPERATOR_PASSWORD=$([guid]::NewGuid().ToString('N'))",
            "OPS_VIEWER_PASSWORD=$([guid]::NewGuid().ToString('N'))",
            "OPS_KEY_D1=$([guid]::NewGuid().ToString('N'))",
            "OPS_KEY_D2=$([guid]::NewGuid().ToString('N'))",
            "OPS_KEY_D3=$([guid]::NewGuid().ToString('N'))"
        )
    }
    $lines | Set-Content $settings -Encoding ascii
    Write-Output "Generated private credentials in $settings (auth=$($Auth.IsPresent)). Do not commit or share this file."
} elseif ($Auth) {
    $content=Get-Content $settings
    $map=@{}
    foreach ($line in $content) { if ($line -match '^([^=]+)=(.*)$') { $map[$Matches[1]]=$Matches[2] } }
    $map['OPS_AUTH_ENABLED']='true'
    foreach ($k in @('OPS_ADMIN_PASSWORD','OPS_OPERATOR_PASSWORD','OPS_VIEWER_PASSWORD','OPS_KEY_D1','OPS_KEY_D2','OPS_KEY_D3')) {
        if (!$map[$k]) { $map[$k]=[guid]::NewGuid().ToString('N') }
    }
    ($map.GetEnumerator() | Sort-Object Name | ForEach-Object { "$($_.Key)=$($_.Value)" }) | Set-Content $settings -Encoding ascii
    Write-Output "Enabled protected mode in $settings without replacing existing credentials."
}
$authOn = (Get-Content $settings | Where-Object { $_ -match '^OPS_AUTH_ENABLED=true$' }).Count -gt 0
function Invoke-RelayCompose {
    wsl.exe -d Ubuntu -u root -- docker compose -p relaylocal --env-file .local/compose.env @args
    if ($LASTEXITCODE) {throw 'Docker Compose command failed.'}
}
wsl.exe -d Ubuntu -u root -- systemctl start docker
if ($LASTEXITCODE) {throw 'Unable to start Docker in Ubuntu.'}
switch ($Action) {
    'up' {Invoke-RelayCompose up -d --build --wait --wait-timeout 240}
    'start' {Invoke-RelayCompose up -d --no-build --wait --wait-timeout 240}
    'down' {Invoke-RelayCompose down; return}
    'restart' {Invoke-RelayCompose restart backend}
}
if ($Action -in @('up','start')) {
    Start-Process -WindowStyle Hidden -FilePath 'wsl.exe' -ArgumentList @('-d','Ubuntu','-u','root','--','docker','wait','relaylocal-frontend-1')
}
Invoke-RelayCompose ps
if ($Action -in @('verify','up','start','restart')) {
    for($i=0;$i -lt 45;$i++){
        try {
            $ready=Invoke-RestMethod http://127.0.0.1:8106/actuator/health/readiness -TimeoutSec 3
            $ui=Invoke-WebRequest http://127.0.0.1:5183/ -UseBasicParsing -TimeoutSec 3
            if ($authOn) {
                $sess=Invoke-RestMethod http://127.0.0.1:5183/api/v1/auth/session -TimeoutSec 3
                if ($ready.status -eq 'UP' -and $sess.enabled -eq $true -and $ui.Content -match 'id="root"') {
                    Write-Output "Relay (protected mode) ready at http://127.0.0.1:5183/. Credentials are stored in .local/compose.env."
                    return
                }
            } else {
                $o=Invoke-RestMethod http://127.0.0.1:5183/api/v1/overview -TimeoutSec 3
                if ($ready.status -eq 'UP' -and $o.devices.Count -ge 3 -and $ui.Content -match 'id="root"') {
                    Write-Output "Relay ready at http://127.0.0.1:5183/ with $($o.devices.Count) devices."
                    return
                }
            }
        } catch { if ($i -eq 44) {throw} }
        Start-Sleep -Seconds 2
    }
    throw 'Local deployment did not become ready.'
}
