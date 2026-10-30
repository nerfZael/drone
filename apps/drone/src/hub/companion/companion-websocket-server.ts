import type http from 'node:http';
import { validateCompanionAttachments } from './companion-attachments';
import crypto from 'node:crypto';
import {
  validateCompanionProposalResultInput,
  validateCompanionRunInput,
  type CompanionClientMessage,
} from '@drone/assistant-chat';
import { type RawData, WebSocket, WebSocketServer } from 'ws';

import { CompanionRunSession } from './companion-run-session';
import type { CompanionRuntime } from './companion-runtime';
import { CompanionLiveSocket } from './CompanionLiveSocket';
import { CompanionTranscriptionSocket } from './CompanionTranscriptionSocket';
import { CompanionMirrorSocket } from './CompanionMirrorSocket';
import type { CompanionMirrorService } from './CompanionMirrorService';

const MAX_CLIENT_PAYLOAD_BYTES = 30 * 1024 * 1024;

function messageText(data: RawData): string {
  if (typeof data === 'string') return data;
  if (data instanceof ArrayBuffer) return Buffer.from(data).toString('utf8');
  if (Array.isArray(data)) return Buffer.concat(data).toString('utf8');
  return data.toString('utf8');
}

export function createCompanionWebSocketServer(runtime: CompanionRuntime, mirrors?: CompanionMirrorService): WebSocketServer {
  const server = new WebSocketServer({ noServer: true, maxPayload: MAX_CLIENT_PAYLOAD_BYTES });
  const owners = new Map<string, WebSocket>();
  server.on('connection', (socket: WebSocket, _request: http.IncomingMessage) => {
    let session: CompanionRunSession | null = null;
    let cleanedUp = false;
    let live: CompanionLiveSocket | CompanionTranscriptionSocket | null = null;
    let mirror: CompanionMirrorSocket | null = null;

    const send = (payload: unknown) => {
      if (socket.readyState !== WebSocket.OPEN) return;
      try {
        // Bound streamed audio and mirrored snapshots when a desktop stops draining its socket.
        if ((live || mirror) && socket.bufferedAmount > 1_000_000) { socket.terminate(); return; }
        socket.send(JSON.stringify(payload));
      } catch {
        // The socket can close after the ready-state check.
      }
    };

    socket.on('message', (raw) => {
      let message: CompanionClientMessage;
      try {
        message = JSON.parse(messageText(raw)) as CompanionClientMessage;
      } catch {
        send({ type: 'error', error: 'Invalid Companion message.' });
        return;
      }
      if (String(message?.type).startsWith('mirror_')) {
        if (!mirrors || session || live) return;
        mirror ??= new CompanionMirrorSocket(mirrors, send);
        mirror.handle(message as unknown as Record<string, unknown>);
        return;
      }
      if (mirror) return;
      if (String(message?.type).startsWith('live_')) {
        if (session) return;
        // Live dictation asks for transcription only; everything else is a Live voice conversation.
        live ??= (message as { mode?: unknown }).mode === 'transcription'
          ? new CompanionTranscriptionSocket(send)
          : new CompanionLiveSocket(send, { telemetry: runtime.liveTelemetry });
        live.handle(message as unknown as { type?: string });
        return;
      }
      if (live) return;
      if (message?.type === 'tool_result') {
        if (message.runId !== session?.clientRunId) return;
        session.resolveBrowserTool({
          callId: String(message.callId ?? ''),
          generation: Number(message.generation),
          ok: message.ok !== false,
          result: message.result,
          error: message.error,
        });
        return;
      }
      if (message?.type === 'proposal_result') {
        if (message.runId !== session?.clientRunId) return;
        const activeSession = session;
        const validation = validateCompanionProposalResultInput(message);
        if (!validation.ok) {
          send({
            type: 'error',
            runId: validation.runId,
            messageId: validation.messageId,
            error: validation.error,
          });
          return;
        }
        const { messageId, result } = validation;
        void activeSession.submitProposalResult({ messageId, result }).catch((error) => {
          if (session !== activeSession) return;
          send({
            type: 'error',
            runId: message.runId,
            messageId,
            error: error instanceof Error ? error.message : String(error),
          });
        });
        return;
      }
      if (message?.type === 'cancel_run') {
        const requestedRunId = String(message.runId ?? '');
        if (requestedRunId && requestedRunId === session?.clientRunId) {
          const activeSession = session;
          send({ type: 'status', runId: requestedRunId, status: 'cancelled' });
          void activeSession.close('Companion run cancelled').catch(() => undefined);
        }
        return;
      }
      if (message?.type !== 'start_run') return;
      const validation = validateCompanionRunInput(message);
      if (!validation.ok) {
        send({ type: 'error', runId: validation.runId, error: validation.error });
        return;
      }
      const { runId, prompt, messageId, telemetry } = validation;
      let attachments;
      try { attachments = validateCompanionAttachments(message.attachments); }
      catch (error) {
        send({ type: 'error', runId, messageId, error: error instanceof Error ? error.message : String(error) });
        return;
      }
      if (session && runId !== session.clientRunId) {
        send({
          type: 'error',
          runId,
          error: 'This Companion socket already owns another session.',
        });
        return;
      }
      if (!session) {
        const persistent = message.resumeSession === true;
        const runtimeRunId = persistent ? `websocket:${runId}` : `websocket:${crypto.randomUUID()}`;
        if (persistent && owners.has(runtimeRunId)) {
          send({ type: 'error', runId, messageId, error: 'This Companion conversation is still open or disconnecting in another window. Close it there and retry; its history is saved.' });
          return;
        }
        if (persistent) owners.set(runtimeRunId, socket);
        let createdSession!: CompanionRunSession;
        try {
          createdSession = new CompanionRunSession({
            clientRunId: runId,
            runtimeRunId,
            preserveSession: persistent,
            transport: 'websocket',
            runtime,
            emit: (event) => send({ runId, ...event }),
            isAvailable: () =>
              session === createdSession && !cleanedUp && socket.readyState === WebSocket.OPEN,
            unavailableMessage: 'Companion browser disconnected',
            onClose: () => {
              if (session === createdSession) session = null;
              if (persistent && owners.get(runtimeRunId) === socket) owners.delete(runtimeRunId);
            },
          });
          session = createdSession;
        } catch (error) {
          if (persistent) owners.delete(runtimeRunId);
          send({ type: 'error', runId, messageId, error: error instanceof Error ? error.message : String(error) });
          return;
        }
      }
      const activeSession = session;
      void activeSession.submit({ prompt, messageId, telemetry, attachments }).catch((error) => {
        if (session !== activeSession) return;
        send({ type: 'error', runId, messageId, error: error instanceof Error ? error.message : String(error) });
        void activeSession.close('Companion delivery failed').catch(() => undefined);
      });
    });

    const cleanup = () => {
      if (cleanedUp) return;
      cleanedUp = true;
      live?.close();
      mirror?.close();
      void session?.close('Companion browser disconnected').catch(() => undefined);
    };
    socket.once('close', cleanup);
    socket.once('error', cleanup);
  });
  return server;
}
