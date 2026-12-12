// Grabbing a still of the player. The browser asks once to share this tab; after that each capture copies
// one frame of what is already on the person's screen, cropped to the player. No video is downloaded.
// Cropping to an element (Region Capture) exists only in Chrome and Edge on a computer.

declare global {
  interface Window { CropTarget?: { fromElement(el: Element): Promise<unknown> } }
}

export const canCapture = () =>
  typeof navigator !== 'undefined' && !!navigator.mediaDevices?.getDisplayMedia && typeof window.CropTarget?.fromElement === 'function';

export const CANNOT = 'Screenshots can be taken in Chrome or Edge on a computer. Ones you have saved can be viewed and downloaded anywhere.';

let stream: MediaStream | null = null;
let video: HTMLVideoElement | null = null;
let croppedTo: Element | null = null;

export const isSharing = () => !!stream?.active;

export function stopSharing() {
  stream?.getTracks().forEach((t) => t.stop());
  stream = null; video = null; croppedTo = null;
}

async function start(): Promise<void> {
  const s = await navigator.mediaDevices.getDisplayMedia({
    video: { displaySurface: 'browser', frameRate: 30 },
    audio: false,
    // Chrome-only hints: offer this tab first, and nothing but tabs.
    preferCurrentTab: true, selfBrowserSurface: 'include', surfaceSwitching: 'exclude', monitorTypeSurfaces: 'exclude',
  } as DisplayMediaStreamOptions);
  const v = document.createElement('video');
  v.muted = true;
  v.srcObject = s;
  await v.play();
  s.getVideoTracks()[0].addEventListener('ended', stopSharing);
  stream = s; video = v; croppedTo = null;
}

/**
 * The live picture of this tab, and where in it the element is. The first call shows the browser's "share this tab" prompt.
 * With crop off the browser keeps sending the whole tab and the element is found by its place on the page.
 * Throws with a message to show the person when it cannot.
 */
export async function watchElement(el: Element, what = 'Screenshots', crop = true): Promise<{ video: HTMLVideoElement; area(): { x: number; y: number; w: number; h: number } }> {
  if (!canCapture()) throw new Error(CANNOT);
  if (!isSharing()) {
    try { await start(); } catch { throw new Error(`${what} need permission to see this tab. Try again and choose “This tab”.`); }
  }
  const track = stream!.getVideoTracks()[0] as MediaStreamTrack & { cropTo(target: unknown): Promise<void> };
  if (!crop && croppedTo) { stopSharing(); return watchElement(el, what, crop); }
  if (crop && croppedTo !== el) {
    try {
      // This only succeeds when the tab being shared is this one, which is also our check that the right tab was chosen.
      await track.cropTo(await window.CropTarget!.fromElement(el));
      croppedTo = el;
    } catch {
      stopSharing();
      throw new Error('That was a different tab or window. Try again and choose “This tab”.');
    }
    // Wait for the cropped picture to arrive: its shape changes from the tab's to the player's.
    const was = video!.videoWidth / (video!.videoHeight || 1);
    for (let i = 0; i < 20 && Math.abs(video!.videoWidth / (video!.videoHeight || 1) - was) < 0.01; i++) await new Promise((r) => setTimeout(r, 100));
  }
  const v = video!;
  if (!v.videoWidth) throw new Error('The picture was not ready. Try again.');
  return {
    video: v,
    area() {
      const box = el.getBoundingClientRect();
      if (crop && Math.abs(v.videoWidth / v.videoHeight - box.width / box.height) < 0.02) return { x: 0, y: 0, w: v.videoWidth, h: v.videoHeight };
      // The browser is still sending the whole tab, so cut the player out of it by its position on the page.
      const scale = v.videoWidth / window.innerWidth;
      return { x: box.left * scale, y: box.top * scale, w: box.width * scale, h: box.height * scale };
    },
  };
}

/** Returns a JPEG of the element as it is on screen now. */
export async function captureElement(el: Element): Promise<Blob> {
  const feed = await watchElement(el);
  const a = feed.area();
  const canvas = document.createElement('canvas');
  canvas.width = Math.round(a.w); canvas.height = Math.round(a.h);
  canvas.getContext('2d')!.drawImage(feed.video, a.x, a.y, a.w, a.h, 0, 0, canvas.width, canvas.height);
  const blob = await new Promise<Blob | null>((r) => canvas.toBlob(r, 'image/jpeg', 0.92));
  if (!blob) throw new Error('The screenshot could not be made. Press S again.');
  return blob;
}

export interface Caption { title: string; year: number | null; scene: string; seconds: number }
const clock = (s: number) => `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, '0')}`;

/** The saved picture with a caption strip under it: film, year, scene, time code and the site's name. */
export async function withCaption(imageUrl: string, c: Caption): Promise<Blob> {
  const img = new Image();
  img.src = imageUrl;
  await img.decode();
  const strip = Math.max(44, Math.round(img.naturalWidth * 0.055));
  const canvas = document.createElement('canvas');
  canvas.width = img.naturalWidth; canvas.height = img.naturalHeight + strip;
  const g = canvas.getContext('2d')!;
  g.fillStyle = '#12100e'; g.fillRect(0, 0, canvas.width, canvas.height);
  g.drawImage(img, 0, 0);
  const pad = Math.round(strip * 0.4), size = Math.round(strip * 0.38);
  g.textBaseline = 'middle';
  g.font = `${size}px system-ui, sans-serif`;
  g.fillStyle = '#9a9086';
  g.textAlign = 'right';
  const site = 'Action Encyclopedia';
  g.fillText(site, canvas.width - pad, img.naturalHeight + strip / 2);
  const room = canvas.width - pad * 3 - g.measureText(site).width;
  g.textAlign = 'left';
  g.fillStyle = '#ece6dd';
  let text = `${c.title}${c.year ? ` (${c.year})` : ''} · ${c.scene} · ${clock(c.seconds)}`;
  while (g.measureText(text).width > room && text.length > 8) text = `${text.slice(0, -2)}…`;
  g.fillText(text, pad, img.naturalHeight + strip / 2);
  return new Promise((resolve, reject) => canvas.toBlob((b) => (b ? resolve(b) : reject(new Error('The download could not be made.'))), 'image/jpeg', 0.92));
}

/** Saves a picture to the device. On a phone this opens the share sheet, which offers "Save image". */
export async function saveToDevice(blob: Blob, filename: string) {
  const file = new File([blob], filename, { type: 'image/jpeg' });
  const touch = matchMedia('(pointer: coarse)').matches;
  if (touch && navigator.canShare?.({ files: [file] })) {
    try { await navigator.share({ files: [file] }); return; } catch (err) { if ((err as Error).name === 'AbortError') return; }
  }
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url; a.download = filename;
  document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 10000);
}
