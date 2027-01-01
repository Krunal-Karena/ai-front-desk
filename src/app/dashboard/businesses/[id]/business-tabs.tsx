import Link from "next/link";

const TABS = [
  { key: "settings", label: "Settings", path: "" },
  { key: "sources", label: "Knowledge sources", path: "/sources" },
  { key: "inspect", label: "Inspect index", path: "/inspect" },
  { key: "playground", label: "Playground", path: "/playground" },
  { key: "inbox", label: "Inbox", path: "/inbox" },
  { key: "conversations", label: "Conversations", path: "/conversations" },
  { key: "metrics", label: "Metrics", path: "/metrics" },
] as const;

export function BusinessTabs(props: { businessId: string; active: (typeof TABS)[number]["key"] }) {
  return (
    <nav className="flex gap-4 border-b border-zinc-200 text-sm dark:border-zinc-800">
      {TABS.map((tab) => (
        <Link
          key={tab.key}
          href={`/dashboard/businesses/${props.businessId}${tab.path}`}
          aria-current={tab.key === props.active ? "page" : undefined}
          className={
            tab.key === props.active
              ? "-mb-px border-b-2 border-zinc-900 pb-2 font-medium dark:border-zinc-100"
              : "pb-2 text-zinc-500 hover:text-zinc-900 dark:hover:text-zinc-100"
          }
        >
          {tab.label}
        </Link>
      ))}
    </nav>
  );
}
