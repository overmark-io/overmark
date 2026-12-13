import { CodeBlock } from "#components/copy-field";
import { Note } from "#components/note";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "#components/ui/tabs";
import { agentSnippets } from "./agent-snippets";

// The per-client config snippets (MCP and webhooks design §4.1): one tab per client, each block a
// code surface with "Copy snippet". `apiKey` is the fresh key from the create dialog (its state
// only, gone when the dialog closes), or null for the placeholder.

export function AgentSnippets({
  url,
  apiKey,
  readOnly = false,
}: {
  url: string;
  apiKey: string | null;
  readOnly?: boolean;
}) {
  const snippets = agentSnippets(url, apiKey);
  return (
    <div className="flex min-w-0 flex-col gap-3">
      {readOnly ? (
        <Note tone="warn">
          This key is read only: agents can list and read comments but not reply, assign or resolve.
        </Note>
      ) : null}
      <Tabs defaultValue={snippets[0]?.id}>
        {/* Five clients don't fit a phone: the row scrolls sideways inside itself. */}
        <TabsList aria-label="Agent" className="overflow-x-auto overflow-y-hidden">
          {snippets.map((s) => (
            <TabsTrigger key={s.id} value={s.id}>
              {s.name}
            </TabsTrigger>
          ))}
        </TabsList>
        {snippets.map((s) => (
          <TabsContent key={s.id} value={s.id} className="flex min-w-0 flex-col gap-3 pt-4">
            {s.blocks.map((b) => (
              <CodeBlock
                key={b.label}
                label={b.label}
                value={b.code}
                copyLabel={`Copy snippet: ${s.name}, ${b.label}`}
              />
            ))}
            {s.note ? <p className="text-meta text-muted-foreground">{s.note}</p> : null}
          </TabsContent>
        ))}
      </Tabs>
    </div>
  );
}
