// The agent-call audit's search and pages (issue #3322): the text a search reads of a call — its prompts, answers, tool calls,
// plans, subagents and error, lower case —, the words of a search, and a page's cursor. The migration that adds the search
// column gives each complete record kept before it its text, over the real store.
import { gzipSync } from 'node:zlib';
import { describe, expect, it } from 'vitest';
import { agentCallSearchText, auditCursor, auditCursorOf, searchWords } from '../../src/domain/agent-call-audit.ts';
import type { AgentCallDialogue } from '../../src/domain/agent-calls.ts';
import { createAgentCallRepository, addAgentCallSearchText } from '../../src/store/agent-calls.ts';
import { createContext } from '../../src/store/context.ts';
import { migrateTenant, TENANT_SCHEMA_VERSION } from '../../src/store/tenant-migrations.ts';
import { RECENT_TENANT_MIGRATIONS } from '../../src/store/tenant-migrations-recent.ts';
import { fixedClock, useTempStore } from '../store/helpers.ts';

const t = useTempStore();
const VERSION = TENANT_SCHEMA_VERSION - RECENT_TENANT_MIGRATIONS.length + RECENT_TENANT_MIGRATIONS.indexOf(addAgentCallSearchText) + 1;

const dialogue: AgentCallDialogue = {
  turns: [{
    index: 0, prompt: 'Fix the Parser',
    parts: [
      { kind: 'reasoning', text: 'Read the TOKENIZER first' },
      { kind: 'tool', id: 't1', name: 'Bash', title: 'Run the tests', input: 'npm test', result: '3 failed' },
      { kind: 'plan', id: 'p1', items: [{ text: 'patch the lexer', status: 'pending' }] },
      { kind: 'subagent', id: 's1', name: 'Task', title: 'Explore', prompt: 'find the grammar', result: 'in src/grammar.ts' },
      { kind: 'text', text: 'Done.' },
    ],
  }],
};

describe('the agent-call audit\'s search and pages (issue #3322)', () => {
  it('reads every prompt and answer of a call, lower case, and its error', () => {
    const text = agentCallSearchText(dialogue, 'Timed Out');
    for (const w of ['fix the parser', 'tokenizer', 'run the tests', 'npm test', '3 failed', 'patch the lexer', 'find the grammar', 'src/grammar.ts', 'done.', 'timed out']) expect(text).toContain(w);
    expect(agentCallSearchText(undefined)).toBe('');
  });

  it('takes each word of a search once, lower case, at most eight', () => {
    expect(searchWords('  Parser parser  LEXER ')).toEqual(['parser', 'lexer']);
    expect(searchWords('a b c d e f g h i j')).toHaveLength(8);
    expect(searchWords(undefined)).toEqual([]);
  });

  it('a page\'s cursor reads back; a cursor that is none is said', () => {
    const c = auditCursorOf({ startedAt: '2026-12-14T10:00:00.000Z', id: 'call|1' });
    expect(auditCursor(c)).toEqual({ startedAt: '2026-12-14T10:00:00.000Z', id: 'call|1' });
    expect(auditCursor('nonsense')).toBeUndefined();
    expect(auditCursor('yesterday|x')).toBeUndefined();
  });

  it('the migration gives each complete record kept before it its search text', () => {
    const db = t.tenantAt(t.url(), VERSION - 1);
    const c = createContext({ db, clock: fixedClock(), idGen: () => 'x' });
    // The build before: its own columns, no search text.
    db.run(`INSERT INTO agent_calls (id, class, subsystem, caller, callee, scope, started_at, deadline_at, ended_at, outcome, error, dialogue)
      VALUES ('old', 'supporting', 'tldr', '{"subsystem":"tldr","actor":{"kind":"hopper"}}', '{}', '{}', '2026-12-01T00:00:00.000Z', '2026-12-01T01:00:00.000Z', '2026-12-01T00:00:01.000Z', 'error', 'Rate Limited', ?)`,
    gzipSync(JSON.stringify(dialogue)).toString('base64'));
    db.run(`INSERT INTO agent_calls (id, class, subsystem, caller, callee, scope, started_at, deadline_at, outcome)
      VALUES ('open', 'supporting', 'tldr', '{"subsystem":"tldr","actor":{"kind":"hopper"}}', '{}', '{}', '2026-12-01T00:00:00.000Z', '2026-12-01T01:00:00.000Z', 'started')`);
    migrateTenant(db, TENANT_SCHEMA_VERSION); // through the search text, and the migrations after it the repository reads
    const repo = createAgentCallRepository(c);
    expect(repo.list({ words: ['lexer', 'rate'] }).map((r) => r.id)).toEqual(['old']);
    expect(repo.list({ words: ['lexer'], olderThan: { startedAt: '2026-12-01T00:00:00.000Z', id: 'old' } })).toEqual([]);
    expect(db.get('SELECT search_text FROM agent_calls WHERE id = ?', 'open')!.search_text).toBeNull();
    db.close();
  });
});
