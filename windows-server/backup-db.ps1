param(
  [string]$OutputDir = ""
)

$ErrorActionPreference = "Stop"
$ProjectRoot = Split-Path -Parent $PSScriptRoot
Set-Location $ProjectRoot

if ($OutputDir -eq "") {
  $OutputDir = Join-Path $ProjectRoot ".data\backups"
}
if (-not (Test-Path $OutputDir)) {
  New-Item -ItemType Directory -Path $OutputDir -Force | Out-Null
}

$stamp = Get-Date -Format "yyyy-MM-dd_HH-mm-ss"
$dest = Join-Path $OutputDir "ravansanj-$stamp.db"

& node server.ts --backup "$dest"
if ($LASTEXITCODE -ne 0) {
  throw "Backup failed."
}
Write-Host "Backup saved successfully to: $dest" -ForegroundColor Green
