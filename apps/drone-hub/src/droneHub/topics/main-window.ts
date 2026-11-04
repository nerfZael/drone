/**
 * A chat in its own OS window renders through a portal, so its Topic chip and Related open things in the main window.
 * When the click came from another window, the main window comes forward to show them.
 */
export function bringMainWindowForward(from: EventTarget | null | undefined): void {
  if (typeof window === 'undefined') return;
  const doc = (from as Node | null | undefined)?.ownerDocument;
  if (doc && doc !== window.document) window.focus();
}
