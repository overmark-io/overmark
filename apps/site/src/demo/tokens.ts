import { motion, palette, shape, WIDGET_MAP, WIDGET_PIN_MAP } from "@overmark/shared/tokens";

const vars = [
  ...Object.entries(palette.light).map(([key, value]) => [
    key.replace(/[A-Z0-9]+/g, (m) => `-${m.toLowerCase()}`),
    value,
  ]),
  ...Object.entries(shape).map(([key, value]) => [`shape-${key}`, value]),
  ...Object.entries(motion),
  ...[...WIDGET_MAP, ...WIDGET_PIN_MAP].map(([key, source]) => [
    `om-${key}`,
    palette.light[source],
  ]),
];
// The product's colours, shape and motion for the demo's surfaces and its pins (#marks).
export const demoStyles = `.product,#marks{${vars.map(([key, value]) => `--${key}:${value}`).join(";")}}`;
