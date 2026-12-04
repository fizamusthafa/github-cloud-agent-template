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

## Demo Request Helper: partial delivery (2026-12-04)

The unmanaged `GitHubCloudAgentDemo` solution is exported under
[`solutions/GitHubCloudAgentDemo/`](solutions/GitHubCloudAgentDemo/).
The agent's existing configuration is preserved: **live Dataverse grounding is not
configured and test-chat verification is incomplete**.

| Component | ID / location |
|---|---|
| MainSandbox | `https://org8c9262db.crm.dynamics.com/` |
| Solution | `GitHubCloudAgentDemo` — `95190ffb-c8ef-f111-a5ed-000d3a5bd28a` |
| Agent | `Demo Request Helper` — `5cb3b695-aa62-4028-ac98-ec1f6e574a0b` |
| Table | `gca_demorequest` (`gca_demorequests` Web API entity set) |
| Added row | `Client onboarding workspace` — `8d58a168-d1ef-f111-a5ed-000d3a5bd653` |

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

### Follow-up verification and remaining work

The branch includes the latest setup fixes from `main` (`eb12366`), merged
without rewriting published history. Dataverse search was previously confirmed
enabled (`isexternalsearchindexenabled: true`).

Running the existing sign-in script in the agent's own step with
`BROWSER_CHANNEL=msedge` succeeded: username, password, TOTP, and stay-signed-in
steps completed, Copilot Studio Home loaded, and `/tmp/m365-state.json` was saved.
The supplied MCP browser did not pick up that state after closing and reopening;
a dedicated Microsoft Edge context loaded the saved state successfully and
displayed the automation user's Studio Home and MainSandbox agent list.
No manual sign-in was performed, and no credentials or session state are committed.

Opening **Demo Request Helper** from the MainSandbox agent list redirects to
`copilotstudio.preview.microsoft.com`, which fails with **`ERR_NAME_NOT_RESOLVED`**
and **"Hmmm… can't reach this page"**. Opening the standard Studio agent URL also
redirects to the same failing hostname. The runner's `getent hosts` lookup
returned no result.
[Screenshot of the current DNS blocker](docs/screenshots/copilot-studio-preview-dns-blocked.png).
The obsolete sign-in and certificate-error screenshots have been removed.

No knowledge source was added, the agent was not republished, and neither
required test question could be submitted. No answer screenshots are claimed.

Once the preview Studio hostname is reachable from the runner:

1. Open **Demo Request Helper** in MainSandbox. Under **Knowledge → Add knowledge
   → Dataverse**, select `gca_demorequest`. Describe it as live demo requests
   containing customer, scenario, demo date, and status. Retain **Authenticate
   with Microsoft** and keep the new components in `GitHubCloudAgentDemo`.
2. Publish the updated agent.
3. In **Test your agent**, ask **"Which demo requests are scheduled?"** and
   **"What is the status of the Contoso Capital demo?"**. Confirm the first answer
   includes both Scheduled rows above and the second says Scheduled. These are
   expected results from the data, **not observed agent answers**.
4. Commit screenshots of both actual answers under `docs/screenshots/`, attach
   them to the PR, and re-export/unpack `GitHubCloudAgentDemo`.
