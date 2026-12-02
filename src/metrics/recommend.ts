import type { Overview } from './index.js';
import type { SiteCheck } from '../sitecheck/index.js';

export type Recommendation = { priority: 'high' | 'medium' | 'low'; title: string; why: string };

/** Turns what the assistants said and the site check into a short, ordered to-do list. */
export function recommend(o: Overview, site: SiteCheck | null, engineLabel: (id: string) => string): Recommendation[] {
  const out: Recommendation[] = [];
  if (o.answers > 0) {
    for (const e of o.byEngine.filter((x) => x.mentioned === 0 && x.answers > 0)) {
      out.push({
        priority: 'high',
        title: `${engineLabel(e.engineId)} never named you`,
        why: `It answered ${e.answers} of your questions without mentioning you${e.kind === 'knowledge' ? '. This assistant answers from what it learned in training, so being written about on well-known sites matters most here' : ''}.`,
      });
    }
    const leader = o.shareOfVoice.find((s) => s.type === 'competitor' && s.answers > (o.shareOfVoice.find((b) => b.type === 'brand')?.answers ?? 0));
    if (leader) {
      out.push({ priority: 'high', title: `${leader.name} is named more often than you`, why: `${leader.name} appeared in ${leader.answers} answers. Look at where it is cited and listed, and get your business onto the same sites.` });
    }
    const external = o.topDomains.filter((d) => !d.isBrand).slice(0, 3);
    if (external.length) {
      out.push({ priority: 'medium', title: `Get listed or mentioned on ${external.map((d) => d.domain).join(', ')}`, why: 'These are the sources assistants cited most for your questions. A presence there makes you more likely to be named.' });
    }
    if (o.gaps.length) {
      out.push({ priority: 'medium', title: `${o.gaps.length} answers named a competitor but not you`, why: `For example: "${o.gaps[0]!.questionText}". Write a page that answers that question directly.` });
    }
    if (o.avgPosition !== null && o.avgPosition > 3) {
      out.push({ priority: 'low', title: 'You are named, but late in the list', why: `On average you are recommendation number ${o.avgPosition}. Reviews, clear pricing and being cited on comparison sites move you up.` });
    }
  }
  for (const item of site?.items.filter((i) => !i.passed) ?? []) {
    out.push({ priority: item.id === 'ai-crawlers' ? 'high' : 'medium', title: `Website: ${item.label.toLowerCase()}`, why: `${item.detail}. ${item.fix ?? ''}`.trim() });
  }
  const order = { high: 0, medium: 1, low: 2 };
  return out.sort((a, b) => order[a.priority] - order[b.priority]);
}
