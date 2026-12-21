# Diagnóstico somente leitura para o executável e os processos do IVM.
[CmdletBinding()]
param(
    [Parameter(Mandatory = $true)][string]$Executable,
    [switch]$CheckRunning,
    [ValidateRange(1, 30)][int]$MinimumProcesses = 1
)
$ErrorActionPreference = 'Stop'
$expected = 'Ideal Virtual Manager'
$exe = (Get-Item -LiteralPath $Executable).FullName
if ([IO.Path]::GetFileName($exe) -ne "$expected.exe") {
    throw "Nome de executável incorreto: $exe"
}

function Get-Identity([string]$Path) {
    $version = [System.Diagnostics.FileVersionInfo]::GetVersionInfo($Path)
    foreach ($field in @('FileDescription', 'ProductName', 'InternalName')) {
        if ($version.$field -cne $expected) {
            throw "Identidade incorreta em $Path : $field = '$($version.$field)'"
        }
    }
    return $version
}

$info = Get-Identity $exe
Write-Host "[OK] $exe"
Write-Host "[OK] FileDescription, ProductName e InternalName: $expected"
Write-Host "[INFO] FileVersion: $($info.FileVersion)"

if ($CheckRunning) {
    # Win32_Process fornece o caminho real da imagem, inclusive para renderers,
    # GPU e processos utilitários. Não consultamos linhas de comando nem segredos.
    $snapshot = @(Get-CimInstance Win32_Process)
    $processes = @($snapshot | Where-Object { $_.ExecutablePath -eq $exe })
    if ($processes.Count -lt $MinimumProcesses) {
        throw "Encontrado(s) $($processes.Count) processo(s) deste executável; esperado(s) pelo menos $MinimumProcesses."
    }
    # Identifica eventual Electron genérico iniciado por um processo do IVM.
    $ids = [System.Collections.Generic.HashSet[uint32]]::new()
    foreach ($proc in $processes) { [void]$ids.Add($proc.ProcessId) }
    do {
        $changed = $false
        foreach ($proc in $snapshot) {
            if ($ids.Contains($proc.ParentProcessId) -and $ids.Add($proc.ProcessId)) { $changed = $true }
        }
    } while ($changed)
    foreach ($proc in $snapshot) {
        if ($ids.Contains($proc.ProcessId) -and $proc.Name -ieq 'electron.exe') {
            throw "Processo auxiliar Electron genérico detectado: PID $($proc.ProcessId)"
        }
    }
    foreach ($proc in $processes) {
        if ($proc.Name -ne "$expected.exe") {
            throw "Nome incorreto para PID $($proc.ProcessId): $($proc.Name)"
        }
        $identity = Get-Identity $proc.ExecutablePath
        Write-Host "[OK] PID $($proc.ProcessId) | $($proc.Name) | $($identity.FileDescription)"
    }
}
