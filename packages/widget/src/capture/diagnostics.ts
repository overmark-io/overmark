import type { CreateCommentBody } from "@overmark/shared";

/**
 * What a new comment carries besides the anchor (widget design §5.2, §13). Empty in this step;
 * step 6 fills in `consoleLogs` and the screenshot, from its own lazily loaded file.
 */
export function collectDiagnostics(): Partial<CreateCommentBody> {
  return {};
}
