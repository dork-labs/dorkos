# Hold exact handles across the runner exit. Never look up a replacement by PID.
param([int]$Runner, [int]$Guardian, [int]$Server, [int]$Peer,
      [string]$Node, [string]$Helper, [string]$Binary)
$ErrorActionPreference = 'Stop'
$held = @{}
$control = $null
try {
    $images = [ordered]@{ peer=$Binary; server=$Node; guardian=$Helper; runner=$Node }
    $ids = @{ peer=$Peer; server=$Server; guardian=$Guardian; runner=$Runner }
    $next = $Peer
    $born = [DateTime]::MaxValue
    foreach ($role in $images.Keys) {
        if ($next -le 0 -or $next -ne $ids[$role]) { throw 'Wrong fixture ancestry' }
        $proc = [Diagnostics.Process]::GetProcessById($next)
        $held[$role] = $proc
        $null = $proc.Handle
        if ($proc.HasExited -or $proc.MainModule.FileName -ine $images[$role]) {
            throw "Unexpected $role image"
        }
        if ($proc.StartTime -gt $born) { throw 'Fixture ancestor changed' }
        $born = $proc.StartTime
        $parent = Get-CimInstance Win32_Process -Filter "ProcessId=$next" -Property ParentProcessId
        $next = [int]$parent.ParentProcessId
    }
    $start = [Diagnostics.ProcessStartInfo]::new($Node, '-e "setTimeout(()=>{},30000)"')
    $start.UseShellExecute = $false
    $start.CreateNoWindow = $true
    $control = [Diagnostics.Process]::Start($start)
    foreach ($proc in $held.Values) {
        if ($proc.HasExited) { throw 'Fixture exited before observation' }
    }
    if ($control.HasExited) { throw 'Unrelated control not running' }
    $clock = [Diagnostics.Stopwatch]::StartNew()
    [Console]::WriteLine('held')
    if (!$held.runner.WaitForExit(3000)) { throw 'Runner was not stopped' }
    foreach ($role in @('guardian','server','peer')) {
        $left = 5000 - $clock.ElapsedMilliseconds
        if ($left -le 0 -or !$held[$role].WaitForExit([int]$left)) { throw "$role survived" }
    }
    if ($control.HasExited) { throw 'Unrelated control exited' }
    if ($clock.Elapsed.TotalMilliseconds -gt 5000) { throw 'Observation exceeded five seconds' }
    [Console]::WriteLine("retired $($held.server.ExitCode) $($held.peer.ExitCode)")
} finally {
    foreach ($proc in $held.Values) { $proc.Dispose() }
    if ($control) {
        if (!$control.HasExited) { $control.Kill() }
        if (!$control.WaitForExit(2000)) { throw 'Control did not retire' }
        $control.Dispose()
    }
}
