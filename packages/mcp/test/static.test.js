/**
 * Static file and tool aggregation tests — no GitHub, no mocks.
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readFile, readdir } from 'node:fs/promises';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = dirname(fileURLToPath(import.meta.url));

describe('instructions.md', function instructionsFile() {
  it('exists and contains orchestration guidance', async function hasGuidance() {
    const content = await readFile(join(__dirname, '..', 'instructions.md'), 'utf8');
    assert.ok(content.includes('Loreli'));
    assert.ok(content.includes('GitHub'));
  });
});

describe('scaffolding templates', function scaffolding() {
  it('provides a default PR template', async function prTemplate() {
    const content = await readFile(join(__dirname, '..', 'scaffolding', 'pull-request.md'), 'utf8');
    assert.ok(content.includes('Summary'));
  });

  it('provides YAML-based issue form templates', async function issueTemplate() {
    const dir = join(__dirname, '..', 'scaffolding', 'ISSUE_TEMPLATE');
    const files = await readdir(dir);
    assert.ok(files.includes('task.yml'), 'Expected task.yml in ISSUE_TEMPLATE');

    const task = await readFile(join(dir, 'task.yml'), 'utf8');
    assert.ok(task.includes('name:'));
    assert.ok(task.includes('Acceptance Criteria'));
  });

  it('provides a default loreli.yml config scaffold', async function loreliYml() {
    const content = await readFile(join(__dirname, '..', 'scaffolding', 'loreli.yml'), 'utf8');
    assert.ok(content.includes('theme:'));
    assert.ok(content.includes('reviewers:'));
    assert.ok(content.includes('merge:'));
  });
});

describe('tool aggregation', function toolAggregation() {
  it('exports all tools from the index', async function allToolsTest() {
    const { allTools } = await import('../src/tools/index.js');
    const tools = allTools();
    assert.ok(Object.hasOwn(tools, 'bootstrap'));
    assert.ok(Object.hasOwn(tools, 'environment'));
    assert.ok(Object.hasOwn(tools, 'add_agent'));
    assert.ok(Object.hasOwn(tools, 'team_status'));
    assert.ok(Object.hasOwn(tools, 'gate'));
    assert.ok(Object.hasOwn(tools, 'watch'));
  });
});
