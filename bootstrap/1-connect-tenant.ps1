#Requires -Version 7
<#
Wires a GitHub repo to a demo tenant for the Copilot cloud agent:
  Entra app + GitHub OIDC federated credential, Azure RG + Contributor,
  Dataverse application user (System Administrator), GitHub 'copilot' environment variables.
Prereqs: az login (tenant admin), gh auth login, repo already exists.
#>
param(
  [Parameter(Mandatory)] [string] $Repo,              # owner/name
  [Parameter(Mandatory)] [string] $EnvironmentUrl,    # https://orgxxxx.crm.dynamics.com/
  [string] $AppName = 'github-copilot-cloud-agent',
  [string] $ResourceGroup = 'rg-github-cloud-agent',
  [string] $Location = 'westeurope',
  [string] $SecurityRole = 'System Administrator'
)
$ErrorActionPreference = 'Stop'
$EnvironmentUrl = $EnvironmentUrl.TrimEnd('/') + '/'

$acct = az account show | ConvertFrom-Json
$tenantId = $acct.tenantId; $subId = $acct.id
Write-Host "Tenant $tenantId / subscription $($acct.name)"

# 1. Entra app + service principal
$app = az ad app list --display-name $AppName --query '[0]' | ConvertFrom-Json
if (-not $app) { $app = az ad app create --display-name $AppName --sign-in-audience AzureADMyOrg | ConvertFrom-Json }
$appId = $app.appId
if (-not (az ad sp list --filter "appId eq '$appId'" --query '[0].id' -o tsv)) { az ad sp create --id $appId | Out-Null }
$spId = az ad sp show --id $appId --query id -o tsv
Write-Host "App $AppName appId=$appId"

# 2. Federated credentials for the repo's 'copilot' environment (legacy and immutable-ID subject formats)
$ids = gh api "repos/$Repo" --jq '[.owner.login, .owner.id, .name, .id] | @tsv'
$o, $oid, $r, $rid = $ids -split "`t"
$subjects = @{ 'github-copilot-env' = "repo:${Repo}:environment:copilot"; 'github-copilot-env-ids' = "repo:$o@$oid/$r@${rid}:environment:copilot" }
foreach ($name in $subjects.Keys) {
  $subject = $subjects[$name]
  if (-not (az ad app federated-credential list --id $appId --query "[?subject=='$subject'].name" -o tsv)) {
    $fic = @{ name = $name; issuer = 'https://token.actions.githubusercontent.com'; subject = $subject; audiences = @('api://AzureADTokenExchange') } | ConvertTo-Json -Compress
    $tmp = New-TemporaryFile; Set-Content $tmp $fic
    az ad app federated-credential create --id $appId --parameters "@$tmp" | Out-Null
    Remove-Item $tmp
  }
  Write-Host "Federated credential subject: $subject"
}

# 3. Azure resource group + Contributor
az group create -n $ResourceGroup -l $Location -o none
$scope = "/subscriptions/$subId/resourceGroups/$ResourceGroup"
if (-not (az role assignment list --assignee $spId --scope $scope --role Contributor --query '[0].id' -o tsv)) {
  az role assignment create --assignee-object-id $spId --assignee-principal-type ServicePrincipal --role Contributor --scope $scope -o none
}
Write-Host "Contributor on $scope"

# 4. Dataverse application user + security role
$token = az account get-access-token --resource $EnvironmentUrl --query accessToken -o tsv
$h = @{ Authorization = "Bearer $token"; 'OData-Version' = '4.0'; Accept = 'application/json' }
$api = "${EnvironmentUrl}api/data/v9.2"
$user = (Invoke-RestMethod "$api/systemusers?`$select=systemuserid&`$filter=applicationid eq $appId" -Headers $h).value | Select-Object -First 1
if (-not $user) {
  $buId = (Invoke-RestMethod "$api/businessunits?`$select=businessunitid&`$filter=parentbusinessunitid eq null" -Headers $h).value[0].businessunitid
  $body = @{ applicationid = $appId; 'businessunitid@odata.bind' = "/businessunits($buId)" } | ConvertTo-Json
  Invoke-RestMethod "$api/systemusers" -Method Post -Headers $h -Body $body -ContentType 'application/json' | Out-Null
  $user = (Invoke-RestMethod "$api/systemusers?`$select=systemuserid&`$filter=applicationid eq $appId" -Headers $h).value[0]
}
$roleId = (Invoke-RestMethod "$api/roles?`$select=roleid&`$filter=name eq '$SecurityRole' and _parentroleid_value eq null" -Headers $h).value[0].roleid
$ref = @{ '@odata.id' = "$api/roles($roleId)" } | ConvertTo-Json
try { Invoke-RestMethod "$api/systemusers($($user.systemuserid))/systemuserroles_association/`$ref" -Method Post -Headers $h -Body $ref -ContentType 'application/json' | Out-Null } catch { if ($_.Exception.Response.StatusCode -ne 'BadRequest') { throw } }
Write-Host "Dataverse application user $($user.systemuserid) has '$SecurityRole'"

# 5. GitHub 'copilot' environment + variables
gh api -X PUT "repos/$Repo/environments/copilot" --silent
$vars = @{ AZURE_CLIENT_ID = $appId; AZURE_TENANT_ID = $tenantId; AZURE_SUBSCRIPTION_ID = $subId; AZURE_RESOURCE_GROUP = $ResourceGroup; PP_ENV_URL = $EnvironmentUrl }
foreach ($k in $vars.Keys) { gh variable set $k --env copilot --repo $Repo --body $vars[$k] }
Write-Host "GitHub environment 'copilot' configured on $Repo"
