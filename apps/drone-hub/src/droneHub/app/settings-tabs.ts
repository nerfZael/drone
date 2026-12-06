export type SettingsTabId = 'notifications' | 'microphone' | 'custom-events' | 'usage' | 'general' | 'next-actions' | 'asks' | 'companion' | 'workspaces' | 'change-requests' | 'channels' | 'topics' | 'recordings' | 'devices' | 'sync' | 'backups' | 'profiles' | 'trash' | 'archive' | 'shortcuts' | 'skills' | 'mcp' | 'agents' | 'components' | 'system';

export const SETTINGS_TABS: Array<{
  id: SettingsTabId;
  label: string;
  title: string;
  description: string;
}> = [
  {
    id: 'general',
    label: 'General',
    title: 'General settings',
    description: 'GitHub readiness, LLM providers, filesystem uploads, transcript defaults, and onboarding controls.',
  },
  { id: 'notifications', label: 'Notifications', title: 'Notifications', description: 'Floating desktop cards for drone completion, failure, and selected custom events.' },
  { id: 'microphone', label: 'Microphone', title: 'Microphone', description: 'Connect an Omi wearable and switch the default microphone to it.' },
  { id: 'usage', label: 'Usage', title: 'Usage analytics', description: 'Token consumption, estimated cost, and model prices for new agent executions.' },
  {
    id: 'next-actions',
    label: 'Next actions',
    title: 'Next actions',
    description: 'Suggest one-click follow-up replies under finished agent messages.',
  },
  {
    id: 'asks',
    label: 'Asks',
    title: 'Asks',
    description: 'Keep a list of what you asked in each chat, and whether it was done or answered.',
  },
  {
    id: 'companion',
    label: 'Companion',
    title: 'Companion settings',
    description: 'Configure the voice Companion model, tools, and system prompt.',
  },
  {
    id: 'workspaces',
    label: 'Workspaces',
    title: 'Workspaces',
    description: 'Add folders on this device that agents can be given access to and the File Explorer can browse.',
  },
  {
    id: 'change-requests',
    label: 'Change requests',
    title: 'Change requests',
    description: 'Define agents, such as reviewers, that you can start on any change request with one click.',
  },
  {
    id: 'channels',
    label: 'Channels',
    title: 'Channels',
    description: 'Choose whether agents in a channel can message each other directly.',
  },
  {
    id: 'topics',
    label: 'Topics',
    title: 'Topics',
    description: 'Turn topics on, and choose what access chats get to a topic’s workspaces when they join.',
  },
  {
    id: 'recordings',
    label: 'Recordings',
    title: 'Recordings',
    description: 'Replay speech-to-text recordings, read their transcripts, and transcribe them again.',
  },
  {
    id: 'devices',
    label: 'Devices',
    title: 'Device mesh',
    description: 'Pair trusted computers and phones, then grant operations per destination.',
  },
  {
    id: 'sync',
    label: 'Sync',
    title: 'Sync sets',
    description: 'Mirror host or Hub-managed file trees into every new drone and bulk-apply them to existing drones.',
  },
  {
    id: 'backups',
    label: 'Backups',
    title: 'Registry backups',
    description: 'Schedule SQLite-safe Hub backups, inspect recent manifests, and run a manual backup.',
  },
  {
    id: 'profiles',
    label: 'Profiles',
    title: 'Profiles',
    description: 'Create, rename, switch, and delete isolated Hub workspaces.',
  },
  {
    id: 'trash',
    label: 'Trash',
    title: 'Trash',
    description: 'Choose whether delete moves drones and chats to the trash first, then restore or permanently delete what is in it.',
  },
  {
    id: 'archive',
    label: 'Archive',
    title: 'Archive',
    description: 'Read and search chats deleted for good, see how much space they take, and choose whether to keep their home folders.',
  },
  {
    id: 'shortcuts',
    label: 'Shortcuts',
    title: 'Keyboard shortcuts',
    description: 'Bind keys for the commands you use most often in Drone Hub.',
  },
  {
    id: 'skills',
    label: 'Skills',
    title: 'Skill library',
    description: 'Create and manage portable skill packages for supported agent tools.',
  },
  {
    id: 'mcp',
    label: 'MCP',
    title: 'Global MCP servers',
    description: 'Manage global MCP servers projected into each drone agent config.',
  },
  {
    id: 'agents',
    label: 'Agents',
    title: 'Agents and repo instructions',
    description: 'Refresh external-agent model lists and manage the default AGENTS.md injected into repo-attached container drones.',
  },
  {
    id: 'components',
    label: 'Components',
    title: 'Component library',
    description: 'Preview the shared visual primitives and their interactive states across every supported theme.',
  },
  { id: 'custom-events', label: 'Custom events', title: 'Custom events', description: 'Browse retained custom events and their data.' },
  {
    id: 'system',
    label: 'System',
    title: 'System logs',
    description: 'Inspect recent Drone Hub process output when something looks off.',
  },
];
