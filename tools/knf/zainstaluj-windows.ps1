# Codzienne sprawdzanie listy KNF w Windows (Harmonogram zadan). Ponowne uruchomienie aktualizuje skrypt. Usuniecie: -Usun
param([switch]$Usun)
$ErrorActionPreference = 'Stop'
$name = 'KRS Scaner - lista KNF'
$dir = Join-Path $env:USERPROFILE '.krs-scaner-knf'
if ($Usun) { Unregister-ScheduledTask -TaskName $name -Confirm:$false; Write-Host "Usunięto zadanie. Katalog $dir możesz skasować."; exit 0 }

$node = (Get-Command node -ErrorAction SilentlyContinue).Source
if (-not $node -or [version](& $node -p 'process.versions.node') -lt [version]'22.18.0') { Write-Host 'Potrzebny Node.js 22.18 lub nowszy: winget install OpenJS.NodeJS.LTS'; exit 1 }
if (-not (Get-Command git -ErrorAction SilentlyContinue)) { Write-Host 'Brakuje programu Git: winget install Git.Git'; exit 1 }

$src = Join-Path $PSScriptRoot '..\..\worker\src\knf'
New-Item -ItemType Directory -Force $dir | Out-Null
Copy-Item (Join-Path $src 'pobierz.mjs'), (Join-Path $src 'warnings.ts') $dir -Force
Set-Content (Join-Path $dir 'package.json') '{"type":"module"}' -Encoding Ascii

# Próba zapisu bez zmian w repozytorium: przy pierwszym użyciu Git otworzy okno logowania do GitHuba.
$repo = Split-Path (Split-Path $PSScriptRoot)
git -C $repo push --dry-run origin "HEAD:refs/heads/test-dostepu-knf"
if ($LASTEXITCODE -ne 0) { Write-Host 'Git nie może wysyłać do repozytorium. Zaloguj się do GitHuba i uruchom skrypt ponownie.'; exit 1 }

$script = Join-Path $dir 'pobierz.mjs'
$log = Join-Path $dir 'log.txt'
$run = "/d /c `"`"$node`" --disable-warning=ExperimentalWarning `"$script`" >> `"$log`" 2>&1`""
$action = New-ScheduledTaskAction -Execute "$env:SystemRoot\System32\cmd.exe" -Argument $run -WorkingDirectory $dir
$trigger = New-ScheduledTaskTrigger -Daily -At '12:15'
$settings = New-ScheduledTaskSettingsSet -StartWhenAvailable -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries -ExecutionTimeLimit (New-TimeSpan -Minutes 10)
Register-ScheduledTask -TaskName $name -Action $action -Trigger $trigger -Settings $settings -Force | Out-Null
Start-ScheduledTask -TaskName $name
Write-Host "Gotowe. Zadanie działa codziennie o 12:15, a pierwsze sprawdzenie właśnie ruszyło. Dziennik: $log"
