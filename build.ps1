# Builds the editor: web UI (web/dist) + Windows app, into .\publish\CourseEditor\
# (native tools write warnings to stderr, so check exit codes instead of $ErrorActionPreference = "Stop")
function Invoke-Step($what, [scriptblock]$cmd) {
  & $cmd
  if ($LASTEXITCODE -ne 0) { Write-Host "FAILED: $what" -ForegroundColor Red; Pop-Location -ErrorAction SilentlyContinue; exit 1 }
}
Push-Location "$PSScriptRoot\web"
if (-not (Test-Path node_modules)) { Invoke-Step "npm install" { npm install 2>&1 | Out-Host } }
Invoke-Step "web build" { npm run build 2>&1 | Out-Host }
Pop-Location
Invoke-Step "dotnet publish" { dotnet publish "$PSScriptRoot\host\CourseEditor\CourseEditor.csproj" -c Release -o "$PSScriptRoot\publish\CourseEditor" 2>&1 | Out-Host }
Write-Host "Done: $PSScriptRoot\publish\CourseEditor\CourseEditor.exe" -ForegroundColor Green
