param(
    [ValidateSet("Start", "Stop", "Status", "Prepare", "RunComponent")]
    [string]$Action = "Start",
    [ValidateSet("Collector", "Prometheus", "Tempo", "Grafana")]
    [string]$Component,
    [string]$RuntimeRoot,
    [ValidateRange(30, 600)]
    [int]$StartupTimeoutSeconds = 90,
    [ValidateRange(2, 300)]
    [int]$HealthCheckIntervalSeconds = 10,
    [ValidateRange(2, 60)]
    [int]$HealthFailureThreshold = 6,
    [switch]$SkipDownload
)

$ErrorActionPreference = "Stop"
$ProgressPreference = "SilentlyContinue"

if ([string]::IsNullOrWhiteSpace($RuntimeRoot)) {
    $RuntimeRoot = "C:\ProgramData\LCT\observability"
}
$RuntimeRoot = [IO.Path]::GetFullPath($RuntimeRoot)

$Versions = @{
    Collector = "0.159.0"
    Prometheus = "3.13.0"
    Tempo = "2.10.7"
    Grafana = "13.2.0"
}

$RepoRoot = (Resolve-Path (Join-Path $PSScriptRoot "..\..")).Path
$InstallRoot = Join-Path $RuntimeRoot "bin"
$DownloadRoot = Join-Path $RuntimeRoot "downloads"
$DataRoot = Join-Path $RuntimeRoot "data"
$PidRoot = Join-Path $RuntimeRoot "pids"
$LogRoot = Join-Path $RepoRoot "logs\observability"
$CollectorConfig = Join-Path $PSScriptRoot "otel-collector.yml"
$PrometheusConfig = Join-Path $PSScriptRoot "prometheus.yml"
$TempoConfig = Join-Path $PSScriptRoot "tempo.yml"
$GrafanaProvisioning = Join-Path $PSScriptRoot "grafana\provisioning"

$Components = [ordered]@{
    Collector = @{
        Version = $Versions.Collector
        Archive = "otelcol-contrib_$($Versions.Collector)_windows_amd64.tar.gz"
        Url = "https://github.com/open-telemetry/opentelemetry-collector-releases/releases/download/v$($Versions.Collector)/otelcol-contrib_$($Versions.Collector)_windows_amd64.tar.gz"
        ChecksumUrl = "https://github.com/open-telemetry/opentelemetry-collector-releases/releases/download/v$($Versions.Collector)/otelcol-contrib_$($Versions.Collector)_windows_amd64.tar.gz.sha256"
        Executable = "otelcol-contrib.exe"
        Port = 13133
        ReadyUrl = "http://127.0.0.1:13133/"
    }
    Prometheus = @{
        Version = $Versions.Prometheus
        Archive = "prometheus-$($Versions.Prometheus).windows-amd64.zip"
        Url = "https://github.com/prometheus/prometheus/releases/download/v$($Versions.Prometheus)/prometheus-$($Versions.Prometheus).windows-amd64.zip"
        ChecksumUrl = "https://github.com/prometheus/prometheus/releases/download/v$($Versions.Prometheus)/sha256sums.txt"
        Executable = "prometheus.exe"
        Port = 9090
        ReadyUrl = "http://127.0.0.1:9090/-/ready"
    }
    Tempo = @{
        Version = $Versions.Tempo
        Archive = "tempo_$($Versions.Tempo)_windows_amd64.tar.gz"
        Url = "https://github.com/grafana/tempo/releases/download/v$($Versions.Tempo)/tempo_$($Versions.Tempo)_windows_amd64.tar.gz"
        ChecksumUrl = "https://github.com/grafana/tempo/releases/download/v$($Versions.Tempo)/SHA256SUMS"
        Executable = "tempo.exe"
        Port = 3200
        ReadyUrl = "http://127.0.0.1:3200/ready"
    }
    Grafana = @{
        Version = $Versions.Grafana
        Archive = "grafana_$($Versions.Grafana)_32077357341_windows_amd64.tar.gz"
        Url = "https://dl.grafana.com/grafana/release/$($Versions.Grafana)/grafana_$($Versions.Grafana)_32077357341_windows_amd64.tar.gz"
        Checksum = "3359fa6fffb1fdf12f5424b3f1b5929b3d97a0db6b66d39087dd2cf83e1780ba"
        Executable = "grafana-server.exe"
        Port = 3000
        ReadyUrl = "http://127.0.0.1:3000/api/health"
    }
}

function Assert-UnderRuntimeRoot {
    param([string]$Path)

    $runtimeFull = [IO.Path]::GetFullPath($RuntimeRoot).TrimEnd("\") + "\"
    $pathFull = [IO.Path]::GetFullPath($Path).TrimEnd("\") + "\"
    if (-not $pathFull.StartsWith($runtimeFull, [StringComparison]::OrdinalIgnoreCase)) {
        throw "Refusing filesystem operation outside observability runtime root: $Path"
    }
}

function Get-InstallDirectory {
    param([string]$Name, [hashtable]$Component)
    return Join-Path $InstallRoot ("{0}-{1}" -f $Name.ToLowerInvariant(), $Component.Version)
}

function Get-ExpectedHash {
    param([hashtable]$Component)

    if ($Component.Checksum) {
        return $Component.Checksum.ToLowerInvariant()
    }

    $checksumContent = (Invoke-WebRequest -UseBasicParsing -Uri $Component.ChecksumUrl).Content
    $checksumText = if ($checksumContent -is [byte[]]) {
        [Text.Encoding]::UTF8.GetString($checksumContent)
    } else {
        [string]$checksumContent
    }
    $escapedName = [regex]::Escape($Component.Archive)
    $match = [regex]::Match($checksumText, "(?im)^([0-9a-f]{64})(?:\s+\*?$escapedName)?\s*$")
    if (-not $match.Success) {
        throw "Published checksum did not contain $($Component.Archive)"
    }
    return $match.Groups[1].Value.ToLowerInvariant()
}

function Install-Component {
    param([string]$Name, [hashtable]$Component)

    $installDirectory = Get-InstallDirectory -Name $Name -Component $Component
    $markerPath = Join-Path $installDirectory ".installed-sha256"
    if (Test-Path -LiteralPath $markerPath) {
        $existingExecutable = Get-ChildItem -LiteralPath $installDirectory -Filter $Component.Executable -File -Recurse -ErrorAction SilentlyContinue | Select-Object -First 1
        if (-not $existingExecutable -and $Name -eq "Grafana") {
            $existingExecutable = Get-ChildItem -LiteralPath $installDirectory -Filter "grafana.exe" -File -Recurse -ErrorAction SilentlyContinue | Select-Object -First 1
        }
        if ($existingExecutable) {
            return $existingExecutable.FullName
        }
    }

    if ($SkipDownload) {
        throw "$Name $($Component.Version) is not installed and -SkipDownload was supplied"
    }

    New-Item -ItemType Directory -Force -Path $DownloadRoot | Out-Null
    $archivePath = Join-Path $DownloadRoot $Component.Archive
    $expectedHash = Get-ExpectedHash -Component $Component
    if (Test-Path -LiteralPath $archivePath) {
        $cachedHash = (Get-FileHash -LiteralPath $archivePath -Algorithm SHA256).Hash.ToLowerInvariant()
        if ($cachedHash -ne $expectedHash) {
            Write-Warning "Discarding incomplete or invalid cached archive for $Name"
            Remove-Item -LiteralPath $archivePath -Force
        }
    }

    if (-not (Test-Path -LiteralPath $archivePath)) {
        Write-Host "[DOWNLOAD] $Name $($Component.Version)"
        $partialPath = "$archivePath.partial"
        $aria = Get-Command aria2c.exe -ErrorAction SilentlyContinue
        if ($aria) {
            & $aria.Source --continue=true --allow-overwrite=true --auto-file-renaming=false --file-allocation=none --max-connection-per-server=16 --split=16 --min-split-size=1M --summary-interval=10 "--dir=$DownloadRoot" "--out=$($Component.Archive).partial" $Component.Url | Out-Host
        } else {
            & curl.exe --fail --location --retry 3 --retry-delay 2 --continue-at - --output $partialPath $Component.Url | Out-Host
        }
        if ($LASTEXITCODE -ne 0) {
            throw "Failed to download $Name from $($Component.Url)"
        }
        Move-Item -LiteralPath $partialPath -Destination $archivePath -Force
    }

    $actualHash = (Get-FileHash -LiteralPath $archivePath -Algorithm SHA256).Hash.ToLowerInvariant()
    if ($actualHash -ne $expectedHash) {
        throw "$Name archive checksum mismatch: expected $expectedHash, got $actualHash"
    }

    if (Test-Path -LiteralPath $installDirectory) {
        Assert-UnderRuntimeRoot -Path $installDirectory
        Remove-Item -LiteralPath $installDirectory -Recurse -Force
    }
    New-Item -ItemType Directory -Force -Path $installDirectory | Out-Null

    Write-Host "[INSTALL] $Name $($Component.Version)"
    if ($Component.Archive.EndsWith(".zip", [StringComparison]::OrdinalIgnoreCase)) {
        Expand-Archive -LiteralPath $archivePath -DestinationPath $installDirectory -Force
    } else {
        & tar.exe -xzf $archivePath -C $installDirectory
        if ($LASTEXITCODE -ne 0) {
            throw "Failed to extract $($Component.Archive)"
        }
    }

    $executable = Get-ChildItem -LiteralPath $installDirectory -Filter $Component.Executable -File -Recurse -ErrorAction SilentlyContinue | Select-Object -First 1
    if (-not $executable -and $Name -eq "Grafana") {
        $executable = Get-ChildItem -LiteralPath $installDirectory -Filter "grafana.exe" -File -Recurse -ErrorAction SilentlyContinue | Select-Object -First 1
    }
    if (-not $executable) {
        throw "$Name archive did not contain $($Component.Executable)"
    }

    Set-Content -LiteralPath $markerPath -Value $actualHash -Encoding ascii
    Remove-Item -LiteralPath $archivePath -Force
    return $executable.FullName
}

function Get-ManagedProcess {
    param([string]$Name, [string]$ExpectedExecutable)

    $pidPath = Join-Path $PidRoot ("{0}.pid" -f $Name.ToLowerInvariant())
    if (-not (Test-Path -LiteralPath $pidPath)) {
        return $null
    }

    $pidText = (Get-Content -LiteralPath $pidPath -Raw).Trim()
    if ($pidText -notmatch "^\d+$") {
        Remove-Item -LiteralPath $pidPath -Force
        return $null
    }

    $process = Get-Process -Id ([int]$pidText) -ErrorAction SilentlyContinue
    if (-not $process) {
        Remove-Item -LiteralPath $pidPath -Force
        return $null
    }

    $actualPath = $process.Path
    if (-not $actualPath -or -not $actualPath.Equals($ExpectedExecutable, [StringComparison]::OrdinalIgnoreCase)) {
        throw "$Name PID file points to PID $pidText owned by '$actualPath', expected '$ExpectedExecutable'. Refusing to adopt it."
    }
    return $process
}

function Get-DescendantProcessIds {
    param([int]$RootProcessId)

    $childrenByParent = @{}
    foreach ($record in Get-CimInstance Win32_Process -ErrorAction SilentlyContinue) {
        $parentId = [int]$record.ParentProcessId
        if (-not $childrenByParent.ContainsKey($parentId)) {
            $childrenByParent[$parentId] = New-Object System.Collections.Generic.List[int]
        }
        $childrenByParent[$parentId].Add([int]$record.ProcessId)
    }

    $descendants = New-Object System.Collections.Generic.List[int]
    $queue = New-Object System.Collections.Generic.Queue[int]
    $queue.Enqueue($RootProcessId)
    while ($queue.Count -gt 0) {
        $current = $queue.Dequeue()
        if (-not $childrenByParent.ContainsKey($current)) {
            continue
        }
        foreach ($childId in $childrenByParent[$current]) {
            if (-not $descendants.Contains($childId)) {
                $descendants.Add($childId)
                $queue.Enqueue($childId)
            }
        }
    }
    return $descendants
}

# How long a killed process may take to exit. Stop-Process kills outright on Windows; the
# wait is the kernel tearing down the address space. Prometheus with its memory-mapped TSDB
# took over 20 s on 2026-12-06 (the deploy warned, then it exited on its own), so it gets
# longer; everything else, including the emergency -Force path, keeps the old 20 s.
$StopWaitSeconds = 20
$StopWaitSecondsByComponent = @{ "Prometheus" = 60 }

function Stop-ProcessTree {
    param(
        [int]$ProcessId,
        [switch]$Force,
        [int]$WaitSeconds = $StopWaitSeconds
    )

    # Snapshot descendants BEFORE stopping the root: once the root exits its
    # children are reparented and can no longer be found by walking
    # ParentProcessId. The launcher previously stopped only the root PID, which
    # orphaned Grafana's datasource plugin processes (gpx_*) on every
    # health-watchdog restart: ~13 per restart, 741 leaked / ~37 GB commit by
    # 2026-09-11 (see docs/WORKLOG.md).
    $descendants = @(Get-DescendantProcessIds -RootProcessId $ProcessId)

    if ($Force) {
        Stop-Process -Id $ProcessId -Force -ErrorAction SilentlyContinue
    } else {
        Stop-Process -Id $ProcessId -ErrorAction SilentlyContinue
    }
    Wait-Process -Id $ProcessId -Timeout $WaitSeconds -ErrorAction SilentlyContinue

    # Reap any child that outlived the root. Force is deliberate: the root failed
    # to shut them down, and leaving them running is exactly the leak we are
    # fixing.
    foreach ($childId in $descendants) {
        if (Get-Process -Id $childId -ErrorAction SilentlyContinue) {
            Stop-Process -Id $childId -Force -ErrorAction SilentlyContinue
        }
    }
}

function Remove-OrphanedRuntimeProcesses {
    # Reap processes launched from the observability runtime whose parent has
    # since exited. Stop-ProcessTree prevents new leaks; this clears any left
    # behind by an unclean shutdown or an earlier launcher revision. Scoped to
    # the runtime root and to non-root components so it can never touch an
    # unrelated process or a component we are about to adopt.
    $runtimeFull = [IO.Path]::GetFullPath($RuntimeRoot).TrimEnd("\") + "\"
    $managedNames = @(
        "grafana-server.exe", "grafana.exe", "prometheus.exe",
        "tempo.exe", "otelcol-contrib.exe"
    )
    $liveProcessIds = @{}
    foreach ($live in Get-Process -ErrorAction SilentlyContinue) {
        $liveProcessIds[$live.Id] = $true
    }

    $orphans = @(Get-CimInstance Win32_Process -ErrorAction SilentlyContinue | Where-Object {
        $_.ProcessId -and
        $_.ExecutablePath -and
        ([IO.Path]::GetFullPath($_.ExecutablePath)).StartsWith($runtimeFull, [StringComparison]::OrdinalIgnoreCase) -and
        (-not $liveProcessIds.ContainsKey([int]$_.ParentProcessId)) -and
        ($managedNames -notcontains $_.Name)
    })
    foreach ($orphan in $orphans) {
        Write-Host "[ORPHAN] Reaping $($orphan.Name) PID $($orphan.ProcessId) (parent $($orphan.ParentProcessId) is gone)"
        Stop-Process -Id ([int]$orphan.ProcessId) -Force -ErrorAction SilentlyContinue
    }
}

function Assert-PortAvailable {
    param([string]$Name, [int]$Port)

    $listeners = Get-NetTCPConnection -LocalPort $Port -State Listen -ErrorAction SilentlyContinue
    if ($listeners) {
        $owners = ($listeners | Select-Object -ExpandProperty OwningProcess -Unique) -join ", "
        throw "$Name cannot start because port $Port is already owned by PID(s) $owners. The launcher will not terminate or adopt an unknown process."
    }
}

function Invoke-WithEnvironment {
    param([hashtable]$Environment, [scriptblock]$Script)

    $previous = @{}
    foreach ($key in $Environment.Keys) {
        $previous[$key] = [Environment]::GetEnvironmentVariable($key, "Process")
        [Environment]::SetEnvironmentVariable($key, [string]$Environment[$key], "Process")
    }
    try {
        & $Script
    } finally {
        foreach ($key in $Environment.Keys) {
            [Environment]::SetEnvironmentVariable($key, $previous[$key], "Process")
        }
    }
}

function Start-ManagedProcess {
    param(
        [string]$Name,
        [string]$Executable,
        [string]$Arguments,
        [string]$WorkingDirectory,
        [hashtable]$Environment = @{}
    )

    $component = $Components[$Name]
    $existing = Get-ManagedProcess -Name $Name -ExpectedExecutable $Executable
    if ($existing) {
        Write-Host "[RUNNING] $Name PID $($existing.Id)"
        return $existing
    }

    Assert-PortAvailable -Name $Name -Port $component.Port
    $stdout = Join-Path $LogRoot ("{0}.stdout.log" -f $Name.ToLowerInvariant())
    $stderr = Join-Path $LogRoot ("{0}.stderr.log" -f $Name.ToLowerInvariant())
    $startArgs = @{
        FilePath = $Executable
        ArgumentList = $Arguments
        WorkingDirectory = $WorkingDirectory
        WindowStyle = "Hidden"
        RedirectStandardOutput = $stdout
        RedirectStandardError = $stderr
        PassThru = $true
    }

    $process = Invoke-WithEnvironment -Environment $Environment -Script { Start-Process @startArgs }
    $pidPath = Join-Path $PidRoot ("{0}.pid" -f $Name.ToLowerInvariant())
    Set-Content -LiteralPath $pidPath -Value $process.Id -Encoding ascii
    Write-Host "[START] $Name PID $($process.Id)"
    return $process
}

function Wait-HttpReady {
    param([string]$Name, [string]$Uri, [int]$TimeoutSeconds = 90)

    $deadline = (Get-Date).AddSeconds($TimeoutSeconds)
    $lastError = $null
    do {
        try {
            $response = Invoke-WebRequest -UseBasicParsing -Uri $Uri -TimeoutSec 3
            if ($response.StatusCode -ge 200 -and $response.StatusCode -lt 500) {
                Write-Host "[READY] $Name at $Uri"
                return
            }
            $lastError = "HTTP $($response.StatusCode)"
        } catch {
            $lastError = $_.Exception.Message
        }
        Start-Sleep -Seconds 2
    } while ((Get-Date) -lt $deadline)

    $stderr = Join-Path $LogRoot ("{0}.stderr.log" -f $Name.ToLowerInvariant())
    $tail = if (Test-Path -LiteralPath $stderr) { (Get-Content -LiteralPath $stderr -Tail 30) -join [Environment]::NewLine } else { "(no stderr log)" }
    $message = "$Name did not become ready at $Uri within $TimeoutSeconds seconds. Last probe: $lastError"
    throw ($message + [Environment]::NewLine + "Recent stderr:" + [Environment]::NewLine + $tail)
}

function Stop-Component {
    param([string]$Name, [string]$Executable)

    $process = Get-ManagedProcess -Name $Name -ExpectedExecutable $Executable
    if (-not $process) {
        Write-Host "[STOPPED] $Name is not running"
        return
    }

    $wait = if ($StopWaitSecondsByComponent.ContainsKey($Name)) { $StopWaitSecondsByComponent[$Name] } else { $StopWaitSeconds }
    Stop-ProcessTree -ProcessId $process.Id -WaitSeconds $wait
    if (Get-Process -Id $process.Id -ErrorAction SilentlyContinue) {
        Write-Warning "$Name PID $($process.Id) did not stop within $wait seconds; leaving it running"
        return
    }
    Remove-Item -LiteralPath (Join-Path $PidRoot ("{0}.pid" -f $Name.ToLowerInvariant())) -Force
    Write-Host "[STOP] $Name PID $($process.Id)"
}

function Remove-OwnedPidFile {
    param([string]$Name, [int]$ProcessId)

    $pidPath = Join-Path $PidRoot ("{0}.pid" -f $Name.ToLowerInvariant())
    if (-not (Test-Path -LiteralPath $pidPath)) {
        return
    }
    $recordedPid = (Get-Content -LiteralPath $pidPath -Raw).Trim()
    if ($recordedPid -eq [string]$ProcessId) {
        Remove-Item -LiteralPath $pidPath -Force
    }
}

function Show-Status {
    param([hashtable]$Executables, [string[]]$Names = @($Components.Keys))

    foreach ($name in $Names) {
        $process = Get-ManagedProcess -Name $name -ExpectedExecutable $Executables[$name]
        if (-not $process) {
            Write-Host ("{0,-12} stopped" -f $name)
            continue
        }
        try {
            $response = Invoke-WebRequest -UseBasicParsing -Uri $Components[$name].ReadyUrl -TimeoutSec 2
            $health = "HTTP $($response.StatusCode)"
        } catch {
            $health = "probe failed: $($_.Exception.Message)"
        }
        Write-Host ("{0,-12} PID {1,-7} {2}" -f $name, $process.Id, $health)
    }
}

function Get-ComponentHealth {
    param([string]$Name, [System.Diagnostics.Process]$Process)

    if ($Process.HasExited) {
        return [pscustomobject][ordered]@{
            healthy = $false
            evidence = "PID $($Process.Id) exited"
        }
    }

    $component = $Components[$Name]
    $listeners = @(Get-NetTCPConnection -LocalPort $component.Port -State Listen -ErrorAction SilentlyContinue)
    $ownedListeners = @($listeners | Where-Object { $_.OwningProcess -eq $Process.Id })
    if ($ownedListeners.Count -eq 0) {
        $owners = @($listeners | Select-Object -ExpandProperty OwningProcess -Unique)
        $ownerText = if ($owners.Count -gt 0) { $owners -join ", " } else { "none" }
        return [pscustomobject][ordered]@{
            healthy = $false
            evidence = "PID $($Process.Id) does not own port $($component.Port); listener owners: $ownerText"
        }
    }

    try {
        $response = Invoke-WebRequest -UseBasicParsing -Uri $component.ReadyUrl -TimeoutSec 3
        if ($response.StatusCode -ge 200 -and $response.StatusCode -lt 500) {
            return [pscustomobject][ordered]@{
                healthy = $true
                evidence = "HTTP $($response.StatusCode), owned listener"
            }
        }
        return [pscustomobject][ordered]@{
            healthy = $false
            evidence = "HTTP $($response.StatusCode), owned listener"
        }
    } catch {
        return [pscustomobject][ordered]@{
            healthy = $false
            evidence = "probe failed: $($_.Exception.Message)"
        }
    }
}

function Wait-ComponentHealthy {
    param(
        [string]$Name,
        [System.Diagnostics.Process]$Process,
        [int]$TimeoutSeconds = $StartupTimeoutSeconds
    )

    $deadline = (Get-Date).AddSeconds($TimeoutSeconds)
    $lastEvidence = "health probe has not run"
    do {
        $health = Get-ComponentHealth -Name $Name -Process $Process
        if ($health.healthy) {
            Write-Host "[READY] $Name PID $($Process.Id): $($health.evidence)"
            return
        }
        $lastEvidence = $health.evidence
        if ($Process.HasExited) {
            throw "$Name PID $($Process.Id) exited before readiness. Last evidence: $lastEvidence"
        }
        Start-Sleep -Seconds 2
    } while ((Get-Date) -lt $deadline)

    throw "$Name PID $($Process.Id) did not become healthy within $TimeoutSeconds seconds. Last evidence: $lastEvidence"
}

function Write-ProbeEvent {
    # Timestamped probe events for Phase 1 baselining (ADR-069). The human-readable
    # Write-Host/Warning lines carried no timestamp, so failure/recovery/kill RATES
    # over a window were not computable. This appends structured JSONL that is.
    param(
        [string]$Name,
        [string]$Event,
        [hashtable]$Fields = @{}
    )
    try {
        $record = [ordered]@{
            timestamp = (Get-Date).ToUniversalTime().ToString("o")
            component = $Name
            event = $Event
        }
        foreach ($key in $Fields.Keys) {
            $record[$key] = $Fields[$key]
        }
        $path = Join-Path $LogRoot ("{0}.probe.jsonl" -f $Name.ToLowerInvariant())
        Add-Content -LiteralPath $path -Value ($record | ConvertTo-Json -Compress) -Encoding UTF8
    } catch {
        # Telemetry must never break supervision.
    }
}

function Watch-ComponentHealth {
    param([string]$Name, [System.Diagnostics.Process]$Process)

    $consecutiveFailures = 0
    $nextProbeAt = [DateTimeOffset]::UtcNow.AddSeconds($HealthCheckIntervalSeconds)
    while ($true) {
        $waitMilliseconds = [Math]::Max(
            0,
            [Math]::Ceiling(($nextProbeAt - [DateTimeOffset]::UtcNow).TotalMilliseconds)
        )
        if ($Process.WaitForExit([int]$waitMilliseconds)) {
            return $Process.ExitCode
        }
        $health = Get-ComponentHealth -Name $Name -Process $Process
        if ($health.healthy) {
            if ($consecutiveFailures -gt 0) {
                Write-Host "[RECOVERED] $Name PID $($Process.Id) after $consecutiveFailures failed health probe(s)"
                Write-ProbeEvent -Name $Name -Event "recovered" -Fields @{ pid = $Process.Id; failed_probes = $consecutiveFailures }
            }
            $consecutiveFailures = 0
        } else {
            $consecutiveFailures += 1
            Write-Warning "$Name PID $($Process.Id) health probe failed $consecutiveFailures/$HealthFailureThreshold`: $($health.evidence)"
            Write-ProbeEvent -Name $Name -Event "probe_failed" -Fields @{
                pid = $Process.Id
                consecutive_failures = $consecutiveFailures
                threshold = $HealthFailureThreshold
                evidence = $health.evidence
            }
            if ($consecutiveFailures -ge $HealthFailureThreshold) {
                Write-ProbeEvent -Name $Name -Event "watchdog_kill" -Fields @{
                    pid = $Process.Id
                    consecutive_failures = $consecutiveFailures
                    evidence = $health.evidence
                }
                throw "$Name health watchdog failed after $consecutiveFailures consecutive probes for PID $($Process.Id). Last evidence: $($health.evidence)"
            }
        }
        do {
            $nextProbeAt = $nextProbeAt.AddSeconds($HealthCheckIntervalSeconds)
        } while ($nextProbeAt -le [DateTimeOffset]::UtcNow)
    }
}

function Test-ObservabilityConfigurations {
    param([hashtable]$Executables)

    $promtool = Get-ChildItem -LiteralPath (Get-InstallDirectory -Name "Prometheus" -Component $Components.Prometheus) -Filter "promtool.exe" -File -Recurse | Select-Object -First 1
    if (-not $promtool) {
        throw "Prometheus installation does not contain promtool.exe"
    }
    & $promtool.FullName check config $PrometheusConfig
    if ($LASTEXITCODE -ne 0) {
        throw "Prometheus configuration validation failed"
    }

    $tempoData = (New-Item -ItemType Directory -Force -Path (Join-Path $DataRoot "tempo")).FullName.Replace("\", "/")
    Invoke-WithEnvironment -Environment @{ TEMPO_DATA_DIR = $tempoData } -Script {
        & $Executables.Tempo "--config.file=$TempoConfig" "--config.expand-env=true" "--config.verify=true"
        if ($LASTEXITCODE -ne 0) {
            throw "Tempo configuration validation failed"
        }
    }

    Invoke-WithEnvironment -Environment @{ LCT_OBSERVABILITY_RUNTIME_ROOT = $RuntimeRoot } -Script {
        & $Executables.Collector validate "--config=$CollectorConfig"
        if ($LASTEXITCODE -ne 0) {
            throw "OpenTelemetry Collector configuration validation failed"
        }
    }
}

function Get-ComponentRuntime {
    param([string]$Name, [hashtable]$Executables)

    switch ($Name) {
        "Prometheus" {
            $data = (New-Item -ItemType Directory -Force -Path (Join-Path $DataRoot "prometheus")).FullName
            return @{
                Executable = $Executables.Prometheus
                Arguments = @("--config.file=$PrometheusConfig", "--storage.tsdb.path=$data", "--web.listen-address=127.0.0.1:9090")
                StartArguments = '--config.file="' + $PrometheusConfig + '" --storage.tsdb.path="' + $data + '" --web.listen-address=127.0.0.1:9090'
                WorkingDirectory = Split-Path -Parent $Executables.Prometheus
                Environment = @{}
            }
        }
        "Tempo" {
            $data = (New-Item -ItemType Directory -Force -Path (Join-Path $DataRoot "tempo")).FullName.Replace("\", "/")
            return @{
                Executable = $Executables.Tempo
                Arguments = @("--config.file=$TempoConfig", "--config.expand-env=true")
                StartArguments = '--config.file="' + $TempoConfig + '" --config.expand-env=true'
                WorkingDirectory = Split-Path -Parent $Executables.Tempo
                Environment = @{ TEMPO_DATA_DIR = $data }
            }
        }
        "Grafana" {
            $grafanaHome = Split-Path -Parent (Split-Path -Parent $Executables.Grafana)
            $data = (New-Item -ItemType Directory -Force -Path (Join-Path $DataRoot "grafana")).FullName
            $logs = (New-Item -ItemType Directory -Force -Path (Join-Path $LogRoot "grafana")).FullName
            $plugins = (New-Item -ItemType Directory -Force -Path (Join-Path $RuntimeRoot "grafana-plugins")).FullName
            $arguments = if ((Split-Path -Leaf $Executables.Grafana) -eq "grafana.exe") {
                @("server", "--homepath", $grafanaHome)
            } else {
                @("--homepath", $grafanaHome)
            }
            $startArguments = if ((Split-Path -Leaf $Executables.Grafana) -eq "grafana.exe") {
                'server --homepath "' + $grafanaHome + '"'
            } else {
                '--homepath "' + $grafanaHome + '"'
            }
            return @{
                Executable = $Executables.Grafana
                Arguments = $arguments
                StartArguments = $startArguments
                WorkingDirectory = $grafanaHome
                Environment = @{
                    GF_SERVER_HTTP_ADDR = "127.0.0.1"
                    GF_SERVER_HTTP_PORT = "3000"
                    GF_PATHS_DATA = $data
                    GF_PATHS_LOGS = $logs
                    GF_PATHS_PLUGINS = $plugins
                    GF_PATHS_PROVISIONING = $GrafanaProvisioning
                    GF_ANALYTICS_REPORTING_ENABLED = "false"
                    GF_ANALYTICS_CHECK_FOR_UPDATES = "false"
                    GF_PLUGINS_PREINSTALL_DISABLED = "true"
                    GF_PLUGINS_PREINSTALL_AUTO_UPDATE = "false"
                    GF_AUTH_ANONYMOUS_ENABLED = "true"
                    GF_AUTH_ANONYMOUS_ORG_ROLE = "Viewer"
                    GF_AUTH_DISABLE_LOGIN_FORM = "true"
                }
            }
        }
        "Collector" {
            return @{
                Executable = $Executables.Collector
                Arguments = @("--config=$CollectorConfig")
                StartArguments = '--config="' + $CollectorConfig + '"'
                WorkingDirectory = Split-Path -Parent $Executables.Collector
                Environment = @{
                    LCT_OBSERVABILITY_RUNTIME_ROOT = $RuntimeRoot
                }
            }
        }
    }
}

function Invoke-ForegroundComponent {
    param([string]$Name, [hashtable]$Runtime)

    $process = Get-ManagedProcess -Name $Name -ExpectedExecutable $Runtime.Executable
    $stdoutPath = $null
    $stderrPath = $null
    if ($process) {
        Write-Host "[ADOPT] $Name PID $($process.Id) from its ownership-verified PID file"
    } else {
        Assert-PortAvailable -Name $Name -Port $Components[$Name].Port
        Remove-OrphanedRuntimeProcesses
        $launchId = (Get-Date).ToUniversalTime().ToString("yyyyMMddTHHmmssfffZ")
        $stdoutPath = Join-Path $LogRoot ("{0}.{1}.supervised.stdout.log" -f $Name.ToLowerInvariant(), $launchId)
        $stderrPath = Join-Path $LogRoot ("{0}.{1}.supervised.stderr.log" -f $Name.ToLowerInvariant(), $launchId)

        $startArgs = @{
            FilePath = $Runtime.Executable
            ArgumentList = $Runtime.StartArguments
            WorkingDirectory = $Runtime.WorkingDirectory
            WindowStyle = "Hidden"
            RedirectStandardOutput = $stdoutPath
            RedirectStandardError = $stderrPath
            PassThru = $true
        }
        $process = Invoke-WithEnvironment -Environment $Runtime.Environment -Script { Start-Process @startArgs }
        $pidPath = Join-Path $PidRoot ("{0}.pid" -f $Name.ToLowerInvariant())
        Set-Content -LiteralPath $pidPath -Value $process.Id -Encoding ascii
        Write-Host "[RUN] $Name PID $($process.Id); stdout=$stdoutPath stderr=$stderrPath"
    }

    try {
        Wait-ComponentHealthy -Name $Name -Process $process
        $exitCode = Watch-ComponentHealth -Name $Name -Process $process
    } catch {
        $failure = $_
        $current = Get-Process -Id $process.Id -ErrorAction SilentlyContinue
        if ($current) {
            $currentPath = $current.Path
            if (-not $currentPath -or -not $currentPath.Equals($Runtime.Executable, [StringComparison]::OrdinalIgnoreCase)) {
                throw "$Name supervision failed, but PID $($process.Id) no longer matches $($Runtime.Executable); refusing to terminate it. Original failure: $($failure.Exception.Message)"
            }
            Stop-ProcessTree -ProcessId $process.Id -Force
        }
        throw $failure
    } finally {
        Remove-OwnedPidFile -Name $Name -ProcessId $process.Id
    }

    if ($stdoutPath -and $stderrPath) {
        $exitHeader = "--- exit {0:o} code={1} ---" -f (Get-Date), $exitCode
        Add-Content -LiteralPath $stdoutPath -Value $exitHeader -Encoding utf8
        Add-Content -LiteralPath $stderrPath -Value $exitHeader -Encoding utf8
    }
    if ([int]$exitCode -eq 0) {
        Write-Error "$Name exited unexpectedly with code 0; returning failure so Task Scheduler restarts it"
        exit 1
    }
    exit ([int]$exitCode)
}

New-Item -ItemType Directory -Force -Path $RuntimeRoot, $InstallRoot, $DataRoot, $PidRoot, $LogRoot | Out-Null

if ($Action -eq "RunComponent" -and -not $Component) {
    throw "-Component is required when -Action RunComponent is used"
}
$targetNames = if ($Component) { @($Component) } else { @($Components.Keys) }
$executables = @{}
foreach ($name in $targetNames) {
    $executables[$name] = Install-Component -Name $name -Component $Components[$name]
}

if ($Action -eq "Stop") {
    foreach ($name in @("Collector", "Grafana", "Tempo", "Prometheus") | Where-Object { $_ -in $targetNames }) {
        Stop-Component -Name $name -Executable $executables[$name]
    }
    return
}

if ($Action -eq "Status") {
    Show-Status -Executables $executables -Names $targetNames
    return
}
if ($Action -eq "RunComponent") {
    $runtime = Get-ComponentRuntime -Name $Component -Executables $executables
    Invoke-ForegroundComponent -Name $Component -Runtime $runtime
}

Test-ObservabilityConfigurations -Executables $executables
if ($Action -eq "Prepare") {
    Write-Host "[READY] Native observability binaries and configurations"
    return
}
$prometheusRuntime = Get-ComponentRuntime -Name "Prometheus" -Executables $executables
Start-ManagedProcess -Name "Prometheus" -Executable $prometheusRuntime.Executable -Arguments $prometheusRuntime.StartArguments -WorkingDirectory $prometheusRuntime.WorkingDirectory -Environment $prometheusRuntime.Environment | Out-Null
Wait-HttpReady -Name "Prometheus" -Uri $Components.Prometheus.ReadyUrl -TimeoutSeconds $StartupTimeoutSeconds

$tempoRuntime = Get-ComponentRuntime -Name "Tempo" -Executables $executables
Start-ManagedProcess -Name "Tempo" -Executable $tempoRuntime.Executable -Arguments $tempoRuntime.StartArguments -WorkingDirectory $tempoRuntime.WorkingDirectory -Environment $tempoRuntime.Environment | Out-Null
Wait-HttpReady -Name "Tempo" -Uri $Components.Tempo.ReadyUrl -TimeoutSeconds $StartupTimeoutSeconds

$grafanaRuntime = Get-ComponentRuntime -Name "Grafana" -Executables $executables
Start-ManagedProcess -Name "Grafana" -Executable $grafanaRuntime.Executable -Arguments $grafanaRuntime.StartArguments -WorkingDirectory $grafanaRuntime.WorkingDirectory -Environment $grafanaRuntime.Environment | Out-Null
$grafanaTimeoutSeconds = [Math]::Max($StartupTimeoutSeconds, 120)
Wait-HttpReady -Name "Grafana" -Uri $Components.Grafana.ReadyUrl -TimeoutSeconds $grafanaTimeoutSeconds

$collectorRuntime = Get-ComponentRuntime -Name "Collector" -Executables $executables
Start-ManagedProcess -Name "Collector" -Executable $collectorRuntime.Executable -Arguments $collectorRuntime.StartArguments -WorkingDirectory $collectorRuntime.WorkingDirectory -Environment $collectorRuntime.Environment | Out-Null
Wait-HttpReady -Name "Collector" -Uri $Components.Collector.ReadyUrl -TimeoutSeconds $StartupTimeoutSeconds

Write-Host "[READY] Native observability stack"
Write-Host "        Grafana:    http://127.0.0.1:3000"
Write-Host "        Prometheus: http://127.0.0.1:9090"
Write-Host "        Tempo:      http://127.0.0.1:3200"
