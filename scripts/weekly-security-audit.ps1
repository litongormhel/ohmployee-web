param(
    [switch]$DryRun
)

$ErrorActionPreference = 'Continue'

$WebRepo = 'D:\Projects\ohmployee-web'
$MobileRepo = 'D:\Projects\OHMployee'
$DateStr = Get-Date -Format 'yyyy-MM-dd'
$Timestamp = Get-Date -Format 'yyyy-MM-dd HH:mm:ss zzz'
$ReportDir = Join-Path $WebRepo 'docs\security'
$ReportPath = Join-Path $ReportDir "weekly-audit-$DateStr.md"

if (-not (Test-Path $ReportDir)) {
    New-Item -ItemType Directory -Path $ReportDir -Force | Out-Null
}

$ReportLines = [System.Collections.Generic.List[string]]::new()
$ReportLines.Add("# OHMployee Weekly Security Audit — $DateStr")
$ReportLines.Add("")
$ReportLines.Add("- **Generated:** $Timestamp")
$ReportLines.Add("- **Mode:** $(if ($DryRun) { 'Dry-Run (CLI hunt skipped)' } else { 'Full Automated Run' })")
$ReportLines.Add("")
$ReportLines.Add("## 1. Deterministic Gates")
$ReportLines.Add("")

function Invoke-Gate {
    param(
        [string]$Label,
        [string]$WorkDir,
        [scriptblock]$Command
    )
    Push-Location $WorkDir
    try {
        $output = & $Command 2>&1 | Out-String
        $code = $LASTEXITCODE
        $status = if ($code -eq 0) { 'PASS' } else { "FAIL (exit $code)" }
        $ReportLines.Add("### $Label — $status")
        $ReportLines.Add('```text')
        $trimmed = $output.Trim()
        if ($trimmed.Length -gt 3000) {
            $trimmed = $trimmed.Substring(0, 3000) + "`n... [truncated]"
        }
        $ReportLines.Add($trimmed)
        $ReportLines.Add('```')
        $ReportLines.Add("")
    }
    finally {
        Pop-Location
    }
}

Invoke-Gate -Label 'Web: npm run check:adr' -WorkDir $WebRepo -Command { npm run check:adr }
Invoke-Gate -Label 'Web: npm run check:sql' -WorkDir $WebRepo -Command { npm run check:sql }
Invoke-Gate -Label 'Web: npm audit --omit=dev --audit-level=high' -WorkDir $WebRepo -Command { npm audit --omit=dev --audit-level=high }
Invoke-Gate -Label 'Mobile: node scripts/check-sql-contracts.mjs' -WorkDir $MobileRepo -Command { node scripts/check-sql-contracts.mjs }

$ReportLines.Add("## 2. Migration SHA-256 Parity (20262701*.sql)")
$ReportLines.Add("")

$WebMigDir = Join-Path $WebRepo 'supabase\migrations'
$MobileMigDir = Join-Path $MobileRepo 'supabase\migrations'
$WebMigs = Get-ChildItem -Path $WebMigDir -Filter '20262701*.sql' -File | Sort-Object Name
$MobileMigs = Get-ChildItem -Path $MobileMigDir -Filter '20262701*.sql' -File | Sort-Object Name

$WebMap = @{}
foreach ($f in $WebMigs) { $WebMap[$f.Name] = (Get-FileHash -Path $f.FullName -Algorithm SHA256).Hash }
$MobileMap = @{}
foreach ($f in $MobileMigs) { $MobileMap[$f.Name] = (Get-FileHash -Path $f.FullName -Algorithm SHA256).Hash }

$AllNames = ($WebMap.Keys + $MobileMap.Keys) | Sort-Object -Unique
$Mismatches = [System.Collections.Generic.List[string]]::new()

foreach ($name in $AllNames) {
    if (-not $WebMap.ContainsKey($name)) {
        $Mismatches.Add("- Missing in Web: ``$name``")
    }
    elseif (-not $MobileMap.ContainsKey($name)) {
        $Mismatches.Add("- Missing in Mobile: ``$name``")
    }
    elseif ($WebMap[$name] -ne $MobileMap[$name]) {
        $Mismatches.Add("- SHA-256 mismatch: ``$name`` (Web: $($WebMap[$name]), Mobile: $($MobileMap[$name]))")
    }
}

if ($Mismatches.Count -eq 0) {
    $ReportLines.Add("- **Status:** PASS ($($AllNames.Count) migration files byte-identical)")
}
else {
    $ReportLines.Add("- **Status:** FAIL ($($Mismatches.Count) parity issue(s))")
    foreach ($m in $Mismatches) { $ReportLines.Add($m) }
}
$ReportLines.Add("")

$ReportLines.Add("## 3. Recent Commits (Last 7 Days)")
$ReportLines.Add("")

Push-Location $WebRepo
$WebCommits = (git log --since="7 days ago" --oneline 2>&1 | Out-String).Trim()
Pop-Location

Push-Location $MobileRepo
$MobileCommits = (git log --since="7 days ago" --oneline 2>&1 | Out-String).Trim()
Pop-Location

$ReportLines.Add("### Web (``ohmployee-web``)")
$ReportLines.Add('```text')
$ReportLines.Add($(if ($WebCommits) { $WebCommits } else { '(no commits in the last 7 days)' }))
$ReportLines.Add('```')
$ReportLines.Add("")

$ReportLines.Add("### Mobile (``OHMployee``)")
$ReportLines.Add('```text')
$ReportLines.Add($(if ($MobileCommits) { $MobileCommits } else { '(no commits in the last 7 days)' }))
$ReportLines.Add('```')
$ReportLines.Add("")

$ReportLines.Add("## 4. Read-Only CLI Security Hunt")
$ReportLines.Add("")

$HasCommits = [bool]($WebCommits -or $MobileCommits)
if (-not $HasCommits) {
    $ReportLines.Add("- Skipped: No commits in either repository in the last 7 days.")
}
elseif ($DryRun) {
    $ReportLines.Add("- Skipped (Dry-Run mode): Commits detected; CLI security hunt would invoke read-only hunt with ``$hunt-api-misconfig``, ``$hunt-idor``, ``$hunt-llm-ai``, ``$hunt-auth-bypass``, ``$hunt-race-condition``.")
}
else {
    $HuntPrompt = @"
Perform a strictly read-only security hunt scoped to commits from the last 7 days in D:\Projects\ohmployee-web and D:\Projects\OHMployee.
Use these 5 skills: `$hunt-api-misconfig, `$hunt-idor, `$hunt-llm-ai, `$hunt-auth-bypass, `$hunt-race-condition.
RULES:
- Strictly read-only: NEVER modify, create, or delete any files or run any mutating commands.
- NEVER read, quote, or transmit .env* files, API keys, Supabase tokens, or employee PII.
- Output compact file:line findings and severity ratings only.
"@

    $ClaudeCmd = Get-Command claude -ErrorAction SilentlyContinue
    $KiroCmd = Get-Command kiro-cli -ErrorAction SilentlyContinue

    Push-Location $WebRepo
    try {
        if ($ClaudeCmd) {
            $CliOut = & claude -p $HuntPrompt --permission-mode plan 2>&1 | Out-String
            $ReportLines.Add("### CLI Tool: ``claude`` (``--permission-mode plan``)")
            $ReportLines.Add($CliOut.Trim())
        }
        elseif ($KiroCmd) {
            $CliOut = & kiro-cli chat --no-interactive $HuntPrompt 2>&1 | Out-String
            $ReportLines.Add("### CLI Tool: ``kiro-cli`` (``--no-interactive``)")
            $ReportLines.Add($CliOut.Trim())
        }
        else {
            $ReportLines.Add("- **Skipped:** Neither ``claude`` nor ``kiro-cli`` found in PATH.")
        }
    }
    finally {
        Pop-Location
    }
}

$ReportLines | Set-Content -Path $ReportPath -Encoding UTF8
Write-Host "Weekly security audit report written to: $ReportPath"

try {
    $ReportContent = Get-Content -Path $ReportPath -Raw
    $ReportFileName = Split-Path -Path $ReportPath -Leaf
    $HasGateFailure = $ReportContent -match '(?m)^### .+ — FAIL \(exit \d+\)|^\- \*\*Status:\*\* FAIL|SHA-256 mismatch|MISMATCH'
    $HasHighFinding = $ReportContent -match '(?i)\b(Critical|High)\b\s*(finding|severity|:|-|\|)'

    if ($HasGateFailure -or $HasHighFinding) {
        $ToastTitle = 'OHMployee Security Audit: Action Needed'
        $ToastBody = "Gate failure or Critical/High finding detected. See $ReportFileName"
    }
    else {
        $ToastTitle = 'OHMployee Security Audit: Clean Pass'
        $ToastBody = "All deterministic gates passed with 0 Critical/High findings. Report: $ReportFileName"
    }

    try {
        [Windows.UI.Notifications.ToastNotificationManager, Windows.UI.Notifications, ContentType = WindowsRuntime] | Out-Null
        [Windows.Data.Xml.Dom.XmlDocument, Windows.Data.Xml.Dom.XmlDocument, ContentType = WindowsRuntime] | Out-Null

        $SafeTitle = [System.Security.SecurityElement]::Escape($ToastTitle)
        $SafeBody = [System.Security.SecurityElement]::Escape($ToastBody)
        $ToastXml = @"
<toast>
  <visual>
    <binding template="ToastGeneric">
      <text>$SafeTitle</text>
      <text>$SafeBody</text>
    </binding>
  </visual>
</toast>
"@
        $XmlDoc = New-Object Windows.Data.Xml.Dom.XmlDocument
        $XmlDoc.LoadXml($ToastXml)
        $Toast = [Windows.UI.Notifications.ToastNotification]::new($XmlDoc)
        $AppId = '{1AC14E77-02E7-4E5D-B744-2EB1AE5198B7}\WindowsPowerShell\v1.0\powershell.exe'
        [Windows.UI.Notifications.ToastNotificationManager]::CreateToastNotifier($AppId).Show($Toast)
    }
    catch {
        Add-Type -AssemblyName System.Windows.Forms
        $NotifyIcon = New-Object System.Windows.Forms.NotifyIcon
        $NotifyIcon.Icon = [System.Drawing.SystemIcons]::Information
        $NotifyIcon.Visible = $true
        $NotifyIcon.ShowBalloonTip(10000, $ToastTitle, $ToastBody, [System.Windows.Forms.ToolTipIcon]::Info)
        Start-Sleep -Seconds 2
        $NotifyIcon.Dispose()
    }
}
catch {
    Write-Warning "Toast notification skipped: $($_.Exception.Message)"
}
