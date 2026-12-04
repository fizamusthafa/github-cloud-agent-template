# GitHub Copilot cloud agent for Power Platform demo tenants

Template that lets the **GitHub Copilot cloud agent** build things in a Microsoft demo tenant
(Dataverse, PAC CLI, Copilot Studio, Azure) from a GitHub issue — no secrets for Azure/Power Platform,
and an MFA-protected browser session for the parts that only exist in the maker UI.

```
GitHub issue ──assign──► Copilot cloud agent (Actions runner)
                            │  copilot-setup-steps.yml
                            ├─ az login        (OIDC federated credential, no secret)
                            ├─ pac auth create (--githubFederated, same app)
                            ├─ Dataverse Web API (token from az)
                            └─ Playwright MCP  (storage state from password + TOTP sign-in)
```

## What's in here

| Path | Purpose |
|---|---|
| `.github/workflows/copilot-setup-steps.yml` | Installs PAC CLI, signs in az/pac with OIDC, smoke-tests Dataverse, signs the browser user in |
| `.github/scripts/m365-login.mjs` | Headless password + TOTP sign-in, saves `/tmp/m365-state.json` |
| `.github/copilot-instructions.md` | Tells the agent what's available and the guardrails |
| `config/mcp-config.json` | Paste into **Settings → Copilot → Cloud agent → MCP configuration** |
| `config/firewall-allowlist.txt` | Add to the agent firewall's custom allowlist |
| `bootstrap/1-connect-tenant.ps1` | Entra app + federated credential, Azure RG + Contributor, Dataverse app user, GitHub variables |
| `bootstrap/2-automation-user.ps1` | Automation user, license, Dataverse role, TOTP registration, GitHub secrets |

## Set it up for your own tenant

Prereqs: PowerShell 7, Azure CLI, GitHub CLI, PAC CLI, Node 20+, Microsoft Edge. Tenant admin in a **demo** tenant.

1. **Use this repo as a template** (or fork it) and clone it.
2. Sign in: `az login --tenant <tenant>.onmicrosoft.com`, `gh auth login`, `pac auth create --environment <env-url>`.
3. Connect the tenant:
   ```powershell
   ./bootstrap/1-connect-tenant.ps1 -Repo <you>/<repo> -EnvironmentUrl https://<org>.crm.dynamics.com/
   ```
4. Create the browser user (opens Edge to register the authenticator; step in if the wizard changed):
   ```powershell
   ./bootstrap/2-automation-user.ps1 -Repo <you>/<repo> -EnvironmentUrl https://<org>.crm.dynamics.com/ `
     -TakeLicenseFrom <persona>@<tenant>.onmicrosoft.com   # optional, if no free license
   ```
   Skip this step if you only need APIs/CLI; the browser sign-in is off unless `ENABLE_BROWSER_LOGIN=true`.
5. In the repo: **Settings → Copilot → Cloud agent**
   - paste `config/mcp-config.json` into *MCP configuration*
   - add the entries of `config/firewall-allowlist.txt` to the firewall allowlist (or turn the firewall off for a demo repo)
6. **Actions → Copilot Setup Steps → Run workflow** and check every step is green.
7. Open an issue describing what to build and assign it to **Copilot**.

## Security notes

- Azure and Power Platform use **workload identity federation**: no client secret exists. The federated credential
  only trusts the `copilot` environment of this one repo.
- The service principal is Contributor on one resource group and System Administrator in one sandbox environment.
- The browser user keeps **MFA on**; password and TOTP seed are repository **Agents secrets** (`DEMO_USER`, `DEMO_PASS`, `DEMO_TOTP`),
  which GitHub injects only into Copilot agent sessions (so manual runs of the setup workflow skip the browser sign-in). They are visible to the
  agent process, and the saved browser session is a file on the runner. Use a dedicated, least-privileged account in a
  demo tenant only, and rotate its password/authenticator if anything looks off.
- Azure Playwright Workspaces is **not** needed: it provides remote browsers for test runs, not sign-in.

## Known limits

- The GitHub OIDC token behind `az`/`pac` is short-lived; very long agent sessions can see auth errors near the end.
- Microsoft occasionally changes the sign-in pages. A failed browser sign-in does not block the session
  (`continue-on-error`); check the `login-debug` artifact for a screenshot.

## Demo Request Helper: live Dataverse answers (2026-12-04)

The unmanaged `GitHubCloudAgentDemo` solution is exported under
[`solutions/GitHubCloudAgentDemo/`](solutions/GitHubCloudAgentDemo/).
Demo Request Helper uses the **Demo Request** Dataverse knowledge source, scoped
to `gca_demorequest`, and was published at **2026-12-04 11:57:10 UTC**.
Both required questions were verified in Copilot Studio's **Test your agent**
pane, with Dataverse citations.

| Component | ID / location |
|---|---|
| MainSandbox | `https://org8c9262db.crm.dynamics.com/` |
| Solution | `GitHubCloudAgentDemo` — `95190ffb-c8ef-f111-a5ed-000d3a5bd28a` |
| Agent | `Demo Request Helper` — `5cb3b695-aa62-4028-ac98-ec1f6e574a0b` |
| Table | `gca_demorequest` (`gca_demorequests` Web API entity set) |
| Added row | `Client onboarding workspace` — `8d58a168-d1ef-f111-a5ed-000d3a5bd653` |
| Knowledge component | `Demo Request` — `176beb94-57e1-4622-8887-c246fde5fbb7` |
| Table-search configuration | `DemoRequest_GSUfCne_xAmkbdcaIBmZY` — `a361a8d9-bf4f-444a-ac9c-8e4e7832c576` |
| Table-search binding | `gca_demorequest` — `5c95d735-7e0b-4ee2-89c4-903da4364356` |

[Open Demo Request Helper in MainSandbox](https://copilotstudio.preview.microsoft.com/environments/fc52bbd1-e3a7-e322-96bf-93a50199000b/bots/5cb3b695-aa62-4028-ac98-ec1f6e574a0b/overview).

The new row is for Alpine Financial Services, dated **2026-12-17**, with Status
**Scheduled** (`100000001`). Dataverse Web API read-back verified four requests
total and exactly two Scheduled requests:

| Request | Customer | Demo date | Status |
|---|---|---|---|
| Portfolio review workspace | Contoso Capital | 2026-12-14 | Scheduled |
| Client onboarding workspace | Alpine Financial Services | 2026-12-17 | Scheduled |

The original Northwind Logistics (New) and Fabrikam Manufacturing (Delivered)
records were unchanged. Rows are environment data, **not included in solution
exports**; the table and agent components remain in `GitHubCloudAgentDemo`.

### Build and verification

1. Ran the existing `m365-login.mjs` script with `BROWSER_CHANNEL=msedge` and
   loaded its saved state in a dedicated Edge context. The supplied MCP browser
   did not load that state; no manual sign-in was used. The preview Studio
   hostname is now reachable, resolving the earlier DNS blocker.
2. In MainSandbox, opened **Demo Request Helper → Knowledge → Add knowledge →
   Dataverse**, selected **Demo Request (`gca_DemoRequest`)**, and added it to
   the agent. Saved a description covering customer, scenario, date, and status
   lookups. Microsoft authentication and disabled public web search were retained.
3. Published through Studio. Dataverse read-back confirmed `publishedon` and the
   new knowledge component's **Published** state.
4. Asked **"Which demo requests are scheduled?"** in **Test your agent**.
   The answer listed Contoso Capital / Portfolio review workspace on
   December 14 and Alpine Financial Services / Client onboarding workspace on
   December 17, both **Scheduled**, with a `gca_DemoRequest` citation.
   The visible execution summary confirmed completed knowledge retrieval.
5. Asked **"What is the status of the Contoso Capital demo?"**, then repeated it
   in a fresh test session to verify an independent lookup. The fresh answer
   stated: **"The Contoso Capital demo request, ‘Portfolio review workspace,’ is
   Scheduled. The record is Active."** It cited `gca_DemoRequest`, and the
   execution summary showed retrieval for that customer-specific query.
6. Re-exported and unpacked `GitHubCloudAgentDemo`. The export includes the
   knowledge component, table-search configuration, table binding, and their
   association. It also reflects the table's enabled change tracking.
   Dataverse read-back confirmed all four request rows remain unchanged.

Actual Studio screenshots (not simulated answers):

- [Scheduled requests and retrieval trace](docs/screenshots/demo-requests-scheduled.png)
- [Independent Contoso Capital lookup and retrieval trace](docs/screenshots/contoso-capital-status.png)

The obsolete blocker screenshot has been removed. Credentials, tokens, and
browser session state are not included in the repository.
