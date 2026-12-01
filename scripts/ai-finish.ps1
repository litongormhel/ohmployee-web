# ============================================================
#  OHMployee Web -- End-of-Task Orchestrator (PowerShell)
#  scripts/ai-finish.ps1
# ============================================================

$ErrorActionPreference = "Continue"

$ROOT = (git rev-parse --show-toplevel 2>&1).Trim()
$PROMPT_ID = if ($env:OHM_PROMPT_ID) { $env:OHM_PROMPT_ID } else { "ohm#w89p602f" }
$env:OHM_PROMPT_ID = $PROMPT_ID

# Set default in-scope untracked files if not already specified
if (-not $env:OHM_SCOPE_FILES) {
    $env:OHM_SCOPE_FILES = "scripts/ai-finish.ps1:src/components/users/TempPermissionModal.tsx:src/lib/queries/tempPermissions.ts:src/components/plantilla:src/lib/queries/workforcePool.ts:src/lib/queries/workforceAnalytics.ts"
}


Write-Host "======================================================"
Write-Host "  OHMployee Web -- Task Finish Orchestrator"
Write-Host "  Prompt ID : $PROMPT_ID"
Write-Host "  Root      : $ROOT"
Write-Host "======================================================"

# Execute Node finish script
& node "$ROOT/scripts/finish.js"
$FinishExit = $LASTEXITCODE

if ($FinishExit -ne 0) {
    Write-Host "  [FAIL] Finish orchestrator returned exit code $FinishExit"
    exit $FinishExit
}

# Auto-mirror missing *.sql migrations to sibling OHMployee repo
$SiblingMigrations = "D:\Projects\OHMployee\supabase\migrations"
$LocalMigrations = Join-Path $ROOT "supabase\migrations"
if ((Test-Path $SiblingMigrations) -and (Test-Path $LocalMigrations)) {
    Get-ChildItem -Path $LocalMigrations -Filter "*.sql" | ForEach-Object {
        $dest = Join-Path $SiblingMigrations $_.Name
        if (-not (Test-Path $dest)) {
            Copy-Item $_.FullName $dest
            Write-Host "  [mirror] Copied $($_.Name) -> OHMployee"
        }
    }
}

exit 0
