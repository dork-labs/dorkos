# Quits DorkOS on Windows the way a person does: close the window, then press
# "Quit DorkOS" in the box that says it is still running. An update installs only
# on a quit like this one, so ending the process would prove nothing.
#
# The box shows once per computer; windows.ts makes the app forget it was shown.
param([Parameter(Mandatory)][int]$AppPid)

$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName UIAutomationClient, UIAutomationTypes
$automation = [System.Windows.Automation.AutomationElement]
$scope = [System.Windows.Automation.TreeScope]

function New-Condition($property, $value) {
  New-Object System.Windows.Automation.PropertyCondition($property, $value)
}

# Call $find until it answers something, or fail naming what the app shows.
function Wait-For([string]$what, [scriptblock]$find) {
  $deadline = (Get-Date).AddSeconds(45)
  while ((Get-Date) -lt $deadline) {
    $found = & $find
    if ($found) { return $found }
    Start-Sleep -Milliseconds 500
  }
  $windows = $automation::RootElement.FindAll($scope::Children, $ofApp)
  foreach ($window in $windows) {
    Write-Host "Open window: '$($window.Current.Name)' ($($window.Current.ClassName))"
    $parts = $window.FindAll($scope::Descendants, [System.Windows.Automation.Condition]::TrueCondition)
    foreach ($part in $parts) {
      $can = ($part.GetSupportedPatterns() | ForEach-Object { $_.ProgrammaticName }) -join ', '
      $is = "$($part.Current.ControlType.ProgrammaticName), $($part.Current.ClassName), window $($part.Current.NativeWindowHandle)"
      Write-Host "  '$($part.Current.Name)' ($is) [$can]"
    }
  }
  throw "Timed out waiting for $what."
}

$ofApp = New-Condition $automation::ProcessIdProperty $AppPid
$app = Get-Process -Id $AppPid

Wait-For 'the main window' { $app.Refresh(); $app.MainWindowHandle -ne 0 } | Out-Null
Write-Host "Closing the window '$($app.MainWindowTitle)'."
if (-not $app.CloseMainWindow()) { throw 'The window did not take the close message.' }

# Windows shows this box's buttons to automation as plain panes with no "press",
# so find the button's own window and send it the click message instead.
function Find-QuitButton {
  $named = New-Condition $automation::NameProperty 'Quit DorkOS'
  $automation::RootElement.FindAll($scope::Children, $ofApp) | ForEach-Object {
    $_.FindAll($scope::Descendants, $named)
  } | Where-Object { $_.Current.NativeWindowHandle -ne 0 } | Select-Object -First 1
}

Add-Type -Namespace Native -Name User32 -MemberDefinition @'
[DllImport("user32.dll")] public static extern bool SetForegroundWindow(IntPtr window);
[DllImport("user32.dll")] public static extern bool PostMessage(IntPtr window, uint message, IntPtr w, IntPtr l);
'@
$BM_CLICK = 0x00F5

Wait-For 'the "Quit DorkOS" button' { Find-QuitButton } | Out-Null
Write-Host 'Pressing "Quit DorkOS".'
# A click can be lost while the box is not in front, so press until it closes.
Wait-For 'the box to close after pressing "Quit DorkOS"' {
  try {
    $button = Find-QuitButton
    if (-not $button) { return $true }
    $handle = [IntPtr]$button.Current.NativeWindowHandle
  } catch {
    return $false # It closed while we looked. The next look finds it gone.
  }
  [Native.User32]::SetForegroundWindow($handle) | Out-Null
  [Native.User32]::PostMessage($handle, $BM_CLICK, [IntPtr]::Zero, [IntPtr]::Zero) | Out-Null
  $false
} | Out-Null
