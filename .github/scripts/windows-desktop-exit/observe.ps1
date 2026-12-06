# Only follow the known fixture's ancestry. Hold the original processes through
# exit: a later lookup by PID would not distinguish replacement from retirement.
param([int]$AppId, [int]$SubjectId, [int]$MemberId,
      [string]$App, [string]$Helper, [string]$Subject,
      [ValidateSet('desktop','cli')][string]$Kind)
$ErrorActionPreference = 'Stop'
$held = @{}
$ids = @{}
$control = $null
try {
    $next = $MemberId
    $born = [DateTime]::MaxValue
    $images = [ordered]@{ member=$Subject; subject=$Subject; owner=$Helper }
    # Only Electron has a separate utility process. The CLI imports the server.
    if ($Kind -eq 'desktop') { $images.Add('server', $App) }
    $images.Add($Kind, $App)
    foreach ($role in $images.Keys) {
        if ($next -le 0 -or $ids.ContainsKey($next)) { throw 'Invalid fixture ancestry' }
        $ids[$next] = $true
        $proc = [Diagnostics.Process]::GetProcessById($next)
        $held[$role] = $proc
        $null = $proc.Handle
        if ($proc.HasExited -or $proc.MainModule.FileName -ine $images[$role]) {
            throw "Unexpected $role image"
        }
        if ($proc.StartTime -gt $born) { throw 'Replaced fixture ancestor' }
        $born = $proc.StartTime
        $parent = Get-CimInstance Win32_Process -Filter "ProcessId=$next" -Property ParentProcessId
        $next = [int]$parent.ParentProcessId
    }
    if ($held[$Kind].Id -ne $AppId -or $held.subject.Id -ne $SubjectId) {
        throw 'Unrelated application or subject'
    }

    # Same image, different parent. It must survive the application's exit.
    $start = [Diagnostics.ProcessStartInfo]::new($Subject, '--member')
    $start.UseShellExecute = $false
    $start.CreateNoWindow = $true
    $control = [Diagnostics.Process]::Start($start)
    if ($control.HasExited) { throw 'Control exited before observation' }
    foreach ($proc in $held.Values) {
        if ($proc.HasExited) { throw 'A fixture process exited before observation' }
    }
    [Console]::WriteLine('held')
    $clock = [Diagnostics.Stopwatch]::StartNew()
    $terminal = @{}
    $roles = @($images.Keys)
    [array]::Reverse($roles)
    foreach ($role in $roles) {
        $left = 15000 - $clock.ElapsedMilliseconds
        if ($left -le 0 -or !$held[$role].WaitForExit([int]$left)) { throw "$role did not exit" }
        $terminal[$role] = $held[$role].ExitCode
    }
    if ($control.HasExited) { throw 'Control did not survive' }
    $terminal | ConvertTo-Json -Compress
} finally {
    foreach ($proc in $held.Values) { $proc.Dispose() }
    if ($control) {
        if (!$control.HasExited) { $control.Kill() }
        if (!$control.WaitForExit(2000)) { throw 'Control did not retire' }
        $control.Dispose()
    }
}
