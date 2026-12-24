# Installs the release like a user does and checks what only an installed Sareea DL shows: how it looks on a real desktop, a
# download that survives a kill, that it comes back when it was ended or hangs, that it stays away after Quit, that an update
# keeps it running, what it costs when idle, and that nothing is left after uninstalling.
# It changes the user's own Sareea DL, so run it on a test machine only: pwsh test/installed.ps1 <setup.exe>
param([Parameter(Mandatory)][string]$Setup)
$ErrorActionPreference = 'Stop'

$data = Join-Path $env:APPDATA 'Sareea DL'
$settings = Join-Path $data 'settings.json'
$runs = Join-Path $data 'logs\runs.log'
$downloads = Join-Path $env:USERPROFILE 'Downloads\Sareea'
$task = 'Sareea DL keep alive'
$run = 'HKCU:\Software\Microsoft\Windows\CurrentVersion\Run'
$helper = Join-Path $PSScriptRoot 'installed-helper.ts'
$work = Join-Path ([IO.Path]::GetTempPath()) "sareea-installed-$PID"
$null = New-Item -ItemType Directory $work

Add-Type -AssemblyName System.Windows.Forms, System.Drawing, UIAutomationClient, UIAutomationTypes
Add-Type -Namespace Win -Name Api -MemberDefinition @'
[DllImport("ntdll.dll")] public static extern int NtSuspendProcess(IntPtr process);
[DllImport("user32.dll")] public static extern bool SetForegroundWindow(IntPtr window);
[DllImport("user32.dll")] public static extern bool SetCursorPos(int x, int y);
[DllImport("user32.dll")] public static extern void mouse_event(uint flags, int x, int y, uint data, UIntPtr extra);
[DllImport("user32.dll")] public static extern bool PostMessage(IntPtr window, uint message, IntPtr w, IntPtr l);
'@
$Auto = [System.Windows.Automation.AutomationElement]
$Type = [System.Windows.Automation.ControlType]

function Wait-For([string]$what, [int]$seconds, [scriptblock]$check) {
  $watch = [Diagnostics.Stopwatch]::StartNew()
  while (!(& $check)) {
    if ($watch.Elapsed.TotalSeconds -gt $seconds) { Send-Shot 'timeout'; throw "$what`: not within $seconds s" }
    Start-Sleep -Milliseconds 200
  }
  Write-Host "$what`: $([int]$watch.Elapsed.TotalMilliseconds) ms"
}
function Assert([bool]$holds, [string]$what) {
  if (!$holds) { Send-Shot 'failed'; throw "Not true: $what" }
  Write-Host "ok: $what"
}
# `Start-Process -Wait` would also wait for the app an installer starts. Returns the exit code.
function Invoke-Program([string]$file, [string[]]$arguments) {
  $process = Start-Process $file -ArgumentList $arguments -PassThru
  $null = $process.Handle # without this the exit code is lost
  if (!$process.WaitForExit(120000)) { throw "$file $arguments`: still running after 120 s" }
  $process.ExitCode
}

function Get-All { @(Get-Process 'Sareea DL' -ErrorAction Ignore) }
# The main process is the one no other Sareea DL started.
function Get-Main {
  $all = @(Get-CimInstance Win32_Process -Filter "Name='Sareea DL.exe'")
  $id = ($all | Where-Object { $_.ParentProcessId -notin $all.ProcessId } | Select-Object -First 1).ProcessId
  if ($id) { Get-Process -Id $id -ErrorAction Ignore }
}
function Test-Answer { Test-Path "\\.\pipe\sareea-dl-$env:USERNAME" }
function Get-Runs { @(Get-Content $runs -ErrorAction Ignore | ForEach-Object { $_ -replace '^\S+ ', '' }) }
function Invoke-Check {
  Start-ScheduledTask $task
  Start-Sleep 2
}
function Set-Setting([hashtable]$change) {
  $all = @{}
  if (Test-Path $settings) { $all = Get-Content $settings -Raw | ConvertFrom-Json -AsHashtable }
  foreach ($key in $change.Keys) { $all[$key] = $change[$key] }
  $all | ConvertTo-Json -Depth 5 | Set-Content $settings -Encoding utf8NoBOM
}

function Find-Element($from, $type, [string]$name) {
  $from.FindFirst('Descendants', (New-Object System.Windows.Automation.AndCondition @(
    (New-Object System.Windows.Automation.PropertyCondition $Auto::NameProperty, $name),
    (New-Object System.Windows.Automation.PropertyCondition $Auto::ControlTypeProperty, $type))))
}
function Get-Window {
  $main = Get-Main
  if ($main -and $main.MainWindowHandle -ne 0) { $Auto::FromHandle($main.MainWindowHandle) }
}
# Presses a button of the window by its name, like a screen reader does.
function Invoke-Button([string]$name) {
  $script:found = $null
  Wait-For "the button $name" 30 { $w = Get-Window; if ($w) { $script:found = Find-Element $w $Type::Button $name }; $null -ne $script:found }
  $script:found.GetCurrentPattern([System.Windows.Automation.InvokePattern]::Pattern).Invoke()
}
function Invoke-Click($element, [switch]$Right) {
  $r = $element.Current.BoundingRectangle
  $null = [Win.Api]::SetCursorPos([int]($r.X + $r.Width / 2), [int]($r.Y + $r.Height / 2))
  Start-Sleep -Milliseconds 200
  $down, $up = if ($Right) { 8, 16 } else { 2, 4 }
  [Win.Api]::mouse_event($down, 0, 0, 0, [UIntPtr]::Zero)
  [Win.Api]::mouse_event($up, 0, 0, 0, [UIntPtr]::Zero)
}

# Prints the screen as numbered base64 lines, because the log is easier to reach than an artifact.
function Send-Shot([string]$name) {
  $area = [System.Windows.Forms.SystemInformation]::VirtualScreen
  $picture = New-Object System.Drawing.Bitmap $area.Width, $area.Height
  [System.Drawing.Graphics]::FromImage($picture).CopyFromScreen($area.Location, [System.Drawing.Point]::Empty, $area.Size)
  $stream = New-Object System.IO.MemoryStream
  $picture.Save($stream, [System.Drawing.Imaging.ImageFormat]::Jpeg)
  $text = [Convert]::ToBase64String($stream.ToArray())
  $parts = [Math]::Ceiling($text.Length / 8000)
  for ($i = 0; $i -lt $parts; $i++) { Write-Host ("@@IMG $name.jpg $i $parts " + $text.Substring($i * 8000, [Math]::Min(8000, $text.Length - $i * 8000))) }
}

# CPU of all its processes over 20 s, and the memory that is really theirs.
function Measure-App([string]$what) {
  $before = @{}
  Get-All | ForEach-Object { $before[$_.Id] = $_.TotalProcessorTime.TotalMilliseconds }
  Start-Sleep 20
  $cpu = 0
  Get-All | ForEach-Object { $cpu += $_.TotalProcessorTime.TotalMilliseconds - [double]$before[$_.Id] }
  $ids = (Get-All).Id
  $memory = (Get-CimInstance Win32_PerfFormattedData_PerfProc_Process | Where-Object { $_.IDProcess -in $ids } | Measure-Object WorkingSetPrivate -Sum).Sum
  Write-Host ("MEASURE {0}: {1:n2} % of one core, {2:n0} MB private in {3} processes" -f $what, ($cpu / 200), ($memory / 1MB), $ids.Count)
  @{ Cpu = $cpu / 200; Memory = $memory / 1MB }
}

$server = $null
try {
  $server = Start-Process node -ArgumentList "`"$helper`"", 'serve', "`"$work`"" -PassThru -WindowStyle Hidden
  Wait-For 'the local server' 30 { Test-Path (Join-Path $work 'url') }
  $site = Get-Content (Join-Path $work 'url')

  Assert ((Invoke-Program $Setup '/S') -eq 0) 'the installer succeeds'
  $entry = Get-ItemProperty 'HKCU:\Software\Microsoft\Windows\CurrentVersion\Uninstall\*' | Where-Object { $_.DisplayName -like 'Sareea DL*' }
  $folder = Split-Path ($entry.UninstallString -replace '^"([^"]+)".*', '$1')
  $exe = Join-Path $folder 'Sareea DL.exe'
  Write-Host "installed in $folder, $($entry.DisplayName)"
  foreach ($file in $exe, (Join-Path $folder 'sareea-dl-host.exe'), (Join-Path $folder 'resources\extension\manifest.json')) { Assert (Test-Path $file) "$file is installed" }
  Assert (!(Get-All)) 'a silent first install starts nothing'

  # The first start, as a new user sees it.
  Start-Process $exe
  Wait-For 'the first start answers' 60 { Test-Answer }
  Wait-For 'the window is there' 30 { (Get-Main).MainWindowHandle -ne 0 }
  Wait-For 'the task is registered' 30 { Get-ScheduledTask $task -ErrorAction Ignore }
  Wait-For 'it starts with Windows' 10 { (Get-ItemProperty $run).'com.sareea.dl' -like '*--hidden*' }
  Start-Sleep 5
  Send-Shot '1-first-start'
  $null = Measure-App 'window open, nothing to do'

  # A link from the browser, with the Add dialog, to the finished file.
  & node $helper add "$site/big.bin" 'big.bin'
  Assert ($LASTEXITCODE -eq 0) 'the app takes a link'
  Start-Sleep 2
  Send-Shot '2-add-dialog'
  Invoke-Button 'Download'
  Wait-For 'it writes the partial file' 20 { Get-ChildItem $downloads -Recurse -Filter 'big.bin.part' -ErrorAction Ignore }
  Start-Sleep 9
  Send-Shot '3-downloading'

  # Killed in the middle. The task brings it back by itself within five minutes, and the download goes on.
  $first = (Get-Main).Id
  Invoke-Check
  Assert ((Get-Main).Id -eq $first) 'the check leaves a healthy app alone'
  Stop-Process -Id $first -Force
  Wait-For 'it is gone' 15 { !(Get-All) }
  Assert (!(Get-ChildItem $downloads -Recurse -Filter 'big.bin')) 'the download was not finished yet'
  Wait-For 'WINDOWS BROUGHT IT BACK after a kill, without help' 330 { Test-Answer }
  $file = { Get-ChildItem $downloads -Recurse -Filter 'big.bin' }
  Wait-For 'the killed download is finished' 120 { & $file }
  Assert ((Get-FileHash (& $file).FullName).Hash -eq (Get-Content (Join-Path $work 'big.bin.sha256'))) 'the file is whole, byte for byte'
  Start-Sleep 5
  $idle = Measure-App 'hidden, nothing to do'
  Assert ($idle.Cpu -lt 2) 'it rests when there is nothing to do'

  # Hanging, hidden and with a window.
  foreach ($visible in $false, $true) {
    if ($visible) {
      Start-Process $exe
      Wait-For 'a second start opens the window' 30 { (Get-Main).MainWindowHandle -ne 0 }
      Start-Sleep 3
    }
    $hung = Get-Main
    $null = [Win.Api]::NtSuspendProcess($hung.Handle)
    Start-Sleep 6
    Invoke-Check
    Wait-For "the hanging app is replaced (window: $visible)" 110 { $now = Get-Main; $now -and $now.Id -ne $hung.Id }
    Wait-For 'and answers' 60 { Test-Answer }
  }

  # The rest of the looks: a finished file, then Arabic in the dark, at another scale.
  Start-Process $exe
  Wait-For 'the window is there' 30 { (Get-Main).MainWindowHandle -ne 0 }
  Start-Sleep 4
  Send-Shot '4-after-return'
  $window = (Get-Main).MainWindowHandle
  $null = [Win.Api]::PostMessage($window, 0x10, [IntPtr]::Zero, [IntPtr]::Zero)
  Start-Sleep 4
  Assert ($null -ne (Get-Main)) 'closing the window keeps it next to the clock'
  Send-Shot '5-closed-to-tray'

  # Quit, from the menu next to the clock. Hidden icons live behind an arrow.
  $bar = $Auto::RootElement.FindFirst('Children', (New-Object System.Windows.Automation.PropertyCondition $Auto::ClassNameProperty, 'Shell_TrayWnd'))
  $all = $bar.FindAll('Descendants', [System.Windows.Automation.Condition]::TrueCondition)
  $arrow = $all | Where-Object { $_.Current.Name -match 'hidden icons' } | Select-Object -First 1
  if ($arrow) { Invoke-Click $arrow; Start-Sleep 2 }
  $icon = $null
  $islands = $Auto::RootElement.FindAll('Children', [System.Windows.Automation.Condition]::TrueCondition) | Where-Object { $_.Current.ClassName -match 'Overflow|Shell_TrayWnd' }
  foreach ($island in $islands) {
    foreach ($e in $island.FindAll('Descendants', [System.Windows.Automation.Condition]::TrueCondition)) {
      Write-Host "  $($island.Current.ClassName): [$($e.Current.ControlType.ProgrammaticName)] $($e.Current.Name)"
      if ($e.Current.Name -like 'Sareea DL*' -and $island.Current.ClassName -match 'Overflow') { $icon = $e }
    }
  }
  Assert ($null -ne $icon) 'the icon is next to the clock'
  Write-Host "tray: $($icon.Current.Name)"
  Invoke-Click $icon -Right
  Start-Sleep 2
  Send-Shot '6-tray-menu'
  $quit = Find-Element $Auto::RootElement $Type::MenuItem 'Quit'
  Assert ($null -ne $quit) 'the menu has Quit'
  Invoke-Click $quit
  Wait-For 'Quit ends it' 15 { !(Get-All) }
  Assert ((Get-Runs)[-1] -eq 'exit quit') 'the log says that the user quit'
  Invoke-Check
  Start-Sleep 5
  Assert (!(Get-All)) 'it stays away after Quit'

  Set-Setting @{ language = 'ar'; theme = 'dark'; detailsOpen = $true }
  Start-Process $exe
  Wait-For 'the window is there' 30 { (Get-Main).MainWindowHandle -ne 0 }
  & node $helper add "$site/small.pdf" 'تقرير المبيعات 2026.pdf'
  Start-Sleep 3
  Send-Shot '7-arabic-add'
  Invoke-Button 'تنزيل'
  Start-Sleep 4
  Send-Shot '8-arabic-dark'
  Assert ($null -ne (Get-ChildItem $downloads -Recurse -Filter 'تقرير المبيعات 2026.pdf')) 'an Arabic file name arrives'

  # An update over the running app: it is closed properly and is back afterwards.
  Assert ((Invoke-Program $Setup '/S') -eq 0) 'the update succeeds'
  Wait-For 'it is back after a silent update' 60 { Test-Answer }
  Assert ((Get-Runs) -contains 'exit update') 'the update let it save and end'
  Wait-For 'with its task' 30 { Get-ScheduledTask $task -ErrorAction Ignore }

  # Uninstalled while it runs. The uninstaller goes on in a copy of itself.
  $null = Invoke-Program (Get-ChildItem $folder -Filter 'Uninstall*.exe').FullName '/S'
  Wait-For 'the program is removed' 60 { !(Test-Path $exe) }
  Start-Sleep 2
  Assert (!(Get-All)) 'nothing runs after uninstalling'
  Assert (!(Get-ScheduledTask $task -ErrorAction Ignore)) 'the task is removed'
  Assert ($null -eq (Get-ItemProperty $run).'com.sareea.dl') 'the start entry is removed'
  Assert ((Test-Path $settings) -and (& $file)) 'settings and downloads are kept'
} finally {
  if ($server) { Stop-Process -Id $server.Id -Force -ErrorAction Ignore }
  Get-CimInstance Win32_Process -Filter "Name='Sareea DL.exe'" | ForEach-Object { Write-Host "left: $($_.ProcessId) from $($_.ParentProcessId), $($_.CreationDate), $($_.CommandLine)" }
  Write-Host '--- runs.log'
  Get-Content $runs -ErrorAction Ignore
  Write-Host '--- the app''s log'
  Get-ChildItem (Join-Path $data 'logs') -Filter 'sareea-*' -ErrorAction Ignore | Get-Content | Select-String 'warn|error' | Select-Object -Last 30
  Remove-Item $work -Recurse -Force -ErrorAction Ignore
}
