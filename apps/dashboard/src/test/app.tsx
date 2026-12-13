import type { InstanceInfo, MeResponse, OrgCan, ProjectCan } from "@overmark/shared/types";
import { QueryClientProvider } from "@tanstack/react-query";
import { createMemoryHistory, createRouter, RouterProvider } from "@tanstack/react-router";
import { render } from "@testing-library/react";
import { routeTree } from "../router";
import { createQueryClient } from "../session";

// Renders the real route tree over a fake API, at a path (component tests of guards and screens).

export const INSTANCE: InstanceInfo = {
  version: "0.0.0",
  cloud: false,
  emailEnabled: true,
  signup: "invite",
  setupRequired: false,
};

export const ALL_ORG: OrgCan = {
  update: true,
  delete: true,
  transfer: true,
  branding: true,
  members: true,
  apiKeys: true,
  audit: true,
  createProject: true,
};

export const NO_ORG: OrgCan = {
  update: false,
  delete: false,
  transfer: false,
  branding: false,
  members: false,
  apiKeys: false,
  audit: false,
  createProject: false,
};

export const projectCan = (over: Partial<ProjectCan> = {}): ProjectCan => ({
  settings: false,
  share: false,
  delete: false,
  branding: false,
  comment: true,
  moderate: false,
  seeAll: false,
  grantRoles: [],
  webhooks: false,
  ...over,
});

export function meFixture(over: Partial<MeResponse> = {}): MeResponse {
  return {
    actor: { type: "user", userId: "u1", isInstanceAdmin: false, orgRoles: {}, projectRoles: {} },
    user: {
      id: "u1",
      name: "Pat Person",
      email: "pat@x.test",
      emailVerified: true,
      hasPassword: true,
    },
    isInstanceAdmin: false,
    can: { createOrganization: false },
    organizations: [],
    projects: [],
    ...over,
  };
}

export function renderAt(path: string) {
  const queryClient = createQueryClient();
  const router = createRouter({
    routeTree,
    context: { queryClient },
    history: createMemoryHistory({ initialEntries: [path] }),
    defaultPendingMs: 0,
  });
  const view = render(
    <QueryClientProvider client={queryClient}>
      <RouterProvider router={router} />
    </QueryClientProvider>,
  );
  return { router, queryClient, ...view };
}
