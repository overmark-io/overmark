import type { Organization } from "@overmark/shared/types";
import { useQueryClient } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import { useEffect, useState } from "react";
import { Button } from "#components/button";
import { FormDialog } from "#components/form-dialog";
import { Note } from "#components/note";
import { TextField } from "#components/text-field";
import { useToast } from "#components/toast";
import { api, isFailure } from "../api/client";
import { keys } from "../api/keys";
import { messageFor } from "../api/messages";

// Create organization (dashboard design §5.2): name only; the server derives the slug. A rare
// 409 `slug_taken` (after its own retries) reveals a "Short name" field. Checked without zod so
// the shell chunk stays small; the server applies `createOrganizationBody` anyway.

const SLUG = /^[a-z0-9](?:[a-z0-9-]{0,38}[a-z0-9])?$/;
const CONTROL = /\p{Cc}/u;

export function CreateOrgDialog({ open, onClose }: { open: boolean; onClose: () => void }) {
  const queryClient = useQueryClient();
  const navigate = useNavigate();
  const toast = useToast();
  const [name, setName] = useState("");
  const [slug, setSlug] = useState("");
  const [needSlug, setNeedSlug] = useState(false);
  const [errors, setErrors] = useState<{ name?: string; slug?: string; form?: string }>({});
  const [pending, setPending] = useState(false);

  useEffect(() => {
    if (open) {
      setName("");
      setSlug("");
      setNeedSlug(false);
      setErrors({});
    }
  }, [open]);

  const submit = async (event: React.FormEvent) => {
    event.preventDefault();
    if (pending) return;
    const trimmed = name.trim();
    const next: typeof errors = {};
    if (!trimmed) next.name = "Enter a name.";
    else if (trimmed.length > 80) next.name = "Use at most 80 characters.";
    else if (CONTROL.test(trimmed)) next.name = "Use one line of text.";
    if (needSlug && !SLUG.test(slug)) {
      next.slug = "Use lower-case letters, digits and dashes, like acme-studio.";
    }
    setErrors(next);
    if (next.name || next.slug) return;
    setPending(true);
    try {
      const { organization } = await api<{ organization: Organization }>("POST", "/organizations", {
        body: { name: trimmed, ...(needSlug ? { slug } : {}) },
      });
      // `me` first, so the new organization is a membership when its page renders.
      await queryClient.refetchQueries({ queryKey: keys.me });
      onClose();
      toast(`Created ${organization.name}`);
      await navigate({ to: "/o/$orgId/projects", params: { orgId: organization.id } });
    } catch (error) {
      if (isFailure(error) && error.code === "slug_taken") {
        setNeedSlug(true);
        setErrors({ slug: "That address is taken." });
      } else if (isFailure(error) && error.code === "forbidden") {
        void queryClient.invalidateQueries({ queryKey: keys.me });
        setErrors({ form: messageFor(error) });
      } else {
        setErrors({ form: messageFor(error) });
      }
    } finally {
      setPending(false);
    }
  };

  return (
    <FormDialog
      open={open}
      onClose={onClose}
      title="New organization"
      description="An organization holds your projects and the people who manage them."
      actions={
        <>
          <Button variant="secondary" onClick={onClose}>
            Cancel
          </Button>
          <Button type="submit" form="create-org" pending={pending} pendingLabel="Creating…">
            Create organization
          </Button>
        </>
      }
    >
      <form id="create-org" onSubmit={submit} className="flex flex-col gap-4" noValidate>
        <TextField
          label="Name"
          value={name}
          onChange={(e) => setName(e.target.value)}
          error={errors.name}
          autoComplete="organization"
          maxLength={200}
        />
        {needSlug ? (
          <TextField
            label="Short name"
            description="Lower-case letters, digits and dashes."
            value={slug}
            onChange={(e) => setSlug(e.target.value.toLowerCase())}
            error={errors.slug}
            autoComplete="off"
            spellCheck={false}
          />
        ) : null}
        {errors.form ? (
          <Note tone="error" role="alert">
            {errors.form}
          </Note>
        ) : null}
      </form>
    </FormDialog>
  );
}
