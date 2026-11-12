import type { BuiltinAgentId } from '../chat-types';

type AgentModelCatalogAdapter = {
  binary: string;
  explicitCommands: readonly string[];
  hostSupported: boolean;
  modelCacheCommand?: string;
};

const CODEX_CACHE_COMMAND = [
  'set -euo pipefail',
  // Match the Codex process's home; a newer file from another home/account is
  // not evidence of which models this installation can use.
  'cat "${CODEX_HOME:-$HOME/.codex}/models_cache.json"',
].join('\n');

// Claude Code fetches its model picker from Anthropic and keeps it in the config dir (newest file = the signed-in
// account's); the CLI's embedded model table lags behind it, so it is only the fallback. Both are printed with the
// CLI version, which decides the catalog models' min_claude_code_version.
const CLAUDE_MODELS_COMMAND = [
  'set -uo pipefail',
  'bin="$(command -v claude)" || exit 1',
  'printf \'@@claude-version %s\\n\' "$("$bin" --version 2>/dev/null | head -n 1)"',
  'catalog="$(ls -t "${CLAUDE_CONFIG_DIR:-$HOME/.claude}"/cache/model-catalog/*-cc.json 2>/dev/null | head -n 1)"',
  'if [ -n "$catalog" ]; then printf \'@@claude-catalog \'; tr -d \'\\n\' < "$catalog"; printf \'\\n\'; fi',
  `LC_ALL=C grep -aoE 'id:"claude-[^"]+",family:"(haiku|sonnet|opus|fable)",display_name:"[^"]+"' "$bin" | sort -u`,
  'exit 0',
].join('\n');

const ADAPTERS: Record<BuiltinAgentId, AgentModelCatalogAdapter> = {
  cursor: {
    binary: 'agent',
    explicitCommands: ['agent --list-models', 'agent models'],
    hostSupported: true,
  },
  codex: {
    binary: 'codex',
    explicitCommands: [
      'codex models --json',
      'codex models list --json',
      'codex models',
      'codex models list',
    ],
    hostSupported: true,
    modelCacheCommand: CODEX_CACHE_COMMAND,
  },
  claude: {
    binary: 'claude',
    // Claude Code has no model-list subcommand. Passing `models` is interpreted
    // as a prompt and starts a paid agent turn, so discovery must stay on the
    // non-interactive metadata the installed CLI keeps: its cached model
    // catalog, else the model table embedded in the binary.
    explicitCommands: [],
    hostSupported: true,
    modelCacheCommand: CLAUDE_MODELS_COMMAND,
  },
  opencode: {
    binary: 'opencode',
    explicitCommands: ['opencode models --json', 'opencode models'],
    hostSupported: true,
  },
  pi: {
    binary: 'pi',
    explicitCommands: ['pi --list-models'],
    hostSupported: true,
  },
  blip: {
    binary: 'blip',
    explicitCommands: ['blip --list-models'],
    hostSupported: true,
  },
};

export function agentModelCatalogAdapter(agentId: BuiltinAgentId): AgentModelCatalogAdapter {
  return ADAPTERS[agentId];
}

export const AGENT_MODEL_CATALOG_AGENT_IDS = Object.freeze(
  Object.keys(ADAPTERS) as BuiltinAgentId[],
);

export function modelListCommands(agentId: BuiltinAgentId, helpText: string): string[] {
  const adapter = agentModelCatalogAdapter(agentId);
  const commands: string[] = [];
  const hasModelsCommand = helpText
    .split('\n')
    .map((line) => line.trim())
    .some((line) => /^models?(?:\s{2,}.*)?$/i.test(line));

  if (/--list-models\b/i.test(helpText)) {
    commands.push(`${adapter.binary} --list-models`);
  }
  if (hasModelsCommand) {
    commands.push(
      `${adapter.binary} models --json`,
      `${adapter.binary} models list --json`,
      `${adapter.binary} models`,
      `${adapter.binary} models list`,
    );
  }
  commands.push(...adapter.explicitCommands);
  return Array.from(new Set(commands.map((command) => command.trim()).filter(Boolean)));
}
