#Requires -RunAsAdministrator
param(
  [int]$Port = 3000,
  [string]$BasePath = "",
  [string]$DataDir = "",
  [string]$SharedDbPath = "",
  [string]$TaskName = "RavansanjSanatiServer"
)

$ErrorActionPreference = "Stop"
$ProjectRoot = Split-Path -Parent $PSScriptRoot
Set-Location $ProjectRoot

Write-Host "=== Ravansanj Sanati - Windows Server Setup ===" -ForegroundColor Cyan

# 1. Verify Node.js 22+
$nodeCmd = Get-Command node -ErrorAction SilentlyContinue
if (-not $nodeCmd) {
  throw "Node.js 22+ یافت نشد. لطفاً ابتدا Node.js نسخه 22 یا بالاتر را نصب کنید."
}
$nodeVerRaw = (& node -v).Trim().TrimStart('v')
$nodeMajor = [int]($nodeVerRaw.Split('.')[0])
if ($nodeMajor -lt 22) {
  throw "نسخه فعلی Node.js ($nodeVerRaw) قدیمی است. حداقل نسخه 22 برای دیتابیس مرکزی SQLite الزامی است."
}
Write-Host "[OK] Node.js v$nodeVerRaw detected." -ForegroundColor Green

# 2. Install & Build frontend (pass BASE_PATH if hosting under an IIS sub-path like /sycho)
if (-not (Test-Path (Join-Path $ProjectRoot "node_modules"))) {
  Write-Host "Installing npm dependencies..."
  & npm install
  if ($LASTEXITCODE -ne 0) { throw "npm install failed." }
}

if ($BasePath -ne "") {
  $env:BASE_PATH = $BasePath
  $env:VITE_BASE_PATH = $BasePath
}
Write-Host "Building production frontend (dist/)..."
& npm run build
if ($LASTEXITCODE -ne 0) { throw "npm run build failed." }

# 3. Prepare .env
$envPath = Join-Path $ProjectRoot ".env"
if (-not (Test-Path $envPath)) {
  if ($DataDir -eq "") {
    $DataDir = Join-Path $ProjectRoot ".data"
  }
  @(
    "PORT=$Port"
    "HOST=0.0.0.0"
    "BASE_PATH=$BasePath"
    "VITE_BASE_PATH=$BasePath"
    "NODE_ENV=production"
    "DATA_DIR=$DataDir"
    "SHARED_DB_PATH=$SharedDbPath"
    "ADMIN_USERNAME=admin"
    "ADMIN_PASSCODE="
    "ALLOWED_ORIGINS="
  ) | Set-Content -Path $envPath -Encoding UTF8
  Write-Host "[OK] Created .env at $envPath" -ForegroundColor Green
}

# 4. Open Windows Firewall for LAN workstations
$ruleName = "Ravansanj Sanati (TCP $Port)"
$existingRule = Get-NetFirewallRule -DisplayName $ruleName -ErrorAction SilentlyContinue
if (-not $existingRule) {
  New-NetFirewallRule -DisplayName $ruleName -Direction Inbound -Protocol TCP -LocalPort $Port -Action Allow | Out-Null
  Write-Host "[OK] Opened Windows Firewall TCP port $Port." -ForegroundColor Green
} else {
  Write-Host "[OK] Firewall rule '$ruleName' already exists." -ForegroundColor Green
}

# 5. Register auto-start background task on Windows Server boot (runs as SYSTEM)
$runnerCmd = Join-Path $ProjectRoot "windows-server\run-prod.cmd"
@(
  "@echo off"
  "cd /d `"$ProjectRoot`""
  "set NODE_ENV=production"
  "`"$($nodeCmd.Source)`" server.ts >> `"$ProjectRoot\.data\server.log`" 2>&1"
) | Set-Content -Path $runnerCmd -Encoding ASCII

if (-not (Test-Path (Join-Path $ProjectRoot ".data"))) {
  New-Item -ItemType Directory -Path (Join-Path $ProjectRoot ".data") -Force | Out-Null
}

$action = New-ScheduledTaskAction -Execute "cmd.exe" -Argument "/c `"$runnerCmd`"" -WorkingDirectory $ProjectRoot
$trigger = New-ScheduledTaskTrigger -AtStartup
$principal = New-ScheduledTaskPrincipal -UserId "SYSTEM" -LogonType ServiceAccount -RunLevel Highest
$settings = New-ScheduledTaskSettingsSet -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries -RestartCount 3 -RestartInterval (New-TimeSpan -Minutes 1) -ExecutionTimeLimit (New-TimeSpan -Days 0)

Register-ScheduledTask -TaskName $TaskName -Action $action -Trigger $trigger -Principal $principal -Settings $settings -Force | Out-Null
Start-ScheduledTask -TaskName $TaskName

Write-Host ""
Write-Host "=== Setup Complete ===" -ForegroundColor Green
Write-Host "Central SQLite database & server started in background as '$TaskName'."
Write-Host "Access locally: http://localhost:$Port"
Write-Host "LAN workstations can connect via this server's IP on port $Port."
