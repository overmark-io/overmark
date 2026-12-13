// Query keys (dashboard design §2.3). Everything but `me`, `instance` and `storageState` starts with the user id
// from `/me`, so two accounts in a row never share a cache entry.

export const keys = {
  instance: ["instance"] as const,
  me: ["me"] as const,
  /** `/api/health`'s storage state: the instance's, the same for everyone. */
  storageState: ["storageState"] as const,
  org: (uid: string, orgId: string) => [uid, "org", orgId] as const,
  projects: (uid: string, orgId: string | "mine") => [uid, "projects", orgId] as const,
  project: (uid: string, projectId: string) => [uid, "project", projectId] as const,
  inboxCounts: (uid: string) => [uid, "inboxCounts"] as const,
  sessions: (uid: string) => [uid, "sessions"] as const,
  // Part B: organization, project and instance settings.
  orgMembers: (uid: string, orgId: string) => [uid, "orgMembers", orgId] as const,
  invites: (uid: string, scope: "org" | "project", id: string) =>
    [uid, "invites", scope, id] as const,
  apiKeys: (uid: string, orgId: string) => [uid, "apiKeys", orgId] as const,
  branding: (uid: string, scope: "org" | "project", id: string) =>
    [uid, "branding", scope, id] as const,
  audit: (uid: string, scope: "org" | "instance", id: string) => [uid, "audit", scope, id] as const,
  projectMembers: (uid: string, projectId: string) => [uid, "projectMembers", projectId] as const,
  installs: (uid: string, projectId: string) => [uid, "installs", projectId] as const,
  instanceSettings: (uid: string) => [uid, "instanceSettings"] as const,
  instanceOrgs: (uid: string) => [uid, "instanceOrgs"] as const,
  // Step 7: notification settings and email previews.
  notifications: (uid: string) => [uid, "notifications"] as const,
  emailPreviews: (uid: string, orgId: string, projectId: string | null) =>
    [uid, "emailPreviews", orgId, projectId ?? "org"] as const,
  // Step 9: webhooks of a project (MCP and webhooks design §4.2).
  webhooks: (uid: string, projectId: string) => [uid, "webhooks", projectId] as const,
  webhook: (uid: string, projectId: string, webhookId: string) =>
    [uid, "webhooks", projectId, webhookId] as const,
  webhookDeliveries: (uid: string, projectId: string, webhookId: string, filter?: string) =>
    filter === undefined
      ? ([uid, "webhooks", projectId, webhookId, "deliveries"] as const)
      : ([uid, "webhooks", projectId, webhookId, "deliveries", filter] as const),
  webhookDelivery: (uid: string, projectId: string, webhookId: string, deliveryId: string) =>
    [uid, "webhooks", projectId, webhookId, "delivery", deliveryId] as const,
  // Part C: comments and the inbox.
  comments: (uid: string, projectId: string, filters?: Record<string, string>) =>
    filters
      ? ([uid, "comments", projectId, filters] as const)
      : ([uid, "comments", projectId] as const),
  counts: (uid: string, projectId: string) => [uid, "counts", projectId] as const,
  thread: (uid: string, commentId: string) => [uid, "thread", commentId] as const,
  inbox: (uid: string, list?: string, unread?: boolean) =>
    list === undefined
      ? ([uid, "inbox"] as const)
      : ([uid, "inbox", list, unread ? "unread" : "all"] as const),
  people: (uid: string, projectId: string, q: string, type: string) =>
    [uid, "people", projectId, q, type] as const,
};
