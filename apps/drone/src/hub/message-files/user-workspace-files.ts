import { parseWorkspaceLink, resolveWorkspaceRef, type ChatWorkspaceAccess, type ChatWorkspaceTarget } from '@drone/assistant-chat';
import type { HubAssistantService } from '../assistant';
import { localWorkspaceOptions } from '../assistant/chat-workspace-access';
import { CompanionWorkspaceService } from '../companion/companion-workspaces';
import { fileNameOf, readSourceFile, type WorkspaceFileRead } from './workspace-file-read';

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
    const access = await this.everyLocalWorkspace();
    const target = resolveWorkspaceRef(parsed.workspace, access.targets);
    if (!target) throw new Error(`No workspace "${parsed.workspace}" on this device.`);
    const source = await this.service.fileSource('user:message-files', 'user', target.id);
    if (!source) throw new Error(`${target.name} cannot be read right now.`);
    const read = await readSourceFile(source, parsed.path, maxBytes);
    return { workspaceId: target.id, workspaceName: target.name, path: parsed.path, name: fileNameOf(parsed.path), ...read };
  }
}
