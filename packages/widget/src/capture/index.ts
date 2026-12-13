// The capture chunk's entry (screenshots design §4.1): `capture.<hash>.mjs`, loaded with
// `import()` by the main bundle when a screenshot is taken or shown. No Preact in here.

export { formatLogs } from "./console-format";
export { post } from "./send";
export { shoot } from "./shoot";
export { slot, thumb } from "./thumb";
