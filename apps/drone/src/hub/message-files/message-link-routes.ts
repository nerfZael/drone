import type { HubRouteContext, HubRouter } from '../hub-router';
import { textForReader } from './text-range';
import { LinkReadError, type LinkReader, type MessageLinkService } from './message-link-store';

/**
 * Linked files of issue and change request comments and descriptions: their chips in the Hub UI (state, copy) and
 * read_message_file for agents. Issues and change requests are readable by every chat, so are their links' copies.
 */
export function registerMessageLinkRoutes(
  router: HubRouter,
  deps: { service: MessageLinkService; resolveChat: (chatId: string) => { droneId: string; chatName: string } | null },
): void {
  const source = (params: Readonly<Record<string, string>>) => {
    if (params.kind === 'chat') {
      if (!/^[A-Za-z0-9_-]{1,128}$/.test(String(params.id ?? ''))) throw new LinkReadError(400, 'name the chat by its id');
      return `chat:${params.id}`;
    }
    const kind = params.kind === 'issue' || params.kind === 'change-request' ? params.kind : null;
    const number = Number(params.id);
    if (!kind || !Number.isSafeInteger(number) || number <= 0) throw new LinkReadError(400, 'name an issue or a change request by its number');
    return `${kind}:${number}`;
  };
  // A chat's prompts are its own: another chat does not read them.
  const requireReader = (params: Readonly<Record<string, string>>, chatId: string) => {
    if (params.kind === 'chat' && chatId && chatId !== params.id) throw new LinkReadError(404, 'that message is not yours to read');
  };
  const fail = (context: HubRouteContext, error: unknown) =>
    context.json(error instanceof LinkReadError ? error.status : 400, { ok: false, error: error instanceof Error ? error.message : String(error) });

  router.get('/api/message-links/:kind/:id/:messageId', async (context) => {
    try {
      const key = source(context.params);
      const messageId = context.params.messageId!;
      const states = context.url.searchParams.get('states') === '1';
      context.json(200, {
        ok: true,
        links: deps.service.views(key, messageId),
        ...(states ? { states: await deps.service.states(key, messageId) } : {}),
      });
    } catch (error) {
      fail(context, error);
    }
  });

  router.get('/api/message-links/:kind/:id/:messageId/:index/copy', async (context) => {
    try {
      const found = await deps.service.copy(source(context.params), context.params.messageId!, Number(context.params.index));
      const safeName = found.name.replace(/["\\\r\n]/g, '_');
      context.res.writeHead(200, {
        // Text is shown as plain text whatever it is (HTML shows its source, never runs).
        'content-type': found.kind === 'text' ? 'text/plain; charset=utf-8' : found.mime || 'application/octet-stream',
        'content-length': String(found.bytes.length),
        'content-disposition': `${found.kind === 'file' ? 'attachment' : 'inline'}; filename="${safeName}"`,
        'cache-control': 'private, max-age=31536000, immutable',
        'x-content-type-options': 'nosniff',
        'content-security-policy': "default-src 'none'; img-src 'self' data:; style-src 'unsafe-inline'; sandbox",
      });
      context.res.end(found.bytes);
    } catch (error) {
      fail(context, error);
    }
  });

  // read_message_file for a comment or description: live when the reader may read the workspace, else the copy.
  router.get('/api/message-links/:kind/:id/:messageId/file', async (context) => {
    try {
      const chatId = String(context.url.searchParams.get('actorChatId') ?? '').trim();
      requireReader(context.params, chatId);
      let reader: LinkReader = { kind: 'user' };
      if (chatId) {
        const chat = deps.resolveChat(chatId);
        if (!chat) throw new LinkReadError(404, 'that chat is in the trash or deleted');
        reader = { kind: 'chat', droneId: chat.droneId, chatName: chat.chatName };
      }
      const found = await deps.service.read(reader, source(context.params), context.params.messageId!, context.url.searchParams.get('file') ?? '');
      const { bytes, ...meta } = found;
      if (!bytes) return context.json(200, { ok: true, file: meta });
      if (found.kind === 'text') {
        const line = (name: string) => {
          const raw = context.url.searchParams.get(name);
          return raw && Number.isFinite(Number(raw)) ? Number(raw) : undefined;
        };
        const read = textForReader(bytes.toString('utf8'), { startLine: line('startLine'), endLine: line('endLine') });
        return context.json(200, { ok: true, file: { ...meta, totalLines: read.totalLines }, text: read.text, ...(read.note ? { textNote: read.note } : {}) });
      }
      if (found.kind === 'image') return context.json(200, { ok: true, file: meta, dataBase64: bytes.toString('base64') });
      context.json(200, { ok: true, file: { ...meta, note: [meta.note, 'A binary file: its bytes are not shown.'].filter(Boolean).join(' ') } });
    } catch (error) {
      fail(context, error);
    }
  });
}
