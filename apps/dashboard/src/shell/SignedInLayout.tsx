import { Link, Outlet, useRouterState } from "@tanstack/react-router";
import { TriangleAlert } from "lucide-react";
import { lazy, type ReactNode, Suspense, useCallback, useEffect, useMemo, useState } from "react";
import { Mark } from "#components/mark";
import { SidebarInset, SidebarProvider, SidebarTrigger, useSidebar } from "#components/ui/sidebar";
import { useMe } from "../api/queries/me";
import { AppSidebar, InboxLink, UnreadTitle, UserMenu } from "./app-sidebar";
import { AccessContext, useOrgAccess } from "./billing-access";
import { type CurrentOrg, useCurrentOrg } from "./current";
import { useGoKeys } from "./go-keys";
import {
  createProjectAvailable,
  openCreateProjectFor,
  registerCreateProject,
  type ShellActions,
  ShellContext,
} from "./shell-context";

// Both dialogs load lazily: the create-project dialog checks with the server's schemas (no zod in
// the entry chunk, §2.4), and Radix Dialog is not part of the first paint (restyle design §11).
const BillingBanner = lazy(() => import("./BillingBanner"));
const CreateProjectDialog = lazy(() =>
  import("../project/CreateProjectDialog").then((m) => ({ default: m.CreateProjectDialog })),
);
const CreateOrgDialog = lazy(() =>
  import("./CreateOrgDialog").then((m) => ({ default: m.CreateOrgDialog })),
);

// The signed-in frame: from 1024 px a 256 px sidebar on the canvas with the screen in one panel
// inset 8 px; below it the panel goes full bleed under a 52 px bar (sidebar button · home ·
// organization · inbox · account) and the sidebar becomes a drawer from the left. The instance
// admin in a foreign organization gets the warning bar on top of the content.

function InstanceAdminBar({ current }: { current: CurrentOrg | null }) {
  if (current?.via !== "instance") return null;
  return (
    <div
      role="note"
      className="flex min-h-9 items-start gap-2 bg-warn-soft px-4 py-2 text-body text-foreground sm:px-6 lg:rounded-t-xl lg:px-4"
    >
      <TriangleAlert
        size={16}
        strokeWidth={1.5}
        aria-hidden="true"
        className="mt-px flex-none text-warn-strong"
      />
      <span>
        You’re viewing{" "}
        <strong className="font-medium text-warn-strong" dir="auto">
          {current.name ?? "this organization"}
        </strong>{" "}
        as instance admin. What you do here, including viewing, is recorded in its audit log, which
        its admins can read.
      </span>
    </div>
  );
}

function TopBar({ current }: { current: CurrentOrg | null }) {
  return (
    <header className="sticky top-0 z-(--z-sticky) box-content flex h-[52px] flex-none items-center gap-1 border-b border-border bg-background px-2 pt-[env(safe-area-inset-top)] lg:hidden">
      <SidebarTrigger aria-label="Open navigation" />
      <Link
        to="/"
        aria-label="Overmark home"
        className="flex size-10 flex-none items-center justify-center rounded-md outline-hidden focus-visible:ring-2 focus-visible:ring-ring coarse:size-11"
      >
        <Mark />
      </Link>
      <span
        className="name min-w-0 flex-1 text-control text-foreground"
        dir="auto"
        title={current?.name ?? undefined}
      >
        {current?.name ?? ""}
      </span>
      <InboxLink compact />
      <UserMenu compact />
    </header>
  );
}

/**
 * The signed-in frame renders only while `/me` names a person. Between a sign-out (or a 401)
 * clearing the session and the router reaching `/sign-in`, `/me` is null for a moment: nothing
 * of the previous session renders then.
 */
export function SignedInLayout({ children }: { children?: ReactNode }) {
  const me = useMe().data;
  if (!me?.user) return null;
  return (
    <SidebarProvider>
      <SignedInFrame>{children}</SignedInFrame>
    </SidebarProvider>
  );
}

function SignedInFrame({ children }: { children?: ReactNode }) {
  const current = useCurrentOrg();
  const access = useOrgAccess(current?.id);
  const { setOpenMobile, isMobile, state } = useSidebar();
  const [createOrg, setCreateOrg] = useState(false);
  const [createOrgUsed, setCreateOrgUsed] = useState(false);
  // Which organization the create-project dialog is open for (null: closed).
  const [createProjectOrg, setCreateProjectOrg] = useState<string | null>(null);
  // Registered before the sidebar renders, so its "+" shows on the first paint (§5.2).
  if (!createProjectAvailable()) registerCreateProject(setCreateProjectOrg);
  useEffect(() => {
    registerCreateProject(setCreateProjectOrg);
    return () => registerCreateProject(null);
  }, []);
  const pathname = useRouterState({ select: (s) => s.location.pathname });
  useGoKeys(
    current && (current.member || current.via === "instance") ? `/o/${current.id}/projects` : null,
  );

  // The phone sheet closes on navigation.
  const [sheetPath, setSheetPath] = useState(pathname);
  if (sheetPath !== pathname) {
    setSheetPath(pathname);
    setOpenMobile(false);
  }

  const openCreateProject = useCallback(() => {
    if (current) openCreateProjectFor(current.id);
  }, [current]);

  const actions = useMemo<ShellActions>(
    () => ({
      openCreateOrg: () => {
        setOpenMobile(false);
        setCreateOrgUsed(true);
        setCreateOrg(true);
      },
      openCreateProject: () => {
        setOpenMobile(false);
        openCreateProject();
      },
      closeDrawer: () => setOpenMobile(false),
    }),
    [openCreateProject, setOpenMobile],
  );

  return (
    <AccessContext.Provider value={access}>
      <ShellContext.Provider value={actions}>
        <UnreadTitle />
        <AppSidebar current={current} />
        <div className="flex min-h-svh min-w-0 flex-1 flex-col">
          {isMobile ? <TopBar current={current} /> : null}
          <SidebarInset id="content" tabIndex={-1}>
            {/* ⌘B hid the sidebar: a visible way back (restyle design deviation A). A screen with a
              panel bar shows the button in its bar instead (app.css hides this row then). */}
            {!isMobile && state === "collapsed" ? (
              <div data-shell-bar="" className="flex h-12 flex-none items-center px-3">
                <SidebarTrigger aria-label="Show sidebar" />
              </div>
            ) : null}
            <InstanceAdminBar current={current} />
            {access &&
              current &&
              !pathname.startsWith("/admin") &&
              !pathname.startsWith("/account") && (
                <Suspense fallback={null}>
                  <BillingBanner
                    info={access}
                    orgId={current.id}
                    manage={!!(current.member && current.can?.transfer)}
                  />
                </Suspense>
              )}
            {children ?? <Outlet />}
          </SidebarInset>
        </div>
        {createOrgUsed ? (
          <Suspense fallback={null}>
            <CreateOrgDialog open={createOrg} onClose={() => setCreateOrg(false)} />
          </Suspense>
        ) : null}
        {createProjectOrg !== null ? (
          <Suspense fallback={null}>
            <CreateProjectDialog
              orgId={createProjectOrg}
              onClose={() => setCreateProjectOrg(null)}
            />
          </Suspense>
        ) : null}
      </ShellContext.Provider>
    </AccessContext.Provider>
  );
}
