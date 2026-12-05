# Copilot Studio MCP smoke test

## Result

Created and published **MCP Smoke Test Agent** in the Copilot Studio environment. `get_definition` confirmed the saved name and instructions.

- **Agent ID:** `59aac2bb-c36a-4cfd-b149-0ecf0da31acd`
- **Edit URL:** https://copilotstudio.microsoft.com/environments/fc52bbd1-e3a7-e322-96bf-93a50199000b/agents/59aac2bb-c36a-4cfd-b149-0ecf0da31acd/overview
- **Published:** Yes; `get_publish_status` returned `Finished`.

## Copilot Studio MCP calls

1. `get_copilot_studio_skills` with `name=agent-authoring`, `path=SKILL.md`, then read `schema.json` and `models.json` as required for creation.
2. `manage_agents(action=list)` returned the existing agent inventory (`truncated=false`); **MCP Smoke Test Agent** was not present.
3. `discover_resources(action=describe_actions)` for `manage_agents` actions `create`, `publish`, `get_definition`, and `get_publish_status` confirmed their parameters.
4. `manage_agents(action=create)` with the requested name and instructions and empty `tools` and `knowledgeSources` first returned `status=unknown`, `error.code=operationFailed`, `error.stage=createDraft`, and no agent ID. The error advised inspecting inventory before retrying.
5. Inspected again with `manage_agents(action=list)` and `manage_agents(action=search, query="MCP Smoke Test Agent")`. The complete inventory and exact-name search both showed no matching agent.
6. Retried create after those checks. It returned `status=succeeded`, `persisted=true`, `saveMode=draft`, agent ID `59aac2bb-c36a-4cfd-b149-0ecf0da31acd`, and the edit URL above. The returned definition contained the requested instructions: “You answer questions about the GitHub cloud agent setup in one or two sentences.”
7. `manage_agents(action=publish)` returned `accepted`, state `Queued`. `manage_agents(action=get_publish_status)` then returned `Started`, followed by `Finished`.
8. `manage_agents(action=get_definition, view=full)` read the agent back and confirmed its name, instructions, and empty tools and knowledge sources.

## Branch setup

Merged latest `main` (`209fb90`) in merge commit `61aa2f8`. The Copilot Studio tools were available in this session; unlike earlier attempts, no local proxy startup was needed.
