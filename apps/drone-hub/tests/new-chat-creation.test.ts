import { describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import type { ChatAgentConfig } from '../src/domain';
import {
  buildNewChatConfiguration,
  newChatConfigurationForAgent,
  newChatPreferencesRepoPath,
  buildNewChatCreatePayload,
} from '../src/droneHub/app/new-chat-creation';
import type { DesktopNewDronePreferences } from '../src/droneHub/app/new-drone-preferences';

const preferences: DesktopNewDronePreferences = {
  mode: 'with-chat',
  runtime: 'container',
  persistVolume: false,
  spawnAgentKey: 'builtin:codex',
  spawnModel: 'gpt-5.6',
  spawnReasoning: 'high',
  spawnAgentPermissionMode: 'write',
  spawnApprovalPolicy: 'none',
  repoBranchSource: 'host',
  repoCreateRemoteBranch: '',
};

function resolveAgent(key: string): ChatAgentConfig {
  if (key === 'builtin:codex') return { kind: 'builtin', id: 'codex' };
  if (key === 'builtin:cursor') return { kind: 'builtin', id: 'cursor' };
  if (key === 'native') return { kind: 'native' };
  return { kind: 'custom', id: 'custom', label: 'Custom', command: 'custom-agent' };
}

describe('new chat creation defaults', () => {
  test('looks up preferences under the existing drone repository even outside the registered picker', () => {
    expect(newChatPreferencesRepoPath({ repoPath: ' /unregistered/repo ', repoAttached: true })).toBe('/unregistered/repo');
    expect(newChatPreferencesRepoPath({ repoPath: '/legacy/repo' })).toBe('/legacy/repo');
    expect(newChatPreferencesRepoPath({ repoPath: '/detached/repo', repoAttached: false })).toBe('');
    expect(newChatPreferencesRepoPath({})).toBe('');
  });

  test('creates ordinary chats independently and only copies explicit sources', () => {
    expect(buildNewChatCreatePayload({ name: 'review', draft: true })).toEqual({
      name: 'review',
      draft: true,
    });
    expect(
      buildNewChatCreatePayload({ name: 'fork', copyFromChat: 'default', mode: 'fork' }),
    ).toEqual({
      name: 'fork',
      copyFromChat: 'default',
      mode: 'fork',
    });
  });

  test('uses the same remembered agent settings as new-drone creation', () => {
    expect(buildNewChatConfiguration(preferences, resolveAgent)).toEqual({
      agent: { kind: 'builtin', id: 'codex' },
      model: 'gpt-5.6',
      reasoning: 'high',
      agentPermissionMode: 'write',
      approvalPolicy: 'none',
    });
  });

  test('normalizes settings unsupported by the selected agent', () => {
    expect(
      buildNewChatConfiguration(
        {
          ...preferences,
          spawnAgentKey: 'builtin:cursor',
          spawnApprovalPolicy: 'auto',
        },
        resolveAgent,
      ),
    ).toEqual({
      agent: { kind: 'builtin', id: 'cursor' },
      model: 'gpt-5.6',
      agentPermissionMode: 'execute',
    });

    expect(
      buildNewChatConfiguration(
        { ...preferences, spawnAgentKey: 'custom:custom' },
        resolveAgent,
      ),
    ).toEqual({
      agent: { kind: 'custom', id: 'custom', label: 'Custom', command: 'custom-agent' },
      agentPermissionMode: 'execute',
    });
  });

  test('omits approval policies from Claude and Blip configuration requests', () => {
    for (const id of ['claude', 'blip'] as const) {
      for (const spawnApprovalPolicy of ['ask', 'auto', 'none'] as const) {
        const configuration = buildNewChatConfiguration(
          { ...preferences, spawnApprovalPolicy },
          () => ({ kind: 'builtin', id }),
        );
        expect(JSON.parse(JSON.stringify(configuration))).not.toHaveProperty('approvalPolicy');
        expect(configuration.agent).toEqual({ kind: 'builtin', id });
      }
    }
  });

  test('keeps supported approval policies and normalizes native auto approval', () => {
    for (const spawnApprovalPolicy of ['ask', 'auto', 'none'] as const) {
      expect(buildNewChatConfiguration({ ...preferences, spawnApprovalPolicy }, resolveAgent).approvalPolicy)
        .toBe(spawnApprovalPolicy);
      expect(buildNewChatConfiguration(
        { ...preferences, spawnAgentKey: 'native', spawnApprovalPolicy }, resolveAgent,
      ).approvalPolicy).toBe(spawnApprovalPolicy === 'auto' ? 'ask' : spawnApprovalPolicy);
    }
  });

  test('the canvas sends only the access and approvals its agent takes', () => {
    // Settings first taken from another agent's: Cursor runs with Execute access and has no reasoning or approvals.
    expect(newChatConfigurationForAgent({ kind: 'builtin', id: 'cursor' }, {
      model: 'composer-2', reasoning: 'high', permissionMode: 'read', approvalPolicy: 'none',
    })).toEqual({ agent: { kind: 'builtin', id: 'cursor' }, model: 'composer-2', agentPermissionMode: 'execute' });
    expect(newChatConfigurationForAgent({ kind: 'builtin', id: 'codex' }, {
      model: '', reasoning: '', permissionMode: 'write', approvalPolicy: 'none',
    })).toEqual({ agent: { kind: 'builtin', id: 'codex' }, agentPermissionMode: 'write', approvalPolicy: 'none' });
  });

  test('uses one immediate draft flow for the shortcut and drone context menu', () => {
    const modelSource = readFileSync(
      new URL('../src/use-drone-hub-app-model.tsx', import.meta.url),
      'utf8',
    );
    const draftCreator = modelSource.slice(
      modelSource.indexOf('const startDraftDroneChat'),
      modelSource.indexOf('const createDroneChatFromShortcut'),
    );
    expect(draftCreator).toContain('addOptimisticDraftChat(latestDrone.id, chatName)');
    expect(draftCreator).toContain('selectDroneChat(latestDrone.id, chatName)');
    expect(draftCreator).toContain('const creationPromise = (async ()');
    expect(draftCreator).toContain('draft: true');
    expect(draftCreator).toContain('void creationPromise');
    expect(draftCreator).toContain('return true');
    // The canvas sends a draft card's message to the chat it starts, so it is told which chat that is.
    expect(draftCreator).toContain('return { chatName, chatId };');
    expect(draftCreator).toContain('Boolean(await startDraftDroneChat(drone, requestedConfiguration, opts))');
    expect(draftCreator.indexOf('selectDroneChat(latestDrone.id, chatName)')).toBeLessThan(
      draftCreator.indexOf('await createDroneChat(latestDrone, chatName'),
    );
    expect(draftCreator).toContain('tracked.abandoned');

    const cleanupFlow = modelSource.slice(
      modelSource.indexOf('const disposition = shortcutDraftChatDisposition'),
      modelSource.indexOf('const toggleSelectedDronePinnedFromShortcut'),
    );
    expect(cleanupFlow).toContain(
      'hideOptimisticallyRemovedDraftChat(tracked.droneId, tracked.chatName)',
    );
    expect(cleanupFlow.indexOf('hideOptimisticallyRemovedDraftChat')).toBeLessThan(
      cleanupFlow.indexOf('deleteAbandonedDraftChat(key, tracked)'),
    );
    const deleteHelper = modelSource.slice(
      modelSource.indexOf('const deleteAbandonedDraftChat'),
      modelSource.indexOf('const autoRenameChatFromFirstPromptRef'),
    );
    expect(deleteHelper).toContain("method: 'DELETE'");
    expect(deleteHelper).toContain('current.cleanupComplete = true');

    const shortcutCreator = modelSource.slice(
      modelSource.indexOf('const createDroneChatFromShortcut'),
      modelSource.indexOf('const cloneDroneChatFromShortcut'),
    );
    // The shortcut targets the focused chat's drone, and still creates through the one draft flow.
    expect(shortcutCreator).toContain('return target ? createChatForTarget(target) : false;');
    expect(modelSource).toContain('return drone ? createDraftDroneChat(drone, configuration, { keepWhenLeft }) : false;');
    // A chat made from the shortcut goes when left empty; one placed on the canvas stays with its card.
    expect(modelSource).toContain('keepWhenLeft: opts?.keepWhenLeft === true,');
    // Staying with its card does not make a canvas draft worth a delete question; a failed first message does.
    expect(modelSource).toContain('sending: tracked?.submissionInFlight || tracked?.publishFailed,');
    const canvasCreator = modelSource.slice(
      modelSource.indexOf('onCreateCanvasChat={'),
      modelSource.indexOf('canvasSpawnAgentMenuEntries='),
    );
    expect(canvasCreator).toContain('keepWhenLeft: true');
    expect(shortcutCreator).not.toContain('keepWhenLeft');
    // The canvas has no Publish button: its send publishes a draft chat even once the app stops tracking it.
    const canvasSend = modelSource.slice(
      modelSource.indexOf('const sendCanvasPrompt'),
      modelSource.indexOf('const publishSelectedDraft'),
    );
    expect(canvasSend).toContain('if (tracked || drone.draftChats?.[resolvedChat] === true) {');
    expect(canvasSend.indexOf('/publish')).toBeLessThan(canvasSend.indexOf('sendDroneChatPrompt('));

    const sidebarSource = readFileSync(
      new URL('../src/droneHub/app/use-sidebar-interactions.ts', import.meta.url),
      'utf8',
    );
    const contextMenuCreator = sidebarSource.slice(
      sidebarSource.indexOf('const openDroneChatCreate'),
      sidebarSource.indexOf('const startRenameDroneChat'),
    );
    expect(contextMenuCreator).toContain('onCreateDraftDroneChat(drone)');
    expect(contextMenuCreator).not.toContain("mode: 'create'");
  });

  test('keeps remembered configuration visible on the new draft', () => {
    const modelSource = readFileSync(
      new URL('../src/use-drone-hub-app-model.tsx', import.meta.url),
      'utf8',
    );
    const createFlow = modelSource.slice(
      modelSource.indexOf('const resolveNewChatConfiguration ='),
      modelSource.indexOf('const createUntitledDroneChat'),
    );
    expect(createFlow).toContain('resolveCompanionDroneCreationPreferences({');
    expect(createFlow).toContain('rememberStartupSeed([{ id: droneId, name: drone.name }]');
    expect(createFlow).toContain('reasoning: configuration.reasoning ?? null');
    expect(createFlow).toContain('approvalPolicy: configuration.approvalPolicy');

    const rememberedSettingsSync = modelSource.slice(
      modelSource.indexOf("const droneId = String(selectedDrone ?? '').trim();", modelSource.indexOf('lastSyncedCanvasRepoContextRef')),
      modelSource.indexOf('const selectedChatUsesDroneBusyStatus'),
    );
    expect(rememberedSettingsSync).toContain(
      "spawnReasoning: String(effectiveChatInfo.reasoning ?? '').trim()",
    );
    expect(rememberedSettingsSync).toContain(
      "spawnApprovalPolicy: effectiveChatInfo.approvalPolicy ?? 'ask'",
    );
  });
});
