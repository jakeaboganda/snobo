import type { EdgeSynth } from '../audio/EdgeSynth.ts';
import { averageMetrics, buildCalibration, measure, type BodyMetrics, type Calibration } from '../input/biomechanics.ts';
import type { Stance } from '../input/types.ts';
import type { WebcamController } from '../input/WebcamController.ts';
import { h } from './dom.ts';
import { drawPose } from './WebcamPip.ts';

const STEPS = [
  { key: 'neutral', title: 'Athletic neutral', text: 'Knees soft, shoulders over hips, eyes on the screen.' },
  { key: 'toe', title: 'Toe-side drive', text: 'Press your shins forward and shift your hips over your toes. Stay balanced.' },
  { key: 'heel', title: 'Heel-side drive', text: 'Sit your hips back over your heels, knees bent. Keep your chest up.' },
] as const;
const PREP = 2.6;
const HOLD = 2;

/** Hands-free calibration: stance choice, then three spoken-by-beep poses of about 15 seconds in all. */
export class CalibrationWizard {
  private readonly root = h('div.overlay.wizard', { attrs: { role: 'dialog', 'aria-label': 'Webcam calibration' } });
  private readonly canvas = h('canvas', { width: 720, height: 540 });
  private raf = 0;
  private closed = false;

  constructor(private readonly container: HTMLElement, private readonly cam: WebcamController, private readonly audio: EdgeSynth, private readonly stance: Stance) {}

  /** Resolves with a calibration, or null if the rider cancels. */
  run(): Promise<Calibration | null> {
    return new Promise((resolve) => {
      const title = h('h2');
      const text = h('p');
      const count = h('div.count');
      const bar = h('i');
      const actions = h('div.actions');
      const close = (c: Calibration | null) => {
        if (this.closed) return;
        this.closed = true;
        cancelAnimationFrame(this.raf);
        this.cam.onSample = null;
        window.removeEventListener('keydown', onKey, true);
        this.root.remove();
        resolve(c);
      };
      const onKey = (e: KeyboardEvent) => {
        if (e.code === 'Escape') { e.stopPropagation(); close(null); }
      };
      window.addEventListener('keydown', onKey, true);
      this.root.append(
        h('div.wizard-view', {}, this.canvas, count),
        h('div.wizard-copy', {}, title, text, h('div.bar', {}, bar), actions),
      );
      this.container.append(this.root);
      const draw = () => {
        drawPose(this.canvas, this.cam, false);
        this.raf = requestAnimationFrame(draw);
      };
      draw();
      const cancel = () => h('button.quiet', { onclick: () => close(null) }, 'Use keyboard instead');

      const intro = (error?: string) => {
        title.textContent = error ? 'Let’s try that again' : 'Set up your stance';
        text.textContent = error ?? 'Stand side-on, 2 to 3 m back, with your lead shoulder pointing at the camera. Your whole body needs to be in view, from shoulders to feet.';
        count.textContent = '';
        bar.style.transform = 'scaleX(0)';
        actions.replaceChildren(
          h('button.primary', { onclick: () => void capture('regular') }, 'Regular, left foot forward'),
          h('button.primary', { onclick: () => void capture('goofy') }, 'Goofy, right foot forward'),
          cancel(),
        );
        (actions.children[this.stance === 'goofy' ? 1 : 0] as HTMLElement).focus();
      };

      const capture = async (stance: Stance) => {
        actions.replaceChildren(cancel());
        const result: Partial<Record<(typeof STEPS)[number]['key'], BodyMetrics>> = {};
        for (const step of STEPS) {
          title.textContent = step.title;
          text.textContent = step.text;
          // Extra time at the start to walk back into position.
          const samples = await this.hold(step === STEPS[0] ? PREP + 2 : PREP, stance, count, bar);
          if (this.closed) return;
          if (!samples) { intro('I lost sight of you. Step back until your shoulders and feet are both in view.'); return; }
          result[step.key] = averageMetrics(samples);
        }
        try {
          const c = buildCalibration(stance, result.neutral!, result.toe!, result.heel!);
          this.audio.tone('success');
          close(c);
        } catch (err) {
          this.audio.tone('fail');
          intro((err as Error).message);
        }
      };
      intro();
    });
  }

  private hold(prep: number, stance: Stance, count: HTMLElement, bar: HTMLElement): Promise<BodyMetrics[] | null> {
    return new Promise((resolve) => {
      const samples: BodyMetrics[] = [];
      const start = performance.now();
      let ticks = Math.ceil(prep);
      let recording = false;
      this.cam.onSample = (p) => { if (recording) samples.push(measure(p, stance)); };
      const step = () => {
        if (this.closed) { resolve(null); return; }
        const t = (performance.now() - start) / 1000;
        if (t < prep) {
          const left = Math.ceil(prep - t);
          if (left < ticks) this.audio.tone('tick');
          ticks = left;
          count.textContent = `${left}`;
          bar.style.transform = 'scaleX(0)';
        } else if (t < prep + HOLD) {
          if (!recording) { recording = true; this.audio.tone('go'); }
          count.textContent = 'Hold';
          bar.style.transform = `scaleX(${((t - prep) / HOLD).toFixed(3)})`;
        } else {
          this.cam.onSample = null;
          resolve(samples.length >= 8 ? samples : null);
          return;
        }
        requestAnimationFrame(step);
      };
      step();
    });
  }
}
