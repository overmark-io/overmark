import { mark } from "@overmark/shared/brand";
import { signal } from "@overmark/shared/tokens";
export function GET() {
  return new Response(
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="${mark.viewBox}"><style>@media(prefers-color-scheme:dark){.ring{fill:white}}</style><path class="ring" fill-rule="evenodd" d="${mark.ring}"/><path fill="${signal}" d="${mark.pin}"/></svg>`,
    { headers: { "Content-Type": "image/svg+xml" } },
  );
}
