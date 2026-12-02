# Preflight for the per-user NSIS installer. Exit 0 when files are free,
# 10 when a running installation was found, and 1 when it cannot be closed.
param(
    [Parameter(Mandatory)][string]$Destination,
    [Parameter(Mandatory)][string]$Previous,
    [ValidateSet('Check','Close')][string]$Action = 'Check'
)
$ErrorActionPreference = 'Stop'
$roots = @(@($Previous, $Destination) | ForEach-Object {
    $folder = [IO.Path]::GetFullPath($_).TrimEnd('\')
    if ((Test-Path -LiteralPath (Join-Path $folder 'Hwpx Cowork.exe') -PathType Leaf) -and
        (Test-Path -LiteralPath (Join-Path $folder 'resources\payload\app\portable\personal.mjs') -PathType Leaf)) { $folder }
} | Sort-Object -Unique)
if (!$roots.Count) { exit 0 }
$apps = @($roots | ForEach-Object { Join-Path $_ 'Hwpx Cowork.exe' })
$nodes = @($roots | ForEach-Object { Join-Path $_ 'resources\runtime\node.exe' })
$setups = @($roots | ForEach-Object { Join-Path $_ 'resources\payload\app\scripts\setup-personal.mjs' })
$prefixes = @($roots | ForEach-Object { $_ + '\' })
$session = (Get-Process -Id $PID).SessionId

# 2026-12-02: every program started from the installation counts, not only the app and its Node runtime.
# Office helpers (xlsx-sidecar.exe and the GenOffice processes) also run from here, and one left behind
# kept the previous uninstaller from moving the old files, which then failed with "cannot be closed".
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

# The previous uninstaller moves every file out of the installation and gives up on the first one that
# another program still holds open (for example a scanner reading files right after the app closed).
# Wait until no file is held, so that the uninstaller does not fail with "cannot be closed".
function Get-BusyFiles {
    $busy = New-Object System.Collections.Generic.List[string]
    foreach ($root in $roots) {
        try { $files = [IO.Directory]::EnumerateFiles($root, '*', [IO.SearchOption]::AllDirectories) } catch { continue }
        foreach ($file in $files) {
            if ([IO.Path]::GetFileName($file) -like 'Uninstall *.exe') { continue }
            # Open the way a rename does (delete access, sharing everything): only a handle that does not
            # share delete makes this fail, and it does not read the file (no virus scan of 10,000 files).
            try { $stream = [IO.FileStream]::new($file, [IO.FileMode]::Open, [Security.AccessControl.FileSystemRights]::Delete, ([IO.FileShare]::ReadWrite -bor [IO.FileShare]::Delete), 4096, [IO.FileOptions]::None); $stream.Dispose() }
            catch {
                # 0x80070020 = sharing violation; other failures (permissions) are left to the uninstaller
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
        if ([datetime]::UtcNow -ge $until) { foreach ($file in $busy) { [Console]::Error.WriteLine("busy: $file") }; return $false }
        Start-Sleep -Milliseconds 1000
    }
}

# The previous uninstaller can match paths by prefix. Do not let it close
# another running copy in a similarly named directory during an upgrade.
foreach ($process in Get-CimInstance Win32_Process -Property ExecutablePath) {
    $file = $process.ExecutablePath
    if ($file -and $file.StartsWith($Previous, [StringComparison]::OrdinalIgnoreCase) -and
        !$file.StartsWith($Previous.TrimEnd('\') + '\', [StringComparison]::OrdinalIgnoreCase)) {
        Write-Error 'Another running program has a path that the previous uninstaller could match.'
    }
}
$active = @(Get-InstalledProcesses)
if (!$active.Count) {
    if (Wait-FilesFree 30) { exit 0 }
    exit 1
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
        if (Wait-FilesFree 30) { exit 0 }
        exit 1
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
