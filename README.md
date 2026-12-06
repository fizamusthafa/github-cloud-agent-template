# GitHub Copilot cloud agent for Power Platform demo tenants

Template that lets the **GitHub Copilot cloud agent** build Power Platform solutions in a Microsoft demo tenant
(Dataverse, PAC CLI, Copilot Studio, Azure) from a GitHub issue. Azure and Power Platform use no secrets
(workload identity federation), Copilot Studio agents and workflows are authored through the hosted
**Copilot Studio MCP**, and an MFA-protected browser session covers anything that only exists in the maker UI.

```
GitHub issue ──assign──► Copilot cloud agent (Actions runner)
                            │  copilot-setup-steps.yml
                            ├─ az login        (OIDC federated credential, no secret)
                            ├─ pac auth create (--githubFederated, same app)
                            ├─ Dataverse Web API (token from az)
                            │  MCP servers
                            ├─ copilot-studio  (hosted Copilot Studio MCP via cs-mcp-proxy.mjs, signs in with password + TOTP)
                            └─ playwright      (reuses that browser session)
```

## What's in here

| Path | Purpose |
|---|---|
| `.github/workflows/copilot-setup-steps.yml` | Installs PAC CLI, signs in az/pac with OIDC, smoke-tests Dataverse, installs the sign-in scripts and MCP proxy |
| `.github/scripts/m365-login.mjs` | Headless password + TOTP sign-in, saves `/tmp/m365-state.json` |
| `.github/scripts/cs-mcp-token.mjs` | Silent auth-code flow in that session → token for the Copilot Studio MCP |
| `.github/scripts/cs-mcp-proxy.mjs` | Stdio MCP server that forwards to the hosted Copilot Studio MCP (instant startup from `cs-mcp-snapshot.json`, background sign-in) |
| `.github/copilot-instructions.md` | What the agent has available, guardrails, and a place for your own preferences |
| `config/mcp-config.json` | Paste into **Settings → Copilot → MCP servers** |
| `config/firewall-allowlist.txt` | Add to **Settings → Copilot → Internet access** (custom allowlist) |
| `bootstrap/1-connect-tenant.ps1` | Entra app + federated credentials, Azure RG + Contributor, Dataverse app user, `copilot` environment variables |
| `bootstrap/2-automation-user.ps1` | Automation user, licenses, Dataverse role, TOTP registration, Agents secrets |
| `bootstrap/3-copilot-studio-mcp.ps1` | Public client app + consent for the Copilot Studio MCP, Agents secrets |

Nothing in the repo is tenant-specific; every ID lives in repo variables and Agents secrets.

## Set it up for your own tenant

Prereqs: PowerShell 7, Azure CLI, GitHub CLI, PAC CLI, Node 20+. Global admin in a **demo** tenant and a
Power Platform environment (sandbox) to build in.

1. Click **Use this template** → create your repo (private is fine), then clone it.
2. Sign in locally: `az login --tenant <tenant>.onmicrosoft.com`, `gh auth login`, `pac auth create --environment <env-url>`.
3. Connect the tenant (Entra app, OIDC trust, resource group, Dataverse app user, variables):
   ```powershell
   ./bootstrap/1-connect-tenant.ps1 -Repo <you>/<repo> -EnvironmentUrl https://<org>.crm.dynamics.com/
   ```
4. Create the automation user. A browser opens to register its authenticator; step in if the wizard changed.
   ```powershell
   ./bootstrap/2-automation-user.ps1 -Repo <you>/<repo> -EnvironmentUrl https://<org>.crm.dynamics.com/ `
     -LicenseSkus <sku1>,<sku2> -TakeLicenseFrom <persona>@<tenant>.onmicrosoft.com   # optional, if no free license
   ```
   The user needs a license that includes Copilot Studio and Power Platform. Move dependent SKUs together.
5. Enable the Copilot Studio MCP (environment ID is on the Power Platform admin center environment page):
   ```powershell
   ./bootstrap/3-copilot-studio-mcp.ps1 -Repo <you>/<repo> -EnvironmentId <environment-guid>
   ```
6. In the repo's **Settings → Copilot**:
   - **MCP servers**: paste `config/mcp-config.json` and save.
   - **Internet access**: add the entries of `config/firewall-allowlist.txt` to the custom allowlist.
7. **Actions → Copilot Setup Steps → Run workflow** and check every step is green.
8. Open an issue describing what to build and assign it to **Copilot** (also works from GitHub Mobile).

The first time the automation user signs in, Entra may show "Let's keep your account secure"; the sign-in script
skips it. If sign-in breaks later, run `.github/scripts/m365-login.mjs` locally with `BROWSER_CHANNEL=chromium`
and check `/tmp/m365-login-*.png`.

## Make it yours

- **Preferences**: add your conventions to `.github/copilot-instructions.md` or as `.github/instructions/*.instructions.md`
  (design system, UI testing, naming, Copilot Studio conventions). The agent follows them on every task.
- **Skills**: put agent skills in `.github/skills/<name>/SKILL.md`.
- **Report email**: run bootstrap 3 with `-ReportTo you@example.com`, then tell the agent in `.github/copilot-instructions.md`
  to finish each task with `node .github/scripts/send-report.mjs --subject ... --html /tmp/report.html --images /tmp/report/*.jpg`
  (sent from the automation user via Graph, screenshots inline).
- **Tool snapshot**: if Microsoft changes the Copilot Studio MCP tools, refresh `.github/scripts/cs-mcp-snapshot.json`
  by running the proxy locally and saving its `initialize` and `tools/list` results.

## Security notes

- Azure and Power Platform use **workload identity federation**: no client secret exists. The federated credential
  only trusts the `copilot` environment of your repo.
- The service principal is Contributor on one resource group and System Administrator in one environment.
- The automation user keeps **MFA on**. Its password and TOTP seed are repository **Agents secrets**, available to the
  agent and its MCP servers, and the browser session is a file on the runner. Use a dedicated account in a demo
  tenant only, and rotate its password and authenticator if anything looks off.

## Known limits

- The GitHub OIDC token behind `az`/`pac` is short-lived; very long agent sessions can see auth errors near the end.
- The first Copilot Studio MCP call in a session waits for the browser sign-in (~2–3 minutes).
- Microsoft occasionally changes the sign-in pages; the sign-in script may need an update when that happens.
