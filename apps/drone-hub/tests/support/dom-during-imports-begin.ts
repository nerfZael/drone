import { Window } from 'happy-dom';

/**
 * Radix decides once, when it is first imported, whether it runs in a browser (`globalThis.document`). A test that
 * imports app modules before installing its happy-dom window would get Radix's server mode: its layout effects do
 * nothing, so popovers and menus never open. Import this first and `dom-during-imports-end` after the app imports,
 * so a document exists only while those modules load.
 */
const g = globalThis as { document?: unknown };
export const hadDocument = 'document' in g;
if (!hadDocument) g.document = new Window().document;
