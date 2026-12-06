# Builds the Velopack installer locally (the same steps as .github/workflows/release.yml, without uploading).
#
#   .\build-installer.ps1 0.1.0
#
# Output in artifacts\releases: FriesCourseEditor-win-Setup.exe (installer), -Portable.zip, update packages.

param(
    [Parameter(Mandatory)][string]$Version
)

Set-Location $PSScriptRoot
$publish = 'artifacts\publish'
$releases = 'artifacts\releases'
if (Test-Path $publish) { Remove-Item $publish -Recurse -Force }

Push-Location web
npm run build 2>&1 | Out-Host
$code = $LASTEXITCODE
Pop-Location
if ($code) { throw 'web build failed' }

dotnet tool restore
if ($LASTEXITCODE) { throw 'dotnet tool restore failed' }

dotnet publish host\CourseEditor -c Release -r win-x64 --self-contained true -p:Version=$Version -o $publish
if ($LASTEXITCODE) { throw 'dotnet publish failed' }

dotnet vpk pack `
    --packId FriesCourseEditor `
    --packVersion $Version `
    --packDir $publish `
    --mainExe CourseEditor.exe `
    --packTitle "Course Editor" `
    --packAuthors FriesBoury `
    --icon host\CourseEditor\Assets\app.ico `
    --outputDir $releases
if ($LASTEXITCODE) { throw 'vpk pack failed' }

Write-Host "`nInstaller: $(Resolve-Path "$releases\FriesCourseEditor-win-Setup.exe")"
