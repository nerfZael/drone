/**
 * What can be done with an image shown in the app: copy it to the clipboard (as PNG, which every app pastes) and
 * download it.
 */

/** An image as a PNG blob: PNGs as they are, anything the browser can draw (JPEG, WebP, GIF, SVG…) redrawn. */
async function pngBlobOf(blob: Blob): Promise<Blob> {
  if (blob.type === 'image/png') return blob;
  const url = URL.createObjectURL(blob);
  try {
    const image = new Image();
    image.decoding = 'async';
    image.src = url;
    await image.decode();
    const canvas = document.createElement('canvas');
    canvas.width = image.naturalWidth || 1;
    canvas.height = image.naturalHeight || 1;
    const context = canvas.getContext('2d');
    if (!context) throw new Error('This image could not be drawn for the clipboard.');
    context.drawImage(image, 0, 0);
    return await new Promise<Blob>((resolve, reject) =>
      canvas.toBlob((png) => (png ? resolve(png) : reject(new Error('This image could not be copied.'))), 'image/png'));
  } finally {
    URL.revokeObjectURL(url);
  }
}

/** Copies the image at `src` (a URL the app can fetch, or a data: URL) to the clipboard. Throws why it couldn't. */
export async function copyImageToClipboard(src: string): Promise<void> {
  if (typeof ClipboardItem === 'undefined' || !navigator.clipboard?.write) {
    throw new Error('Copying images is not supported here.');
  }
  // The item takes a promise, so the copy still counts as part of the click that asked for it.
  const png = fetch(src, { credentials: 'same-origin' })
    .catch(() => {
      // A cross-site image the site doesn't let the app read.
      throw new Error('This image is from another site that does not allow copying it.');
    })
    .then((response) => {
      if (!response.ok) throw new Error(`The image could not be read (${response.status}).`);
      return response.blob();
    })
    .then(pngBlobOf);
  await navigator.clipboard.write([new ClipboardItem({ 'image/png': png })]);
}

/**
 * Saves the file at `href` under `name` (a same-origin URL, or a data: or blob: URL). A file on another site can't be
 * saved by name from here, and following its link would take the app's own window away: it opens in a new one.
 */
export function downloadFile(href: string, name?: string): void {
  const link = document.createElement('a');
  link.href = href;
  const crossSite = /^https?:$/.test(link.protocol) && link.origin !== window.location.origin;
  if (crossSite) link.target = '_blank';
  else if (name) link.download = name;
  link.rel = 'noopener';
  link.style.display = 'none';
  document.body.appendChild(link);
  link.click();
  link.remove();
}
