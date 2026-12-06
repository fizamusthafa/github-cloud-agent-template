#Requires -Version 7
<#
Creates the browser automation user, optionally moves a license to it, adds it to the
Dataverse environment, registers a TOTP authenticator and stores DEMO_USER / DEMO_PASS /
DEMO_TOTP (plus COPILOT_MCP_ copies) as repository Agents secrets. Secrets are never printed.
Prereqs: az login (tenant admin), gh auth login, pac auth for the tenant, node 20+.
#>
param(
  [Parameter(Mandatory)] [string] $Repo,
  [Parameter(Mandatory)] [string] $EnvironmentUrl,
  [string] $UserAlias = 'cloud-agent',
  [string] $DisplayName = 'GitHub Cloud Agent (automation)',
  [string] $UsageLocation = 'US',
  [string] $TakeLicenseFrom,                  # UPN to move licenses from (optional)
  # Move dependent SKUs together, e.g. 'MICROSOFT_365_E7_NO_TEAMS','Dynamics_365_and_Power_Platform_multi_app_demo'
  [string[]] $LicenseSkus = @('MICROSOFT_365_E7_NO_TEAMS'),
  [string] $SecurityRole = 'System Administrator'
)
$ErrorActionPreference = 'Stop'
$EnvironmentUrl = $EnvironmentUrl.TrimEnd('/') + '/'
$domain = (az rest --method get --url 'https://graph.microsoft.com/v1.0/domains' | ConvertFrom-Json).value |
  Where-Object { $_.isInitial } | Select-Object -ExpandProperty id
$upn = "$UserAlias@$domain"
$stateDir = Join-Path $HOME '.github-cloud-setup'; New-Item -ItemType Directory -Force $stateDir | Out-Null
$credFile = Join-Path $stateDir "$UserAlias.cred.xml"

# 1. User (password kept DPAPI-encrypted locally for the TOTP registration step)
$existing = az rest --method get --url "https://graph.microsoft.com/v1.0/users?`$filter=userPrincipalName eq '$upn'" | ConvertFrom-Json
if (-not $existing.value) {
  $pw = -join ((48..57 + 65..90 + 97..122 | Get-Random -Count 20 | ForEach-Object { [char]$_ })) + '!a9Z'
  $body = @{ accountEnabled = $true; displayName = $DisplayName; mailNickname = $UserAlias; userPrincipalName = $upn; usageLocation = $UsageLocation
    passwordProfile = @{ password = $pw; forceChangePasswordNextSignIn = $false } } | ConvertTo-Json
  $tmp = New-TemporaryFile; Set-Content $tmp $body
  az rest --method post --url 'https://graph.microsoft.com/v1.0/users' --body "@$tmp" --headers 'Content-Type=application/json' -o none
  Remove-Item $tmp
  [pscredential]::new($upn, (ConvertTo-SecureString $pw -AsPlainText -Force)) | Export-Clixml $credFile
  $pw = $null
  Write-Host "Created $upn"
} elseif (-not (Test-Path $credFile)) {
  throw "$upn exists but $credFile is missing; reset the password or delete the user and rerun."
} else { Write-Host "$upn already exists" }

# 2. Licenses
$skus = (az rest --method get --url 'https://graph.microsoft.com/v1.0/subscribedSkus' | ConvertFrom-Json).value
$LicenseSkus = $LicenseSkus -split ',' | ForEach-Object Trim | Where-Object { $_ }
$skuIds = $LicenseSkus | ForEach-Object { $n = $_; $id = ($skus | Where-Object skuPartNumber -eq $n).skuId; if (-not $id) { throw "Unknown SKU $n" }; $id }
$userLic = (az rest --method get --url "https://graph.microsoft.com/v1.0/users/$upn`?`$select=assignedLicenses" | ConvertFrom-Json).assignedLicenses.skuId
$missing = $skuIds | Where-Object { $_ -notin $userLic }
if ($missing) {
  if ($TakeLicenseFrom) {
    $rm = @{ addLicenses = @(); removeLicenses = @($missing) } | ConvertTo-Json -Depth 3
    $tmp = New-TemporaryFile; Set-Content $tmp $rm
    az rest --method post --url "https://graph.microsoft.com/v1.0/users/$TakeLicenseFrom/assignLicense" --body "@$tmp" --headers 'Content-Type=application/json' -o none
    if ($LASTEXITCODE) { throw "Could not remove licenses from $TakeLicenseFrom (dependent SKUs must be moved together)" }
    Write-Host "Removed $($LicenseSkus -join ',') from $TakeLicenseFrom"
  }
  $add = @{ addLicenses = @($missing | ForEach-Object { @{ skuId = $_; disabledPlans = @() } }); removeLicenses = @() } | ConvertTo-Json -Depth 4
  $tmp = New-TemporaryFile; Set-Content $tmp $add
  az rest --method post --url "https://graph.microsoft.com/v1.0/users/$upn/assignLicense" --body "@$tmp" --headers 'Content-Type=application/json' -o none
  if ($LASTEXITCODE) { throw "Could not assign licenses to $upn" }
  Remove-Item $tmp
  Write-Host "Assigned $($LicenseSkus -join ',') to $upn"
}

# 3. Dataverse user + role
pac admin assign-user --environment $EnvironmentUrl --user $upn --role $SecurityRole

# 4. TOTP registration (headed browser) -> secrets
$cred = Import-Clixml $credFile
Push-Location $PSScriptRoot
try {
  if (-not (Test-Path node_modules)) { npm install --silent }
  $env:DEMO_USER = $upn
  $env:DEMO_PASS = $cred.GetNetworkCredential().Password
  $env:TOTP_OUT = Join-Path $stateDir "$UserAlias.totp"
  node (Join-Path $PSScriptRoot 'register-totp.mjs')
  if ($LASTEXITCODE) { throw 'TOTP registration failed' }
  $totp = (Get-Content $env:TOTP_OUT -Raw).Trim()
  # DEMO_* reach the agent's own shell; COPILOT_MCP_DEMO_* reach MCP servers (the Copilot Studio MCP proxy).
  foreach ($prefix in '', 'COPILOT_MCP_') {
    gh secret set "${prefix}DEMO_USER" --app agents --repo $Repo --body $upn
    $env:DEMO_PASS | gh secret set "${prefix}DEMO_PASS" --app agents --repo $Repo
    $totp | gh secret set "${prefix}DEMO_TOTP" --app agents --repo $Repo
  }
  $totp = $null
  gh variable set ENABLE_BROWSER_LOGIN --env copilot --repo $Repo --body true
  Write-Host 'Stored DEMO_* and COPILOT_MCP_DEMO_* as Agents secrets'
} finally {
  Remove-Item Env:DEMO_PASS, Env:TOTP_OUT -ErrorAction SilentlyContinue
  Pop-Location
}
