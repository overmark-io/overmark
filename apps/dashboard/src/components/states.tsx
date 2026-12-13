import { Link } from "@tanstack/react-router";
import { CircleAlert, FileQuestion, Lock } from "lucide-react";
import { type ReactNode, useEffect, useState } from "react";
import { isFailure } from "../api/client";
import { Button } from "./button";
import { Empty, EmptyContent, EmptyDescription, EmptyHeader, EmptyMedia } from "./ui/empty";
import { Skeleton } from "./ui/skeleton";

// Error, no-access and not-found states on Empty: a 36 px icon tile, a 13/500 title, one specific
// line, one secondary action.

export { Skeleton };

export function ErrorBlock({
  onRetry,
  error,
  retrying,
  who,
  inline,
}: {
  onRetry?: () => void;
  error?: unknown;
  retrying?: boolean;
  who?: string | null;
  inline?: boolean;
}) {
  const failure = isFailure(error) ? error : null;
  const limited = failure?.status === 429;
  const [until, setUntil] = useState(0);
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!limited) return;
    const seconds = Math.min(Math.max(failure?.retryAfter ?? 30, 1), 3600);
    setUntil(Date.now() + seconds * 1000);
    setNow(Date.now());
  }, [limited, failure]);
  useEffect(() => {
    if (until <= Date.now()) return;
    const timer = setInterval(() => setNow(Date.now()), 500);
    return () => clearInterval(timer);
  }, [until]);
  if (failure?.status === 403 && !inline) return <NoAccess who={who} />;
  const wait = limited ? Math.max(0, Math.ceil((until - now) / 1000)) : 0;
  return (
    <Empty role="alert">
      {/* The icon in the state's tile, above the centred line, like not-found (review S5). */}
      <EmptyMedia className="bg-danger-soft text-destructive">
        <CircleAlert strokeWidth={1.5} />
      </EmptyMedia>
      <EmptyHeader>
        <EmptyDescription className="text-foreground">
          <span>
            {limited
              ? wait > 0
                ? `Too many requests. Try again in ${wait} s.`
                : "Too many requests. Try again now."
              : failure?.status === 403
                ? "You don’t have access to this any more."
                : "Couldn’t load this. Check your connection and try again."}
          </span>
        </EmptyDescription>
      </EmptyHeader>
      {onRetry ? (
        <EmptyContent>
          <Button
            variant="secondary"
            onClick={onRetry}
            disabled={wait > 0}
            pending={retrying}
            pendingLabel="Trying again…"
          >
            Try again
          </Button>
        </EmptyContent>
      ) : null}
    </Empty>
  );
}

function Blocked({
  title,
  icon,
  children,
}: {
  title: string;
  icon: ReactNode;
  children: ReactNode;
}) {
  return (
    <Empty>
      <EmptyMedia>{icon}</EmptyMedia>
      <EmptyHeader>
        <h1 tabIndex={-1} className="text-body font-medium">
          {title}
        </h1>
        <EmptyDescription>{children}</EmptyDescription>
      </EmptyHeader>
      <EmptyContent>
        <Button variant="secondary" asChild>
          <Link to="/inbox">Go to Inbox</Link>
        </Button>
      </EmptyContent>
    </Empty>
  );
}

export function NoAccess({ who }: { who?: string | null }) {
  return (
    <Blocked title="You don’t have access to this." icon={<Lock strokeWidth={1.5} />}>
      {who ? (
        <>
          Ask an admin of <span className="name inline">{who}</span>.
        </>
      ) : (
        "Ask an admin of the organization for access."
      )}
    </Blocked>
  );
}

export function NotFound() {
  return (
    <Blocked title="Page not found" icon={<FileQuestion strokeWidth={1.5} />}>
      This page doesn’t exist or you don’t have access to it.
    </Blocked>
  );
}
