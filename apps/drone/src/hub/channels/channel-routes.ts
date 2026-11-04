import type { HubRouteContext, HubRouter } from '../hub-router';
import type { ChannelActor, ChannelChatLocation } from './channel-model';
import { ChannelError, type ChannelChatRef, type ChannelService } from './channel-service';

/**
 * Channel API for the Hub UI (acting as the user) and the DroneHub MCP server (acting as a
 * member chat). Agent requests name their chat in `actor`; channel paths then also accept the
 * channel's name among that chat's channels.
 */
const ATTACHMENT_TEXT_LIMIT = 200_000;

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
  router.get('/api/channel-settings', handle(() => ({ settings: service!.readSettings() })));
  router.post('/api/channel-settings', handle(async ({ actor, body }) => ({
    settings: await service!.updateSettings(actor, { directMessagesByDefault: body?.directMessagesByDefault }),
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
  // An attachment as a file, for the Hub UI (images inline, other files to open or save).
  router.get('/api/channels/:id/messages/:messageId/attachments/:fileName', async (context) => {
    if (!service) return context.json(503, { ok: false, error: 'channels require the Hub database' });
    try {
      const actor = readActor(actorFromQuery(context.url), resolveChat);
      const found = await service.readAttachment(actor, channelId(actor, context.params.id!), context.params.messageId!, context.params.fileName!);
      const safeName = found.attachment.name.replace(/["\\\r\n]/g, '_');
      context.res.writeHead(200, {
        // Text is shown as plain text whatever it is (an attached HTML file shows its source, never runs).
        'content-type': found.kind === 'text' ? 'text/plain; charset=utf-8' : found.attachment.mime || 'application/octet-stream',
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
  });
  // The same for agents (read_channel_attachment): text as text, images as base64 to show the model.
  router.get('/api/channels/:id/messages/:messageId/attachments/:fileName/content', handle(async ({ actor, params }) => {
    const found = await service!.readAttachment(actor, channelId(actor, params.id!), params.messageId!, params.fileName!);
    const { attachment, bytes, kind } = found;
    const meta = { name: attachment.name, fileName: attachment.fileName, mime: attachment.mime, size: attachment.size, kind };
    if (kind === 'text') {
      // A long log or dump is cut, not handed whole into the reader's context.
      const text = bytes.toString('utf8');
      if (text.length <= ATTACHMENT_TEXT_LIMIT) return { attachment: meta, text };
      return { attachment: meta, text: text.slice(0, ATTACHMENT_TEXT_LIMIT), note: `Cut at ${ATTACHMENT_TEXT_LIMIT} of ${text.length} characters.` };
    }
    if (kind === 'image') return { attachment: meta, dataBase64: bytes.toString('base64') };
    return { attachment: meta, note: 'A binary file: its bytes are not shown. Ask the user for what it holds, or for it in a format you can read.' };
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
