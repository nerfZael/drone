import { hadDocument } from './dom-during-imports-begin';

// Takes the import-time document away again; tests install their own window.
if (!hadDocument) delete (globalThis as { document?: unknown }).document;
