import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  buildJiraIssueUrl,
  extractDependencyLinks,
  isDoneStatus,
  normalizeIssue,
  normalizeProject,
  normalizeVersion,
  parseJiraErrorResponse,
  sanitizeHttpUrl,
} from '../src/core/jira-normalizer.js';

describe('jira-normalizer', () => {
  it('sanitizes safe http/https URLs and rejects unsafe schemes', () => {
    assert.equal(sanitizeHttpUrl('https://example.atlassian.net/browse/PROJ-1'), 'https://example.atlassian.net/browse/PROJ-1');
    assert.equal(sanitizeHttpUrl('javascript:alert(1)'), null);
    assert.equal(sanitizeHttpUrl('data:text/html,<script>alert(1)</script>'), null);
    assert.equal(sanitizeHttpUrl('not-a-url'), null);
    assert.equal(sanitizeHttpUrl(null), null);
  });

  it('builds safe Jira browse URLs', () => {
    assert.equal(
      buildJiraIssueUrl('https://demo.atlassian.net/', 'CODE-42'),
      'https://demo.atlassian.net/browse/CODE-42'
    );
    assert.equal(buildJiraIssueUrl(null, 'CODE-42'), null);
  });

  it('normalizes project and version statuses accurately', () => {
    const project = normalizeProject({ id: 10001, key: 'CODE', name: 'CodeZy' });
    assert.deepEqual(project, {
      id: '10001',
      key: 'CODE',
      name: 'CodeZy',
      projectTypeKey: null,
      style: null,
      archived: false,
    });

    assert.equal(normalizeVersion({ id: '1', name: 'v1.0', released: false, archived: false }).status, 'unreleased');
    assert.equal(normalizeVersion({ id: '2', name: 'v0.9', released: true, archived: false }).status, 'released');
    assert.equal(normalizeVersion({ id: '3', name: 'old', released: false, archived: true }).status, 'archived');
  });

  it('detects Done status using statusCategory.key', () => {
    assert.equal(isDoneStatus({ name: 'Shipped', statusCategory: { key: 'done' } }), true);
    assert.equal(isDoneStatus({ name: 'In Progress', statusCategory: { key: 'indeterminate' } }), false);
    assert.equal(isDoneStatus({ name: 'To Do', statusCategory: { key: 'new' } }), false);
    assert.equal(isDoneStatus({ name: 'Resolved' }), true);
  });

  it('extracts inward blocked-by and outward blocks dependencies accurately', () => {
    const links = [
      {
        type: { inward: 'is blocked by', outward: 'blocks' },
        inwardIssue: {
          key: 'CODE-10',
          fields: { summary: 'Database migration', status: { name: 'In Progress', statusCategory: { key: 'indeterminate' } } },
        },
      },
      {
        type: { inward: 'is blocked by', outward: 'blocks' },
        outwardIssue: {
          key: 'CODE-20',
          fields: { summary: 'UI polish', status: { name: 'Done', statusCategory: { key: 'done' } } },
        },
      },
    ];

    const deps = extractDependencyLinks(links, 'https://demo.atlassian.net');
    assert.equal(deps.blockedBy.length, 1);
    assert.equal(deps.blockedBy[0].key, 'CODE-10');
    assert.equal(deps.blockedBy[0].isResolved, false);
    assert.equal(deps.blockedBy[0].url, 'https://demo.atlassian.net/browse/CODE-10');

    assert.equal(deps.blocks.length, 1);
    assert.equal(deps.blocks[0].key, 'CODE-20');
    assert.equal(deps.blocks[0].isResolved, true);
  });

  it('normalizes a Jira issue with missing optional fields cleanly', () => {
    const issue = normalizeIssue(
      {
        id: '101',
        key: 'CODE-5',
        fields: {
          summary: 'Fix auth timeout',
          status: { name: 'To Do', statusCategory: { key: 'new' } },
          priority: { name: 'Highest' },
          assignee: null,
          duedate: null,
          fixVersions: [{ id: '50', name: 'v1.0', released: false }],
          issuelinks: [],
        },
      },
      'https://demo.atlassian.net'
    );

    assert.equal(issue.key, 'CODE-5');
    assert.equal(issue.assignee, null);
    assert.equal(issue.dueDate, null);
    assert.equal(issue.isResolved, false);
    assert.equal(issue.priority, 'Highest');
    assert.equal(issue.fixVersions.length, 1);
  });

  it('formats Jira HTTP error responses with helpful messages', async () => {
    const res403 = {
      status: 403,
      json: async () => ({ errorMessages: ['Browse projects required'] }),
    };
    assert.match(await parseJiraErrorResponse(res403), /Permission denied.*Browse projects required/);

    const res429 = {
      status: 429,
      json: async () => ({}),
    };
    assert.match(await parseJiraErrorResponse(res429), /rate limit/i);
  });
});
