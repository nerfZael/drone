import React from 'react';
import { UiMenuSelect, type UiMenuSelectEntry } from '../../ui/components/MenuSelect';
import type { ChatAgentConfig } from '../../domain';
import { buildExternalAgentComposerControls } from '../app/external-agent-composer-controls';
import { modelCatalogQuery, normalizeAgentModelCatalog, type AgentModelCatalogOption } from '../app/use-agent-model-catalog';
import { repoPathLabel } from '../app/repo-path-label';
import type { ChatComposerRuntimePickerConfig } from '../chat/ChatComposerRuntimePicker';
import { requestJson } from '../http';

/** Menus in the canvas composer open upwards: the composer sits at the canvas's bottom edge. */
const UPWARD_PANEL = 'bottom-full mt-0 mb-1.5';

function catalogAgent(agent: ChatAgentConfig | null | undefined): string | null {
  if (agent?.kind === 'builtin') return agent.id;
  if (agent?.kind === 'native') return 'native';
  return null;
}

function useModelCatalog(agent: ChatAgentConfig | null | undefined): { models: AgentModelCatalogOption[]; loading: boolean; error: string | null } {
  const id = catalogAgent(agent);
  const [state, setState] = React.useState<{ id: string | null; models: AgentModelCatalogOption[]; error: string | null }>({ id: null, models: [], error: null });
  React.useEffect(() => {
    if (!id) return;
    const controller = new AbortController();
    const query = modelCatalogQuery(id, 'container');
    void requestJson(`/api/model-catalog?${query}`, { signal: controller.signal })
      .then((data) => { if (!controller.signal.aborted) setState({ id, models: normalizeAgentModelCatalog(data), error: null }); })
      .catch((error) => {
        if (!controller.signal.aborted) setState({ id, models: [], error: error instanceof Error ? error.message : String(error) });
      });
    return () => controller.abort();
  }, [id]);
  return { models: state.id === id ? state.models : [], loading: Boolean(id) && state.id !== id, error: state.id === id ? state.error : null };
}

/**
 * The model section of the canvas composer's picker, from the agent's catalog. Null for an agent without one, such as
 * a custom agent.
 */
export function useCanvasModelPicker({ agent, agentKey, model, reasoning, onChange, disabled }: {
  agent: ChatAgentConfig;
  agentKey: string;
  model: string;
  reasoning: string;
  onChange: (next: { model?: string; reasoning?: string }) => void;
  disabled?: boolean;
}): ChatComposerRuntimePickerConfig['model'] {
  const { models, loading, error } = useModelCatalog(agent);
  if (!catalogAgent(agent)) return undefined;
  const control = buildExternalAgentComposerControls({
    hasChats: true,
    modelControlEnabled: true,
    currentAgentKey: agentKey,
    models,
    currentModel: model || null,
    currentReasoning: reasoning || null,
    modelDisabled: Boolean(disabled),
    loading,
    error,
    stale: false,
    transcripts: null,
    onUpdate: (next) => onChange({
      ...(next.model !== undefined ? { model: next.model ?? '' } : {}),
      ...(next.reasoning !== undefined ? { reasoning: next.reasoning ?? '' } : {}),
    }),
  })?.controls[0];
  return control?.kind === 'model-picker' ? control : undefined;
}

export type DraftTargetDrone = { id: string; name: string; repoPath: string };

/** Where a draft goes, beside the composer's recipient line: a new drone (in a repository), or a chat in a drone. */
export function DraftTargetSelect({ droneId, repoPath, repoPaths, drones, onChange, disabled }: {
  /** The drone its chat goes to; '' for a new drone. */
  droneId: string;
  /** Where a new drone starts. */
  repoPath: string;
  /** Repositories a new drone can start in ('' for none). */
  repoPaths: string[];
  /** Drones a chat can go to, in the order listed. */
  drones: DraftTargetDrone[];
  onChange: (next: { droneId: string } | { repoPath: string }) => void;
  disabled?: boolean;
}) {
  const entries: UiMenuSelectEntry[] = [
    ...repoPaths.map((path) => ({
      value: `repo:${path}`,
      label: path ? `New drone in ${repoPathLabel(path)}` : 'New drone, no repo',
      title: path || 'No repo',
      searchText: `new drone ${path}`,
    })),
    ...(drones.length > 0 ? [{ kind: 'separator' as const, key: 'drones' }] : []),
    ...drones.map((drone) => ({
      value: `drone:${drone.id}`,
      label: (
        <span className="flex min-w-0 items-center gap-2">
          <span className="min-w-0 truncate">New chat in {drone.name}</span>
          {drone.repoPath ? <span className="ml-auto flex-shrink-0 font-mono text-11 text-[var(--muted)]">{repoPathLabel(drone.repoPath)}</span> : null}
        </span>
      ),
      title: drone.repoPath ? `${drone.name} (${drone.repoPath})` : drone.name,
      searchText: `new chat ${drone.name} ${drone.repoPath}`,
    })),
  ];
  const drone = droneId ? drones.find((candidate) => candidate.id === droneId) : undefined;
  return (
    <span className="flex flex-shrink-0 items-center" data-canvas-draft-controls="true">
      <UiMenuSelect variant="toolbar" value={drone ? `drone:${drone.id}` : `repo:${repoPath}`} entries={entries} disabled={disabled}
        onValueChange={(value) => onChange(value.startsWith('drone:') ? { droneId: value.slice('drone:'.length) } : { repoPath: value.slice('repo:'.length) })}
        searchable={entries.length > 8} searchPlaceholder="Find a drone or repo"
        title={drone ? drone.repoPath || drone.name : repoPath || 'No repo'}
        triggerLabel={drone ? `New chat in ${drone.name}` : repoPath ? `New drone in ${repoPathLabel(repoPath)}` : 'New drone'}
        triggerClassName="h-6 min-w-0 max-w-[240px]"
        panelClassName={`${UPWARD_PANEL} w-[340px] max-w-[calc(100vw-3rem)]`} menuClassName="max-h-[260px] overflow-y-auto" />
    </span>
  );
}
