import type { HubRouteContext, HubRouter } from '../hub-router';
import type { ChannelActor, ChannelChatLocation } from './channel-model';
import { ChannelError, type ChannelChatRef, type ChannelService } from './channel-service';
import { textForReader } from '../message-files/text-range';

/**
 * Channel API for the Hub UI (acting as the user) and the DroneHub MCP server (acting as a
 * member chat). Agent requests name their chat in `actor`; channel paths then also accept the
 * channel's name among that chat's channels.
 */
export function registerChannelRoutes(
  router: HubRouter,
  service: ChannelService | null,
  resolveChat: (chatId: string) => ChannelChatLocation | null,
): void {
  const handle =
    (run: (context: HubRouteContext & { body: any; actor: ChannelActor }) => Promise<unknown> | unknown) =>
    async (context: HubRouteContext) => {
      if (!service) return context.json(503, { ok: false, error: 'channels require the Hub database' });
      try {
        const body = context.method === 'GET' || context.method === 'DELETE' ? {} : ((await context.readJson<any>()) ?? {});
        const actor = readActor(body?.actor ?? actorFromQuery(context.url), resolveChat);
        const result = await run({ ...context, body, actor });
        context.json(200, { ok: true, ...(result && typeof result === 'object' ? result : {}) });
      } catch (error) {
        const status = error instanceof ChannelError ? error.status : 400;
        context.json(status, { ok: false, error: error instanceof Error ? error.message : String(error) });
      }
    };
  const channelId = (actor: ChannelActor, ref: string) =>
    actor.kind === 'chat' ? service!.resolveChannelForChat(actor.chatId, ref).id : ref;

  router.get('/api/channels', handle(({ actor }) =>
    actor.kind === 'chat'
      ? {
          channels: service!.channelsForChat(actor.chatId),
          directMessageContacts: service!.directMessageContactsForChat(actor.chatId),
        }
      : { channels: service!.listChannels() }));
  router.get('/api/channel-settings', handle(async () => ({ settings: service!.readSettings(), files: await service!.fileStorage() })));
  router.post('/api/channel-settings', handle(async ({ actor, body }) => ({
    settings: await service!.updateSettings(actor, { directMessagesByDefault: body?.directMessagesByDefault, filesQuotaBytes: body?.filesQuotaBytes }),
    files: await service!.fileStorage(),
  })));
  router.post('/api/channel-direct-messages', handle(async ({ actor, body }) => {
    if (actor.kind !== 'chat') throw new ChannelError(400, 'direct messages are between agent chats; the user writes in the conversation');
    return service!.sendDirectMessage(actor, { to: body?.to, text: body?.text, replyTo: body?.replyTo, attachments: body?.attachments });
  }));
  router.post('/api/channels', handle(async ({ actor, body }) => ({ channel: await service!.createChannel(actor, body?.name) })));
  router.get('/api/channels/:id', handle(({ actor, params }) => service!.getChannel(actor, channelId(actor, params.id!))));
  router.delete('/api/channels/:id', handle(async ({ actor, params }) => {
    await service!.deleteChannel(actor, params.id!);
  }));
  router.post('/api/channels/:id/rename', handle(async ({ actor, params, body }) => ({
    channel: await service!.renameChannel(actor, params.id!, body?.name),
  })));
  router.post('/api/channel-user-direct', handle(async ({ actor, body }) => ({
    channel: await service!.startUserDirect(actor, chatRefs([body?.chat])[0]!),
  })));
  router.post('/api/channels/:id/mute', handle(async ({ actor, params, body }) => ({
    channel: await service!.setUserMuted(actor, params.id!, body?.muted),
  })));
  router.post('/api/channels/:id/direct-messages', handle(async ({ actor, params, body }) => ({
    channel: await service!.setAllowDirectMessages(actor, params.id!, body?.allow),
  })));
  router.post('/api/channels/:id/resume', handle(async ({ actor, params }) => ({
    channel: await service!.resumeDirectChannel(actor, params.id!),
  })));
  router.post('/api/channels/:id/read', handle(async ({ actor, params, body }) => {
    if (actor.kind !== 'user') throw new ChannelError(403, 'only the user has a read position');
    await service!.markUserRead(params.id!, Number(body?.seq));
  }));
  router.get('/api/channels/:id/messages', handle(({ actor, params, url }) =>
    service!.readMessages(actor, channelId(actor, params.id!), {
      beforeSeq: url.searchParams.get('beforeSeq') ?? undefined,
      afterSeq: url.searchParams.get('afterSeq') ?? undefined,
      limit: url.searchParams.get('limit') ?? undefined,
    })));
  router.post('/api/channels/:id/messages', handle(async ({ actor, params, body }) => ({
    message: await service!.postMessage(actor, channelId(actor, params.id!), {
      text: body?.text,
      replyTo: body?.replyTo,
      mentions: body?.mentions,
      attachments: body?.attachments,
    }),
  })));
  router.delete('/api/channels/:id/messages/:messageId', handle(async ({ actor, params }) => {
    await service!.deleteMessage(actor, channelId(actor, params.id!), String(params.messageId ?? ''));
    return {};
  }));
  // A file of a message as a file, for the Hub UI (images inline, text as plain text, other files to save).
  const serveFile = (load: (actor: ChannelActor, context: HubRouteContext) => Promise<{ name: string; mime: string; kind: string; bytes: Buffer }>) =>
    async (context: HubRouteContext) => {
      if (!service) return context.json(503, { ok: false, error: 'channels require the Hub database' });
      try {
        const actor = readActor(actorFromQuery(context.url), resolveChat);
        const found = await load(actor, context);
        const safeName = found.name.replace(/["\\\r\n]/g, '_');
        context.res.writeHead(200, {
          // Text is shown as plain text whatever it is (an attached HTML file shows its source, never runs).
          'content-type': found.kind === 'text' ? 'text/plain; charset=utf-8' : found.mime || 'application/octet-stream',
          'content-length': String(found.bytes.length),
          'content-disposition': `${found.kind === 'file' ? 'attachment' : 'inline'}; filename="${safeName}"`,
          'cache-control': 'private, max-age=31536000, immutable',
          'x-content-type-options': 'nosniff',
          // An attached HTML or SVG file is shown as a file, never run in the Hub's origin.
          'content-security-policy': "default-src 'none'; img-src 'self' data:; style-src 'unsafe-inline'; sandbox",
        });
        context.res.end(found.bytes);
      } catch (error) {
        const status = error instanceof ChannelError ? error.status : 400;
        context.json(status, { ok: false, error: error instanceof Error ? error.message : String(error) });
      }
    };
  router.get('/api/channels/:id/messages/:messageId/attachments/:fileName', serveFile(async (actor, { params }) => {
    const found = await service!.readAttachment(actor, channelId(actor, params.id!), params.messageId!, params.fileName!);
    return { name: found.attachment.name, mime: found.attachment.mime, kind: found.kind, bytes: found.bytes };
  }));
  // The copy of a linked file kept when the message was sent.
  router.get('/api/channels/:id/messages/:messageId/links/:index/copy', serveFile(async (actor, { params }) => {
    const found = await service!.readLinkCopy(actor, channelId(actor, params.id!), params.messageId!, Number(params.index));
    return { name: found.attachment.name, mime: found.attachment.mime, kind: found.kind, bytes: found.bytes };
  }));
  // Each linked file now (changed, gone) and who cannot open it, for the Hub UI.
  router.get('/api/channels/:id/messages/:messageId/links', handle(async ({ actor, params }) => ({
    links: await service!.linkStates(actor, channelId(actor, params.id!), params.messageId!),
  })));
  // The user gives a member Read on a linked file's workspace.
  router.post('/api/channels/:id/messages/:messageId/links/:index/grant', handle(async ({ actor, params, body }) =>
    service!.grantLinkAccess(actor, channelId(actor, params.id!), params.messageId!, Number(params.index), String(body?.chatId ?? ''))));
  // An agent keeps a file of a message in one of its workspaces (save_message_file).
  router.post('/api/channels/:id/messages/:messageId/file/save', handle(async ({ actor, params, body }) =>
    service!.saveMessageFile(actor, channelId(actor, params.id!), params.messageId!, String(body?.file ?? ''), {
      path: body?.path,
      workspace: body?.workspace,
      overwrite: body?.overwrite,
    })));
  // A file of a message for an agent (read_message_file): text as text (a line range, cut when long), images as
  // base64 to show the model, other files named only.
  router.get('/api/channels/:id/messages/:messageId/file', handle(async ({ actor, params, url }) => {
    const ref = url.searchParams.get('file') ?? '';
    const found = await service!.readMessageFile(actor, channelId(actor, params.id!), params.messageId!, ref);
    const { bytes, ...meta } = found;
    if (!bytes) return { file: meta };
    if (found.kind === 'text') {
      const line = (name: string) => {
        const raw = url.searchParams.get(name);
        return raw && Number.isFinite(Number(raw)) ? Number(raw) : undefined;
      };
      const read = textForReader(bytes.toString('utf8'), { startLine: line('startLine'), endLine: line('endLine') });
      return { file: { ...meta, totalLines: read.totalLines }, text: read.text, ...(read.note ? { textNote: read.note } : {}) };
    }
    if (found.kind === 'image') return { file: meta, dataBase64: bytes.toString('base64') };
    return { file: { ...meta, note: [meta.note, 'A binary file: its bytes are not shown. Save it to a workspace (save_message_file) to work on it, or ask for it in a format you can read.'].filter(Boolean).join(' ') } };
  }));
  router.get('/api/channels/:id/members', handle(({ actor, params }) => ({
    members: service!.listMembers(actor, channelId(actor, params.id!)),
  })));
  router.post('/api/channels/:id/members', handle(async ({ actor, params, body }) =>
    service!.addMembers(actor, channelId(actor, params.id!), chatRefs(body?.members))));
  router.post('/api/channels/:id/members/remove', handle(async ({ actor, params, body }) => {
    const ref = chatRefs([body?.member])[0]!;
    await service!.removeMember(actor, channelId(actor, params.id!), ref);
  }));
  router.post('/api/channels/:id/members/:chatId', handle(async ({ actor, params, body }) => ({
    member: await service!.updateMember(actor, params.id!, params.chatId!, {
      canRead: body?.canRead,
      canSend: body?.canSend,
      subscription: body?.subscription,
    }),
  })));
  router.post('/api/channels/:id/subscription', handle(async ({ actor, params, body }) => {
    if (actor.kind !== 'chat') throw new ChannelError(400, 'the user changes member subscriptions from the member controls');
    return service!.setOwnSubscription(actor, channelId(actor, params.id!), body?.mode);
  }));
}

function actorFromQuery(url: URL) {
  const chatId = url.searchParams.get('actorChatId');
  return chatId
    ? { chatId, droneId: url.searchParams.get('actorDroneId'), chatName: url.searchParams.get('actorChatName') }
    : undefined;
}

/** The acting chat must be one the Hub knows; without one, the request is the user's. */
function readActor(raw: any, resolveChat: (chatId: string) => ChannelChatLocation | null): ChannelActor {
  if (raw === undefined || raw === null) return { kind: 'user' };
  const chatId = String(raw?.chatId ?? '').trim();
  const droneId = String(raw?.droneId ?? '').trim();
  if (!chatId || !droneId) throw new ChannelError(400, 'channel actions need a DroneHub conversation identity');
  const location = resolveChat(chatId);
  if (!location || location.droneId !== droneId) {
    throw new ChannelError(403, 'channel actions need an existing DroneHub conversation identity');
  }
  return { kind: 'chat', chatId, droneId, chatName: location.chatName };
}

function chatRefs(raw: unknown): ChannelChatRef[] {
  if (!Array.isArray(raw)) throw new ChannelError(400, 'members must be a list of chats');
  return raw.map((item) => {
    if (typeof item === 'string') {
      const value = item.trim();
      return value.includes('/') && !value.startsWith('@')
        ? { drone: value.slice(0, value.indexOf('/')), chat: value.slice(value.indexOf('/') + 1) }
        : { chatId: value };
    }
    if (!item || typeof item !== 'object') throw new ChannelError(400, 'each member must name a chat');
    const value = item as Record<string, unknown>;
    return {
      ...(value.chatId ? { chatId: String(value.chatId) } : {}),
      ...(value.drone ?? value.droneId ? { drone: String(value.drone ?? value.droneId) } : {}),
      ...(value.chat ?? value.chatName ? { chat: String(value.chat ?? value.chatName) } : {}),
    };
  });
}
