param(
    [ValidateSet('start','stop')][string]$Action = 'start',
    [switch]$LegacyHealth,
    [switch]$Monitoring,
    [ValidateRange(1,9)][int]$Web = 3
)
$ErrorActionPreference = 'Stop'
Set-Location (Join-Path $PSScriptRoot '..')
function New-PlaybookPassword {
    $bytes = New-Object byte[] 24
    [Security.Cryptography.RandomNumberGenerator]::Create().GetBytes($bytes)
    [BitConverter]::ToString($bytes).Replace('-', '')
}
if (!(Test-Path .env.scale)) {
    Set-Content .env.scale -Encoding ascii -Value @(
        "POSTGRES_PASSWORD=$(New-PlaybookPassword)"
        "GRAFANA_PASSWORD=$(New-PlaybookPassword)"
    )
}
$arguments = @('--env-file','.env.scale','-p','playbook-scale')
if ($Action -eq 'stop') {
    docker compose @arguments --profile monitoring down
} else {
    if ($LegacyHealth) { $env:HEALTH_PATH = '/api/health' }
    if ($Monitoring) { $arguments += @('--profile','monitoring') }
    docker build -t playbook:infra .
    if ($LASTEXITCODE) { throw 'Image build failed' }
    docker compose @arguments up --no-build -d --wait --wait-timeout 180 --scale web=$Web
}
if ($LASTEXITCODE) { throw 'Compose failed' }
