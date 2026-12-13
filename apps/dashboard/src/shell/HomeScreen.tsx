import { Navigate, useNavigate } from "@tanstack/react-router";
import { useEffect, useState } from "react";
import { Button } from "#components/button";
import { useSignedInMe } from "../api/queries/me";
import { takeStoredNext } from "../lib/next";
import { useShell } from "./shell-context";

// `/` (dashboard design §3.1): after an emailed link the dashboard picks up `next` from session
// storage (§3.2); otherwise the inbox. A person in nothing yet sees the first-run state (§5.2).

export function HomeScreen() {
  const me = useSignedInMe();
  const { openCreateOrg } = useShell();
  const navigate = useNavigate();
  const [next] = useState(takeStoredNext);
  // Decided once, on arrival: an organization created from this screen navigates there itself,
  // and the refetched `/me` must not send the person to the inbox first.
  const [firstRun] = useState(() => me.organizations.length === 0 && me.projects.length === 0);
  useEffect(() => {
    if (next && next !== "/") void navigate({ href: next, replace: true });
  }, [next, navigate]);
  if (next && next !== "/") return null;
  if (firstRun) {
    return (
      <div className="flex flex-1 items-center justify-center px-4 py-16">
        <div className="flex max-w-[400px] flex-col items-center gap-3 text-center">
          <h1 tabIndex={-1} className="text-display">
            Welcome to Overmark
          </h1>
          <p className="text-body text-muted-foreground">
            {me.can.createOrganization
              ? "You’re not in any organization yet. Create one for your team, then add a project for each website you collect feedback on."
              : "You’re not in any organization yet. Ask someone to invite you to a project or organization."}
          </p>
          {me.can.createOrganization ? (
            <Button className="mt-2" onClick={openCreateOrg}>
              Create organization
            </Button>
          ) : null}
        </div>
      </div>
    );
  }
  return <Navigate to="/inbox" replace />;
}
