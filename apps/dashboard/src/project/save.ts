import type { Project, ProjectCan, ProjectResponse } from "@overmark/shared/types";
import { useQueryClient } from "@tanstack/react-query";
import { useCallback } from "react";
import { api } from "../api/client";
import { keys } from "../api/keys";
import { useSignedInMe } from "../api/queries/me";
import { refreshAccessOn } from "../lib/access";

// `PATCH /projects/:id` (dashboard design §5.4): the answer replaces the cached project and its
// capabilities (SA4), and the organization's project list refetches.

export type ProjectPatch = {
  name?: string;
  allowedDomains?: string[];
  settings?: Record<string, unknown>;
};

export function useSaveProject(projectId: string, organizationId: string) {
  const me = useSignedInMe();
  const queryClient = useQueryClient();
  return useCallback(
    async (body: ProjectPatch) => {
      try {
        const res = await api<{ project: Project; can: ProjectCan }>(
          "PATCH",
          `/projects/${projectId}`,
          { body },
        );
        queryClient.setQueryData<ProjectResponse>(keys.project(me.user.id, projectId), (prev) =>
          prev ? { ...prev, project: res.project, can: res.can } : prev,
        );
        void queryClient.invalidateQueries({ queryKey: keys.projects(me.user.id, organizationId) });
        void queryClient.invalidateQueries({ queryKey: keys.installs(me.user.id, projectId) });
        if (body.name !== undefined) void queryClient.invalidateQueries({ queryKey: keys.me });
        return res;
      } catch (error) {
        refreshAccessOn(queryClient, error);
        throw error;
      }
    },
    [me.user.id, projectId, organizationId, queryClient],
  );
}
