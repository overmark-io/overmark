import { isValidDomainPattern } from "@overmark/shared/domains";
import type { Project } from "@overmark/shared/types";
import { useQueryClient } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import { useEffect, useState } from "react";
import { Button } from "#components/button";
import { FormDialog } from "#components/form-dialog";
import { Note } from "#components/note";
import { TextField } from "#components/text-field";
import { api } from "../api/client";
import { keys } from "../api/keys";
import { messageFor, projectLimit, readOnlyMessage } from "../api/messages";
import { useSignedInMe } from "../api/queries/me";
import { refreshAccessOn } from "../lib/access";
import { DOMAIN_HELP, domainEntryFrom } from "../lib/domains";
import { projectCreateSchema } from "../lib/schemas";
import { useOrgAccess } from "../shell/billing-access";

// Create project (dashboard design §5.4): name and one optional website address, checked with
// the shared domain rule; then the install screen.

export function CreateProjectDialog({
  orgId,
  onClose,
}: {
  orgId: string | null;
  onClose: () => void;
}) {
  const me = useSignedInMe();
  const access = useOrgAccess(orgId);
  const cap = access?.projects;
  const owner = me.organizations.find((o) => o.id === orgId)?.can?.transfer;
  const limit = access?.reason
    ? readOnlyMessage(access.reason)
    : cap && cap.max !== null && cap.used >= cap.max
      ? projectLimit(cap.used, cap.max, owner ? undefined : access?.owner)
      : null;
  const queryClient = useQueryClient();
  const navigate = useNavigate();
  const [name, setName] = useState("");
  const [site, setSite] = useState("");
  const [errors, setErrors] = useState<{ name?: string; site?: string; form?: string }>({});
  const [pending, setPending] = useState(false);
  const open = orgId !== null;

  useEffect(() => {
    if (open) {
      setName("");
      setSite("");
      setErrors({});
    }
  }, [open]);

  const submit = async (event: React.FormEvent) => {
    event.preventDefault();
    if (pending || !orgId || limit) return;
    const entry = site.trim() === "" ? null : domainEntryFrom(site);
    const next: typeof errors = {};
    if (site.trim() !== "" && (entry === null || !isValidDomainPattern(entry))) {
      next.site = "Use a host like shop.example.com.";
    }
    const body = { name: name.trim(), ...(entry ? { allowedDomains: [entry] } : {}) };
    const parsed = projectCreateSchema.safeParse(body);
    if (!parsed.success) {
      for (const i of parsed.error.issues) {
        if (i.path[0] === "name") next.name ??= i.message;
        else next.site ??= i.message;
      }
    }
    setErrors(next);
    if (next.name || next.site || !parsed.success) return;
    setPending(true);
    try {
      const { project } = await api<{ project: Project }>(
        "POST",
        `/organizations/${orgId}/projects`,
        { body: parsed.data },
      );
      void queryClient.invalidateQueries({ queryKey: keys.projects(me.user.id, orgId) });
      void queryClient.invalidateQueries({ queryKey: [me.user.id, "access", orgId] });
      void queryClient.invalidateQueries({ queryKey: keys.me });
      onClose();
      await navigate({ to: "/p/$projectId/install", params: { projectId: project.id } });
    } catch (e) {
      refreshAccessOn(queryClient, e);
      setErrors({ form: messageFor(e) });
    } finally {
      setPending(false);
    }
  };

  return (
    <FormDialog
      open={open}
      onClose={onClose}
      title="New project"
      description="A project is one website you collect feedback on."
      actions={
        <>
          <Button variant="secondary" onClick={onClose}>
            Cancel
          </Button>
          <Button
            disabled={!!limit}
            type="submit"
            form="create-project"
            pending={pending}
            pendingLabel="Creating…"
          >
            Create project
          </Button>
        </>
      }
    >
      <form id="create-project" onSubmit={submit} noValidate className="flex flex-col gap-5">
        {limit && (
          <Note role="alert" tone="warn">
            {limit}{" "}
            {owner && (
              <a className="underline" href={`/o/${orgId}/settings/billing`}>
                View billing
              </a>
            )}
          </Note>
        )}
        <TextField
          disabled={!!limit}
          label="Name"
          value={name}
          onChange={(e) => setName(e.target.value)}
          error={errors.name}
          autoComplete="off"
          maxLength={200}
        />
        <TextField
          disabled={!!limit}
          label="Website address"
          placeholder="shop.example.com"
          value={site}
          onChange={(e) => setSite(e.target.value)}
          error={errors.site}
          description={`Optional; you can add more later. ${DOMAIN_HELP}`}
          autoComplete="off"
          spellCheck={false}
          inputMode="url"
          maxLength={300}
        />
        {errors.form ? (
          <Note tone="error" role="alert">
            {errors.form}
          </Note>
        ) : null}
      </form>
    </FormDialog>
  );
}
