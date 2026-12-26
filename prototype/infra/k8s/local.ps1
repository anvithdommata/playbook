param(
    [ValidateSet('start','stop')][string]$Action = 'start',
    [switch]$LegacyHealth,
    [switch]$NoForward
)
$ErrorActionPreference = 'Stop'
Set-Location (Join-Path $PSScriptRoot '../..')
function Invoke-PlaybookKubectl {
    kubectl --context docker-desktop --namespace playbook @args
    if ($LASTEXITCODE) { throw "kubectl $args failed" }
}
function Apply-PlaybookManifest([string]$Manifest) {
    $Manifest | kubectl --context docker-desktop --namespace playbook apply -f -
    if ($LASTEXITCODE) { throw 'Manifest apply failed' }
}
if ($Action -eq 'stop') {
    Invoke-PlaybookKubectl delete hpa/web job/migrate --ignore-not-found
    Invoke-PlaybookKubectl scale deployment/web deployment/worker deployment/proxy --replicas=0
    Invoke-PlaybookKubectl wait --for=delete pod -l 'app in (web,worker,proxy)' --timeout=90s
    Invoke-PlaybookKubectl scale statefulset/db statefulset/redis --replicas=0
    Invoke-PlaybookKubectl wait --for=delete pod -l 'app in (db,redis)' --timeout=90s
    return
}

docker build --provenance=false -t playbook:infra .
if ($LASTEXITCODE) { throw 'Build failed' }
if (!(Invoke-PlaybookKubectl get apiservice v1beta1.metrics.k8s.io --ignore-not-found -o name)) {
    # Docker Desktop uses a self-signed kubelet certificate.
    $url = 'https://github.com/kubernetes-sigs/metrics-server/releases/download/v0.8.0/components.yaml'
    $bytes = (Invoke-WebRequest -UseBasicParsing $url).Content
    if ($bytes -is [string]) { $bytes = [Text.Encoding]::UTF8.GetBytes($bytes) }
    $hash = (Get-FileHash -InputStream ([IO.MemoryStream]::new($bytes))).Hash
    if ($hash -ne 'FF64D1A13B9AC3B0635F0DD985815FB44C23EED4706C04E5DB1DAADF6BC0A83B') { throw 'Unexpected metrics-server release' }
    [Text.Encoding]::UTF8.GetString($bytes).Replace('--kubelet-use-node-status-port', "--kubelet-use-node-status-port`n        - --kubelet-insecure-tls") |
        kubectl --context docker-desktop apply -f -
    if ($LASTEXITCODE) { throw 'metrics-server setup failed' }
}

$digest = docker image inspect playbook:infra --format '{{.Id}}'
if ($LASTEXITCODE -or $digest -notmatch '^sha256:[0-9a-f]{64}$') { throw 'Missing image digest' }
# Docker Desktop can reuse a stale mutable tag even with Always.
$localImage = 'playbook:infra-' + $digest.Substring(7, 16)
docker tag playbook:infra $localImage
if ($LASTEXITCODE) { throw 'Local image tag failed' }
$yaml = (Invoke-PlaybookKubectl kustomize infra/k8s/local) -join "`n"
$yaml = $yaml.Replace('image: playbook:infra', "image: $localImage")
if ($LegacyHealth) { $yaml = $yaml -replace '/api/(live|ready)', '/api/health' }
$docs = $yaml -split '(?m)^---\s*$'
function Apply-PlaybookKinds([string]$Kinds) {
    Apply-PlaybookManifest (($docs | Where-Object { $_ -match "(?m)^kind: ($Kinds)$" }) -join "`n---`n")
}
Apply-PlaybookKinds Namespace
if (!(Invoke-PlaybookKubectl get secret postgres --ignore-not-found -o name)) {
    $random = New-Object byte[] 24
    [Security.Cryptography.RandomNumberGenerator]::Create().GetBytes($random)
    $password = [BitConverter]::ToString($random).Replace('-', '')
    Apply-PlaybookManifest "apiVersion: v1`nkind: Secret`nmetadata: {name: postgres}`nstringData: {password: '$password'}"
}
$password = [Text.Encoding]::UTF8.GetString([Convert]::FromBase64String((Invoke-PlaybookKubectl get secret postgres -o jsonpath='{.data.password}')))
Apply-PlaybookManifest @"
apiVersion: v1
kind: Secret
metadata: {name: connections}
stringData:
  DATABASE_URL: postgres://playbook:$password@db:5432/playbook
  REDIS_URL: redis://redis:6379
"@
Apply-PlaybookKinds 'NetworkPolicy|ConfigMap|Service|StatefulSet'
Invoke-PlaybookKubectl rollout status statefulset/db --timeout=180s
Invoke-PlaybookKubectl delete job migrate --ignore-not-found
Apply-PlaybookKinds Job
Invoke-PlaybookKubectl wait --for=condition=complete job/migrate --timeout=300s
Apply-PlaybookKinds 'Deployment|PodDisruptionBudget|HorizontalPodAutoscaler'
foreach ($app in 'web','worker','proxy') {
    Invoke-PlaybookKubectl rollout status deployment/$app --timeout=180s
}
if (!$NoForward) {
    Invoke-PlaybookKubectl port-forward --address 127.0.0.1 service/proxy 4180:8080
}
