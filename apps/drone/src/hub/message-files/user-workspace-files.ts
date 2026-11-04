import { parseWorkspaceLink, resolveWorkspaceRef, type ChatWorkspaceAccess, type ChatWorkspaceTarget } from '@drone/assistant-chat';
import type { HubAssistantService } from '../assistant';
import { localWorkspaceOptions } from '../assistant/chat-workspace-access';
import { CompanionWorkspaceService } from '../companion/companion-workspaces';
import fs from 'node:fs/promises';
import path from 'node:path';
import { browsableWorkspaces } from '../routes/user-workspace-routes';
import { fileNameOf, readSourceFile, type WorkspaceFileRead, type WorkspaceFileSource } from './workspace-file-read';

type Assistant = Pick<HubAssistantService, 'workspaceInventory' | 'executeAuthorizedWorkspaceTool'>;
type Mesh = ConstructorParameters<typeof CompanionWorkspaceService>[1];

/**
 * Files the user names in a message (a workspace link): the user may browse every workspace on this device, so the
 * Hub reads them through a read-only selection of all of them. Workspaces shared by other devices are not included.
 */
export class UserWorkspaceFiles {
  private readonly service: CompanionWorkspaceService;

  constructor(private readonly assistant: Assistant, private readonly mesh: Mesh) {
    this.service = new CompanionWorkspaceService(assistant, mesh, {
      read: () => this.everyLocalWorkspace(),
      write: async () => {
        throw new Error('the user reads every workspace on this device; nothing is saved here');
      },
    });
  }

  private async everyLocalWorkspace(): Promise<ChatWorkspaceAccess> {
    const [inventory, directory] = await Promise.all([this.assistant.workspaceInventory(), this.mesh.workspaceAccessDevices()]);
    const targets: ChatWorkspaceTarget[] = localWorkspaceOptions(inventory, directory.self).workspaces.map((option) => ({
      id: option.id,
      kind: option.kind,
      deviceId: option.deviceId,
      deviceName: option.deviceName,
      name: option.name,
      ...(option.droneId ? { droneId: option.droneId } : {}),
      ...(option.workspaceId ? { workspaceId: option.workspaceId } : {}),
      read: true,
      write: false,
      execute: false,
    }));
    return { targets, defaultTargetId: null };
  }

  /** The file a workspace link names, read as the user. Over `maxBytes`, only its size (`bytes` null). */
  async readLinked(link: string, maxBytes: number): Promise<WorkspaceFileRead> {
    const parsed = parseWorkspaceLink(link);
    if (!parsed) throw new Error(`Not a workspace link: ${link}`);
    if (!parsed.path) throw new Error('the link names a workspace, not a file');
    // The workspaces the user browses: the same list the File Explorer and the link picker show.
    const browsable = await browsableWorkspaces(() => this.assistant.workspaceInventory());
    const workspace = resolveWorkspaceRef(parsed.workspace, browsable);
    if (!workspace) throw new Error(`No workspace "${parsed.workspace}" on this device.`);
    let source: WorkspaceFileSource | undefined;
    const filePath = parsed.path;
    if (workspace.kind === 'folder' && workspace.path) {
      // A folder on this device: read in place.
      source = localFolderSource(workspace.path);
    } else {
      source = await this.service.fileSource('user:message-files', 'user', workspace.id);
    }
    if (!source) throw new Error(`${workspace.name} cannot be read right now.`);
    const read = await readSourceFile(source, filePath, maxBytes);
    return { workspaceId: workspace.id, workspaceName: workspace.name, path: filePath, name: fileNameOf(filePath), ...read };
  }
}

/** Reads files inside one folder on this device; a path that leads out of it (also through a link) is refused. */
export function localFolderSource(root: string): WorkspaceFileSource {
  const inside = async (relative: string): Promise<string> => {
    const base = await fs.realpath(root);
    // A link's path is relative to the folder, or absolute (still inside it).
    const wanted = relative.startsWith('/') ? relative : path.resolve(base, relative);
    let real: string;
    try {
      real = await fs.realpath(wanted);
    } catch (error: any) {
      if (error?.code === 'ENOENT') throw new Error(`${relative} does not exist.`);
      throw error;
    }
    if (real !== base && !real.startsWith(`${base}${path.sep}`)) throw new Error(`${relative} is outside the workspace.`);
    return real;
  };
  return {
    async stat(relative) {
      const stat = await fs.stat(await inside(relative));
      return { type: stat.isDirectory() ? 'directory' : stat.isFile() ? 'file' : 'other', size: stat.size };
    },
    async readChunk(relative, offset, length) {
      const handle = await fs.open(await inside(relative), 'r');
      try {
        const buffer = Buffer.alloc(length);
        const { bytesRead } = await handle.read(buffer, 0, length, offset);
        return { dataBase64: buffer.subarray(0, bytesRead).toString('base64') };
      } finally {
        await handle.close();
      }
    },
  };
}
