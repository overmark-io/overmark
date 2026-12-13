import { createContext, useContext } from "react";

// Shell actions any screen may trigger (dashboard design §5.2). Part B's create-project dialog
// plugs in through `registerCreateProject` (see SignedInLayout).

export interface ShellActions {
  openCreateOrg: () => void;
  openCreateProject: () => void;
  closeDrawer: () => void;
}

export const ShellContext = createContext<ShellActions>({
  openCreateOrg: () => {},
  openCreateProject: () => {},
  closeDrawer: () => {},
});

export const useShell = () => useContext(ShellContext);

/**
 * Part B registers its create-project dialog here (§5.4). Until something is registered the
 * sidebar hides its "+" so it never shows a button that does nothing.
 */
let createProjectOpener: ((orgId: string) => void) | null = null;

export function registerCreateProject(fn: ((orgId: string) => void) | null): void {
  createProjectOpener = fn;
}

export function createProjectAvailable(): boolean {
  return createProjectOpener !== null;
}

export function openCreateProjectFor(orgId: string): void {
  createProjectOpener?.(orgId);
}
