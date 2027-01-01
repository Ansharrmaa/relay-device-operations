$ErrorActionPreference='Stop'
Set-Location $PSScriptRoot
$dir=Join-Path $PSScriptRoot '.local'
New-Item -Force -ItemType Directory $dir | Out-Null
$server=Join-Path (Split-Path (Get-Command mysql.exe).Source) 'mysqld.exe'
$data=Join-Path $dir 'data'
if (!(Test-Path $data)) {
  & $server --no-defaults --initialize-insecure "--datadir=$data" --console
  if ($LASTEXITCODE) { throw 'MySQL initialization failed' }
  $secret=[guid]::NewGuid().ToString('N')
  Set-Content "$dir/password" $secret -Encoding ascii
  $admin=[guid]::NewGuid().ToString('N')
  @"
ALTER USER 'root'@'localhost' IDENTIFIED BY '$admin';
CREATE DATABASE IF NOT EXISTS operations;
CREATE USER IF NOT EXISTS 'ops'@'127.0.0.1' IDENTIFIED BY '$secret';
GRANT ALL ON operations.* TO 'ops'@'127.0.0.1';
"@ | Set-Content "$dir/bootstrap.sql" -Encoding ascii
}
$opts=@('--no-defaults','--bind-address=127.0.0.1','--port=33841','--mysqlx=OFF','--skip-name-resolve',"--datadir=$data",'--console')
if(Test-Path "$dir/bootstrap.sql") {
  $opts+="--init-file=$dir/bootstrap.sql"
}
& $server @opts

