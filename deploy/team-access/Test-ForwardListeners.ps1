# Local-only check. Never opens SSH or uses an existing forwarding configuration.
$ErrorActionPreference = 'Stop'
$file = Join-Path $PSScriptRoot 'XingtuAccess.ps1'
$errors = $null
$tree = [Management.Automation.Language.Parser]::ParseFile($file, [ref]$null, [ref]$errors)
if ($errors.Count) { throw $errors[0] }
$function = $tree.Find({
    param($node)
    $node -is [Management.Automation.Language.FunctionDefinitionAst] -and $node.Name -eq 'Get-XingtuBoundPort'
}, $false)
if (-not $function) { throw 'Missing listener check' }
. ([scriptblock]::Create($function.Extent.Text))

$listeners = @()
try {
    [int[]]$ports = @()
    for ($i=0; $i -lt 6; $i++) {
        $listener = [Net.Sockets.TcpListener]::new([Net.IPAddress]::Loopback,0)
        $listener.Start()
        $listeners += $listener
        $ports += $listener.LocalEndpoint.Port
    }
    $elapsed = [Diagnostics.Stopwatch]::StartNew()
    for ($i=0; $i -lt 60; $i++) {
        $open = @(Get-XingtuBoundPort $ports)
        if ($open.Count -ne $ports.Count) { throw 'Missed a forwarding port' }
    }
    $elapsed.Stop()
    foreach ($listener in $listeners) {
        if ($listener.Pending()) { throw 'Health check created a server connection' }
    }
    $listeners[1].Stop()
    $remaining = @(Get-XingtuBoundPort $ports)
    if ($remaining.Count -ne 5 -or $ports[1] -in $remaining) { throw 'Missed a closed port' }
    Write-Output "60 rounds, 6 listeners, 0 connections, closed port detected, $($elapsed.ElapsedMilliseconds) ms"
} finally {
    foreach ($listener in $listeners) { $listener.Stop() }
}
