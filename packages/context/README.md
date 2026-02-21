# loreli/context

Context resolution engine for Loreli's read path.

This package resolves decision context from code and GitHub artifacts without using an LLM. It links file lines to commits, commits to PRs, PRs to issues, and issues to discussions so agents can understand why code exists.

## API Reference

### `blame(workspace, hub, repo, cwd, file, line)`

Resolve a file line to commit metadata and associated pull requests.

#### Parameters

| Name | Type | Description |
|------|------|-------------|
| `workspace` | `object` | Workspace module that provides `blame(cwd, file, line)`. |
| `hub` | `object` | Hub instance that provides `associatedPulls(repo, sha)`. |
| `repo` | `string` | Repository in `owner/name` format. |
| `cwd` | `string` | Local repository path used for git commands. |
| `file` | `string` | Repository-relative file path. |
| `line` | `number` | 1-based line number. |

#### Returns

`Promise<{ sha: string, author: string, date: string, summary: string, prs: Array<{ number: number, title: string, state: string }> }>`

#### Errors

Throws when the workspace blame operation fails (for example, file missing or invalid line).

If fetching associated PRs fails, the function returns successfully with `prs: []`.

### `history(workspace, hub, repo, cwd, file, opts?)`

Return recent commit history for a file with PR associations.

#### Parameters

| Name | Type | Description |
|------|------|-------------|
| `workspace` | `object` | Workspace module that provides `gitlog(cwd, file, opts)`. |
| `hub` | `object` | Hub instance that provides `associatedPulls(repo, sha)`. |
| `repo` | `string` | Repository in `owner/name` format. |
| `cwd` | `string` | Local repository path used for git commands. |
| `file` | `string` | Repository-relative file path. |
| `opts` | `object` | Optional query options. |
| `opts.limit` | `number` | Maximum commits to return. Default is `10`. |

#### Returns

`Promise<Array<{ sha: string, date: string, message: string, prs: Array<{ number: number, title: string, state: string }> }>>`

#### Errors

Throws when the workspace log operation fails unexpectedly.

If PR association lookup fails for a commit, that commit is still returned with `prs: []`.

### `resolve(hub, repo, pr)`

Walk from a pull request to linked issues and referenced discussions.

#### Parameters

| Name | Type | Description |
|------|------|-------------|
| `hub` | `object` | Hub instance with PR, issue, comment, and discussion APIs. |
| `repo` | `string` | Repository in `owner/name` format. |
| `pr` | `number` | Pull request number to resolve. |

#### Returns

`Promise<{ pr: object, issues: Array<object>, discussions: Array<object> }>`

The returned `pr` contains PR fields plus `comments`. Each returned issue/discussion includes its comments.

#### Errors

Throws when the root PR cannot be fetched.

Linked issue/discussion fetch failures are tolerated and skipped so partial context can still be returned.

### `search(hub, repo, query)`

Search issues, pull requests, and discussions through the hub search API.

#### Parameters

| Name | Type | Description |
|------|------|-------------|
| `hub` | `object` | Hub instance that provides `searchIssues(repo, query)`. |
| `repo` | `string` | Repository in `owner/name` format. |
| `query` | `string` | Search query string. |

#### Returns

`Promise<Array<{ number: number, title: string, type: string, url: string }>>`

#### Errors

Throws when the hub search call fails.

### `chain(hub, repo, items)`

Resolve and normalize a list of PRs, issues, and discussions into a context chain.

#### Parameters

| Name | Type | Description |
|------|------|-------------|
| `hub` | `object` | Hub instance with content fetch APIs. |
| `repo` | `string` | Repository in `owner/name` format. |
| `items` | `Array<{ type: string, number: number }>` | Sequence of items where `type` is `pr`, `issue`, or `discussion`. |

#### Returns

`Promise<Array<{ type: string, number: number, title: string, body: string, comments: Array<object>, reviews?: Array<object>, trace: object | null }>>`

PR and discussion entries include parsed trace marker data in `trace` when present. Issue entries return `trace: null`.

#### Errors

Item-level failures are tolerated and skipped. The function still resolves with successful entries.

## Usage

This example demonstrates how to resolve file-line context for agent prompts. This matters because reviewer and planner prompts need traceable provenance from code to prior decisions. The call returns commit metadata plus any linked pull requests.

```js
import * as workspace from 'loreli/workspace';
import { Hub } from 'loreli/hub';
import { blame } from 'loreli/context';

const hub = new Hub({ token: process.env.GITHUB_TOKEN });

const result = await blame(
  workspace,
  hub,
  'owner/repo',
  '/path/to/local/clone',
  'src/server.js',
  42,
);

console.log(result.sha, result.prs);
```

This example demonstrates how to assemble a mixed context chain across PRs, issues, and discussions. This matters when an agent needs complete decision history before proposing changes. The result preserves trace markers on PRs and discussions.

```js
import { Hub } from 'loreli/hub';
import { chain } from 'loreli/context';

const hub = new Hub({ token: process.env.GITHUB_TOKEN });

const items = [
  { type: 'pr', number: 123 },
  { type: 'issue', number: 88 },
  { type: 'discussion', number: 14 },
];

const resolved = await chain(hub, 'owner/repo', items);
console.log(resolved.length);
```
