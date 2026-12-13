import { describe, expect, it } from "vitest";
import { cn } from "./utils";

// Restyle design §4.3: tailwind-merge knows our type and colour names.

describe("cn", () => {
  it("keeps a type size and a colour together", () => {
    expect(cn("text-control text-muted-foreground")).toBe("text-control text-muted-foreground");
    expect(cn("text-meta text-faint")).toBe("text-meta text-faint");
  });
  it("the later size wins", () => {
    expect(cn("text-body text-meta")).toBe("text-meta");
    expect(cn("h-10 h-11")).toBe("h-11");
  });
});
