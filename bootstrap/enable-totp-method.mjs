// Enables Software OATH (third-party TOTP apps) in the Entra auth methods policy for one
// security group only, and adds the automation user to it. Device-code sign-in as a tenant admin.
// Usage: node enable-totp-method.mjs <tenantId> <automationUserUpn> [groupName]
import { PublicClientApplication } from '@azure/msal-node';

const [tenantId, upn, groupName = 'sg-github-cloud-agent-totp'] = process.argv.slice(2);
if (!tenantId || !upn) { console.error('usage: node enable-totp-method.mjs <tenantId> <upn> [groupName]'); process.exit(1); }

const pca = new PublicClientApplication({ auth: {
  clientId: '14d82eec-204b-4c2f-b7e8-296a70dab67e', // Microsoft Graph Command Line Tools
  authority: `https://login.microsoftonline.com/${tenantId}` } });
const { accessToken, account } = await pca.acquireTokenByDeviceCode({
  scopes: ['Policy.ReadWrite.AuthenticationMethod', 'Group.ReadWrite.All', 'GroupMember.ReadWrite.All', 'User.Read.All'],
  deviceCodeCallback: (r) => console.log(`\n>>> Open ${r.verificationUri} and enter code ${r.userCode} (valid ${Math.round(r.expiresIn / 60)} min)\n`),
});
console.log(`Signed in as ${account.username}`);

const graph = async (method, path, body) => {
  const res = await fetch(`https://graph.microsoft.com/v1.0/${path}`, { method,
    headers: { Authorization: `Bearer ${accessToken}`, 'Content-Type': 'application/json' },
    body: body && JSON.stringify(body) });
  const text = await res.text();
  if (!res.ok && !(res.status === 400 && /already exist/i.test(text))) throw new Error(`${method} ${path}: ${res.status} ${text}`);
  return text ? JSON.parse(text) : {};
};

let group = (await graph('GET', `groups?$filter=displayName eq '${groupName}'`)).value[0];
group ??= await graph('POST', 'groups', { displayName: groupName, mailNickname: groupName, mailEnabled: false, securityEnabled: true,
  description: 'Automation users allowed to use third-party TOTP authenticators (GitHub Copilot cloud agent)' });
const user = await graph('GET', `users/${encodeURIComponent(upn)}?$select=id`);
await graph('POST', `groups/${group.id}/members/$ref`, { '@odata.id': `https://graph.microsoft.com/v1.0/directoryObjects/${user.id}` });
console.log(`Group ${groupName} (${group.id}) contains ${upn}`);

const path = 'policies/authenticationMethodsPolicy/authenticationMethodConfigurations/softwareOath';
const cur = await graph('GET', path);
console.log(`Before: state=${cur.state} targets=${cur.includeTargets.map((t) => t.id).join(',')}`);
const keep = cur.state === 'enabled' ? cur.includeTargets.filter((t) => t.id !== group.id).map(({ targetType, id }) => ({ targetType, id })) : [];
await graph('PATCH', path, { '@odata.type': '#microsoft.graph.softwareOathAuthenticationMethodConfiguration',
  state: 'enabled', includeTargets: [...keep, { targetType: 'group', id: group.id }] });
const after = await graph('GET', path);
console.log(`After:  state=${after.state} targets=${after.includeTargets.map((t) => t.id).join(',')}`);
