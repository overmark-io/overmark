import type { ProjectCan, ProjectResponse } from "@overmark/shared/types";
import { createContext, useContext } from "react";

// The project the route names, loaded once by ProjectLayout for every tab (dashboard design
// §5.2 project header, §3.1 guards).

export interface ProjectContextValue {
  data: ProjectResponse & { organizationName: string | null; can: ProjectCan };
}

export const ProjectContext = createContext<ProjectContextValue | null>(null);

export function useProject(): ProjectContextValue {
  const value = useContext(ProjectContext);
  if (!value) throw new Error("useProject outside ProjectLayout");
  return value;
}
