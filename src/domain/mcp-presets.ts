// Ready definitions for the MCP registry (issue #3456, design.md "Shared tools attached to jobs"). Pure. SpannerCG, a code
// graph a platform team keeps in Spanner, over stdio: `spannercg` and its Node.js are the job's machine's; the hopper runs
// no Spanner. An empty value is for a person to fill in: the registry is not saved before. `SPANNERCG_NO_DAEMON` keeps it
// from starting a daemon that would hold the credentials after the job's server ended.
import type { McpServer } from './mcp-registry.ts';

/** A preset: the name its server gets, and its definition. */
export interface McpPreset { id: string; label: string; name: string; server: Extract<McpServer, { type: 'stdio' }> }

const spannercg = (env: NonNullable<McpPreset['server']['env']>): McpPreset['server'] =>
  ({ type: 'stdio', command: 'spannercg', args: ['serve', '--mcp'], env: { ...env, SPANNERCG_NO_DAEMON: { value: '1' } }, attach: true });

export const MCP_PRESETS: readonly McpPreset[] = [
  {
    id: 'spannercg-cloud', label: 'SpannerCG (Cloud Spanner)', name: 'spannercg',
    server: spannercg({
      SPANNERCG_SPANNER_BACKEND: { value: 'cloud' }, SPANNERCG_SPANNER_PROJECT: { value: '' }, SPANNERCG_SPANNER_INSTANCE: { value: '' },
      SPANNERCG_REGISTRY_DATABASE: { value: 'codegraph-registry' }, GOOGLE_APPLICATION_CREDENTIALS: { file: 'SPANNERCG_READER' },
    }),
  },
  {
    id: 'spannercg-omni', label: 'SpannerCG (Spanner Omni)', name: 'spannercg',
    server: spannercg({ SPANNERCG_SPANNER_BACKEND: { value: 'omni' }, SPANNERCG_SPANNER_ENDPOINT: { value: 'localhost:15000' }, SPANNERCG_REGISTRY_DATABASE: { value: 'codegraph-registry' } }),
  },
];

/** What a known server's command needs on its machine: the package to install, and why a Node.js version (undefined: none there) does not run it. */
export interface McpCommandNeeds { install: string; node(version: string | undefined): string | undefined }

/** SpannerCG runs on Node.js 22.16 or later in version 22, and on 24 or later. */
function spannercgNode(version: string | undefined): string | undefined {
  const needs = 'needs Node.js 22.16 or later in version 22, or 24 or later';
  const m = /^v?(\d+)\.(\d+)\./.exec(version ?? '');
  if (!m) return `${needs}, and ${version === undefined ? 'there is no Node.js there' : `its version ${version} cannot be read`}`;
  const major = Number(m[1]), minor = Number(m[2]);
  return major >= 24 || (major === 22 && minor >= 16) ? undefined : `${needs}, and the machine has ${version}`;
}

/** What `command` needs, by its file name; undefined: a server the hopper knows nothing of. */
export const commandNeeds = (command: string): McpCommandNeeds | undefined =>
  (command.split('/').at(-1) === 'spannercg' ? { install: '@google-cloud/spannercg', node: spannercgNode } : undefined);
