// The page check's local half: your site lists, and rules over the page's
// measurements that decide when the backend's decision model cannot.
//
// A list entry is a host with an optional path: "medium.com", "amazon.*",
// "x.com/*/article/*". A host matches itself and its subdomains; "*" in the
// host is one or more labels (so "amazon.*" covers amazon.co.uk), and "*" in
// the path is one path segment, or anything when it ends the entry. When
// entries from both lists match, the more specific one (more literal
// characters) wins; on a tie, "never" wins.

import type { PageSignals, RulesKind } from './protocol';

export const LISTS_KEY = 'site-lists';

export interface SiteLists {
  never: string[];
  always: string[];
}

export const DEFAULT_LISTS: SiteLists = {
  never: [
    'amazon.*', 'flipkart.com', 'ebay.*', 'walmart.com', 'aliexpress.com', 'etsy.com', 'myntra.com',
    'facebook.com', 'instagram.com', 'threads.net', 'x.com', 'twitter.com', 'tiktok.com',
    'linkedin.com', 'reddit.com', 'pinterest.com', 'youtube.com',
  ],
  always: [
    'medium.com', 'substack.com', 'dev.to', 'hashnode.dev', 'github.io', 'arxiv.org',
    'developer.mozilla.org', 'wikipedia.org',
    'x.com/*/article/*', 'twitter.com/*/article/*', 'linkedin.com/pulse/*',
  ],
};

export interface ListMatch {
  list: 'never' | 'always';
  pattern: string;
}

const esc = (s: string) => s.replace(/[.+?^${}()|[\]\\]/g, '\\$&');

/** Normalises one list entry; returns '' for entries that cannot match anything. */
export function cleanPattern(raw: string): string {
  let p = raw.trim().toLowerCase().replace(/^[a-z]+:\/\//, '').replace(/^\*\./, '').replace(/^www\./, '');
  p = p.replace(/[?#].*$/, '').replace(/\/+$/, '');
  if (!p || /\s/.test(p)) return '';
  const host = p.split('/')[0];
  return /^[a-z0-9*][a-z0-9*.-]*$/.test(host) && host.replace(/\*/g, '').replace(/\./g, '') !== '' ? p : '';
}

function compile(pattern: string): RegExp {
  const slash = pattern.indexOf('/');
  const host = slash < 0 ? pattern : pattern.slice(0, slash);
  const path = slash < 0 ? '' : pattern.slice(slash);
  const hostRe = host.split('*').map(esc).join('[^/]+');
  let pathRe = '(?:/.*)?';
  if (path) {
    const trailing = path.endsWith('/*');
    const body = trailing ? path.slice(0, -2) : path;
    pathRe = body.split('*').map(esc).join('[^/]+') + (trailing ? '(?:/.*)?' : '/?');
  }
  return new RegExp(`^(?:[^/]+\\.)?${hostRe}${pathRe}$`);
}

const specificity = (p: string) => p.replace(/\*/g, '').length;

/** Host (without "www.") and path of an http(s) address, or '' for anything else. */
export function siteAddress(url: string | undefined): string {
  if (!url) return '';
  try {
    const u = new URL(url);
    if (u.protocol !== 'https:' && u.protocol !== 'http:') return '';
    return u.hostname.toLowerCase().replace(/^www\./, '') + u.pathname;
  } catch {
    return '';
  }
}

/** The list entry that decides this address, if any. */
export function matchLists(url: string | undefined, lists: SiteLists): ListMatch | null {
  const addr = siteAddress(url);
  if (!addr) return null;
  let best: (ListMatch & { score: number }) | null = null;
  for (const list of ['never', 'always'] as const) {
    for (const raw of lists[list]) {
      const pattern = cleanPattern(raw);
      if (!pattern || !compile(pattern).test(addr)) continue;
      const score = specificity(pattern);
      // "never" is checked first, so on a tie it keeps the match.
      if (!best || score > best.score) best = { list, pattern, score };
    }
  }
  return best && { list: best.list, pattern: best.pattern };
}

/** The entry "Always allow this site" adds: the page's host. */
export function siteEntry(url: string | undefined): string {
  return siteAddress(url).split('/')[0];
}

/** Adds the site to "always", and drops identical entries from "never". */
export function allowSite(lists: SiteLists, url: string | undefined): SiteLists {
  const host = siteEntry(url);
  if (!host) return lists;
  return {
    never: lists.never.filter((p) => cleanPattern(p) !== host),
    always: lists.always.some((p) => cleanPattern(p) === host) ? lists.always : [...lists.always, host],
  };
}

/** Parses stored lists, falling back to the defaults for anything malformed. */
export function readLists(v: unknown): SiteLists {
  const o = (v && typeof v === 'object' ? v : {}) as Record<string, unknown>;
  const list = (x: unknown, d: string[]) =>
    Array.isArray(x) ? x.filter((p): p is string => typeof p === 'string' && cleanPattern(p) !== '').slice(0, 500) : d;
  return { never: list(o.never, DEFAULT_LISTS.never), always: list(o.always, DEFAULT_LISTS.always) };
}

const ARTICLE_LD = /^(Article|BlogPosting|TechArticle|NewsArticle|ScholarlyArticle|Report|HowTo|LiveBlogPosting|SocialMediaPosting)$/i;
const PRODUCT_LD = /^(Product|ProductGroup|Offer|AggregateOffer|IndividualProduct)$/i;

/**
 * What the page's measurements say on their own. Used by the backend only
 * when the decision model cannot answer, so it is deliberately cautious:
 * anything ambiguous is "unsure", which lets the explanation through.
 */
export function pageRules(s: PageSignals): RulesKind {
  const og = (s.og_type ?? '').toLowerCase();
  const ld = s.ld_types ?? [];
  if (ld.some((t) => PRODUCT_LD.test(t)) || og.startsWith('product')) return 'product_or_shop';
  if (ld.some((t) => ARTICLE_LD.test(t)) || og === 'article') return 'article';
  if (s.has_article && s.posts <= 2 && s.words >= 300) return 'article';
  if (s.paragraphs >= 5 && s.words >= 500 && s.link_density < 0.3) return 'article';
  if (s.posts >= 5 || (s.link_density > 0.5 && s.words >= 100)) return 'feed_or_social';
  if (s.buy_buttons >= 1 && s.prices >= 1) return 'product_or_shop';
  return 'unsure';
}
