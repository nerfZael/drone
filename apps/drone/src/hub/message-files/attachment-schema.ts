import { z } from 'zod';

/** How agents name files to attach, on every tool that sends a message: the same shape everywhere. */
export const attachmentsSchema = z
  .array(
    z.union([
      z.string().min(1).max(4000),
      z.object({
        path: z.string().min(1).max(4000).describe('The file, relative to the workspace root, or a workspace:// link.'),
        workspace: z.string().min(1).max(400).optional().describe('Workspace id or name (list_workspaces); your default workspace if left out.'),
        name: z.string().min(1).max(200).optional().describe('The name to show; the file name if left out.'),
      }),
    ]),
  )
  .max(8)
  .optional()
  .describe(
    'Copies of files to send with the message, from your workspaces (list_workspaces): a path or workspace:// link, or { path, workspace }. ' +
      'They stay as sent; link a file in the text instead when the reader should see it as it changes. Up to 8 files, 6 MB each.',
  );
