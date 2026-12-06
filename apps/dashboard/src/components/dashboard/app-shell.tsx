"use client";

import * as React from "react";
import Link, { useLinkStatus } from "next/link";
import { usePathname } from "next/navigation";
import { MotionConfig } from "framer-motion";
import {
  ArrowUpRight,
  Bell,
  ChevronDown,
  ChevronRight,
  CircleHelp,
  LogOut,
  LoaderCircle,
  Menu,
  PanelLeftClose,
  PanelLeftOpen,
  Search,
  Settings,
  Sparkles,
  X
} from "lucide-react";
import { Button, cn } from "@novachat/ui";
import { useAuth } from "@/components/auth/auth-provider";
import { BrandMark } from "@/components/brand-mark";
import { ThemeToggle } from "@/components/theme-toggle";
import { navigationItems } from "./navigation";
import { WorkspaceNotifications } from "./workspace-notifications";
import { WorkspaceDialog } from "./workspace-dialog";
import { CommandSearch } from "./command-search";

const groups = [
  { title: "Workspace", paths: ["/dashboard", "/inbox", "/customers", "/leads", "/notifications"] },
  {
    title: "Intelligence",
    paths: [
      "/ai-assistant",
      "/ai-agents",
      "/knowledge-base",
      "/chatbot-builder",
      "/simulator",
      "/campaigns"
    ]
  },
  {
    title: "Business",
    paths: ["/products", "/orders", "/appointments", "/business", "/analytics", "/business-reports"]
  },
  { title: "Manage", paths: ["/team", "/billing", "/usage", "/settings"] }
];

function NavigationPending() {
  const { pending } = useLinkStatus();
  if (!pending) return null;
  return (
    <span className="nova-nav-pending" role="status">
      <LoaderCircle size={15} className="animate-spin" aria-hidden="true" />
      <span className="sr-only">Opening page…</span>
    </span>
  );
}

function SidebarContent({
  collapsed,
  onNavigate = () => undefined
}: {
  collapsed: boolean;
  onNavigate?: () => void;
}) {
  const pathname = usePathname();
  const { activeTenant } = useAuth();
  return (
    <div className="nova-sidebar-content">
      <Link
        href="/dashboard"
        onClick={onNavigate}
        className="nova-sidebar-brand"
        aria-label="NovaChat overview"
      >
        <BrandMark />
        {!collapsed ? (
          <span>
            novachat<span className="nova-wordmark-dot">.</span>
            <small>YOUR BUSINESS OS</small>
          </span>
        ) : null}
      </Link>
      <Link
        href="/select-tenant"
        onClick={onNavigate}
        className={cn("nova-workspace-switch", collapsed && "is-collapsed")}
        title="Switch workspace"
      >
        <span className="nova-workspace-avatar">
          {activeTenant?.name?.charAt(0).toUpperCase() ?? "N"}
        </span>
        {!collapsed ? (
          <>
            <span className="min-w-0 flex-1">
              <strong>{activeTenant?.name ?? "Choose workspace"}</strong>
              <small>
                {activeTenant?.role.toLowerCase() ?? "Workspace"} · {activeTenant?.plan ?? "free"}
              </small>
            </span>
            <ChevronDown size={14} aria-hidden="true" />
          </>
        ) : null}
      </Link>
      <nav className="nova-sidebar-nav" aria-label="Primary navigation">
        {groups.map((group) => (
          <div className="nova-nav-group" key={group.title}>
            <p className={collapsed ? "sr-only" : "nova-nav-label"}>{group.title}</p>
            {group.paths.map((path) => {
              const item = navigationItems.find((item) => item.href === path)!;
              const active = pathname === item.href;
              return (
                <Link
                  key={item.href}
                  href={item.href}
                  onClick={onNavigate}
                  title={collapsed ? item.title : undefined}
                  aria-label={item.title}
                  aria-current={active ? "page" : undefined}
                  className={cn(
                    "nova-nav-link",
                    active && "is-active",
                    collapsed && "is-collapsed"
                  )}
                >
                  <item.icon size={18} strokeWidth={1.7} aria-hidden="true" />
                  {!collapsed ? (
                    <>
                      <span>{item.title}</span>
                      {item.href === "/ai-assistant" ? (
                        <span className="nova-ai-tag">AI</span>
                      ) : active ? (
                        <span className="nova-active-dot" />
                      ) : null}
                    </>
                  ) : null}
                  <NavigationPending />
                </Link>
              );
            })}
          </div>
        ))}
      </nav>
      {!collapsed ? (
        <div className="nova-sidebar-bottom">
          <Link href="/settings" onClick={onNavigate} className="nova-connect-card">
            <span className="nova-connect-icon">
              <Sparkles size={18} />
            </span>
            <span>
              <strong>Make it your own</strong>
              <small>Connect & configure</small>
            </span>
            <ArrowUpRight size={16} />
          </Link>
          <div className="nova-sidebar-footnote">
            <span>NovaChat AI</span>
            <span>
              Made for possibility <span>✦</span>
            </span>
          </div>
        </div>
      ) : null}
    </div>
  );
}

export function AppShell({ children }: { children: React.ReactNode }) {
  const pathname = usePathname();
  const { user, logout, activeTenant } = useAuth();
  const [collapsed, setCollapsed] = React.useState(false);
  const [mobileOpen, setMobileOpen] = React.useState(false);
  const [profileOpen, setProfileOpen] = React.useState(false);
  const [notificationsOpen, setNotificationsOpen] = React.useState(false);
  const [searchOpen, setSearchOpen] = React.useState(false);
  const [logoutError, setLogoutError] = React.useState("");
  const [signingOut, setSigningOut] = React.useState(false);
  const profileRef = React.useRef<HTMLDivElement>(null);
  const profileButton = React.useRef<HTMLButtonElement>(null);
  const page = navigationItems.find((item) => item.href === pathname);
  const userInitial = (user?.name ?? user?.email ?? "U").charAt(0).toUpperCase();
  React.useEffect(() => {
    try {
      setCollapsed(localStorage.getItem("novachat:sidebar-collapsed") === "true");
    } catch {
      /* Storage can be disabled. */
    }
  }, []);
  React.useEffect(() => {
    setProfileOpen(false);
    setMobileOpen(false);
    setNotificationsOpen(false);
    setSearchOpen(false);
  }, [pathname, activeTenant?.id]);
  React.useEffect(() => {
    function onKey(event: KeyboardEvent) {
      if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "k") {
        event.preventDefault();
        setSearchOpen((value) => !value);
      }
      if (event.key === "Escape" && profileOpen) {
        setProfileOpen(false);
        profileButton.current?.focus();
      }
    }
    function outside(event: PointerEvent) {
      if (!profileRef.current?.contains(event.target as Node)) setProfileOpen(false);
    }
    document.addEventListener("keydown", onKey);
    document.addEventListener("pointerdown", outside);
    return () => {
      document.removeEventListener("keydown", onKey);
      document.removeEventListener("pointerdown", outside);
    };
  }, [profileOpen]);
  function toggleSidebar() {
    setCollapsed((value) => {
      try {
        localStorage.setItem("novachat:sidebar-collapsed", String(!value));
      } catch {
        /* Optional preference. */
      }
      return !value;
    });
  }
  return (
    <MotionConfig reducedMotion="user">
      <div className={cn("nova-ui nova-workspace", collapsed && "nova-workspace-collapsed")}>
        <a className="nova-skip-link" href="#main-content">
          Skip to page content
        </a>
        <aside className="nova-sidebar hidden lg:block">
          <SidebarContent collapsed={collapsed} />
        </aside>
        <WorkspaceDialog
          open={mobileOpen}
          onClose={() => setMobileOpen(false)}
          label="Workspace navigation"
          className="nova-mobile-nav"
        >
          <button
            type="button"
            className="nova-mobile-close"
            aria-label="Close navigation"
            onClick={() => setMobileOpen(false)}
          >
            <X size={20} />
          </button>
          <SidebarContent collapsed={false} onNavigate={() => setMobileOpen(false)} />
        </WorkspaceDialog>
        <div className="nova-workspace-body">
          <header className="nova-topbar">
            <div className="flex min-w-0 items-center gap-3">
              <Button
                variant="ghost"
                size="icon"
                className="lg:hidden"
                aria-label="Open navigation"
                onClick={() => setMobileOpen(true)}
              >
                <Menu size={20} />
              </Button>
              <Button
                variant="ghost"
                size="icon"
                className="hidden lg:inline-flex"
                aria-label={collapsed ? "Expand sidebar" : "Collapse sidebar"}
                onClick={toggleSidebar}
              >
                {collapsed ? <PanelLeftOpen size={18} /> : <PanelLeftClose size={18} />}
              </Button>
              <div className="nova-breadcrumb">
                <span className="hidden sm:inline">Workspace</span>
                <ChevronRight size={13} className="hidden sm:inline" />
                <strong>{page?.title ?? "Overview"}</strong>
              </div>
            </div>
            <button
              className="nova-search-trigger"
              onClick={() => setSearchOpen(true)}
              aria-label="Find a page, Control or Command K"
            >
              <Search size={17} />
              <span>Jump to a page...</span>
              <kbd>⌘ K</kbd>
            </button>
            <div className="flex shrink-0 items-center gap-1 sm:gap-2">
              <Button
                variant="ghost"
                size="icon"
                className="xl:hidden"
                aria-label="Find a page"
                onClick={() => setSearchOpen(true)}
              >
                <Search size={19} />
              </Button>
              <ThemeToggle />
              <Button
                variant="ghost"
                size="icon"
                aria-label="Open notifications"
                onClick={() => setNotificationsOpen(true)}
              >
                <Bell size={19} />
              </Button>
              <span className="nova-topbar-divider" />
              <div
                ref={profileRef}
                className="relative"
                onBlur={(event) => {
                  if (!event.currentTarget.contains(event.relatedTarget as Node | null))
                    setProfileOpen(false);
                }}
              >
                <button
                  ref={profileButton}
                  type="button"
                  className="nova-profile-trigger"
                  aria-label="Account menu"
                  aria-expanded={profileOpen}
                  aria-controls="nova-profile-panel"
                  onClick={() => setProfileOpen((value) => !value)}
                >
                  <span className="nova-user-avatar">{userInitial}</span>
                  <span className="hidden min-w-0 text-left sm:block">
                    <strong>{user?.name ?? "Your account"}</strong>
                    <small>{activeTenant?.role.toLowerCase() ?? "Member"}</small>
                  </span>
                  <ChevronDown size={14} className="hidden sm:block" />
                </button>
                {profileOpen ? (
                  <div id="nova-profile-panel" className="nova-profile-panel">
                    <div className="nova-profile-info">
                      <strong>{user?.name ?? "Your account"}</strong>
                      <span>{user?.email}</span>
                    </div>
                    <Link href="/select-tenant">
                      <ArrowUpRight size={16} />
                      Switch workspace
                    </Link>
                    <Link href="/settings">
                      <Settings size={16} />
                      Workspace settings
                    </Link>
                    <Link href="/notifications">
                      <CircleHelp size={16} />
                      Phone notification setup
                    </Link>
                    <button
                      disabled={signingOut}
                      onClick={() => {
                        setSigningOut(true);
                        setLogoutError("");
                        void logout()
                          .catch(() => setLogoutError("Could not sign out. Please try again."))
                          .finally(() => setSigningOut(false));
                      }}
                    >
                      <LogOut size={16} />
                      {signingOut ? "Signing out…" : "Sign out"}
                    </button>
                    {logoutError ? (
                      <p role="alert" className="p-3 text-xs text-destructive">
                        {logoutError}
                      </p>
                    ) : null}
                  </div>
                ) : null}
              </div>
            </div>
          </header>
          <main id="main-content" tabIndex={-1} className="nova-main" data-page={pathname.slice(1)}>
            {children}
            <footer className="nova-page-footer">
              <span>Space to do your best work.</span>
              <span>
                NovaChat <span aria-hidden="true">✦</span>
              </span>
            </footer>
          </main>
        </div>
        <CommandSearch open={searchOpen} onClose={() => setSearchOpen(false)} />
        <WorkspaceDialog
          open={notificationsOpen}
          onClose={() => setNotificationsOpen(false)}
          label="Workspace notifications"
          className="nova-notification-dialog"
        >
          <div className="nova-dialog-heading">
            <div>
              <span className="nova-eyebrow">YOUR WORKSPACE</span>
              <h2>Stay in the loop.</h2>
            </div>
            <Button
              variant="ghost"
              size="icon"
              aria-label="Close notifications"
              onClick={() => setNotificationsOpen(false)}
            >
              <X size={19} />
            </Button>
          </div>
          {activeTenant ? (
            <WorkspaceNotifications
              key={activeTenant.id}
              tenantId={activeTenant.id}
              close={() => setNotificationsOpen(false)}
            />
          ) : (
            <p>Select a workspace to view notifications.</p>
          )}
        </WorkspaceDialog>
      </div>
    </MotionConfig>
  );
}
