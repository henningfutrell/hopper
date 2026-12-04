// What the playwright browser driver reads of a page, in the page (issue #3232 part 7, design.md "UI audit loop"): its
// title, its controls, whether it is wider than its viewport, and the accessibility rules its own check finds broken. No
// page text but a control's name. The function is sent to the browser as its source (Playwright's `page.evaluate`), so it
// uses nothing outside its own body: no import, no module constant.

/** The part of a UI observation the page answers; the driver adds the URL, status, load time, errors and requests. */
export interface DomObservation {
  title: string;
  elements: {
    selector: string; kind: 'link' | 'button' | 'input' | 'select' | 'form' | 'other'; name: string; role?: string;
    href?: string; type?: string; formAction?: string; method?: string; enabled: boolean;
  }[];
  overflowX: boolean;
  a11y: { selector: string; rule: string }[];
}

export function observeDom(): DomObservation {
  const MAX_ELEMENTS = 1000, MAX_A11Y = 200, MAX_SELECTOR = 500, MAX_NAME = 300, MAX_URL = 2000;
  const clip = (s: string, max: number): string => s.replace(/\s+/g, ' ').trim().slice(0, max);
  const plainId = (id: string): boolean => /^[A-Za-z][\w-]*$/.test(id);
  const unique = (sel: string): boolean => {
    try { return document.querySelectorAll(sel).length === 1; } catch { return false; }
  };
  const selectorOf = (el: Element): string | undefined => {
    if (el.id && plainId(el.id) && unique(`#${el.id}`)) return `#${el.id}`;
    const testId = el.getAttribute('data-testid');
    if (testId && /^[\w.:-]+$/.test(testId) && unique(`[data-testid="${testId}"]`)) return `[data-testid="${testId}"]`;
    const parts: string[] = [];
    let at: Element | null = el;
    while (at && at !== document.documentElement) {
      if (at !== el && at.id && plainId(at.id) && unique(`#${at.id}`)) { parts.unshift(`#${at.id}`); break; }
      const tag = at.tagName.toLowerCase();
      const parent: Element | null = at.parentElement;
      const same = parent ? Array.from(parent.children).filter((c) => c.tagName === at!.tagName) : [];
      parts.unshift(same.length > 1 ? `${tag}:nth-of-type(${same.indexOf(at) + 1})` : tag);
      at = parent;
    }
    const sel = parts.join(' > ');
    return sel.length <= MAX_SELECTOR ? sel : undefined;
  };
  const hidden = (el: Element): boolean => {
    if (el.closest('[hidden], [aria-hidden="true"]')) return true;
    for (let at: Element | null = el; at; at = at.parentElement) {
      const style = window.getComputedStyle(at);
      if (style.display === 'none' || style.visibility === 'hidden') return true;
    }
    return false;
  };
  const labelOf = (el: Element): string => {
    const aria = el.getAttribute('aria-label');
    if (aria) return aria;
    const by = el.getAttribute('aria-labelledby');
    if (by) {
      const text = by.split(/\s+/).map((id) => document.getElementById(id)?.textContent ?? '').join(' ');
      if (text.trim()) return text;
    }
    const labels = (el as HTMLInputElement).labels;
    if (labels && labels.length > 0) return Array.from(labels).map((l) => l.textContent ?? '').join(' ');
    return '';
  };
  const nameOf = (el: Element): string => {
    const label = labelOf(el);
    if (label.trim()) return label;
    const tag = el.tagName.toLowerCase();
    if (tag === 'input') {
      const type = (el.getAttribute('type') ?? 'text').toLowerCase();
      if (['submit', 'button', 'reset'].includes(type)) return (el as HTMLInputElement).value || el.getAttribute('title') || '';
      return el.getAttribute('placeholder') || el.getAttribute('title') || '';
    }
    if (tag === 'select' || tag === 'textarea' || tag === 'form') return el.getAttribute('title') || el.getAttribute('name') || '';
    const text = el.textContent ?? '';
    if (text.trim()) return text;
    const img = el.querySelector('img[alt]');
    return img?.getAttribute('alt') || el.getAttribute('title') || '';
  };
  type Kind = DomObservation['elements'][number]['kind'];
  const kindOf = (el: Element): Kind => {
    const tag = el.tagName.toLowerCase();
    const role = el.getAttribute('role');
    if (tag === 'a') return 'link';
    if (tag === 'button' || role === 'button' || role === 'tab' || role === 'menuitem') return 'button';
    if (tag === 'input') return ['submit', 'button', 'reset'].includes((el.getAttribute('type') ?? '').toLowerCase()) ? 'button' : 'input';
    if (tag === 'textarea') return 'input';
    if (tag === 'select') return 'select';
    if (tag === 'form') return 'form';
    if (role === 'link') return 'link';
    return 'other';
  };

  const elements: DomObservation['elements'] = [];
  const a11y: DomObservation['a11y'] = [];
  const flag = (selector: string | undefined, rule: string): void => {
    if (selector && a11y.length < MAX_A11Y) a11y.push({ selector, rule });
  };
  const controls = document.querySelectorAll('a[href], button, input, select, textarea, form, [role="button"], [role="link"], [role="tab"], [role="menuitem"]');
  for (const el of Array.from(controls)) {
    if (elements.length >= MAX_ELEMENTS) break;
    const tag = el.tagName.toLowerCase();
    if (tag === 'input' && (el.getAttribute('type') ?? '').toLowerCase() === 'hidden') continue;
    if (tag !== 'form' && hidden(el)) continue;
    const selector = selectorOf(el);
    if (!selector) continue;
    const kind = kindOf(el);
    const name = clip(nameOf(el), MAX_NAME);
    const role = el.getAttribute('role');
    const e: DomObservation['elements'][number] = {
      selector, kind, name,
      enabled: !(el as HTMLButtonElement).disabled && el.getAttribute('aria-disabled') !== 'true' && !el.closest('fieldset[disabled]'),
    };
    if (role) e.role = clip(role, 100);
    if (tag === 'a') {
      const href = (el as HTMLAnchorElement).href;
      if (href && href.length <= MAX_URL) e.href = href;
    }
    if (tag === 'input') e.type = clip((el.getAttribute('type') ?? 'text').toLowerCase(), 50);
    if (tag === 'form') {
      const f = el as HTMLFormElement;
      const action = f.getAttribute('action') ? f.action : '';
      if (action && action.length <= MAX_URL) e.formAction = action;
      e.method = clip((f.getAttribute('method') ?? 'get').toLowerCase(), 20);
    }
    elements.push(e);
    if (kind === 'link' && !name) flag(selector, 'link-name');
    if (kind === 'button' && !name) flag(selector, 'button-name');
    const type = (el.getAttribute('type') ?? 'text').toLowerCase();
    if ((tag === 'input' && !['submit', 'button', 'reset', 'image'].includes(type)) || tag === 'select' || tag === 'textarea') {
      if (!labelOf(el).trim() && !el.getAttribute('title')) flag(selector, 'label');
    }
  }
  for (const img of Array.from(document.querySelectorAll('img'))) {
    if (!img.hasAttribute('alt') && img.getAttribute('role') !== 'presentation' && !hidden(img)) flag(selectorOf(img), 'image-alt');
  }
  if (document.documentElement && !document.documentElement.getAttribute('lang')) flag('html', 'html-has-lang');
  if (!document.title.trim()) flag('html', 'document-title');
  return {
    title: clip(document.title, MAX_NAME),
    elements,
    overflowX: (document.documentElement?.scrollWidth ?? 0) > window.innerWidth,
    a11y,
  };
}
