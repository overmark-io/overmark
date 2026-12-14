import type { MeResponse } from "@overmark/shared/types";
import { useQuery } from "@tanstack/react-query";
import { Link, useNavigate, useRouterState } from "@tanstack/react-router";
import {
  Bell,
  Bot,
  Building2,
  ChevronDown,
  ChevronLeft,
  CreditCard,
  Inbox,
  KeyRound,
  LayoutGrid,
  LogOut,
  type LucideIcon,
  Palette,
  Plus,
  ScrollText,
  Server,
  Settings,
  Smartphone,
  UserRound,
  UsersRound,
} from "lucide-react";
import { type ReactNode, useEffect, useState } from "react";
import { DeferredMenu } from "#components/deferred-menu";
import { Wordmark } from "#components/mark";
import { Monogram, PersonAvatar } from "#components/person-avatar";
import { Button } from "#components/ui/button";
import {
  Sidebar,
  SidebarContent,
  SidebarFooter,
  SidebarGroup,
  SidebarGroupAction,
  SidebarGroupLabel,
  SidebarHeader,
  SidebarMenu,
  SidebarMenuBadge,
  SidebarMenuButton,
  SidebarMenuItem,
  SidebarTrigger,
  useSidebar,
} from "#components/ui/sidebar";
import { inboxCountsQuery, projectsQuery, useInstance, useSignedInMe } from "../api/queries/me";
import { orgRoleWord } from "../lib/roles";
import { applyTheme, readTheme, type Theme } from "../lib/theme";
import { setUnreadInTitle } from "../lib/title";
import { signOut } from "../session";
import { useWriteProps } from "./billing-access";
import {
  anyOrgSetting,
  type CurrentOrg,
  firstSettingsSection,
  isSettingsPath,
  ORG_SETTINGS,
  type OrgSettingsSection,
} from "./current";
import { createProjectAvailable, useShell } from "./shell-context";

// The sidebar: organization switcher and the collapse button, Inbox with its count, the current
// organization's projects and other projects by organization, Settings, Instance, and the account
// menu with the theme. On settings, account and instance screens it swaps to settings mode:
// "Back" to the last app screen, then the Account, Organization settings and Instance
// navigations. What shows follows from capabilities only.

const count = (n: number) => (n >= 100 ? "99+" : String(n));

const icon = { size: 16, strokeWidth: 1.5, "aria-hidden": true } as const;

function OrgIcon({ section }: { section: OrgSettingsSection }) {
  const Icon = ORG_ICONS[section];
  return <Icon {...icon} />;
}

/** Every settings group has icons, so all labels start at one x (review S4). */
const ORG_ICONS: Record<OrgSettingsSection, LucideIcon> = {
  "": Settings,
  members: UsersRound,
  "api-keys": KeyRound,
  agents: Bot,
  branding: Palette,
  audit: ScrollText,
  billing: CreditCard,
};

export function OrgSwitcher({
  current,
  toSettings,
}: {
  current: CurrentOrg | null;
  /** In settings mode a switch opens the other organization's settings. */
  toSettings?: boolean;
}) {
  const me = useSignedInMe();
  const { openCreateOrg, closeDrawer } = useShell();
  const navigate = useNavigate();
  if (me.organizations.length === 0 && !me.isInstanceAdmin) return null;
  const name = current?.name ?? (current ? "Organization" : "No organization");
  return (
    <DeferredMenu
      label="Organizations"
      align="start"
      className="w-[min(18rem,calc(100vw-2rem))]"
      trigger={
        <SidebarMenuButton size="lg" aria-label={`Organization: ${name}, switch`}>
          {current?.name ? (
            <Monogram name={current.name} seed={current.id} />
          ) : (
            <Building2 {...icon} className="size-5! p-0.5" />
          )}
          <span
            className="name min-w-0 flex-initial font-medium"
            dir="auto"
            title={current?.name ?? undefined}
          >
            {name}
          </span>
          <ChevronDown {...icon} className="size-3.5! flex-none text-faint!" />
        </SidebarMenuButton>
      }
    >
      {({
        DropdownMenuItem,
        DropdownMenuLabel,
        DropdownMenuRadioGroup,
        DropdownMenuRadioItem,
        DropdownMenuSeparator,
      }) => (
        <>
          {me.organizations.length > 0 ? (
            <DropdownMenuLabel>Organizations</DropdownMenuLabel>
          ) : null}
          <DropdownMenuRadioGroup value={current?.id ?? ""}>
            {me.organizations.map((o) => (
              <DropdownMenuRadioItem
                key={o.id}
                value={o.id}
                onSelect={() => {
                  closeDrawer();
                  const section = toSettings && o.can ? firstSettingsSection(o.can) : null;
                  if (section === null) {
                    void navigate({ to: "/o/$orgId/projects", params: { orgId: o.id } });
                  } else if (section === "") {
                    void navigate({ to: "/o/$orgId/settings", params: { orgId: o.id } });
                  } else {
                    void navigate({
                      to: "/o/$orgId/settings/$section",
                      params: { orgId: o.id, section },
                    });
                  }
                }}
              >
                <span dir="auto" className="name min-w-0 flex-1" title={o.name}>
                  {o.name}
                </span>
                <span className="text-meta text-muted-foreground">{orgRoleWord(o.role)?.word}</span>
              </DropdownMenuRadioItem>
            ))}
            {current && !current.member && current.name ? (
              <DropdownMenuRadioItem value={current.id}>
                <span dir="auto" className="name min-w-0 flex-1" title={current.name}>
                  {current.name}
                </span>
                <span className="text-meta text-muted-foreground">Visiting</span>
              </DropdownMenuRadioItem>
            ) : null}
          </DropdownMenuRadioGroup>
          {me.can.createOrganization || me.isInstanceAdmin ? <DropdownMenuSeparator /> : null}
          {me.can.createOrganization ? (
            <DropdownMenuItem onSelect={openCreateOrg}>
              <Plus {...icon} />
              New organization
            </DropdownMenuItem>
          ) : null}
          {me.isInstanceAdmin ? (
            <DropdownMenuItem asChild>
              <Link to="/admin/$section" params={{ section: "organizations" }}>
                <LayoutGrid {...icon} />
                All organizations
              </Link>
            </DropdownMenuItem>
          ) : null}
        </>
      )}
    </DeferredMenu>
  );
}

function NavItem({
  children,
  ...props
}: {
  to: string;
  params?: Record<string, string>;
  children: ReactNode;
  exact?: boolean;
  label?: string;
}) {
  const { to, params, exact, label } = props;
  return (
    <SidebarMenuItem>
      <SidebarMenuButton asChild>
        <Link
          to={to}
          params={params}
          activeOptions={{ exact: Boolean(exact), includeSearch: false }}
          activeProps={{ "aria-current": "page" }}
          aria-label={label}
        >
          {children}
        </Link>
      </SidebarMenuButton>
    </SidebarMenuItem>
  );
}

function ProjectLinks({ me, current }: { me: MeResponse; current: CurrentOrg | null }) {
  const uid = me.user?.id ?? "";
  const write = useWriteProps();
  const { openCreateProject } = useShell();
  const inOrg = useQuery({
    ...projectsQuery(uid, current?.id ?? ""),
    enabled: Boolean(uid && current && (current.member || current.via === "instance")),
  });
  const shownIds = new Set((inOrg.data ?? []).map((p) => p.id));
  const listed =
    inOrg.data ?? (current ? me.projects.filter((p) => p.organizationId === current.id) : []);
  for (const p of listed) shownIds.add(p.id);
  // Projects outside the current organization's list, grouped by organization name.
  const groups = new Map<string, { name: string; projects: { id: string; name: string }[] }>();
  for (const p of me.projects) {
    if (shownIds.has(p.id)) continue;
    const g = groups.get(p.organizationId) ?? { name: p.organizationName, projects: [] };
    g.projects.push({ id: p.id, name: p.name });
    groups.set(p.organizationId, g);
  }
  const canCreate = Boolean(current?.can?.createProject && createProjectAvailable());
  const projectItem = (p: { id: string; name: string }) => (
    <NavItem key={p.id} to="/p/$projectId" params={{ projectId: p.id }}>
      <span className="name min-w-0 flex-1" dir="auto" title={p.name}>
        {p.name}
      </span>
    </NavItem>
  );
  return (
    <>
      {/* Nothing to list and nothing to add: no empty "Projects" block (subtraction list). */}
      {listed.length > 0 || canCreate ? (
        <SidebarGroup>
          <SidebarGroupLabel asChild>
            <h2>Projects</h2>
          </SidebarGroupLabel>
          {canCreate ? (
            <SidebarGroupAction {...write} aria-label="New project" onClick={openCreateProject}>
              <Plus {...icon} />
            </SidebarGroupAction>
          ) : null}
          <SidebarMenu>{listed.map(projectItem)}</SidebarMenu>
        </SidebarGroup>
      ) : null}
      {[...groups.entries()].map(([orgId, g]) => (
        <SidebarGroup key={orgId}>
          <SidebarGroupLabel asChild>
            <h2 className="name block leading-8" dir="auto" title={g.name}>
              {g.name}
            </h2>
          </SidebarGroupLabel>
          <SidebarMenu>{g.projects.map(projectItem)}</SidebarMenu>
        </SidebarGroup>
      ))}
    </>
  );
}

const THEMES: { value: Theme; label: string }[] = [
  { value: "system", label: "System" },
  { value: "light", label: "Light" },
  { value: "dark", label: "Dark" },
];

/** No colour transitions while the theme switches: one frame without them. */
function switchTheme(theme: Theme) {
  const root = document.documentElement;
  root.setAttribute("data-theme-switching", "");
  applyTheme(theme);
  requestAnimationFrame(() =>
    requestAnimationFrame(() => root.removeAttribute("data-theme-switching")),
  );
}

export function UserMenu({ compact }: { compact?: boolean }) {
  const me = useSignedInMe();
  const [theme, setTheme] = useState<Theme>(readTheme);
  return (
    <DeferredMenu
      label="Account"
      side={compact ? "bottom" : "top"}
      align={compact ? "end" : "start"}
      className="w-[min(16rem,calc(100vw-2rem))]"
      trigger={
        compact ? (
          <Button variant="ghost" size="icon" aria-label={`Account: ${me.user.name}`}>
            <PersonAvatar name={me.user.name} seed={me.user.id} />
          </Button>
        ) : (
          <SidebarMenuButton size="lg" aria-label={`Account: ${me.user.name}`}>
            <PersonAvatar name={me.user.name} seed={me.user.id} size="xs" />
            <span className="name min-w-0 flex-1 font-medium" dir="auto" title={me.user.name}>
              {me.user.name}
            </span>
            <ChevronDown {...icon} className="ml-auto size-3.5! text-faint!" />
          </SidebarMenuButton>
        )
      }
    >
      {({
        DropdownMenuItem,
        DropdownMenuLabel,
        DropdownMenuRadioGroup,
        DropdownMenuRadioItem,
        DropdownMenuSeparator,
      }) => (
        <>
          <div className="flex flex-col px-2 pt-1.5 pb-2">
            <p className="name text-control" dir="auto" title={me.user.name}>
              {me.user.name}
            </p>
            <p className="name text-meta text-muted-foreground" title={me.user.email}>
              {me.user.email}
            </p>
          </div>
          <DropdownMenuSeparator />
          <DropdownMenuItem asChild>
            <Link to="/account">
              <UserRound {...icon} />
              Profile
            </Link>
          </DropdownMenuItem>
          <DropdownMenuItem asChild>
            <Link to="/account/sessions">
              <Smartphone {...icon} />
              Sessions
            </Link>
          </DropdownMenuItem>
          <DropdownMenuItem asChild>
            <Link to="/account/notifications">
              <Bell {...icon} />
              Notifications
            </Link>
          </DropdownMenuItem>
          <DropdownMenuSeparator />
          <DropdownMenuLabel>Theme</DropdownMenuLabel>
          <DropdownMenuRadioGroup
            value={theme}
            onValueChange={(value) => {
              switchTheme(value as Theme);
              setTheme(value as Theme);
            }}
          >
            {THEMES.map((t) => (
              <DropdownMenuRadioItem key={t.value} value={t.value}>
                {t.label}
              </DropdownMenuRadioItem>
            ))}
          </DropdownMenuRadioGroup>
          <DropdownMenuSeparator />
          <DropdownMenuItem onSelect={() => void signOut()}>
            <LogOut {...icon} />
            Sign out
          </DropdownMenuItem>
        </>
      )}
    </DeferredMenu>
  );
}

function useInboxTotal() {
  const me = useSignedInMe();
  const counts = useQuery(inboxCountsQuery(me.user.id));
  return counts.data?.total ?? 0;
}

/** `(<n>) Overmark` while there are unread threads (dashboard design §7). */
export function UnreadTitle() {
  const total = useInboxTotal();
  useEffect(() => {
    setUnreadInTitle(total);
    return () => setUnreadInTitle(0);
  }, [total]);
  return null;
}

export function InboxLink({ compact }: { compact?: boolean } = {}) {
  const total = useInboxTotal();
  const label = total > 0 ? `Inbox, ${count(total)} unread` : "Inbox";
  if (compact) {
    return (
      <Button variant="ghost" size="icon" asChild>
        <Link
          to="/inbox"
          aria-label={label}
          activeProps={{ "aria-current": "page" }}
          className="aria-[current=page]:bg-accent"
        >
          <Inbox {...icon} className="text-foreground!" />
          {total > 0 ? (
            <span
              aria-hidden="true"
              className="absolute -top-1 -right-1 flex h-4 min-w-4 items-center justify-center rounded-full bg-brand px-1 text-[10px] leading-none font-semibold tracking-normal text-on-status tabular-nums coarse:top-0 coarse:right-0"
            >
              {count(total)}
            </span>
          ) : null}
        </Link>
      </Button>
    );
  }
  return (
    <NavItem to="/inbox" label={label}>
      <Inbox {...icon} />
      <span className="flex-1">Inbox</span>
      {total > 0 ? <SidebarMenuBadge>{count(total)}</SidebarMenuBadge> : null}
    </NavItem>
  );
}

/** The last app screen (not settings) this tab showed: where settings mode's "Back" goes. */
let lastAppPath = "/inbox";

function SidebarHead({ children }: { children: ReactNode }) {
  const { isMobile } = useSidebar();
  return (
    <SidebarHeader>
      <div className="flex min-h-8 items-center gap-1">
        <div className="min-w-0 flex-1">{children}</div>
        {/* The drawer has its own close button; ⌘B also toggles. */}
        {isMobile ? null : <SidebarTrigger aria-label="Hide sidebar" className="flex-none" />}
      </div>
    </SidebarHeader>
  );
}

function SettingsLink({
  current,
  children,
  ...link
}: {
  current: boolean;
  children: ReactNode;
  to: string;
  params?: Record<string, string>;
}) {
  return (
    <SidebarMenuItem>
      <SidebarMenuButton asChild>
        {/* The router's own active state (fuzzy: `/account` matches `/account/sessions`) must
            not add a second current row: `current` alone decides. */}
        <Link
          {...link}
          activeOptions={{ exact: true, includeSearch: false }}
          activeProps={{ "aria-current": current ? "page" : undefined }}
          inactiveProps={{ "aria-current": current ? "page" : undefined }}
        >
          {children}
        </Link>
      </SidebarMenuButton>
    </SidebarMenuItem>
  );
}

/** Settings mode: the navigations that were the settings screens' tabs. */
function SettingsNav({ current, pathname }: { current: CurrentOrg | null; pathname: string }) {
  const me = useSignedInMe();
  const can = current?.can ?? null;
  const orgBase = current ? `/o/${current.id}/settings` : null;
  const billing = useInstance().data?.billing && current?.member;
  const orgSections = can
    ? (
        Object.entries(ORG_SETTINGS) as [
          OrgSettingsSection,
          (typeof ORG_SETTINGS)[OrgSettingsSection],
        ][]
      ).filter(([key, s]) => can[s.cap] && (key !== "billing" || billing))
    : [];
  const orgSection =
    orgBase && pathname.startsWith(orgBase)
      ? (pathname.slice(orgBase.length).split("/")[1] ?? "")
      : null;
  const adminSection = pathname.startsWith("/admin")
    ? (pathname.split("/")[2] ?? "settings")
    : null;
  return (
    <>
      <SidebarHead>
        <SidebarMenu>
          <SidebarMenuItem>
            <SidebarMenuButton asChild size="lg">
              <Link to={lastAppPath}>
                <ChevronLeft {...icon} />
                <span className="font-medium">Back</span>
              </Link>
            </SidebarMenuButton>
          </SidebarMenuItem>
        </SidebarMenu>
      </SidebarHead>
      <SidebarContent>
        <SidebarGroup>
          <nav aria-label="Account">
            <SidebarGroupLabel asChild>
              <h2>Account</h2>
            </SidebarGroupLabel>
            <SidebarMenu>
              <SettingsLink to="/account" current={pathname === "/account"}>
                <UserRound {...icon} />
                Profile
              </SettingsLink>
              <SettingsLink to="/account/sessions" current={pathname === "/account/sessions"}>
                <Smartphone {...icon} />
                Sessions
              </SettingsLink>
              <SettingsLink
                to="/account/notifications"
                current={pathname === "/account/notifications"}
              >
                <Bell {...icon} />
                Notifications
              </SettingsLink>
            </SidebarMenu>
          </nav>
        </SidebarGroup>
        {current && orgSections.length > 0 ? (
          <SidebarGroup>
            <nav aria-label="Organization settings">
              <SidebarGroupLabel asChild>
                <h2 className="name block leading-7" dir="auto" title={current.name ?? undefined}>
                  {current.name ?? "Organization"}
                </h2>
              </SidebarGroupLabel>
              {me.organizations.length > 1 ? (
                <SidebarMenu className="mb-1">
                  <SidebarMenuItem>
                    <OrgSwitcher current={current} toSettings />
                  </SidebarMenuItem>
                </SidebarMenu>
              ) : null}
              <SidebarMenu>
                {orgSections.map(([key, s]) => (
                  <SettingsLink
                    key={key}
                    {...(key === ""
                      ? { to: "/o/$orgId/settings", params: { orgId: current.id } }
                      : {
                          to: "/o/$orgId/settings/$section",
                          params: { orgId: current.id, section: key },
                        })}
                    current={orgSection === key}
                  >
                    <OrgIcon section={key} />
                    {s.title}
                  </SettingsLink>
                ))}
              </SidebarMenu>
            </nav>
          </SidebarGroup>
        ) : null}
        {me.isInstanceAdmin ? (
          <SidebarGroup>
            <nav aria-label="Instance">
              <SidebarGroupLabel asChild>
                <h2>Instance</h2>
              </SidebarGroupLabel>
              <SidebarMenu>
                {(
                  [
                    ["settings", "Instance settings", Server],
                    ["organizations", "Organizations", Building2],
                    ["audit", "Audit log", ScrollText],
                  ] as const
                ).map(([key, label, Icon]) => (
                  <SettingsLink
                    key={key}
                    to="/admin/$section"
                    params={{ section: key }}
                    current={adminSection === key}
                  >
                    <Icon {...icon} />
                    {label}
                  </SettingsLink>
                ))}
              </SidebarMenu>
            </nav>
          </SidebarGroup>
        ) : null}
      </SidebarContent>
    </>
  );
}

function AppNav({ current, pathname }: { current: CurrentOrg | null; pathname: string }) {
  const me = useSignedInMe();
  const section = current?.can ? firstSettingsSection(current.can) : null;
  const settings = Boolean(current && anyOrgSetting(current.can) && section !== null);
  const hasSwitcher = me.organizations.length > 0 || me.isInstanceAdmin;
  return (
    <>
      <SidebarHead>
        {hasSwitcher ? (
          <SidebarMenu>
            <SidebarMenuItem>
              <OrgSwitcher current={current} />
            </SidebarMenuItem>
          </SidebarMenu>
        ) : (
          <Link
            to="/"
            aria-label="Overmark home"
            className="flex h-8 w-fit items-center rounded-md px-2 outline-hidden focus-visible:ring-2 focus-visible:ring-ring"
          >
            <Wordmark />
          </Link>
        )}
      </SidebarHead>
      <SidebarContent>
        <SidebarGroup>
          <SidebarMenu>
            <InboxLink />
          </SidebarMenu>
        </SidebarGroup>
        <ProjectLinks me={me} current={current} />
      </SidebarContent>
      {settings || me.isInstanceAdmin ? (
        <SidebarFooter className="pb-0">
          <SidebarMenu>
            {current && settings ? (
              <SidebarMenuItem>
                <SidebarMenuButton asChild>
                  <Link
                    {...(section
                      ? {
                          to: "/o/$orgId/settings/$section" as const,
                          params: { orgId: current.id, section },
                        }
                      : { to: "/o/$orgId/settings" as const, params: { orgId: current.id } })}
                    aria-current={
                      pathname.startsWith(`/o/${current.id}/settings`) ? "page" : undefined
                    }
                  >
                    <Settings {...icon} />
                    <span>Settings</span>
                  </Link>
                </SidebarMenuButton>
              </SidebarMenuItem>
            ) : null}
            {me.isInstanceAdmin ? (
              <SidebarMenuItem>
                <SidebarMenuButton asChild>
                  <Link
                    to="/admin"
                    aria-current={pathname.startsWith("/admin") ? "page" : undefined}
                  >
                    <Server {...icon} />
                    <span>Instance</span>
                  </Link>
                </SidebarMenuButton>
              </SidebarMenuItem>
            ) : null}
          </SidebarMenu>
        </SidebarFooter>
      ) : null}
    </>
  );
}

export function AppSidebar({ current }: { current: CurrentOrg | null }) {
  const pathname = useRouterState({ select: (s) => s.location.pathname });
  const settingsMode = isSettingsPath(pathname);
  if (!settingsMode) lastAppPath = pathname;
  const { closeDrawer } = useShell();
  return (
    <Sidebar>
      {/* A chosen destination closes the phone drawer, also when it is the page already shown
          (the pathname does not change then). React events bubble from the menus' portals. */}
      {/* biome-ignore lint/a11y/useKeyWithClickEvents: Enter on a link fires click. */}
      <nav
        aria-label="Main"
        className="flex min-h-0 flex-1 flex-col"
        onClick={(e) => {
          if ((e.target as Element).closest("a[href]")) closeDrawer();
        }}
      >
        {settingsMode ? (
          <SettingsNav current={current} pathname={pathname} />
        ) : (
          <AppNav current={current} pathname={pathname} />
        )}
        <SidebarFooter>
          <SidebarMenu>
            <SidebarMenuItem>
              <UserMenu />
            </SidebarMenuItem>
          </SidebarMenu>
        </SidebarFooter>
      </nav>
    </Sidebar>
  );
}
