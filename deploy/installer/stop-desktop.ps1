# Helper for the per-user NSIS installer (deploy/installer/update.nsh).
#   Check   exit 0 when nothing of the installation runs, 10 when something runs, 1 when files stay busy.
#   Close   ask the running app and its servers to close (their own save dialogs included), 0 when done, 1 otherwise.
#   Park    (installer only, after Check/Close) rename the previous installation folder to "<folder>.old-<time>"
#           on the same volume, so the previous uninstaller never runs. 0 = parked or nothing to park.
#   Restore (installer failed) put the parked folder and the registry entries back. 0 = restored.
#   Finish  (installer succeeded) move the old folder's logs to %APPDATA%\Hwpx Cowork\logs and delete the old folder.
#
# 2026-12-02 why Park: the previous uninstaller (NSIS 3.04, not long-path aware) moves every file one by one to
# %TEMP%\nsXXXX.tmp\old-install and gives up on the first path it cannot handle. 0.6.x wrote AI debug logs inside
# the installation (resources\payload\app\logs\ai-debug, paths up to 316 characters), so every update failed with
# "Hwpx Cowork cannot be closed". Renaming the whole folder is one call on a short path and does not care how deep
# the files inside are. Diagnostics go to %LOCALAPPDATA%\Hwpx Cowork Setup\setup.log (paths, codes, never log contents).
param(
    [Parameter(Mandatory)][string]$Destination,
    [Parameter(Mandatory)][string]$Previous,
    [ValidateSet('Check','Close','Park','Restore','Finish')][string]$Action = 'Check',
    [string]$UninstallKey = '',
    [string]$InstallKey = ''
)
$ErrorActionPreference = 'Stop'

$stateDir = Join-Path $env:LOCALAPPDATA 'Hwpx Cowork Setup'
$stateFile = Join-Path $stateDir 'parked.json'
$logFile = Join-Path $stateDir 'setup.log'
function Write-SetupLog([string]$step, [string]$message) {
    try {
        [IO.Directory]::CreateDirectory($stateDir) | Out-Null
        if ((Test-Path -LiteralPath $logFile) -and (Get-Item -LiteralPath $logFile).Length -gt 1MB) { Move-Item -LiteralPath $logFile -Destination ($logFile + '.1') -Force }
        [IO.File]::AppendAllText($logFile, ('{0} [{1}] {2}{3}' -f (Get-Date -Format 's'), $step, $message, [Environment]::NewLine), [Text.Encoding]::UTF8)
    } catch { }
    [Console]::Error.WriteLine("[$step] $message")
}
function Get-ErrorText($err) {
    $base = $err.Exception.GetBaseException()
    $code = $base.HResult
    $win32 = if (($code -band 0xFFFF0000) -eq 0x80070000) { $code -band 0xFFFF } else { $null }
    "$($base.GetType().Name) hresult=0x$('{0:X8}' -f $code)" + $(if ($null -ne $win32) { " win32=$win32" } else { '' }) + " $($base.Message)"
}
function Resolve-Folder([string]$path) {
    if (!$path) { return $null }
    try { return [IO.Path]::GetFullPath($path).TrimEnd('\') } catch { return $null }
}
function Test-Installation([string]$folder) {
    (Test-Path -LiteralPath (Join-Path $folder 'Hwpx Cowork.exe') -PathType Leaf) -and
    (Test-Path -LiteralPath (Join-Path $folder 'resources\payload\app\portable\personal.mjs') -PathType Leaf)
}
function Test-Reparse([string]$folder) {
    ((Get-Item -LiteralPath $folder -Force).Attributes -band [IO.FileAttributes]::ReparsePoint) -ne 0
}
function Read-State {
    if (!(Test-Path -LiteralPath $stateFile)) { return [pscustomobject]@{ run = ''; entries = @(); registry = @() } }
    $state = Get-Content -LiteralPath $stateFile -Raw -Encoding UTF8 | ConvertFrom-Json
    if (!$state.entries) { $state | Add-Member -Force entries @() }
    if (!$state.registry) { $state | Add-Member -Force registry @() }
    return $state
}
function Save-State($state) {
    [IO.Directory]::CreateDirectory($stateDir) | Out-Null
    if (!@($state.entries).Count) {
        foreach ($file in @($state.registry)) { if ($file -and (Test-Path -LiteralPath $file)) { Remove-Item -LiteralPath $file -Force } }
        if (Test-Path -LiteralPath $stateFile) { Remove-Item -LiteralPath $stateFile -Force }
        return
    }
    $tmp = $stateFile + '.tmp'
    [IO.File]::WriteAllText($tmp, ($state | ConvertTo-Json -Depth 5), [Text.Encoding]::UTF8)
    Move-Item -LiteralPath $tmp -Destination $stateFile -Force
}
# A parked folder is "<from>.old-<yyyyMMdd-HHmmss>[-n]" next to <from>. Restore and Finish refuse anything else,
# so a damaged or edited state file cannot point them at an unrelated folder.
function Test-ParkedPair([string]$from, [string]$to) {
    if (!$from -or !$to) { return $false }
    $leaf = [IO.Path]::GetFileName($to)
    if ($leaf -notmatch '\.old-\d{8}-\d{6}(-\d+)?$') { return $false }
    $base = $to -replace '\.old-\d{8}-\d{6}(-\d+)?$', ''
    return [string]::Equals($base, $from, [StringComparison]::OrdinalIgnoreCase)
}
# reg.exe and cmd's rd write to stderr also when they succeed (the "operation completed" line after reg import) or for a
# missing key (reg export). Under 'Stop', Windows PowerShell 5.1 turns redirected native stderr into a terminating
# error, so Park ended with code 1 after it had already renamed the folder, and Restore ended with code 1 after it
# had put the folder back (2026-12-18). These tools run with 'Continue' and are judged by their exit code or result.
function Invoke-Tool([string]$exe) {
    $ErrorActionPreference = 'Continue'
    & $exe @args 2>$null | Out-Null
    return $LASTEXITCODE
}
# Long-path safe removal that does not follow junctions or symbolic links (rd removes the link itself).
function Remove-Tree([string]$folder) {
    if (!(Test-Path -LiteralPath $folder)) { return $true }
    $cmd = Join-Path $env:SystemRoot 'System32\cmd.exe'
    $null = Invoke-Tool $cmd /d /c "rd /s /q `"\\?\$folder`""
    if (Test-Path -LiteralPath $folder) { $null = Invoke-Tool $cmd /d /c "rd /s /q `"\\?\$folder`"" }
    return !(Test-Path -LiteralPath $folder)
}
function Count-Files([string]$folder) {
    try { return @([IO.Directory]::EnumerateFiles('\\?\' + $folder, '*', [IO.SearchOption]::AllDirectories)).Count } catch { return -1 }
}

$runId = Get-Date -Format 'yyyyMMdd-HHmmss'

if ($Action -eq 'Park') {
    $state = Read-State
    $entries = New-Object System.Collections.Generic.List[object]
    foreach ($e in @($state.entries)) { $entries.Add($e) }   # older parked folders not cleaned yet: Finish removes them too
    $parked = New-Object System.Collections.Generic.List[object]
    $candidates = @(@($Previous, $Destination) | ForEach-Object { Resolve-Folder $_ } | Where-Object { $_ } | Sort-Object -Unique)
    foreach ($folder in $candidates) {
        if (!(Test-Path -LiteralPath $folder -PathType Container)) { continue }
        if (!(Test-Installation $folder)) { Write-SetupLog 'park' "not an installation, left as is: $folder"; continue }
        if (Test-Reparse $folder) { Write-SetupLog 'park' "refused: installation folder is a junction or symbolic link: $folder"; exit 21 }
        $parent = [IO.Path]::GetDirectoryName($folder)
        if (!$parent) { Write-SetupLog 'park' "refused: installation folder is a drive root: $folder"; exit 22 }
        $target = "$folder.old-$runId"; $n = 1
        while (Test-Path -LiteralPath $target) { $target = "$folder.old-$runId-$n"; $n++ }
        $done = $false; $last = $null
        $until = [datetime]::UtcNow.AddSeconds(30)
        do {
            try { [IO.Directory]::Move($folder, $target); $done = $true }
            catch { $last = $_; Start-Sleep -Milliseconds 1000 }
        } while (!$done -and [datetime]::UtcNow -lt $until)
        if (!$done) {
            Write-SetupLog 'park' "could not rename $folder -> $target : $(Get-ErrorText $last)"
            # Name up to five files that another program holds open (relative paths only)
            try {
                $busy = 0
                foreach ($file in [IO.Directory]::EnumerateFiles('\\?\' + $folder, '*', [IO.SearchOption]::AllDirectories)) {
                    try { $s = [IO.FileStream]::new($file, [IO.FileMode]::Open, [Security.AccessControl.FileSystemRights]::Delete, ([IO.FileShare]::ReadWrite -bor [IO.FileShare]::Delete), 4096, [IO.FileOptions]::None); $s.Dispose() }
                    catch { Write-SetupLog 'park' ("busy: " + $file.Substring(4 + $folder.Length)); if (++$busy -ge 5) { break } }
                }
            } catch { }
            # Put back what this run already moved, then stop before any file is extracted
            foreach ($p in $parked) { try { [IO.Directory]::Move($p.to, $p.from) } catch { Write-SetupLog 'park' "could not put back $($p.to): $(Get-ErrorText $_)" } }
            exit 30
        }
        Write-SetupLog 'park' "parked $folder -> $target"
        $entry = [pscustomobject]@{ from = $folder; to = $target; run = $runId }
        $parked.Add($entry); $entries.Add($entry)
    }
    if (!$parked.Count) { exit 0 }
    # Registry entries as they were, for Restore (the installer rewrites them after extracting)
    $registry = @()
    $reg = Join-Path $env:SystemRoot 'System32\reg.exe'
    foreach ($pair in @(@('uninstall', $UninstallKey), @('install', $InstallKey))) {
        if (!$pair[1]) { continue }
        $file = Join-Path $stateDir "registry-$($pair[0])-$runId.reg"
        $code = Invoke-Tool $reg export ('HKCU\' + $pair[1]) $file /y
        if ($code -eq 0) { $registry += $file } else { Write-SetupLog 'park' "registry export failed ($code): HKCU\$($pair[1])" }
    }
    Save-State ([pscustomobject]@{ run = $runId; entries = $entries.ToArray(); registry = $registry })
    exit 0
}

if ($Action -eq 'Restore') {
    $state = Read-State
    $current = @($state.entries | Where-Object { $_.run -eq $state.run })
    $failed = $false
    [array]::Reverse($current)
    foreach ($e in $current) {
        if (!(Test-ParkedPair $e.from $e.to) -or !(Test-Path -LiteralPath $e.to)) { Write-SetupLog 'restore' "skipped: $($e.to)"; continue }
        try {
            if (Test-Path -LiteralPath $e.from) {
                # What the failed install left behind goes aside first (removed when possible)
                $aside = "$($e.from).failed-$runId"
                [IO.Directory]::Move($e.from, $aside)
                if (!(Remove-Tree $aside)) { Write-SetupLog 'restore' "left partial files at $aside" }
            }
            [IO.Directory]::Move($e.to, $e.from)
            Write-SetupLog 'restore' "restored $($e.to) -> $($e.from)"
        } catch { $failed = $true; Write-SetupLog 'restore' "could not restore $($e.to): $(Get-ErrorText $_)"; continue }
    }
    if (!$failed) {
        $reg = Join-Path $env:SystemRoot 'System32\reg.exe'
        foreach ($file in @($state.registry)) {
            if (!$file -or !(Test-Path -LiteralPath $file)) { continue }
            $code = Invoke-Tool $reg import $file
            if ($code -ne 0) { Write-SetupLog 'restore' "registry import failed ($code): $file" }
        }
        $state.entries = @($state.entries | Where-Object { $_.run -ne $state.run })
        Save-State $state
        exit 0
    }
    exit 1
}

if ($Action -eq 'Finish') {
    $state = Read-State
    $left = New-Object System.Collections.Generic.List[object]
    foreach ($e in @($state.entries)) {
        if (!(Test-Path -LiteralPath $e.to)) { continue }
        if (!(Test-ParkedPair $e.from $e.to) -or (Test-Reparse $e.to)) { Write-SetupLog 'finish' "skipped (not a parked installation): $($e.to)"; $left.Add($e); continue }
        # The logs 0.6.x wrote inside the installation (AI debug logs among them) are user data: keep them
        $logs = Join-Path $e.to 'resources\payload\app\logs'
        if (Test-Path -LiteralPath $logs) {
            $dest = Join-Path $env:APPDATA ('Hwpx Cowork\logs\previous-install-' + ($e.to -replace '^.*\.old-', ''))
            $count = Count-Files $logs
            try {
                [IO.Directory]::CreateDirectory([IO.Path]::GetDirectoryName($dest)) | Out-Null
                if (Test-Path -LiteralPath $dest) { $dest = "$dest-$runId" }
                try { [IO.Directory]::Move($logs, $dest) }   # same volume: one rename, contents untouched
                catch {
                    $robocopy = Join-Path $env:SystemRoot 'System32\robocopy.exe'
                    & $robocopy $logs $dest /E /MOVE /COPY:DAT /R:2 /W:1 /NP /NFL /NDL /NJH /NJS | Out-Null
                    if ($LASTEXITCODE -ge 8) { throw "robocopy exit $LASTEXITCODE" }
                }
                if ((Test-Path -LiteralPath $logs) -and (Count-Files $logs) -gt 0) { throw 'files remain in the old logs folder' }
                if ((Count-Files $dest) -ne $count) { throw "file count differs after move ($count -> $(Count-Files $dest))" }
                Write-SetupLog 'finish' "moved $count log file(s) to $dest"
            } catch { Write-SetupLog 'finish' "kept the old folder, logs not moved: $(if ($_.Exception) { Get-ErrorText $_ } else { $_ })"; $left.Add($e); continue }
        }
        if (Remove-Tree $e.to) { Write-SetupLog 'finish' "removed $($e.to)" }
        else { Write-SetupLog 'finish' "could not remove $($e.to) (it is retried by the next installation)"; $left.Add($e) }
    }
    $state.entries = $left.ToArray()
    Save-State $state
    exit 0
}

# ── Check / Close ──
$roots = @(@($Previous, $Destination) | ForEach-Object {
    $folder = Resolve-Folder $_
    if ($folder -and (Test-Installation $folder)) { $folder }
} | Sort-Object -Unique)
if (!$roots.Count) { exit 0 }
$apps = @($roots | ForEach-Object { Join-Path $_ 'Hwpx Cowork.exe' })
$nodes = @($roots | ForEach-Object { Join-Path $_ 'resources\runtime\node.exe' })
$setups = @($roots | ForEach-Object { Join-Path $_ 'resources\payload\app\scripts\setup-personal.mjs' })
$prefixes = @($roots | ForEach-Object { $_ + '\' })
$session = (Get-Process -Id $PID).SessionId

# 2026-12-02: every program started from the installation counts, not only the app and its Node runtime.
# Office helpers (xlsx-sidecar.exe and the GenOffice processes) also run from here.
# The uninstaller of this installation may run in place, so it is not counted.
function Test-InRoots($file) {
    if (!$file) { return $false }
    foreach ($prefix in $prefixes) { if ($file.StartsWith($prefix, [StringComparison]::OrdinalIgnoreCase)) { return $true } }
    return $false
}
function Get-InstalledProcesses {
    Get-CimInstance Win32_Process |
        Where-Object { (Test-InRoots $_.ExecutablePath) -and ([IO.Path]::GetFileName($_.ExecutablePath) -notlike 'Uninstall *.exe') }
}

# The folder rename (Park) and the uninstaller fail while another program holds a file without sharing delete
# (for example a scanner reading files right after the app closed). Wait until no file is held.
function Get-BusyFiles {
    $busy = New-Object System.Collections.Generic.List[string]
    foreach ($root in $roots) {
        # \\?\ paths: files deeper than 260 characters must not stop the check (Windows without long paths enabled)
        try { $files = @([IO.Directory]::EnumerateFiles('\\?\' + $root, '*', [IO.SearchOption]::AllDirectories)) } catch { continue }
        foreach ($file in $files) {
            if ([IO.Path]::GetFileName($file) -like 'Uninstall *.exe') { continue }
            # Open the way a rename does (delete access, sharing everything): only a handle that does not
            # share delete makes this fail, and it does not read the file (no virus scan of 10,000 files).
            try { $stream = [IO.FileStream]::new($file, [IO.FileMode]::Open, [Security.AccessControl.FileSystemRights]::Delete, ([IO.FileShare]::ReadWrite -bor [IO.FileShare]::Delete), 4096, [IO.FileOptions]::None); $stream.Dispose() }
            catch {
                # 0x80070020 = sharing violation; other failures (permissions) are left to the next step
                if ($_.Exception.GetBaseException().HResult -eq -2147024864) { $busy.Add($file); if ($busy.Count -ge 5) { return ,$busy.ToArray() } }
            }
        }
    }
    return ,$busy.ToArray()
}
function Wait-FilesFree([int]$Seconds) {
    $until = [datetime]::UtcNow.AddSeconds($Seconds)
    while ($true) {
        $busy = Get-BusyFiles
        if (!$busy.Count) { return $true }
        if ([datetime]::UtcNow -ge $until) { foreach ($file in $busy) { Write-SetupLog 'check' ('busy: ' + $file) }; return $false }
        Start-Sleep -Milliseconds 1000
    }
}
function Complete-Check {
    if (!(Wait-FilesFree 30)) { exit 1 }
    exit 0
}

$active = @(Get-InstalledProcesses)
if (!$active.Count) {
    Complete-Check
}
if ($Action -eq 'Check') { exit 10 }

# Close the editor's unowned window even when its child runner window is in
# front. The editor retains its normal save/discard/cancel dialog.
Add-Type -TypeDefinition @"
using System;
using System.Collections.Generic;
using System.Runtime.InteropServices;
using System.Text;
public static class CoworkSetup {
    delegate bool Visit(IntPtr hwnd, IntPtr state);
    [DllImport("user32.dll")] static extern bool EnumWindows(Visit callback, IntPtr state);
    [DllImport("user32.dll")] static extern uint GetWindowThreadProcessId(IntPtr hwnd, out uint pid);
    [DllImport("user32.dll")] static extern IntPtr GetWindow(IntPtr hwnd, uint cmd);
    [DllImport("user32.dll", CharSet=CharSet.Unicode)] static extern int GetClassName(IntPtr hwnd, StringBuilder name, int length);
    [DllImport("user32.dll")] static extern bool IsWindowVisible(IntPtr hwnd);
    [DllImport("user32.dll")] static extern bool PostMessage(IntPtr hwnd, uint message, IntPtr w, IntPtr l);
    [DllImport("shell32.dll", CharSet=CharSet.Unicode)] static extern IntPtr CommandLineToArgvW(string cmd, out int count);
    [DllImport("kernel32.dll")] static extern IntPtr LocalFree(IntPtr ptr);
    public static bool RequestClose(uint target) {
        bool sent = false;
        EnumWindows(delegate(IntPtr hwnd, IntPtr state) {
            uint pid; GetWindowThreadProcessId(hwnd, out pid);
            if (pid != target || !IsWindowVisible(hwnd) || GetWindow(hwnd, 4) != IntPtr.Zero) return true;
            var name = new StringBuilder(128); GetClassName(hwnd, name, name.Capacity);
            if (name.ToString() == "Chrome_WidgetWin_1")
                sent |= PostMessage(hwnd, 0x0010, IntPtr.Zero, IntPtr.Zero);
            return true;
        }, IntPtr.Zero);
        return sent;
    }
    public static string[] Arguments(string cmd) {
        int count; var ptr = CommandLineToArgvW(cmd, out count);
        if (ptr == IntPtr.Zero) throw new InvalidOperationException("Invalid process command line");
        try {
            var args = new string[count];
            for (int i = 0; i < count; i++) args[i] = Marshal.PtrToStringUni(Marshal.ReadIntPtr(ptr, i * IntPtr.Size));
            return args;
        } finally { LocalFree(ptr); }
    }
}
"@

function Request-SetupStop($process) {
    $argv = [CoworkSetup]::Arguments($process.CommandLine)
    if ($argv.Length -lt 4 -or $argv[1] -notin $setups -or $argv -notcontains '--serve') { return }
    $index = [array]::IndexOf($argv, '--user-dir')
    if ($index -lt 0 -or $index + 1 -ge $argv.Length) { return }
    $dir = $argv[$index + 1]
    if (![IO.Path]::IsPathRooted($dir)) { return }
    $lock = Get-Content -LiteralPath (Join-Path $dir 'setup-runtime.lock') -Raw | ConvertFrom-Json
    if ($lock.pid -ne $process.ProcessId) { return }
    # Use the setup helper's own IPC file. It drains its worker and server.
    $stop = Join-Path $dir 'setup-stop.json'
    if (Test-Path -LiteralPath $stop) { return }
    $tmp = Join-Path $dir ('setup-stop-' + [guid]::NewGuid() + '.tmp')
    try {
        [IO.File]::WriteAllText($tmp, ('{"pid":' + $process.ProcessId + '}'))
        [IO.File]::Move($tmp, $stop)
    } finally {
        if ([IO.File]::Exists($tmp)) { [IO.File]::Delete($tmp) }
    }
}

$requested = @{}
$limit = [datetime]::UtcNow.AddSeconds(90)
$ownersGoneAt = $null
do {
    foreach ($process in $active) {
        if ($process.SessionId -ne $session) { continue }
        $id = "$($process.ProcessId)/$($process.CreationDate.Ticks)"
        if ($requested.ContainsKey($id)) { continue }
        if ($process.ExecutablePath -in $apps -and $process.CommandLine -notmatch '\s--type=') {
            if ([CoworkSetup]::RequestClose($process.ProcessId)) { $requested[$id] = $true }
        } elseif ($process.ExecutablePath -in $nodes -and $process.CommandLine -match 'setup-personal\.mjs') {
            Request-SetupStop $process
            $requested[$id] = $true
        }
    }
    Start-Sleep -Milliseconds 500
    $active = @(Get-InstalledProcesses)
    if (!$active.Count) {
        Complete-Check
    }
    # Once the app windows and the setup helpers have finished (their own save dialogs included),
    # helpers still running from the installation are left behind by them: give them 10 seconds, then end them.
    $owners = @($active | Where-Object { ($_.ExecutablePath -in $apps -and $_.CommandLine -notmatch '\s--type=') -or
        ($_.ExecutablePath -in $nodes -and $_.CommandLine -match 'setup-personal\.mjs') })
    if ($owners.Count) { $ownersGoneAt = $null }
    elseif (!$ownersGoneAt) { $ownersGoneAt = [datetime]::UtcNow }
    elseif ([datetime]::UtcNow -ge $ownersGoneAt.AddSeconds(10)) {
        foreach ($process in $active) {
            if ($process.SessionId -eq $session) { Stop-Process -Id $process.ProcessId -Force -ErrorAction SilentlyContinue }
        }
    }
} while ([datetime]::UtcNow -lt $limit)
exit 1
