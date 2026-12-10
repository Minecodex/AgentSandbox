param(
  [Parameter(Mandatory=$true)][string]$SupervisorAccount,
  [Parameter(Mandatory=$true)][string]$WorkAccount,
  [Parameter(Mandatory=$true)][string]$CredentialFile,
  [string]$WorkDomain = '.',
  [string]$StateDirectory = 'C:\ProgramData\AgentSandbox',
  [string]$Workspace = 'C:\workspace'
)
$ErrorActionPreference = 'Stop'
if ($SupervisorAccount -eq $WorkAccount) { throw 'Use two distinct local identities' }
$secret = (Resolve-Path -LiteralPath $CredentialFile).Path
$workspacePath = [IO.Path]::GetFullPath($Workspace).TrimEnd('\')
if ($secret.StartsWith($workspacePath+'\',[StringComparison]::OrdinalIgnoreCase)) { throw 'Store the credential outside the workload tree' }
New-Item -ItemType Directory -Force -Path $StateDirectory,$Workspace | Out-Null
icacls.exe $StateDirectory /inheritance:r /grant:r "SYSTEM:(OI)(CI)F" "Administrators:(OI)(CI)F" "${SupervisorAccount}:(OI)(CI)F" | Out-Null
if ($LASTEXITCODE) { throw 'Could not protect the supervisor state directory' }
icacls.exe $secret /inheritance:r /grant:r "SYSTEM:F" "Administrators:F" "${SupervisorAccount}:R" | Out-Null
if ($LASTEXITCODE) { throw 'Could not protect the workload credential' }
icacls.exe $Workspace /inheritance:r /grant:r "SYSTEM:(OI)(CI)F" "Administrators:(OI)(CI)F" "${SupervisorAccount}:(OI)(CI)F" "${WorkAccount}:(OI)(CI)M" | Out-Null
if ($LASTEXITCODE) { throw 'Could not configure workspace rights' }
if ($WorkAccount.Contains('\')) { $accountParts = $WorkAccount.Split('\',2); $WorkDomain = $accountParts[0]; $WorkAccount = $accountParts[1] }
foreach ($entry in @{ASB_STATE=$StateDirectory; ASB_WORKSPACE=$Workspace; ASB_WORK_USER=$WorkAccount; ASB_WORK_DOMAIN=$WorkDomain; ASB_WORK_PASSWORD_FILE=$secret}.GetEnumerator()) {
  [Environment]::SetEnvironmentVariable($entry.Key,$entry.Value,'Machine')
}
