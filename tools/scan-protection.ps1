function Get-ScanHash {
    param([string]$Text)
    $algorithm = [Security.Cryptography.SHA256]::Create()
    try {
        return [BitConverter]::ToString($algorithm.ComputeHash([Text.Encoding]::UTF8.GetBytes($Text))).Replace('-', '').ToLowerInvariant()
    } finally { $algorithm.Dispose() }
}

function Get-SourceKey {
    param($Source)
    $rootPath = [IO.Path]::GetFullPath($Source.wowRoot).TrimEnd('\', '/').ToUpperInvariant()
    return Get-ScanHash ($rootPath + '|' + $Source.flavor.ToUpperInvariant() + '|' + $Source.account.ToUpperInvariant())
}

function Set-SourceFacts {
    param($Source, [int64]$CapturedAt)
    $facts = [WowAltBoard.ScanLua]::Read($Source.lua)
    $Source | Add-Member sourceKey (Get-SourceKey $Source) -Force
    $Source | Add-Member guids @($facts.Guids) -Force
    $Source | Add-Member weeklyReset $facts.WeeklyReset -Force
    $Source | Add-Member capturedAt $CapturedAt -Force
    return $Source
}

function Read-ScanState {
    $statePath = Join-Path $DataDir 'scan-state.json'
    $legacyPath = Join-Path $DataDir 'data.js'
    try {
        if (Test-Path -LiteralPath $statePath) {
            $state = [IO.File]::ReadAllText($statePath) | ConvertFrom-Json
            if ($state.version -ne 1 -or $null -eq $state.sources) { throw 'Unsupported scan state' }
            $seenKeys = @{}
            foreach ($source in $state.sources) {
                $key = Get-SourceKey $source
                if ($source.sourceKey -ne $key -or $seenKeys.ContainsKey($key)) { throw 'Invalid source identity' }
                $seenKeys[$key] = $true
                $null = Set-SourceFacts $source ([int64]$source.capturedAt)
                $source.PSObject.Properties.Remove('protection')
            }
            $state | Add-Member initialized $true -Force
            return $state
        }
        $sources = @()
        if (Test-Path -LiteralPath $legacyPath) {
            $legacy = [IO.File]::ReadAllText($legacyPath)
            $section = [regex]::Match($legacy, '(?ms)^  sources: \[\r?\n(?<body>.*?)^  \],\r?\n\};\s*$')
            $stamp = [regex]::Match($legacy, '(?m)^  scannedAt: (\d+),\r?$')
            if (-not $section.Success -or -not $stamp.Success) { throw 'Unrecognized legacy data.js' }
            $body = $section.Groups['body'].Value
            $blocks = [regex]::Matches($body, '(?ms)^    \{\r?\n(?<fields>.*?)^    \},\r?\n')
            if ([regex]::Replace($body, '(?ms)^    \{\r?\n.*?^    \},\r?\n', '').Trim()) { throw 'Invalid legacy sources' }
            foreach ($block in $blocks) {
                $fields = @{}
                foreach ($line in ($block.Groups['fields'].Value -split '\r?\n')) {
                    if (-not $line) { continue }
                    $field = [regex]::Match($line, '^      ([a-zA-Z]+): (.*),$')
                    if (-not $field.Success) { throw 'Invalid legacy field' }
                    $fields[$field.Groups[1].Value] = ($field.Groups[2].Value | ConvertFrom-Json)
                }
                $source = [pscustomobject]$fields
                $capturedAt = [int64]$stamp.Groups[1].Value
                if ($source.capturedAt) { $capturedAt = [int64]$source.capturedAt }
                $source.PSObject.Properties.Remove('protection')
                $sources += Set-SourceFacts $source $capturedAt
            }
            Write-Step ('migrated {0} trusted sources from existing data.js' -f $sources.Count)
        }
        return [pscustomobject]@{ version = 1; initialized = (Test-Path -LiteralPath $legacyPath); sources = @($sources) }
    } catch {
        Stop-Friendly -Code 'STATE_INVALID' -Message 'Cannot validate the previous scan state. Existing data was kept. Restore data/scan-state.json from data/snapshots, or move the damaged file aside after backing it up.'
    }
}

function Test-SourceSelected {
    param($Source)
    if (@($Config.excludeAccounts) -contains $Source.account) { return $false }
    if (@($Config.includeFlavors).Count -gt 0 -and @($Config.includeFlavors) -notcontains $Source.flavor) { return $false }
    $configured = @($Config.wowPaths | Where-Object { $_ })
    if ($configured.Count -eq 0) { return $true }
    foreach ($entry in $configured) {
        $rootPath = [IO.Path]::GetFullPath($entry).TrimEnd('\', '/')
        if ([IO.Path]::GetFileName($rootPath) -match '^_.*_$') { $rootPath = Split-Path -Parent $rootPath }
        if ($rootPath -eq [IO.Path]::GetFullPath($Source.wowRoot).TrimEnd('\', '/')) { return $true }
    }
    return $false
}

function Protect-ScanSources {
    param($Scan, $Previous)
    $now = [DateTimeOffset]::UtcNow.ToUnixTimeSeconds()
    $current = @{}
    $trusted = New-Object System.Collections.ArrayList
    $published = New-Object System.Collections.ArrayList
    $warnings = New-Object System.Collections.ArrayList
    $guidOwners = @{}
    $accepted = $false
    foreach ($source in $Scan.sources) {
        $source = Set-SourceFacts $source $now
        $current[$source.sourceKey] = $source
        foreach ($guid in $source.guids) {
            if ($guidOwners.ContainsKey($guid)) {
                [void]$warnings.Add([pscustomobject]@{ code = 'duplicate_guids'; account = $source.displayName; otherAccount = $guidOwners[$guid] })
                break
            }
        }
        foreach ($guid in $source.guids) { $guidOwners[$guid] = $source.displayName }
    }
    foreach ($old in $Previous.sources) {
        if (-not (Test-SourceSelected $old)) { continue }
        $key = $old.sourceKey
        $candidate = $current[$key]
        $current.Remove($key)
        $reason = ''
        $missing = @()
        if (-not $candidate) { $reason = 'source_missing'; $missing = @($old.guids) }
        else {
            $missing = @($old.guids | Where-Object { $candidate.guids -cnotcontains $_ })
            if ($missing.Count -gt 0) { $reason = 'characters_removed' }
        }
        if ($reason) {
            $fingerprint = Get-ScanHash ($key + '|' + (Get-ScanHash $old.lua) + '|' + $(if ($candidate) { Get-ScanHash $candidate.lua } else { 'missing' }))
            if ($AcceptSource -eq $key -and $AcceptFingerprint -eq $fingerprint) {
                $accepted = $true
                if ($candidate) { $candidate.id = $old.id; [void]$trusted.Add($candidate); [void]$published.Add($candidate) }
                continue
            }
            $retained = $old.PSObject.Copy()
            $retained | Add-Member protection ([pscustomobject]@{
                reason = $reason
                previousCount = @($old.guids).Count
                currentCount = $(if ($candidate) { @($candidate.guids).Count } else { 0 })
                missingCount = $missing.Count
                capturedAt = $old.capturedAt
                detectedAt = $now
                fingerprint = $fingerprint
            }) -Force
            [void]$trusted.Add($old)
            [void]$published.Add($retained)
            Write-Warn ('preserved {0}: {1}' -f $old.displayName, $reason)
        } else {
            $candidate.id = $old.id
            [void]$trusted.Add($candidate)
            [void]$published.Add($candidate)
        }
    }
    $ids = @{}
    foreach ($source in $published) {
        if ($ids.ContainsKey($source.id)) {
            $source.id += '_' + $source.sourceKey.Substring(0, 12)
            foreach ($saved in $trusted) { if ($saved.sourceKey -eq $source.sourceKey) { $saved.id = $source.id } }
        }
        $ids[$source.id] = $true
    }
    foreach ($source in $Scan.sources) {
        if (-not $current.ContainsKey($source.sourceKey)) { continue }
        if ($ids.ContainsKey($source.id)) { $source.id += '_' + $source.sourceKey.Substring(0, 12) }
        $ids[$source.id] = $true
        [void]$trusted.Add($source)
        [void]$published.Add($source)
    }
    if (($AcceptSource -or $AcceptFingerprint) -and -not $accepted) {
        Stop-Friendly -Code 'ACCEPT_CHANGED' -Message 'The source changed since review. Rescan and review the current warning before accepting it.'
    }
    $Scan.sources = $published
    $Scan | Add-Member warnings $warnings -Force
    return [pscustomobject]@{ version = 1; initialized = $true; sources = @($trusted.ToArray()) }
}

function Get-StateContentKey {
    param($State)
    $parts = @($State.sources | Sort-Object sourceKey | ForEach-Object { $_.sourceKey + ':' + (Get-ScanHash $_.lua) })
    return Get-ScanHash ($parts -join '|')
}

function Add-AddonDiagnostics {
    param($Scan, $Roots)
    foreach ($root in $Roots) {
        foreach ($flavor in @(Get-FlavorDirs -RootPath $root.path)) {
            try {
                $configPath = Join-Path $flavor.FullName 'WTF\Config.wtf'
                $tocPath = Join-Path $flavor.FullName 'Interface\AddOns\AlterEgo\AlterEgo.toc'
                if (-not (Test-Path -LiteralPath $configPath) -or -not (Test-Path -LiteralPath $tocPath)) { continue }
                $clientConfig = Read-SharedUtf8 $configPath
                $client = [regex]::Match($clientConfig, '(?m)^SET lastAddonVersion "(\d+)"')
                $interfaces = [regex]::Match((Read-SharedUtf8 $tocPath), '(?m)^## Interface:\s*([\d, ]+)')
                if (-not $client.Success -or -not $interfaces.Success) { continue }
                $versions = @($interfaces.Groups[1].Value -split ', *' | ForEach-Object { [int]$_.Trim() })
                if (($versions | Measure-Object -Maximum).Maximum -lt [int]$client.Groups[1].Value) {
                    [void]$Scan.warnings.Add([pscustomobject]@{
                        code = 'addon_interface'
                        account = 'AlterEgo (' + $flavor.Name + ')'
                        clientInterface = [int]$client.Groups[1].Value
                        addonInterfaces = $versions
                    })
                }
            } catch { Write-Warn 'addon interface diagnostic unavailable' }
        }
    }
}

function Save-ScanState {
    param($Previous, $Next)
    $statePath = Join-Path $DataDir 'scan-state.json'
    $before = Get-StateContentKey $Previous
    $after = Get-StateContentKey $Next
    $snapshotDir = Join-Path $DataDir 'snapshots'
    if (-not (Test-Path -LiteralPath $snapshotDir)) { [void](New-Item -ItemType Directory -Path $snapshotDir) }
    if ($before -ne $after -and @($Previous.sources).Count -gt 0) {
        $snapshotPath = Join-Path $snapshotDir ($before + '.json')
        if (-not (Test-Path -LiteralPath $snapshotPath)) {
            Write-JsFile -Path $snapshotPath -Content ($Previous | ConvertTo-Json -Depth 10 -Compress)
        }
    }
    Write-JsFile -Path $statePath -Content ($Next | ConvertTo-Json -Depth 10 -Compress)
    $snapshots = @(Get-ChildItem -LiteralPath $snapshotDir -Filter '*.json' -File |
        Where-Object { $_.BaseName -match '^[a-f0-9]{64}$' } | Sort-Object LastWriteTimeUtc -Descending)
    $totalBytes = 0L
    for ($index = 0; $index -lt $snapshots.Count; $index++) {
        $totalBytes += $snapshots[$index].Length
        if ($index -ge 8 -or ($index -gt 0 -and $totalBytes -gt 64MB)) {
            Remove-Item -LiteralPath $snapshots[$index].FullName -Force
        }
    }
}
