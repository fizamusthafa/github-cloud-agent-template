#Requires -Version 7
<#
Lets the cloud agent use the hosted Copilot Studio MCP as the automation user:
public client app with the delegated Power Platform API scope CopilotFlows.ChatAssistant.Execute,
tenant-wide admin consent, and Agents secrets COPILOT_MCP_CS_MCP_ENV_ID / _CS_MCP_CLIENT_ID / _AZURE_TENANT_ID.
Run after 2-automation-user.ps1 (the proxy signs in with its DEMO_* secrets).
Prereqs: az login (tenant admin), gh auth login.
#>
param(
  [Parameter(Mandatory)] [string] $Repo,
  [Parameter(Mandatory)] [string] $EnvironmentId,     # Power Platform environment GUID
  [string] $ReportTo,                                 # optional: address for build report emails
  [string] $AppName = 'copilot-studio-mcp-client'
)
$ErrorActionPreference = 'Stop'
$ppApi = '8578e004-a5c6-46e7-913e-12f58912df43'      # Power Platform API
$scopeName = 'CopilotFlows.ChatAssistant.Execute'
$tenantId = az account show --query tenantId -o tsv

if (-not (az ad sp list --filter "appId eq '$ppApi'" --query '[0].id' -o tsv)) { az ad sp create --id $ppApi | Out-Null }
$ppSp = az ad sp show --id $ppApi | ConvertFrom-Json
$scopeId = ($ppSp.oauth2PermissionScopes | Where-Object value -eq $scopeName).id
if (-not $scopeId) { throw "Scope $scopeName not found on the Power Platform API" }

$app = az ad app list --display-name $AppName --query '[0]' | ConvertFrom-Json
if (-not $app) {
  $app = az ad app create --display-name $AppName --sign-in-audience AzureADMyOrg --is-fallback-public-client true `
    --public-client-redirect-uris http://localhost | ConvertFrom-Json
}
$appId = $app.appId
az ad app permission add --id $appId --api $ppApi --api-permissions "$scopeId=Scope" 2>$null
if (-not (az ad sp list --filter "appId eq '$appId'" --query '[0].id' -o tsv)) { az ad sp create --id $appId | Out-Null }
az ad app permission grant --id $appId --api $ppApi --scope $scopeName -o none
Write-Host "App $AppName appId=$appId with admin consent for $scopeName"

# Delegated Mail.Send lets send-report.mjs email build reports from the automation user.
$graph = '00000003-0000-0000-c000-000000000000'
$mailScope = az ad sp show --id $graph --query "oauth2PermissionScopes[?value=='Mail.Send'].id" -o tsv
az ad app permission add --id $appId --api $graph --api-permissions "$mailScope=Scope" 2>$null
az ad app permission grant --id $appId --api $graph --scope Mail.Send -o none
gh variable set CS_MCP_CLIENT_ID --env copilot --repo $Repo --body $appId
if ($ReportTo) { gh variable set REPORT_TO --env copilot --repo $Repo --body $ReportTo }

gh secret set COPILOT_MCP_CS_MCP_ENV_ID --app agents --repo $Repo --body $EnvironmentId
gh secret set COPILOT_MCP_CS_MCP_CLIENT_ID --app agents --repo $Repo --body $appId
gh secret set COPILOT_MCP_AZURE_TENANT_ID --app agents --repo $Repo --body $tenantId
Write-Host 'Stored COPILOT_MCP_CS_MCP_ENV_ID / _CS_MCP_CLIENT_ID / _AZURE_TENANT_ID as Agents secrets'
