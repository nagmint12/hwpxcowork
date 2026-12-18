$ErrorActionPreference = 'Stop'
# A Python launcher may inherit PowerShell 7 module paths before the Windows PowerShell modules.
# Limit this change to the review process and its children.
$env:PSModulePath = (Join-Path $PSHOME 'Modules') + ';' + $env:PSModulePath
Get-Command Get-FileHash -ErrorAction Stop | Out-Null
$percent = if ($args[0] -eq 'browser') { 8 } elseif ($args[0] -eq 'memory') { 10 } else { 12 }
$cap = & "$PSScriptRoot/../cpu-cap.ps1" -TargetPid $PID -Percent $percent
if ($cap -notmatch 'OK') { throw "CPU hard cap failed: $cap" }
$env:REVIEW_CAPPED_PID = "$PID"
if ($args[0] -eq 'memory') {
  & node "$PSScriptRoot/memory.mjs" @args
  exit $LASTEXITCODE
}
& node "$PSScriptRoot/../feature-review.mjs" @args
exit $LASTEXITCODE
