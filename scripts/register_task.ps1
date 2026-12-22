param(
    [switch]$Uninstall,
    [string]$Time = "09:05",
    [string]$TaskName = "GithubGrowth-Daily"
)
$ErrorActionPreference = "Stop"
if ($Uninstall) {
    if (Get-ScheduledTask -TaskName $TaskName -ErrorAction SilentlyContinue) {
        Unregister-ScheduledTask -TaskName $TaskName -Confirm:$false
        Write-Output "Removed scheduled task $TaskName"
    } else {
        Write-Output "Scheduled task $TaskName does not exist"
    }
    return
}
$root = Split-Path -Parent $PSScriptRoot
$entry = Join-Path $root "scripts\daily.mjs"
if (-not (Test-Path -LiteralPath $entry)) { throw "Daily entry not found: $entry" }
$node = "C:\Program Files\nodejs\node.exe"
if (-not (Test-Path -LiteralPath $node)) {
    $cmd = Get-Command node -ErrorAction SilentlyContinue
    if ($cmd) { $node = $cmd.Source } else { throw "Node.js not found; install Node 20+ or edit the node path in this script" }
}
$action = New-ScheduledTaskAction -Execute $node -Argument ("`"" + $entry + "`"") -WorkingDirectory $root
$trigger = New-ScheduledTaskTrigger -Daily -At $Time
$settings = New-ScheduledTaskSettingsSet -StartWhenAvailable -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries -MultipleInstances IgnoreNew -ExecutionTimeLimit (New-TimeSpan -Minutes 30)
$principal = New-ScheduledTaskPrincipal -UserId "$env:USERDOMAIN\$env:USERNAME" -LogonType Interactive -RunLevel Limited
Register-ScheduledTask -TaskName $TaskName -Action $action -Trigger $trigger -Settings $settings -Principal $principal -Description "Daily GitHub growth ledger: snapshot stars/forks/traffic for owned non-fork repos and write a Chinese brief (09:05 Asia/Shanghai)" -Force | Out-Null
$task = Get-ScheduledTask -TaskName $TaskName
$info = Get-ScheduledTaskInfo -TaskName $TaskName
Write-Output ("Registered {0} | state={1} | next={2} | dailyAt={3} | exec={4} | workdir={5}" -f $TaskName, $task.State, $info.NextRunTime, $Time, $node, $root)
