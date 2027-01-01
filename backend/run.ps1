$ErrorActionPreference='Stop'
Set-Location $PSScriptRoot
if (!$env:OPS_PASSWORD) { $env:OPS_PASSWORD=Get-Content ../.local/password }
if (!$env:OPS_DEMO) { $env:OPS_DEMO='true' }
if (!$env:JAVA_HOME -and (Test-Path 'C:\Program Files\Java\jdk-24')) {$env:JAVA_HOME='C:\Program Files\Java\jdk-24'}
$m=(Get-Command mvn.cmd -ErrorAction SilentlyContinue).Source
if (!$m) { $m=(Get-ChildItem "$HOME\.m2\wrapper\dists" -Recurse -Filter mvn.cmd | Select-Object -First 1).FullName }
if (!$m) {throw 'Install Maven 3.9 first'}
& $m @args spring-boot:run
