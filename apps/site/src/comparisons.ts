export const checked = "2026-12-14";
export const checkedDate = new Date(checked).toLocaleDateString("en-GB", {
  day: "numeric",
  month: "short",
  year: "numeric",
  timeZone: "UTC",
});
export const labels = {
  hosting: "Hosting",
  access: "Client access",
  capture: "Screenshots",
  video: "Video reports",
  replay: "Session replay",
  agents: "Coding agents",
  trackers: "Issue trackers",
  cost: "Cost",
};
export type Facts = Record<keyof typeof labels, string>;
export const overmark: Facts = {
  hosting: "Your server. You manage the app and Postgres.",
  access: "Invite by default. Allow guests by project.",
  capture: "Optional screenshot and recent console context.",
  video: "No video recording.",
  replay: "No session replay.",
  agents: "MCP with project-scoped keys.",
  trackers: "REST API and signed webhooks. No built-in Jira or Linear sync.",
  cost: "Free software. You pay for infrastructure and maintenance.",
};
interface Comparison {
  partial?: boolean;
  slug: string;
  name: string;
  title: string;
  description: string;
  lead: string;
  question: string;
  example: string;
  stay: string;
  sources: string[];
  facts: Facts;
}
export const comparisons: Comparison[] = [
  {
    slug: "bugherd",
    name: "BugHerd",
    title: "Self-Hosted BugHerd Alternative — Overmark",
    description:
      "Compare client access, project limits, replay and MCP. See when to run your own feedback server and when BugHerd’s project board makes sense.",
    lead: "If you need to watch the session that led to a bug, look at BugHerd Premium. Overmark saves the element and an optional screenshot on your infrastructure.",
    question: "What happened before the click?",
    example:
      "BugHerd lists annotated screenshots and video on Standard. A video can show which links the reviewer tried. Session replay starts on Premium.",
    stay: "If you already use BugHerd’s Jira integration, switching means maintaining that connection yourself. Unlimited projects on Standard may also suit an agency with many small sites.",
    sources: ["https://bugherd.com/pricing"],
    facts: {
      hosting: "Vendor-hosted.",
      access:
        "Unlimited client users. Standard and Studio clients can see other clients’ feedback.",
      capture: "Annotated screenshots from Standard. Console logs from Premium.",
      video: "Video from Standard.",
      replay: "Premium and above.",
      agents: "MCP from Standard.",
      trackers: "GitHub and Trello from Standard. Jira and Linear from Premium.",
      cost: "Standard: $50 monthly or $500 yearly. 5 members, unlimited projects, 10 GB. Extra member: $8 monthly or $80 yearly.",
    },
  },
  {
    slug: "marker-io",
    name: "Marker.io",
    title: "Marker.io Alternative for Website Feedback — Overmark",
    description:
      "Compare reporter access, website monitoring, session replay and coding agent workflows with a self-hosted feedback widget.",
    lead: "Do you need to monitor pages before anyone reports a bug? Marker.io offers website monitoring. Overmark starts with a visitor’s comment.",
    question: "Would monitoring catch it?",
    example:
      "A working link and an element that looks like a link are different problems. Ask which of those cases Marker.io monitors. Its Team plan includes replay to help investigate a visitor’s report.",
    stay: "If your team relies on monitoring and Jira, keep those costs in mind. Overmark has no monitoring service or native Jira integration.",
    sources: ["https://marker.io/pricing"],
    facts: {
      hosting:
        "Vendor-hosted. Business offers private cloud. A self-hosted edition wasn’t verified.",
      access: "Free reporters without accounts. Unlimited guests on the separate Agency offer.",
      capture: "Screenshots and annotation. Dev tools on Team and Agency.",
      video: "Separate user-recorded video not verified.",
      replay: "Team, Agency and above.",
      agents: "MCP on the main plans. Separate Agency entitlement not verified.",
      trackers: "GitHub and Linear on Starter. Jira on Team and Agency.",
      cost: "Starter: $59 monthly or $39 per month billed annually. 3 members, up to 10 projects. Extra seat: $6 monthly or $4 per month billed annually.",
    },
  },
  {
    slug: "feedbucket",
    name: "Feedbucket",
    title: "Feedbucket Alternative for Client Feedback — Overmark",
    description:
      "Compare agency workflows: client reports, video, project management integrations and signed webhooks. See where screenshots are stored.",
    lead: "Feedbucket Pro lets clients record video and teams send reports to Jira. With Overmark you can build a handoff using signed webhooks.",
    question: "Where does the report go?",
    example:
      "Feedbucket Pro includes Jira, Asana and Trello integrations. A client can submit a report in the widget without a project management account. Webhook export starts on Business.",
    stay: "For an agency with two people managing dozens of projects, Feedbucket Pro already covers unlimited projects and client reporters. Consider the work of hosting a replacement and wiring it to your tracker.",
    sources: ["https://feedbucket.app/pricing"],
    facts: {
      hosting: "Vendor-hosted.",
      access: "Unlimited client reporters. Submit and comment in the widget without accounts.",
      capture: "Screenshots and annotation from Pro. Console logs from Business.",
      video: "Video from Pro.",
      replay: "Not verified.",
      agents: "MCP Connector from Pro.",
      trackers: "Jira, Asana and Trello from Pro. Webhook export from Business.",
      cost: "Pro: $49 monthly or $470 yearly. 2 members, unlimited projects. Business: $89 monthly or $864 yearly for 25 members.",
    },
  },
  {
    slug: "userback",
    name: "Userback",
    title: "Open-Source Userback Alternative — Overmark",
    description:
      "Compare feedback availability, session replay and agent access. Decide whether to use a hosted suite or operate your own inbox.",
    lead: "Will the report still be there next sprint? Userback’s free plan lists seven days of feedback availability. With Overmark you manage your own database and backups.",
    question: "Can you revisit it in two weeks?",
    example:
      "Seven days is an availability window, not a cap on submissions. If a client returns after that window, Userback lists unlimited feedback availability from Team. Business adds replay to reports.",
    stay: "If you need feedback insights or replay alongside the report, Userback Business includes both. For a short review with two seats, its free hosted option may save you a server.",
    sources: ["https://userback.io/pricing/", "https://userback.io/"],
    facts: {
      hosting: "Vendor-hosted.",
      access: "Unlimited reporters on the compared plans. Login rules not verified.",
      capture: "Screenshots and annotation. Logs from Business.",
      video: "Video advertised. Tier not verified.",
      replay: "Replay with feedback from Business.",
      agents: "MCP from Team.",
      trackers:
        "Zapier from Team. Project management integrations from Business. REST and webhooks from Business Plus.",
      cost: "Free Forever: $0, 2 seats, 2 sites. Team: $49 monthly or $39 per month billed annually for 5 seats and 5 sites.",
    },
  },
  {
    slug: "pastel",
    partial: true,
    name: "Pastel",
    title: "Pastel Alternative for Website Reviews — Overmark",
    description:
      "Compare shared review canvases with comments pinned to a live site. See how the tools differ on reviewer access, version history, deployment and pricing.",
    lead: "Do you want clients to review a shared canvas or comment directly on your website? Pastel counts canvases. Overmark uses projects with allowed domains.",
    question: "Which version did the client review?",
    example:
      "Pastel lists unlimited versions, views and comments. That matters if a reviewer wants to compare yesterday’s headline with today’s change. Overmark tries to find the element on the current page and keeps the original screenshot if attached.",
    stay: "Keep Pastel if your handoff depends on reviewing multiple versions or video files. A canvas isn’t equivalent to an Overmark project, so comparing their counts alone can mislead.",
    sources: ["https://usepastel.com/plans", "https://usepastel.com/"],
    facts: {
      hosting: "Hosted review canvases.",
      access: "Unlimited reviewers without accounts.",
      capture: "Screenshot attachments. Automatic capture not verified.",
      video: "Video review and storage. Screen recording not verified.",
      replay: "Not verified.",
      agents: "MCP not verified.",
      trackers: "CSV from Free. Jira, Trello, Asana and webhook export from Team.",
      cost: "Free: $0, 1 user, 1 canvas. Pro: $35 monthly or $350 yearly for 2 users and 3 canvases.",
    },
  },
  {
    slug: "ruttl",
    partial: true,
    name: "Ruttl",
    title: "Self-Hosted Ruttl Alternative — Overmark",
    description:
      "Compare project limits and video comments with a website feedback workflow on your server. Review recording, guest access and MCP options.",
    lead: "A video comment can show the difference between hovering and tapping. Ruttl supports screen recordings. Overmark records where a reviewer clicked, without a video.",
    question: "Does the tap need a demonstration?",
    example:
      "A Ruttl reviewer can use a video comment to show a tap that did nothing. If the report needs to go straight to a tracker, Ruttl lists Jira and Trello on Basic.",
    stay: "Ruttl’s paid plans include unlimited projects and pages. Multiply the per-user price by your team size, especially if you also need recordings. Ask about Basic seats before planning a rollout: the card and table disagree.",
    sources: [
      "https://www.ruttl.com/pricing",
      "https://www.ruttl.com/mcp",
      "https://www.ruttl.com/website-feedback-tool",
    ],
    facts: {
      hosting: "Vendor-hosted.",
      access: "Unlimited guests on paid plans. Basic guest allowance not verified.",
      capture: "Automatic screenshots not verified.",
      video: "Screen recordings and video comments.",
      replay: "Not verified.",
      agents: "MCP advertised. Eligible plans not verified.",
      trackers: "Jira, Trello and Asana from Basic. ClickUp on paid plans.",
      cost: "Basic: free, 1 project, 5 pages, 1 GB. Pro: $18 per user per month billed monthly, unlimited projects and pages, 50 GB. Annual price not verified.",
    },
  },
  {
    slug: "usersnap",
    name: "Usersnap",
    title: "Usersnap Alternative for Website Bugs — Overmark",
    description:
      "Compare guest portals and two-way issue sync with a focused website bug inbox. Review hosting, page-view limits and webhooks.",
    lead: "Do customers need to vote on a request and track it in a portal? Usersnap lists that on Professional. Overmark keeps the conversation on the page and in the inbox.",
    question: "Can other customers vote on the change?",
    example:
      "“Make this clickable” might be a feature request. Usersnap’s guest portal supports voting and tracking from Professional. In Overmark, reply to the thread, assign it to a teammate and update its status.",
    stay: "If two-way sync with Jira or Azure DevOps matters, weigh that before changing tools. Usersnap Growth also includes unlimited seats. Confirm how page views are counted for the sites you review.",
    sources: ["https://usersnap.com/pricing"],
    facts: {
      hosting: "Vendor-hosted. EU hosting described under Enterprise.",
      access: "Guest portal from Professional. Reporter account and seat rules not verified.",
      capture: "Annotated screenshots and console logs.",
      video: "Video feedback.",
      replay: "Not verified.",
      agents: "MCP for live projects on standard tiers.",
      trackers: "Two-way sync with Jira and Azure DevOps. Webhooks from Premium.",
      cost: "Starter: €49 monthly or €39 per month billed annually. 2 seats, 2 projects. Growth: €129 monthly or €99 per month billed annually, unlimited seats, 10 projects.",
    },
  },
  {
    slug: "openreplay",
    partial: true,
    name: "OpenReplay",
    title: "OpenReplay vs Overmark: Replay or Pinned Feedback?",
    description:
      "Choose between session replay, extension-based video reports and element-pinned website comments. Compare deployment and data capture.",
    lead: "Both products have a self-hosted option. Choose between watching a session in OpenReplay and receiving a comment on an element in Overmark.",
    question: "Do you need the session or the question?",
    example:
      "Session replay can show how someone reached the page before clicking. Spot, a separate Chrome extension, lets a reporter record a bug video with logs. We couldn’t verify self-hosting for Spot.",
    stay: "Keep OpenReplay if you need to investigate sessions without asking a visitor to leave a note. The extension’s sharing links aren’t the same as a guest widget, and the on-premises product and hosted plans have different terms.",
    sources: [
      "https://openreplay.com/pricing/#dedicated",
      "https://openreplay.com/pricing/#serverless",
      "https://openreplay.com/platform/integrations-api/",
      "https://openreplay.com/platform/spot/",
    ],
    facts: {
      hosting: "On-premises Open-Source and Enterprise, managed VM or serverless.",
      access: "Spot link viewers need no account. Other guest rules not verified.",
      capture: "Still screenshot capture not verified.",
      video: "Spot records bug videos with logs.",
      replay: "Session replay is the core workflow.",
      agents: "MCP not verified.",
      trackers: "API, Sentry and Datadog integrations.",
      cost: "Free on-premises Open-Source. Serverless Free: $0, 1,000 sessions per month, 2 users, 1 project and 7 days of retention.",
    },
  },
];
