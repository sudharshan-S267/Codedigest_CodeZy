/**
 * Backend Jira authorization helper.
 *
 * Forge resolvers using `.asApp()` (for example, when reading or writing
 * Forge KVS storage) must verify that the calling Jira user actually has the
 * required Jira permission. Always verify permissions as the user (`asUser()`).
 */

import api, { route } from '@forge/api';

/**
 * Check one or more Jira project permissions for the currently logged-in user.
 *
 * @param {string} projectKeyOrId - Jira project key (e.g., "PROJ")
 * @param {Array<string>} requiredPermissions - e.g. ['BROWSE_PROJECTS']
 * @returns {Promise<Record<string, boolean>>}
 */
const JIRA_PROJECT_KEY_REGEX = /^[A-Z][A-Z0-9_]*$/;

export async function checkUserProjectPermissions(projectKeyOrId, requiredPermissions = ['BROWSE_PROJECTS']) {
  const cleanProject = String(projectKeyOrId || '').trim().toUpperCase();
  if (!JIRA_PROJECT_KEY_REGEX.test(cleanProject)) {
    const err = new Error('A valid Jira project key is required for permission verification.');
    err.code = 'INVALID_PROJECT_KEY';
    throw err;
  }

  const wantsAdmin = requiredPermissions.includes('ADMINISTER_PROJECTS');
  const response = wantsAdmin
    ? await api
        .asUser()
        .requestJira(
          route`/rest/api/3/mypermissions?projectKey=${cleanProject}&permissions=BROWSE_PROJECTS,ADMINISTER_PROJECTS`
        )
    : await api
        .asUser()
        .requestJira(
          route`/rest/api/3/mypermissions?projectKey=${cleanProject}&permissions=BROWSE_PROJECTS`
        );

  if (!response.ok) {
    const err = new Error(`Unable to verify Jira permissions (HTTP ${response.status}).`);
    err.code = 'AUTH_CHECK_FAILED';
    throw err;
  }

  const data = await response.json();
  const result = {};
  for (const key of requiredPermissions) {
    result[key] = Boolean(data?.permissions?.[key]?.havePermission);
  }
  return result;
}

export async function assertCanBrowseProject(projectKey) {
  const perms = await checkUserProjectPermissions(projectKey, ['BROWSE_PROJECTS']);
  if (!perms.BROWSE_PROJECTS) {
    const err = new Error(`You do not have Browse Projects permission for ${projectKey}.`);
    err.code = 'FORBIDDEN';
    throw err;
  }
}

export async function assertCanAdminProject(projectKey) {
  const perms = await checkUserProjectPermissions(projectKey, [
    'BROWSE_PROJECTS',
    'ADMINISTER_PROJECTS',
  ]);
  if (!perms.BROWSE_PROJECTS || !perms.ADMINISTER_PROJECTS) {
    const err = new Error(
      `Only project administrators can modify integration settings for ${projectKey}.`
    );
    err.code = 'FORBIDDEN';
    throw err;
  }
}
