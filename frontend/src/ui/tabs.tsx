/** A tab: a link to its own address. */
export interface TabLink {
  href: string;
  label: string;
  current: boolean;
}

/** Tabs as links, each with its own address; the current one is marked. */
export function Tabs({ label, tabs }: { label: string; tabs: readonly TabLink[] }) {
  return (
    <nav class="tabs" aria-label={label}>
      {tabs.map((tab) => (
        <a key={tab.href} class="tab" href={tab.href} aria-current={tab.current ? "page" : undefined}>
          {tab.label}
        </a>
      ))}
    </nav>
  );
}
