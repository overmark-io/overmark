import { inkHex } from "@overmark/shared/tokens";
import type { BrandingResponse } from "@overmark/shared/types";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { useEffect, useId, useState } from "react";
import { Mark } from "#components/mark";
import { Note } from "#components/note";
import { SettingsSection } from "#components/page-header";
import { Bar, DirtyFooter, FieldRow } from "#components/settings-rows";
import { ErrorBlock, Skeleton } from "#components/states";
import { useToast } from "#components/toast";
import { Button } from "#components/ui/button";
import { Card, CardRows } from "#components/ui/card";
import { Input } from "#components/ui/input";
import { InputGroup, InputGroupAddon, InputGroupInput } from "#components/ui/input-group";
import { SettingsRow } from "#components/ui/settings-row";
import { api } from "../api/client";
import { keys } from "../api/keys";
import { messageFor } from "../api/messages";
import { useSignedInMe } from "../api/queries/me";
import { brandingQuery } from "../api/queries/settings";
import { refreshAccessOn } from "../lib/access";
import { buttonTextColor, safeColor } from "../lib/contrast";
import { useWriteProps } from "../shell/billing-access";
import type { CurrentOrg } from "../shell/current";
import { LOGO_HINT, LogoField, logoSrc } from "./LogoField";

// Branding: one card of rows (brand name, colour, logo) over the email sample; brand name, colour
// and logo of the organization's emails, and a project's override of each (empty = the
// organization's). Colours reach the page only after the `#RRGGBB` check, through the `style`
// prop via CSSOM. Save and Cancel show once the name or colour changed; the logo
// saves on upload.

const HEX = /^#[0-9a-fA-F]{6}$/;

export function BrandingSection({ org }: { org: CurrentOrg }) {
  return (
    <BrandingEditor
      scope={{ kind: "org", id: org.id }}
      title="Emails"
      aside={
        <Button variant="secondary" asChild>
          <Link to="/o/$orgId/settings/branding/preview" params={{ orgId: org.id }}>
            Preview emails
          </Link>
        </Button>
      }
    />
  );
}

export function BrandingEditor({
  scope,
  title,
  aside,
}: {
  scope: { kind: "org" | "project"; id: string };
  title: string;
  aside?: React.ReactNode;
}) {
  const me = useSignedInMe();
  const query = useQuery(brandingQuery(me.user.id, scope.kind, scope.id));
  if (query.isPending) {
    // The loaded section's shape: a card with the brand name, colour (40 px, the swatch's hit
    // area) and logo rows, then the 196 px email sample.
    return (
      <SettingsSection title={title} aside={aside}>
        <Card aria-busy="true">
          <span className="sr-only">Loading</span>
          <CardRows>
            <SettingsRow label="Brand name" description={<Bar className="h-3.5 w-48" />}>
              <Skeleton className="h-8 w-full coarse:h-11" />
            </SettingsRow>
            <SettingsRow label="Colour" description={<Bar className="h-3.5 w-40" />}>
              <Skeleton className="h-10 w-full coarse:h-11" />
            </SettingsRow>
            <SettingsRow label="Logo" description={LOGO_HINT} control="auto">
              <Skeleton className="h-8 w-[104px]" />
            </SettingsRow>
          </CardRows>
        </Card>
        <Skeleton className="h-[196px] w-full rounded-lg" />
      </SettingsSection>
    );
  }
  if (query.isError)
    return (
      <ErrorBlock
        onRetry={() => void query.refetch()}
        error={query.error}
        retrying={query.isFetching}
      />
    );
  return <BrandingForm scope={scope} title={title} aside={aside} data={query.data} />;
}

function BrandingForm({
  scope,
  title,
  aside,
  data,
}: {
  scope: { kind: "org" | "project"; id: string };
  title: string;
  aside?: React.ReactNode;
  data: BrandingResponse;
}) {
  const writeProps = useWriteProps();
  const me = useSignedInMe();
  const queryClient = useQueryClient();
  const toast = useToast();
  const colorId = useId();
  const [brandName, setBrandName] = useState(data.branding.brandName ?? "");
  const [color, setColor] = useState(data.branding.color ?? "");
  const [errors, setErrors] = useState<{ brandName?: string; color?: string; form?: string }>({});
  const [pending, setPending] = useState(false);

  useEffect(() => {
    setBrandName(data.branding.brandName ?? "");
    setColor(data.branding.color ?? "");
  }, [data]);

  // What the colour falls back to when this level sets none: the resolved value minus our own.
  const inheritedColor =
    data.branding.color === null ? data.resolved.color : scope.kind === "project" ? null : inkHex;
  const shownColor = safeColor(color) ?? safeColor(inheritedColor) ?? inkHex;
  const project = scope.kind === "project";
  // What the name falls back to: the organization's for a project, Overmark for the organization.
  const inheritedName =
    project && data.branding.brandName === null
      ? data.resolved.brandName
      : project
        ? null
        : "Overmark";
  const shownName = brandName.trim() || inheritedName || data.resolved.brandName;
  const logo = logoSrc(data.resolved.logoUrl);

  const save = async (event: React.FormEvent) => {
    event.preventDefault();
    if (pending) return;
    const next: typeof errors = {};
    const name = brandName.trim();
    if (name.length > 60) next.brandName = "Use one line of at most 60 characters.";
    if (/\p{Cc}/u.test(name)) next.brandName = "Use one line of text.";
    if (color !== "" && !HEX.test(color)) next.color = "Use a colour like #2563EB.";
    setErrors(next);
    if (next.brandName || next.color) return;
    setPending(true);
    try {
      const body = {
        brandName: name === "" ? null : name,
        color: color === "" ? null : color.toUpperCase(),
      };
      const res = await api<BrandingResponse>(
        "PUT",
        `${scope.kind === "org" ? "/organizations" : "/projects"}/${scope.id}/branding`,
        { body },
      );
      queryClient.setQueryData(keys.branding(me.user.id, scope.kind, scope.id), res);
      // A project's resolved branding follows the organization's.
      if (scope.kind === "org") {
        void queryClient.invalidateQueries({
          predicate: (q) => q.queryKey[1] === "branding" && q.queryKey[2] === "project",
        });
      }
      toast("Branding saved");
    } catch (e) {
      refreshAccessOn(queryClient, e);
      setErrors({ form: messageFor(e) });
    } finally {
      setPending(false);
    }
  };

  const dirty =
    brandName !== (data.branding.brandName ?? "") || color !== (data.branding.color ?? "");

  return (
    <SettingsSection
      title={title}
      aside={aside}
      description={
        project
          ? "This project’s emails can use their own name, colour and logo. Empty fields use the organization’s."
          : "Used in invitation and notification emails."
      }
    >
      <Card>
        <form onSubmit={save} noValidate>
          <CardRows>
            <FieldRow
              label="Brand name"
              error={errors.brandName}
              description={
                brandName === "" ? (
                  project ? (
                    "Empty uses the organization’s. Emails come from this name."
                  ) : (
                    "Empty uses the default, “Overmark”. Emails come from this name."
                  )
                ) : (
                  <Button
                    {...writeProps}
                    variant="link"
                    className="text-meta"
                    onClick={() => setBrandName("")}
                  >
                    {project ? "Use organization’s" : "Use default"}
                  </Button>
                )
              }
            >
              {({ id, describedBy }) => (
                <Input
                  {...writeProps}
                  id={id}
                  aria-describedby={describedBy}
                  aria-invalid={errors.brandName ? true : undefined}
                  placeholder={inheritedName ?? "Overmark"}
                  value={brandName}
                  onChange={(e) => setBrandName(e.target.value)}
                  maxLength={120}
                />
              )}
            </FieldRow>
            <FieldRow
              id={colorId}
              label="Colour"
              error={errors.color}
              description={
                color === "" ? (
                  scope.kind === "project" ? (
                    "Empty uses the organization’s colour."
                  ) : (
                    "Empty uses the default ink colour."
                  )
                ) : (
                  <Button
                    {...writeProps}
                    variant="link"
                    className="text-meta"
                    onClick={() => setColor("")}
                  >
                    {project ? "Use organization’s" : "Use default"}
                  </Button>
                )
              }
            >
              {({ id, describedBy }) => (
                <InputGroup>
                  <InputGroupAddon className="pl-0.5">
                    {/* The swatch is the native picker: the colour is drawn 32 px (36 px on
                        touch) and its padding makes the target as tall as the field, 40 / 44 px
                        (review S3). */}
                    <input
                      type="color"
                      aria-label="Pick a colour"
                      value={shownColor.toLowerCase()}
                      onChange={(e) => setColor(e.target.value.toUpperCase())}
                      className="-my-px size-10 flex-none cursor-pointer appearance-none rounded-lg border-0 bg-transparent p-1 coarse:size-11 coarse:p-1 [&::-moz-color-swatch]:rounded-md [&::-moz-color-swatch]:border-0 [&::-webkit-color-swatch]:rounded-md [&::-webkit-color-swatch]:border-0 [&::-webkit-color-swatch-wrapper]:p-0"
                    />
                  </InputGroupAddon>
                  <InputGroupInput
                    {...writeProps}
                    id={id}
                    className="pl-2 font-mono"
                    value={color}
                    placeholder={inheritedColor ?? inkHex}
                    onChange={(e) => setColor(e.target.value.trim())}
                    aria-invalid={errors.color ? true : undefined}
                    aria-describedby={describedBy}
                    spellCheck={false}
                    autoComplete="off"
                    maxLength={7}
                  />
                </InputGroup>
              )}
            </FieldRow>
          </CardRows>
          {errors.form ? (
            <div className="border-t border-border px-4 py-3">
              <Note tone="error" role="alert">
                {errors.form}
              </Note>
            </div>
          ) : null}
          <DirtyFooter
            dirty={dirty}
            pending={pending}
            onCancel={() => {
              setBrandName(data.branding.brandName ?? "");
              setColor(data.branding.color ?? "");
              setErrors({});
            }}
          />
        </form>
        <div className="border-t border-border">
          <LogoField scope={scope} data={data} />
        </div>
      </Card>
      <Preview name={shownName} color={shownColor} logo={logo} />
    </SettingsSection>
  );
}

/**
 * The email as it will look (no "Preview" label: it is plainly one). The email's own colours,
 * not the dashboard theme's: emails are always light. The button colour comes through `style`.
 */
function Preview({ name, color, logo }: { name: string; color: string; logo: string | null }) {
  return (
    <figure
      aria-label="Email preview"
      className="m-0 flex h-[196px] flex-col items-start justify-center gap-3 overflow-hidden rounded-lg bg-[#f6f7f9] px-6 text-[#16181d] shadow-1"
    >
      {logo ? (
        // As the email draws it: fits 200 × 40 keeping its aspect ratio; the name is its alt.
        <span className="flex h-10 items-center">
          <img src={logo} alt={name} className="block h-auto max-h-10 w-auto max-w-[200px]" />
        </span>
      ) : (
        <p
          className="name m-0 max-w-full text-[16px] leading-6 font-semibold"
          dir="auto"
          title={name}
        >
          {name === "Overmark" ? <Mark className="mr-1.5 inline-block" /> : null}
          {name}
        </p>
      )}
      <p className="m-0 text-[#5b6170]">You’ve been invited to leave feedback on a website.</p>
      <span
        className="inline-flex h-10 items-center rounded-md px-4 text-control"
        style={{ background: color, color: buttonTextColor(color) }}
      >
        Accept invite
      </span>
    </figure>
  );
}
