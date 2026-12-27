import { PRESETS, sanitize, type BoardConfig } from './config.ts';

const STORE = 'snobo.boards';
/** Boards chosen before there was a workshop. */
const OLD: Record<string, string> = { freestyle: 'park156', carve: 'myoko168', race: 'race178' };

/** The ready-made boards and the player's own, which are kept in the browser. */
export class Garage {
  private own: BoardConfig[] = [];

  constructor(private readonly storage: Pick<Storage, 'getItem' | 'setItem'> | null) {
    try {
      const v: unknown = JSON.parse(storage?.getItem(STORE) ?? '[]');
      if (Array.isArray(v)) this.own = v.slice(0, 60).map((b) => sanitize(b)).filter((b, i, l) => !this.fixed(b.id) && l.findIndex((o) => o.id === b.id) === i);
    } catch { /* storage is blocked or damaged: only the ready-made boards */ }
  }

  get all(): readonly BoardConfig[] { return [...PRESETS, ...this.own]; }
  get(id: string): BoardConfig { return this.all.find((b) => b.id === (OLD[id] ?? id)) ?? PRESETS[2]; }
  /** Ready-made boards cannot be overwritten or thrown away. */
  fixed(id: string): boolean { return PRESETS.some((p) => p.id === id); }

  /** Keep a design. A changed ready-made board becomes a new one. Returns the board as kept. */
  save(c: BoardConfig): BoardConfig {
    if (this.fixed(c.id)) return this.add(c, c.name === this.get(c.id).name ? `${c.name} Custom` : c.name);
    const at = this.own.findIndex((b) => b.id === c.id);
    const kept = sanitize(c);
    if (at < 0) this.own.push(kept); else this.own[at] = kept;
    this.keep();
    return kept;
  }

  /** The same board under a name and id of its own. */
  add(c: BoardConfig, name = `${c.name} copy`): BoardConfig {
    const names = new Set(this.all.map((b) => b.name));
    let free = name.slice(0, 36);
    for (let n = 2; names.has(free); n++) free = `${name.slice(0, 36)} ${n}`;
    let id = '';
    for (let n = Date.now(); !id || this.all.some((b) => b.id === id); n++) id = `own-${n.toString(36)}`;
    const kept = sanitize({ ...c, id, name: free });
    this.own.push(kept);
    this.keep();
    return kept;
  }

  remove(id: string): void { this.own = this.own.filter((b) => b.id !== id); this.keep(); }

  /** Read an exported design. Anything out of range is put right; anything that is no board at all is refused. */
  import(text: string): BoardConfig {
    let v: unknown;
    try { v = JSON.parse(text); } catch { throw new Error('That file is not a board: it could not be read'); }
    if (!v || typeof v !== 'object' || !('sidecutRadiusM' in v) || !('lengthCm' in v)) throw new Error('That file is not a board');
    const b = sanitize(v);
    return this.add(b, b.name);
  }

  private keep(): void { try { this.storage?.setItem(STORE, JSON.stringify(this.own)); } catch { /* kept for this visit only */ } }
}
