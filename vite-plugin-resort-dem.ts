import type { Connect, Plugin } from 'vite';

/** Serves resort height grids at /api/resort-dem/:slug, fetching them from GSI Japan the first time. */
export function resortDem(): Plugin {
  const answer: Connect.NextHandleFunction = (req, res, next) => {
    if (!req.url?.startsWith('/api/resort-dem')) return next();
    import('./scripts/dem/resorts.ts').then((m) => m.answerDem(req, res)).then((ours) => { if (!ours) next(); }, next);
  };
  return {
    name: 'resort-dem',
    configureServer: (s) => { s.middlewares.use(answer); },
    configurePreviewServer: (s) => { s.middlewares.use(answer); },
  };
}
