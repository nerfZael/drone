import { afterAll, describe, expect, test } from 'bun:test';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { extractWorkspaceLinks } from '../src/hub/message-files/message-links';
import { textForReader } from '../src/hub/message-files/text-range';
import { localFolderSource } from '../src/hub/message-files/user-workspace-files';
import { readSourceFile } from '../src/hub/message-files/workspace-file-read';
import { saveFilesIntoHome, withFiles } from '../src/hub/message-files/home-files';

const temporary: string[] = [];
const tempDir = () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'message-files-'));
  temporary.push(dir);
  return dir;
};
afterAll(() => {
  for (const dir of temporary) fs.rmSync(dir, { recursive: true, force: true });
});

describe('links in a message', () => {
  test('are found in Markdown links, inline code and bare text, once per file', () => {
    const text = [
      'See [the spec](workspace://host:workspace-a/docs/spec.md#L4).',
      'Also `workspace://host:workspace-a/docs/spec.md#L9` and workspace://drone:box/out/run.log, then',
      '[the folder](workspace://host:workspace-a/) and workspace://Guides/notes%20v2.md.',
    ].join('\n');
    expect(extractWorkspaceLinks(text)).toEqual([
      'workspace://host:workspace-a/docs/spec.md#L4',
      'workspace://drone:box/out/run.log',
      'workspace://Guides/notes%20v2.md',
    ]);
  });
});

describe('text for a reader', () => {
  const text = Array.from({ length: 10 }, (_, index) => `line ${index + 1}`).join('\n');
  test('a line range, said as such', () => {
    expect(textForReader(text, { startLine: 3, endLine: 4 })).toEqual({ text: 'line 3\nline 4', totalLines: 10, note: 'Lines 3–4 of 10.' });
  });
  test('cut when long, with where to read on', () => {
    const read = textForReader(text, {}, 20);
    expect(read.text).toBe('line 1\nline 2\nline 3');
    expect(read.note).toBe('Cut at 20 characters (through line 3 of 10). Read on with startLine 3.');
  });
});

describe('a folder on this device, read for the user', () => {
  test('reads files inside it and refuses paths that lead out, also through links', async () => {
    const root = tempDir();
    const outside = tempDir();
    fs.mkdirSync(path.join(root, 'docs'));
    fs.writeFileSync(path.join(root, 'docs', 'a.md'), 'hello');
    fs.writeFileSync(path.join(outside, 'secret.txt'), 'no');
    fs.symlinkSync(path.join(outside, 'secret.txt'), path.join(root, 'escape.txt'));
    const source = localFolderSource(root);
    expect((await readSourceFile(source, 'docs/a.md', 100)).bytes?.toString()).toBe('hello');
    expect((await readSourceFile(source, path.join(fs.realpathSync(root), 'docs/a.md'), 100)).bytes?.toString()).toBe('hello');
    expect((await readSourceFile(source, 'docs/a.md', 2)).bytes).toBeNull();
    await expect(readSourceFile(source, '../' + path.basename(outside) + '/secret.txt', 100)).rejects.toThrow('outside the workspace');
    await expect(readSourceFile(source, 'escape.txt', 100)).rejects.toThrow('outside the workspace');
    await expect(readSourceFile(source, 'docs/missing.md', 100)).rejects.toThrow('does not exist');
    await expect(readSourceFile(source, 'docs', 100)).rejects.toMatchObject({ code: 'IS_DIRECTORY' });
  });
});

describe('files saved into a home', () => {
  test('never replace a file there, and show as Markdown: images inline, others as links', async () => {
    const root = tempDir();
    fs.writeFileSync(path.join(root, 'shot.png'), 'old');
    const files = [
      { name: 'shot.png', mime: 'image/png', size: 3, dataBase64: Buffer.from('new').toString('base64') },
      { name: '../notes (draft).md', mime: 'text/plain', size: 2, dataBase64: Buffer.from('hi').toString('base64') },
    ];
    const markdown = await saveFilesIntoHome(root, files);
    expect(markdown).toBe('![shot-2.png](shot-2.png)\n[notes (draft).md](notes%20%28draft%29.md)');
    expect(fs.readFileSync(path.join(root, 'shot.png'), 'utf8')).toBe('old');
    expect(fs.readFileSync(path.join(root, 'notes (draft).md'), 'utf8')).toBe('hi');
    expect(withFiles('Look:', markdown)).toBe(`Look:\n\n${markdown}`);
    expect(withFiles('', markdown)).toBe(markdown);
  });
});

describe('where linked files are kept', () => {
  test('issues and change requests by number, chats by id; nothing else', async () => {
    const { isMessageLinkSource } = await import('../src/hub/message-files/message-link-store');
    expect(['issue:12', 'change-request:4', 'chat:0a05f21a-4ddb-43ae'].every(isMessageLinkSource)).toBe(true);
    expect(['issue:x', 'chat:../x', 'channel:1', 'chat:'].some(isMessageLinkSource)).toBe(false);
  });
});

describe('mentions in comments', () => {
  test('become links; a comment subscribes the chats it mentions, a description and a change request agent do not', async () => {
    const { prepareChatMentions, setChatMentionHooks } = await import('../src/hub/mentions/chat-mention-hooks');
    const subscribed: string[] = [];
    setChatMentionHooks({
      resolve: async (drone, chat) => (drone === 'alpha' ? { chatId: `id-${chat}`, chatName: chat } : null),
      subscribeMentioned: async (target, chatId) => {
        subscribed.push(`${target.kind}:${target.number}:${chatId}`);
      },
      mayNotify: async (author) => author !== 'cr-agent',
    });
    try {
      const target = { kind: 'issue' as const, number: 3 };
      expect(await prepareChatMentions('@alpha/Editor and @alpha/Me look', target, 'id-Me')).toBe(
        '[@Editor](chat://id-Editor) and [@Me](chat://id-Me) look',
      );
      // Not its own author.
      expect(subscribed).toEqual(['issue:3:id-Editor']);
      expect(await prepareChatMentions('@alpha/Planner in the description', null, null)).toBe('[@Planner](chat://id-Planner) in the description');
      expect(await prepareChatMentions('@alpha/Planner from a reviewer', target, 'cr-agent')).toBe('[@Planner](chat://id-Planner) from a reviewer');
      expect(subscribed).toEqual(['issue:3:id-Editor']);
    } finally {
      setChatMentionHooks(null);
    }
  });
});

describe('the channel files sweep', () => {
  test('removes files no message keeps and folders of channels that are gone, once they are an hour old', async () => {
    const { sweepChannelAttachments } = await import('../src/hub/channels/channel-attachments');
    const root = tempDir();
    const old = new Date(Date.now() - 2 * 60 * 60_000);
    const blob = (char: string) => char.repeat(64);
    const put = (channel: string, name: string, aged: boolean) => {
      fs.mkdirSync(path.join(root, channel, 'blobs'), { recursive: true });
      const file = path.join(root, channel, 'blobs', name);
      fs.writeFileSync(file, 'x');
      if (aged) fs.utimesSync(file, old, old);
    };
    put('chan-a', blob('a'), true); // kept by a message
    put('chan-a', blob('b'), true); // nobody's, old: goes
    put('chan-a', blob('c'), false); // nobody's, just written: stays
    put('chan-gone', blob('d'), true);
    fs.utimesSync(path.join(root, 'chan-gone'), old, old);
    put('chan-new', blob('e'), false); // a channel made after the list was read
    const freed = await sweepChannelAttachments(new Map([['chan-a', new Set([blob('a')])]]), root);
    expect(freed).toEqual({ channels: 1, files: 1, bytes: 2 });
    expect(fs.readdirSync(path.join(root, 'chan-a', 'blobs')).sort()).toEqual([blob('a'), blob('c')]);
    expect(fs.existsSync(path.join(root, 'chan-gone'))).toBe(false);
    expect(fs.existsSync(path.join(root, 'chan-new'))).toBe(true);
    // No channels read at all: no folder is taken for that.
    fs.utimesSync(path.join(root, 'chan-new'), old, old);
    expect((await sweepChannelAttachments(new Map(), root)).channels).toBe(0);
    expect(fs.existsSync(path.join(root, 'chan-new'))).toBe(true);
  });
});
