// The one tab bar of the UI (issue #3502): a row of links under a line, the current one underlined. A hash names each tab,
// so a link and the back button work. Merged pages (page-tabs.tsx), Questions and Users & access all use it.
import type { LucideIcon } from 'lucide-react';
import type { ReactNode } from 'react';
import { cn } from '@/lib/utils';

export interface LinkTab { id: string; href: string; label: string; icon?: LucideIcon; extra?: ReactNode }

export function LinkTabs({ slot, label, tabs, current }: { slot: string; label: string; tabs: readonly LinkTab[]; current: string }) {
  return (
    <nav data-slot={slot} aria-label={label} className="flex flex-wrap gap-1 border-b">
      {tabs.map((t) => (
        <a key={t.id} href={t.href} aria-current={t.id === current ? 'page' : undefined}
          className={cn('-mb-px flex h-9 items-center gap-2 border-b-2 border-transparent px-3 text-sm text-muted-foreground transition-colors hover:text-foreground',
            t.id === current && 'border-foreground text-foreground')}>
          {t.icon && <t.icon className="size-3.5" aria-hidden />}
          {t.label}
          {t.extra}
        </a>
      ))}
    </nav>
  );
}
