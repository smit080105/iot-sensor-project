param(
  [string]$OutputPath = ""
)

$ErrorActionPreference = "Stop"
$repositoryRoot = Split-Path -Parent $PSScriptRoot
$composeFile = Join-Path $repositoryRoot "docker\docker-compose.yml"

if (-not $OutputPath) {
  $backupDirectory = Join-Path $repositoryRoot "backups"
  New-Item -ItemType Directory -Force -Path $backupDirectory | Out-Null
  $OutputPath = Join-Path $backupDirectory ("iot-postgres-{0}.dump" -f (Get-Date -Format "yyyyMMdd-HHmmss"))
}
$resolvedOutputPath = [System.IO.Path]::GetFullPath($OutputPath)
$outputDirectory = Split-Path -Parent $resolvedOutputPath
New-Item -ItemType Directory -Force -Path $outputDirectory | Out-Null
$containerTempPath = "/tmp/iot-backup-$([guid]::NewGuid().ToString('N')).dump"

try {
  & docker compose -f $composeFile exec -T postgres sh -c "pg_dump -U `"`$POSTGRES_USER`" -d `"`$POSTGRES_DB`" -Fc -f $containerTempPath"
  if ($LASTEXITCODE -ne 0) { throw "pg_dump failed (exit code $LASTEXITCODE)." }
  & docker compose -f $composeFile cp "postgres:$containerTempPath" $resolvedOutputPath
  if ($LASTEXITCODE -ne 0) { throw "Could not copy the database dump from the container." }
  Write-Output "Database backup written to $resolvedOutputPath"
} finally {
  & docker compose -f $composeFile exec -T postgres rm -f $containerTempPath 2>$null
  if ($LASTEXITCODE -ne 0) {
    Write-Warning "Could not remove the temporary dump from the database container."
  }
}
