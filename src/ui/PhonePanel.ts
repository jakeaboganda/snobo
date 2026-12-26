import type { PhoneLink } from '../phone/PhoneLink.ts';
import { phoneAddresses } from '../phone/PhoneLink.ts';
import { h } from './dom.ts';
import { drawQr } from './qr.ts';

export const CERTIFICATE_TIP = 'First time on phone: tap Advanced → Proceed to accept the local dev certificate';

/** Pairing screen: a QR code to scan, and how the connection is doing. Resolves true once the rider goes on with a working phone. */
export function pairPhone(container: HTMLElement, link: PhoneLink): Promise<boolean> {
  return new Promise((resolve) => {
    const code = h('canvas', { width: 480, height: 480, attrs: { role: 'img', 'aria-label': 'QR code with the address of the phone camera page' } });
    const preview = h('video', { muted: true, playsInline: true, autoplay: true, hidden: true });
    const address = h('p.address');
    const other = h('button.quiet', { hidden: true }, 'Try another address of this computer');
    const status = h('p.link', { attrs: { role: 'status' } });
    const go = h('button.primary', { disabled: true, onclick: () => close(true) }, 'Continue');
    const root = h('div.overlay.pairing', { attrs: { role: 'dialog', 'aria-label': 'Phone camera' } },
      h('div.pairing-code', {}, code, preview),
      h('div.wizard-copy', {}, h('h2', {}, 'Use your phone as the camera'),
        h('p', {}, 'Scan the code with a phone on the same Wi-Fi, then tap “Start camera”. You can also type the address:'),
        address, other, h('p.tip', {}, CERTIFICATE_TIP), status,
        h('div.actions', {}, go, h('button.quiet', { onclick: () => close(false) }, 'Cancel'))));
    let frames = 0; let fps = 0; let seen = 0; let timer = 0; let done = false;
    const onKey = (e: KeyboardEvent) => { if (e.code === 'Escape') { e.stopPropagation(); close(false); } };
    const close = (ok: boolean) => {
      if (done) return;
      done = true;
      clearInterval(timer);
      window.removeEventListener('keydown', onKey, true);
      preview.srcObject = null;
      link.onStream = null; link.onPacket = null;
      root.remove();
      resolve(ok);
    };
    const show = (s: MediaStream | null) => { preview.srcObject = s; if (s) void preview.play().catch(() => {}); };
    link.onStream = show;
    show(link.stream);
    link.onPacket = () => { frames++; };
    const tick = () => { if (done) return; frames++; link.beat(); preview.requestVideoFrameCallback?.(tick); };
    preview.requestVideoFrameCallback?.(tick);
    seen = performance.now();
    timer = window.setInterval(() => {
      const now = performance.now();
      fps = (frames * 1000) / Math.max(1, now - seen);
      frames = 0; seen = now;
      status.textContent = link.status(fps);
      status.classList.toggle('live', link.live);
      preview.hidden = !(link.live && link.mode === 'video');
      if (go.disabled && link.live) { go.disabled = false; go.focus(); } else if (!link.live) go.disabled = true;
    }, 500);
    window.addEventListener('keydown', onKey, true);
    container.append(root);
    phoneAddresses(link.room).then((list) => {
      let at = 0;
      const put = () => { address.textContent = list[at]; drawQr(code.getContext('2d')!, list[at], 0, 0, code.width); };
      put();
      other.hidden = list.length < 2;
      other.onclick = () => { at = (at + 1) % list.length; put(); };
    }).catch((e: Error) => { code.hidden = true; address.textContent = e.message; });
  });
}
