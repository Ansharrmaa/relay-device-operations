param([ValidateSet('up','down','start','status','restart','verify')][string]$Action='status')
$ErrorActionPreference='Stop'
Set-Location $PSScriptRoot
$settings='.local/compose.env'
if (!(Test-Path $settings)) {
    if ($Action -ne 'up') {throw 'Use .\docker-local.ps1 up first.'}
    New-Item -Force -ItemType Directory .local | Out-Null
    @("OPS_PASSWORD=$([guid]::NewGuid().ToString('N'))","API_PORT=8106","UI_PORT=5183","OPS_DEMO=true") | Set-Content $settings -Encoding ascii
}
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
    # WSL may stop an idle distribution even while systemd services are active.
    # This read-only waiter exits when the frontend container stops.
    Start-Process -WindowStyle Hidden -FilePath 'wsl.exe' -ArgumentList @('-d','Ubuntu','-u','root','--','docker','wait','relaylocal-frontend-1')
}
Invoke-RelayCompose ps
if ($Action -in @('verify','up','start','restart')) {
    for($i=0;$i -lt 45;$i++){
        try {
            $ready=Invoke-RestMethod http://127.0.0.1:8106/actuator/health/readiness -TimeoutSec 3
            $o=Invoke-RestMethod http://127.0.0.1:5183/api/v1/overview -TimeoutSec 3
            $ui=Invoke-WebRequest http://127.0.0.1:5183/ -UseBasicParsing -TimeoutSec 3
            if ($ready.status -eq 'UP' -and $o.devices.Count -ge 3 -and $ui.Content -match 'id="root"') {
                Write-Output "Relay ready at http://127.0.0.1:5183/ with $($o.devices.Count) devices."
                return
            }
        } catch { if ($i -eq 44) {throw} }
        Start-Sleep -Seconds 2
    }
    throw 'Local deployment did not become ready.'
}
