type Child = Node | string | null | undefined | false;

/** Tiny element builder: h('button.primary', { onclick }, 'Ride'). */
export function h<K extends keyof HTMLElementTagNameMap>(spec: K | `${K}.${string}`, props: Partial<Omit<HTMLElementTagNameMap[K], 'style'>> & { style?: string; attrs?: Record<string, string> } = {}, ...children: Child[]): HTMLElementTagNameMap[K] {
  const [tag, ...classes] = spec.split('.');
  const el = document.createElement(tag) as HTMLElementTagNameMap[K];
  if (classes.length) el.className = classes.join(' ');
  const { style, attrs, ...rest } = props;
  Object.assign(el, rest);
  if (style) el.setAttribute('style', style);
  for (const [k, v] of Object.entries(attrs ?? {})) el.setAttribute(k, v);
  for (const c of children) if (c) el.append(c);
  return el;
}
