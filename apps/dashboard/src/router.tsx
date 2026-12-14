import type { InstanceInfo, MeResponse } from "@overmark/shared/types";
import type { QueryClient } from "@tanstack/react-query";
import {
  createRootRouteWithContext,
  createRoute,
  createRouter,
  lazyRouteComponent,
  Outlet,
  redirect,
} from "@tanstack/react-router";
import { NotFound } from "#components/states";
import { instanceQuery, meQuery } from "./api/queries/me";
import { isSafeNext, safeNext } from "./lib/next";
import {
  isId,
  parseCommentsSearch,
  parseEmailPreviewSearch,
  parseInboxSearch,
  parseResetSearch,
  parseSignInSearch,
} from "./lib/search";
import { RootLayout } from "./shell/RootLayout";
import { BootPending, NotFoundScreen, RouteError } from "./shell/RouteStates";
import { SignedInLayout } from "./shell/SignedInLayout";

// The route tree (dashboard design §3), code-based so one file shows every path. Guards decide
// from `/instance` and `/me` only; capability gates live in the screens (`NoAccess`).

declare module "@tanstack/react-router" {
  interface Register {
    router: ReturnType<typeof createAppRouter>;
  }
  interface HistoryState {
    /** `/check-email` (§5.1): which message, and for which address. Never in the URL. */
    checkEmail?: { kind: "verify" | "magic" | "reset"; email: string; fromInvite?: boolean };
  }
}

export interface RouterContext {
  queryClient: QueryClient;
}

const load = async (queryClient: QueryClient) => {
  const [instance, me] = await Promise.all([
    queryClient.ensureQueryData(instanceQuery),
    queryClient.ensureQueryData(meQuery),
  ]);
  return { instance, me } as { instance: InstanceInfo; me: MeResponse | null };
};

const currentPath = (location: { pathname: string; searchStr: string; hash: string }) =>
  `${location.pathname}${location.searchStr}${location.hash ? `#${location.hash}` : ""}`;

const rootRoute = createRootRouteWithContext<RouterContext>()({
  component: RootLayout,
  pendingComponent: BootPending,
  pendingMs: 0,
  notFoundComponent: NotFoundScreen,
  errorComponent: RouteError,
  // While nobody has set up the instance, everything but setup (and its check-email) is setup.
  beforeLoad: async ({ context, location }) => {
    const { instance } = await load(context.queryClient);
    if (
      instance.setupRequired &&
      location.pathname !== "/setup" &&
      location.pathname !== "/check-email"
    ) {
      throw redirect({ to: "/setup", replace: true });
    }
  },
});

// Signed-out screens: a signed-in person goes on (to `next` or `/`).
const signedOutOnly = async ({
  context,
  search,
}: {
  context: RouterContext;
  search?: { next?: string };
}) => {
  const { me } = await load(context.queryClient);
  if (me?.user) throw redirect({ href: safeNext(search?.next), replace: true });
};

const setupRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/setup",
  beforeLoad: async ({ context }) => {
    const { instance } = await load(context.queryClient);
    if (!instance.setupRequired) throw redirect({ to: "/", replace: true });
  },
  component: lazyRouteComponent(() => import("./account/SetupScreen"), "SetupScreen"),
});

const signInRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/sign-in",
  validateSearch: parseSignInSearch,
  beforeLoad: signedOutOnly,
  component: lazyRouteComponent(() => import("./account/SignInScreen"), "SignInScreen"),
});

const factorRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/two-factor",
  beforeLoad: async ({ context }) => {
    const { instance } = await load(context.queryClient);
    if (!instance.cloud) throw redirect({ to: "/", replace: true });
  },
  component: lazyRouteComponent(() => import("./account/TwoFactor"), "TwoFactor"),
});

const signUpRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/sign-up",
  beforeLoad: async ({ context }) => {
    const { me } = await load(context.queryClient);
    if (me?.user) throw redirect({ to: "/", replace: true });
  },
  component: lazyRouteComponent(() => import("./account/SignUpScreen"), "SignUpScreen"),
});

const checkEmailRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/check-email",
  component: lazyRouteComponent(() => import("./account/CheckEmailScreen"), "CheckEmailScreen"),
});

const forgotRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/forgot-password",
  component: lazyRouteComponent(() => import("./account/PasswordScreens"), "ForgotPasswordScreen"),
});

const resetRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/reset-password",
  validateSearch: parseResetSearch,
  component: lazyRouteComponent(() => import("./account/PasswordScreens"), "ResetPasswordScreen"),
});

const inviteRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/invite",
  component: lazyRouteComponent(() => import("./account/InviteScreen"), "InviteScreen"),
});

// Everything below needs a session; a signed-out visit goes to sign-in and comes back (§3.2).
const appRoute = createRoute({
  getParentRoute: () => rootRoute,
  id: "app",
  beforeLoad: async ({ context, location }) => {
    const { me } = await load(context.queryClient);
    if (!me?.user) {
      const here = currentPath(location);
      throw redirect({
        to: "/sign-in",
        search: isSafeNext(here) && here !== "/" ? { next: here } : {},
        replace: true,
      });
    }
  },
  component: SignedInLayout,
});

const indexRoute = createRoute({
  getParentRoute: () => appRoute,
  path: "/",
  component: lazyRouteComponent(() => import("./shell/HomeScreen"), "HomeScreen"),
});

const validId = (params: Record<string, string>) => {
  for (const value of Object.values(params)) if (!isId(value)) return false;
  return true;
};

/** Same keys with the same values, order aside (search params are flat). */
const sameSearch = (a: Record<string, unknown>, b: Record<string, unknown>) => {
  const ka = Object.keys(a);
  return ka.length === Object.keys(b).length && ka.every((k) => Object.is(a[k], b[k]));
};

/**
 * Design §2.2: unknown keys are dropped and bad values reset. `validateSearch` alone keeps the raw
 * keys in the location (and in `useSearch`), so a route whose address differs from its parsed
 * search is replaced by the parsed one before anything loads (review M5).
 */
const cleanSearch =
  (parse: (raw: Record<string, unknown>) => object) =>
  ({ location }: { location: { pathname: string; search: Record<string, unknown> } }) => {
    const parsed = parse(location.search) as Record<string, unknown>;
    if (!sameSearch(location.search, parsed)) {
      throw redirect({ to: location.pathname, search: parsed, replace: true } as never);
    }
  };

const inboxScreen = lazyRouteComponent(() => import("./inbox/InboxScreen"), "InboxScreen");

const inboxRoute = createRoute({
  getParentRoute: () => appRoute,
  path: "/inbox",
  staticData: { screen: "inbox" },
  validateSearch: parseInboxSearch,
  beforeLoad: cleanSearch(parseInboxSearch),
  component: inboxScreen,
});

const inboxThreadRoute = createRoute({
  getParentRoute: () => appRoute,
  path: "/inbox/$commentId",
  staticData: { screen: "inbox" },
  validateSearch: parseInboxSearch,
  beforeLoad: ({ params, location }) => {
    if (!validId(params)) throw redirect({ to: "/not-found", replace: true });
    cleanSearch(parseInboxSearch)({ location });
  },
  component: inboxScreen,
});

// A permalink (`Copy link`, §6.2): loads the thread, then becomes the project's thread URL.
const permalinkRoute = createRoute({
  getParentRoute: () => appRoute,
  path: "/c/$commentId",
  beforeLoad: ({ params }) => {
    if (!validId(params)) throw redirect({ to: "/not-found", replace: true });
  },
  component: lazyRouteComponent(() => import("./comments/Permalink"), "Permalink"),
});

const orgRoute = createRoute({
  getParentRoute: () => appRoute,
  path: "/o/$orgId",
  beforeLoad: ({ params }) => {
    if (!validId(params)) throw redirect({ to: "/not-found", replace: true });
  },
  component: Outlet,
});

const orgIndexRoute = createRoute({
  getParentRoute: () => orgRoute,
  path: "/",
  beforeLoad: ({ params }) => {
    throw redirect({ to: "/o/$orgId/projects", params, replace: true });
  },
});

const orgProjectsRoute = createRoute({
  getParentRoute: () => orgRoute,
  path: "/projects",
  component: lazyRouteComponent(() => import("./org/OrgProjectsScreen"), "OrgProjectsScreen"),
});

const orgSettingsRoute = createRoute({
  getParentRoute: () => orgRoute,
  path: "/settings",
  component: lazyRouteComponent(() => import("./org/OrgSettingsScreen"), "OrgSettingsScreen"),
});

// The email preview (notifications design §7): before `$section`, so it is its own screen.
const emailPreviewRoute = createRoute({
  getParentRoute: () => orgRoute,
  path: "/settings/branding/preview",
  validateSearch: parseEmailPreviewSearch,
  beforeLoad: cleanSearch(parseEmailPreviewSearch),
  component: lazyRouteComponent(() => import("./org/EmailPreviewScreen"), "EmailPreviewScreen"),
});

const orgSettingsSubRoute = createRoute({
  getParentRoute: () => orgRoute,
  path: "/settings/$section",
  component: lazyRouteComponent(() => import("./org/OrgSettingsScreen"), "OrgSettingsScreen"),
});

const projectRoute = createRoute({
  getParentRoute: () => appRoute,
  path: "/p/$projectId",
  beforeLoad: ({ params }) => {
    if (!validId(params)) throw redirect({ to: "/not-found", replace: true });
  },
  component: lazyRouteComponent(() => import("./project/ProjectLayout"), "ProjectLayout"),
});

const projectIndexRoute = createRoute({
  getParentRoute: () => projectRoute,
  path: "/",
  beforeLoad: ({ params }) => {
    throw redirect({ to: "/p/$projectId/comments", params, replace: true });
  },
});

const commentsScreen = lazyRouteComponent(
  () => import("./comments/CommentsScreen"),
  "CommentsScreen",
);

const projectCommentsRoute = createRoute({
  getParentRoute: () => projectRoute,
  path: "/comments",
  staticData: { screen: "comments" },
  validateSearch: parseCommentsSearch,
  beforeLoad: cleanSearch(parseCommentsSearch),
  component: commentsScreen,
});

const projectCommentRoute = createRoute({
  getParentRoute: () => projectRoute,
  path: "/comments/$commentId",
  staticData: { screen: "comments" },
  validateSearch: parseCommentsSearch,
  beforeLoad: ({ params, location }) => {
    if (!validId(params)) throw redirect({ to: "/not-found", replace: true });
    cleanSearch(parseCommentsSearch)({ location });
  },
  component: commentsScreen,
});

const projectInstallRoute = createRoute({
  getParentRoute: () => projectRoute,
  path: "/install",
  component: lazyRouteComponent(() => import("./project/InstallScreen"), "InstallScreen"),
});

const projectSettingsRoute = createRoute({
  getParentRoute: () => projectRoute,
  path: "/settings",
  component: lazyRouteComponent(() => import("./project/SettingsScreen"), "SettingsScreen"),
});

const projectPeopleRoute = createRoute({
  getParentRoute: () => projectRoute,
  path: "/people",
  component: lazyRouteComponent(() => import("./project/PeopleScreen"), "PeopleScreen"),
});

const projectIntegrationsRoute = createRoute({
  getParentRoute: () => projectRoute,
  path: "/integrations",
  component: lazyRouteComponent(() => import("./project/IntegrationsScreen"), "IntegrationsScreen"),
});

const projectWebhookRoute = createRoute({
  getParentRoute: () => projectRoute,
  path: "/integrations/webhooks/$webhookId",
  beforeLoad: ({ params }) => {
    if (!validId(params)) throw redirect({ to: "/not-found", replace: true });
  },
  component: lazyRouteComponent(() => import("./project/WebhookDetail"), "WebhookDetail"),
});

const accountRoute = createRoute({
  getParentRoute: () => appRoute,
  path: "/account",
  component: lazyRouteComponent(() => import("./account/ProfileScreen"), "ProfileScreen"),
});

const sessionsRoute = createRoute({
  getParentRoute: () => appRoute,
  path: "/account/sessions",
  component: lazyRouteComponent(() => import("./account/SessionsScreen"), "SessionsScreen"),
});

const notificationsRoute = createRoute({
  getParentRoute: () => appRoute,
  path: "/account/notifications",
  component: lazyRouteComponent(
    () => import("./account/NotificationsScreen"),
    "NotificationsScreen",
  ),
});

const adminRoute = createRoute({
  getParentRoute: () => appRoute,
  path: "/admin",
  beforeLoad: () => {
    throw redirect({ to: "/admin/$section", params: { section: "settings" }, replace: true });
  },
});

const adminSubRoute = createRoute({
  getParentRoute: () => appRoute,
  path: "/admin/$section",
  component: lazyRouteComponent(() => import("./admin/AdminScreen"), "AdminScreen"),
});

const notFoundRoute = createRoute({
  getParentRoute: () => appRoute,
  path: "/not-found",
  component: NotFound,
});

export const routeTree = rootRoute.addChildren([
  setupRoute,
  factorRoute,
  signInRoute,
  signUpRoute,
  checkEmailRoute,
  forgotRoute,
  resetRoute,
  inviteRoute,
  appRoute.addChildren([
    indexRoute,
    inboxRoute,
    inboxThreadRoute,
    permalinkRoute,
    orgRoute.addChildren([
      orgIndexRoute,
      orgProjectsRoute,
      orgSettingsRoute,
      emailPreviewRoute,
      orgSettingsSubRoute,
    ]),
    projectRoute.addChildren([
      projectIndexRoute,
      projectCommentsRoute,
      projectCommentRoute,
      projectInstallRoute,
      projectSettingsRoute,
      projectPeopleRoute,
      projectIntegrationsRoute,
      projectWebhookRoute,
    ]),
    accountRoute,
    sessionsRoute,
    notificationsRoute,
    adminRoute,
    adminSubRoute,
    notFoundRoute,
  ]),
]);

export function createAppRouter(queryClient: QueryClient) {
  return createRouter({
    routeTree,
    context: { queryClient },
    defaultPreload: "intent",
    defaultPreloadStaleTime: 0,
    defaultPendingMs: 400,
    scrollRestoration: true,
  });
}
