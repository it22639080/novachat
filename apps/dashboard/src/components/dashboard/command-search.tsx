"use client";
import * as React from "react";
import { useRouter } from "next/navigation";
import { ArrowUpRight, Search, X } from "lucide-react";
import { Button } from "@novachat/ui";
import { navigationItems } from "./navigation";
import { WorkspaceDialog } from "./workspace-dialog";

const destinations = navigationItems.filter((item) => !("hidden" in item && item.hidden));
export function CommandSearch({ open, onClose }: { open: boolean; onClose: () => void }) {
  const router = useRouter();
  const [query, setQuery] = React.useState("");
  const [selected, setSelected] = React.useState(0);
  const results = destinations.filter((item) =>
    `${item.title} ${item.href}`.toLowerCase().includes(query.trim().toLowerCase())
  );
  React.useEffect(() => {
    if (!open) {
      setQuery("");
      setSelected(0);
    }
  }, [open]);
  React.useEffect(() => {
    if (open)
      document.getElementById(`nova-result-${selected}`)?.scrollIntoView({ block: "nearest" });
  }, [open, query, selected]);
  function navigate(href: string) {
    onClose();
    router.push(href);
  }
  return (
    <WorkspaceDialog
      open={open}
      onClose={onClose}
      label="Find a workspace page"
      className="nova-command"
    >
      <div className="nova-command-input">
        <Search size={20} aria-hidden="true" />
        <input
          autoFocus
          role="combobox"
          aria-label="Search workspace pages"
          aria-expanded="true"
          aria-controls="nova-search-results"
          aria-activedescendant={results[selected] ? `nova-result-${selected}` : undefined}
          aria-autocomplete="list"
          placeholder="Where would you like to go?"
          value={query}
          onChange={(event) => {
            setQuery(event.target.value);
            setSelected(0);
          }}
          onKeyDown={(event) => {
            if (event.key === "ArrowDown") {
              event.preventDefault();
              setSelected((value) => Math.max(0, Math.min(value + 1, results.length - 1)));
            }
            if (event.key === "ArrowUp") {
              event.preventDefault();
              setSelected((value) => Math.max(0, value - 1));
            }
            if (event.key === "Enter" && results[selected]) {
              event.preventDefault();
              navigate(results[selected].href);
            }
          }}
        />
        <Button variant="ghost" size="icon" aria-label="Close search" onClick={onClose}>
          <X size={18} />
        </Button>
      </div>
      <p className="nova-command-label" role="status">
        {query
          ? `${results.length} matching ${results.length === 1 ? "page" : "pages"}`
          : "QUICK NAVIGATION"}
      </p>
      <div
        id="nova-search-results"
        role="listbox"
        aria-label="Workspace pages"
        className="nova-command-results"
      >
        {results.map((item, index) => (
          <div
            key={item.href}
            id={`nova-result-${index}`}
            role="option"
            aria-selected={index === selected}
            className="nova-command-result"
            onMouseEnter={() => setSelected(index)}
            onClick={() => navigate(item.href)}
          >
            <span className="nova-command-icon">
              <item.icon size={18} aria-hidden="true" />
            </span>
            <span>
              {item.title}
              <small>{item.href}</small>
            </span>
            <ArrowUpRight size={16} aria-hidden="true" />
          </div>
        ))}
        {!results.length ? (
          <p className="p-8 text-center text-sm text-muted-foreground">
            No pages found. Try “inbox”, “orders”, or “settings”.
          </p>
        ) : null}
      </div>
      <div className="nova-command-footer">
        <span>
          <kbd>↑</kbd> <kbd>↓</kbd> to explore
        </span>
        <span>
          <kbd>Enter</kbd> to open
        </span>
        <span>
          <kbd>Esc</kbd> to close
        </span>
      </div>
    </WorkspaceDialog>
  );
}
