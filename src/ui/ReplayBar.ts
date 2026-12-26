import { FAILURE_TEXT } from '../physics/failures.ts';
import type { ReplayLog } from '../physics/ReplayLog.ts';
import { REPLAY_RATES } from '../physics/ReplayPlayer.ts';
import { h } from './dom.ts';

export interface ReplayActions { toggle(): void; rate(v: number): void; seek(tick: number): void; close(): void }

const clock = (ticks: number) => { const s = ticks / 120; return `${Math.floor(s / 60)}:${(s % 60).toFixed(1).padStart(4, '0')}`; };

/** Transport controls for a recorded run, with a marker wherever something let go. */
export class ReplayBar {
  readonly root = h('div.replay', { hidden: true });
  private scrub: HTMLInputElement | null = null;
  private play: HTMLButtonElement | null = null;
  private time: HTMLElement | null = null;
  private rates: HTMLButtonElement[] = [];

  open(log: ReplayLog, act: ReplayActions): void {
    const scrub = h('input', { type: 'range', min: '0', max: String(log.ticks), step: '1', value: '0', oninput: () => act.seek(Number(scrub.value)), attrs: { 'aria-label': 'Position in the run' } });
    this.scrub = scrub;
    this.play = h('button.primary', { type: 'button', onclick: act.toggle }, 'Pause');
    this.time = h('span.replay-time');
    this.rates = REPLAY_RATES.map((r) => h('button', { type: 'button', onclick: () => act.rate(r), attrs: { role: 'radio' } }, r === 1 ? 'Full speed' : `${r}×`));
    const marks = log.marks.map((m) => h('button', {
      type: 'button', className: `mark${m.fell ? ' fell' : ''}${m.hit ? ' hit' : ''}`, title: `${clock(m.tick)} ${FAILURE_TEXT[m.cause]}`,
      style: `left:${((m.tick / Math.max(1, log.ticks)) * 100).toFixed(2)}%`,
      onclick: () => act.seek(m.tick - 150), attrs: { 'aria-label': `Go to ${FAILURE_TEXT[m.cause]} at ${clock(m.tick)}` },
    }));
    this.root.replaceChildren(...[
      h('div.scrub', {}, h('div.marks', {}, ...marks), scrub),
      log.chapters.length ? h('div.chapters', {}, h('span', {}, 'Go to'), ...log.chapters.map((c) => h('button', { type: 'button', onclick: () => act.seek(c.tick) }, c.label))) : null,
      h('div.replay-row', {}, this.play, h('div.segmented', { attrs: { role: 'radiogroup', 'aria-label': 'Replay speed' } }, ...this.rates), this.time,
        h('button.secondary', { type: 'button', onclick: act.close }, 'Back to report'))].filter((e) => e !== null));
  }

  update(tick: number, total: number, playing: boolean, rate: number): void {
    if (!this.scrub || !this.play || !this.time) return;
    this.scrub.value = String(tick);
    const label = playing ? 'Pause' : 'Play';
    if (this.play.textContent !== label) this.play.textContent = label;
    this.time.textContent = `${clock(tick)} / ${clock(total)}`;
    this.rates.forEach((b, i) => b.setAttribute('aria-checked', String(REPLAY_RATES[i] === rate)));
  }
}
