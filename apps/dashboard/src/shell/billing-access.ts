import type { BannerInfo } from "@overmark/shared/types";
import { useQuery } from "@tanstack/react-query";
import { createContext, useContext } from "react";
import { api } from "../api/client";
import { readOnlyMessage } from "../api/messages";
import { useInstance, useSignedInMe } from "../api/queries/me";

export const AccessContext = createContext<BannerInfo | undefined>(undefined);
export function useOrgAccess(id?: string | null) {
  const uid = useSignedInMe().user.id;
  const enabled = !!useInstance().data?.billing && !!id && !!uid;
  return useQuery({
    queryKey: [uid, "access", id],
    enabled,
    queryFn: ({ signal }) => api<BannerInfo>("GET", `/organizations/${id}/access`, { signal }),
    staleTime: 15000,
    refetchInterval: 60000,
    refetchOnWindowFocus: true,
  }).data;
}
export function useWriteProps() {
  const access = useContext(AccessContext);
  return access?.access === "read_only"
    ? { disabled: true, "aria-description": readOnlyMessage(access.reason) }
    : {};
}
export function daysLeft(end: string) {
  return Math.max(0, Math.ceil((Date.parse(end) - Date.now()) / 86400000));
}
