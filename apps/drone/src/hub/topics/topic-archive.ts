import fs from 'node:fs/promises';
import path from 'node:path';
import type { CanvasTopic } from '@drone/hub-model';
import { droneRootPath } from '../../host/paths';
import type { TopicTrashRecord } from './topic-service';

/**
 * Topics deleted from trash: kept, read-only, in the archive folder, one folder per Topic. `topic.json` has the Topic
 * as it was (members, items, what it owned), each owned channel's messages are in `channels/<name>.json`, and its
 * workspaces' files are moved into `workspaces/<name>`. Nothing here comes back as a live Topic.
 */
export function topicArchiveRoot(): string {
  return droneRootPath('archive', 'topics');
}

export type ArchivedTopicSummary = { id: string; name: string; deletedAt: string; path: string };

const safe = (name: string) => name.replace(/[\\/:*?"<>|\0]/g, '-').replace(/^\.+/, '').trim() || 'unnamed';

export async function archiveTopic(input: {
  topic: CanvasTopic;
  record: TopicTrashRecord | null;
  channels: Array<{ id: string; name: string; messages: unknown[] }>;
  workspaceFolders: Array<{ id: string; name: string; path: string }>;
  root?: string;
}): Promise<string> {
  const folder = path.join(input.root ?? topicArchiveRoot(), input.topic.id);
  await fs.mkdir(path.join(folder, 'channels'), { recursive: true });
  await fs.mkdir(path.join(folder, 'workspaces'), { recursive: true });
  for (const channel of input.channels) {
    await fs.writeFile(path.join(folder, 'channels', `${safe(channel.name)}-${channel.id.slice(0, 8)}.json`), JSON.stringify(channel, null, 2));
  }
  const workspaces: Array<{ id: string; name: string; folder: string }> = [];
  for (const workspace of input.workspaceFolders) {
    const target = path.join(folder, 'workspaces', `${safe(workspace.name)}-${workspace.id.slice(0, 8)}`);
    try {
      await fs.rename(workspace.path, target);
    } catch (error: any) {
      if (error?.code === 'ENOENT') continue;
      if (error?.code !== 'EXDEV') throw error;
      await fs.cp(workspace.path, target, { recursive: true });
      await fs.rm(workspace.path, { recursive: true, force: true });
    }
    workspaces.push({ id: workspace.id, name: workspace.name, folder: path.relative(folder, target) });
  }
  await fs.writeFile(
    path.join(folder, 'topic.json'),
    JSON.stringify({ deletedAt: new Date().toISOString(), topic: input.topic, trash: input.record, workspaces }, null, 2),
  );
  return folder;
}

export async function listArchivedTopics(root = topicArchiveRoot()): Promise<ArchivedTopicSummary[]> {
  let entries: string[];
  try {
    entries = await fs.readdir(root);
  } catch {
    return [];
  }
  const out: ArchivedTopicSummary[] = [];
  for (const id of entries) {
    try {
      const data = JSON.parse(await fs.readFile(path.join(root, id, 'topic.json'), 'utf8'));
      out.push({ id, name: String(data?.topic?.name ?? id), deletedAt: String(data?.deletedAt ?? ''), path: path.join(root, id) });
    } catch {
      // Not a Topic archive.
    }
  }
  return out.sort((a, b) => b.deletedAt.localeCompare(a.deletedAt));
}
