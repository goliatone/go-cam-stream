import { describe, expect, it } from "vitest";
import index from "./ui/index.css?raw";
import layout from "./styles.css?raw";
import shell from "./shell/rail.css?raw";

// The viewer's stylesheets in the order they load: ui/index.css imports the
// tokens and then each component's styles, main.tsx loads styles.css after it,
// and the shell's rail.css comes with the shell. Read together, they cascade as
// they do in the page.
const sheets = import.meta.glob<string>("./ui/*.css", {
  query: "?raw",
  import: "default",
  eager: true,
});
const imports = [...index.matchAll(/@import "\.\/([\w.-]+)";/g)].map(
  ([, file]) => `./ui/${file}`,
);
const css = [...imports.map((file) => sheets[file] ?? ""), layout, shell].join("\n");

// The contrast audit of the viewer's tokens in both themes, at WCAG 2.2 AA: 4.5:1
// for text, and 3:1 for icons that identify a control and for focus rings. What
// sits on the video is checked over a white frame, the worst case for its light
// text and icons. A pill's mark takes its text colour on the page; on the video
// and on a rail row's thumbnail each mark is checked as a graphic.
// The tokens are in ui/tokens.css; the share and conversation pages keep their
// own copies, audited with their own values.
const TEXT = 4.5;
const GRAPHIC = 3;

type RGBA = readonly [number, number, number, number];
type Declaration = readonly [property: string, value: string];
/** A style rule, with the at-rules around it, such as `@container (…)`. */
type Rule = { at: string; selector: string; declarations: Declaration[] };

/** One space between words, and none inside parentheses. */
const squash = (text: string) =>
  text.replace(/\s+/g, " ").replace(/\( /g, "(").replace(/ \)/g, ")").trim();

function parseDeclarations(body: string): Declaration[] {
  const declarations: Declaration[] = [];
  for (const part of body.split(";")) {
    const match = /^\s*([\w-]+)\s*:([\s\S]*)$/.exec(part);
    if (!match) continue;
    const name = match[1]!;
    declarations.push([
      name.startsWith("--") ? name : name.toLowerCase(),
      squash(match[2]!),
    ]);
  }
  return declarations;
}

/** Every style rule. The stylesheet nests rules only in at-rules. */
function parseRules(text: string): Rule[] {
  const rules: Rule[] = [];
  const open: string[] = [];
  let start = 0;
  for (let i = 0; i < text.length; i++) {
    if (text[i] === "{") {
      open.push(squash(text.slice(start, i)));
      start = i + 1;
    } else if (text[i] === "}") {
      const head = open.pop() ?? "";
      if (!head.startsWith("@"))
        rules.push({
          at: open.join(" "),
          selector: head,
          declarations: parseDeclarations(text.slice(start, i)),
        });
      start = i + 1;
    }
  }
  return rules;
}

/** Splits at commas, spaces or combinators outside brackets and parentheses. */
function splitTop(text: string, at: RegExp) {
  const parts: string[] = [];
  let depth = 0;
  let part = "";
  for (const c of text) {
    if ("([".includes(c)) depth++;
    if (")]".includes(c)) depth--;
    if (depth === 0 && at.test(c)) {
      parts.push(part);
      part = "";
    } else part += c;
  }
  parts.push(part);
  return parts.map((one) => one.trim()).filter(Boolean);
}
/** What each selector in a list styles, such as `.b:hover` in `.a > .b:hover`. */
const subjects = (selector: string) =>
  splitTop(selector, /,/).map((one) => splitTop(one, /[\s>+~]/).at(-1)!);

const stripComments = (text: string) => text.replace(/\/\*[\s\S]*?\*\//g, "");
const source = stripComments(css);
const rules = parseRules(source);
/** The rules of the shared components: every stylesheet index.css imports but the tokens. */
const components = imports
  .filter((file) => file !== "./ui/tokens.css")
  .flatMap((file) => parseRules(stripComments(sheets[file] ?? "")));
/** The top-level rule, or the one inside `at`, with exactly this selector. */
const rule = (selector: string, at = "") =>
  rules.find((r) => r.selector === selector && r.at === at);
/** The value a rule gives a property, the last if it repeats. */
const get = (r: Rule | undefined, property: string) =>
  r?.declarations.filter(([name]) => name === property).at(-1)?.[1];

// The tokens are the first `:root` rule, in tokens.css. The dialog backdrop's token is set on
// `::backdrop`, which inherits no custom properties in older browsers. When the
// system prefers dark, a `:root` rule in this media query replaces page tokens,
// and where the pointer is coarse another one raises the control heights.
const DARK = "@media (prefers-color-scheme: dark)";
const COARSE = "@media (pointer: coarse)";
const tokenRule = rule(":root");
const backdropRule = rule("::backdrop");
const darkRule = rule(":root", DARK);
const coarseRule = rule(":root", COARSE);
const TOKEN_RULES = [tokenRule, backdropRule, darkRule, coarseRule];
type Tokens = ReadonlyMap<string, string>;
const light: Tokens = new Map(
  [tokenRule, backdropRule].flatMap((r) => r?.declarations ?? []),
);
const dark: Tokens = new Map([...light, ...(darkRule?.declarations ?? [])]);
const coarse: Tokens = new Map([...light, ...(coarseRule?.declarations ?? [])]);
const THEMES = [
  ["light", light],
  ["dark", dark],
] as const;
const styled = rules.filter((r) => !TOKEN_RULES.includes(r));
/** A value with each token replaced by its definition, the light one by default. */
const resolve = (value: string, tokens: Tokens = light) =>
  value.replace(/var\((--[\w-]+)\)/g, (_, name: string) => tokens.get(name) ?? "");

function parse(value: string): RGBA {
  const hex = /^#([0-9a-f]{3,4}|[0-9a-f]{6}|[0-9a-f]{8})$/i.exec(value)?.[1];
  if (hex) {
    const [r, g, b, a = 255] = (hex.length < 6 ? hex.replace(/./g, "$&$&") : hex)
      .match(/../g)!
      .map((pair) => parseInt(pair, 16));
    return [r!, g!, b!, a / 255];
  }
  const rgb =
    /^rgba?\(([\d.]+)[ ,]+([\d.]+)[ ,]+([\d.]+)(?: ?[/,] ?([\d.]+)(%?))?\)$/.exec(
      value,
    );
  if (!rgb) throw new Error(`Not a colour: ${value}`);
  const alpha = rgb[4] === undefined ? 1 : Number(rgb[4]) / (rgb[5] ? 100 : 1);
  return [Number(rgb[1]), Number(rgb[2]), Number(rgb[3]), alpha];
}
/** A token's colour in a theme. */
function colour(theme: Tokens, name: string): RGBA {
  const value = theme.get(name);
  if (value === undefined) throw new Error(`No token ${name}`);
  return parse(value);
}
/** Paints `top` over an opaque `bottom`. */
const over = ([r, g, b, a]: RGBA, [R, G, B]: RGBA): RGBA => [
  r * a + R * (1 - a),
  g * a + G * (1 - a),
  b * a + B * (1 - a),
  1,
];
const channel = (v: number) =>
  v / 255 <= 0.04045 ? v / 255 / 12.92 : ((v / 255 + 0.055) / 1.055) ** 2.4;
const luminance = ([r, g, b]: RGBA) =>
  0.2126 * channel(r) + 0.7152 * channel(g) + 0.0722 * channel(b);
function contrast(foreground: RGBA, background: RGBA) {
  const a = luminance(over(foreground, background));
  const b = luminance(background);
  return (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05);
}

const WHITE_FRAME: RGBA = [255, 255, 255, 1];
// Rails and side panels, cards and dialogs, raised controls, wells and fields,
// and the fills of callouts.
const PAGE = [
  "--bg",
  "--panel",
  "--surface",
  "--raised",
  "--sunken",
  "--field",
  "--accent-soft",
  "--busy-soft",
  "--danger-soft",
];
type Pair = [what: string, colour: string, background: RGBA, needs: number];
/** What is drawn, its colour, what it is drawn on and the ratio it needs. */
function pairs(theme: Tokens): Pair[] {
  const token = (name: string) => colour(theme, name);
  /** The named layers painted in order over an opaque base. */
  const on = (base: RGBA | string, ...layers: string[]): RGBA =>
    layers.reduce<RGBA>(
      (below, layer) => over(token(layer), below),
      typeof base === "string" ? token(base) : base,
    );
  return [
    ...PAGE.flatMap((bg): Pair[] => [
      [`Text on ${bg}`, "--text", token(bg), TEXT],
      [`Muted text and top bar icons on ${bg}`, "--text-2", token(bg), TEXT],
      [`Focus ring on ${bg}`, "--focus", token(bg), GRAPHIC],
    ]),
    ["Unplayable camera name", "--text-3", token("--panel"), TEXT],
    // A phone's camera list has no panel of its own.
    ["Unplayable camera name on a phone", "--text-3", token("--bg"), TEXT],
    ["Stale status beside the video", "--busy", token("--bg"), TEXT],
    ["Stale status on a phone", "--busy", token("--surface"), TEXT],
    ["Top bar icon on hover", "--text", token("--raised"), GRAPHIC],
    ["Chosen view in the top bar", "--accent", token("--accent-soft"), GRAPHIC],
    // A thumbnail without a frame, the collapsed rail's only content with its
    // mark, shows the camera icon or the number key in muted text on raised.
    ["Camera icon on a thumbnail", "--text-3", token("--raised"), GRAPHIC],
    ["Copied link notice", "--surface", token("--text"), TEXT],
    // Buttons and fields on the page
    ["Primary button", "--on-accent", token("--accent"), TEXT],
    ["Primary button on hover", "--on-accent", token("--accent-hover"), TEXT],
    ["Secondary or ghost button on hover", "--text", token("--raised"), TEXT],
    ["Danger button and field error", "--danger", token("--surface"), TEXT],
    ["Danger button on hover, and Unavailable", "--danger", token("--danger-soft"), TEXT],
    ["Disabled button or choice", "--text-3", token("--raised"), TEXT],
    ["Disabled field", "--text-3", token("--sunken"), TEXT],
    ["Add Camera", "--accent", token("--panel"), TEXT],
    ["Add Camera on hover", "--accent", token("--sunken"), TEXT],
    ["Verified", "--accent", token("--accent-soft"), TEXT],
    // Fields: a hint, the edge on the field and around it, and an invalid edge.
    // A step to come and a waiting check take the hint's colour and the edge's.
    ["Field hint, a step to come and a check's detail", "--text-3", token("--surface"), TEXT],
    ...(["--field", "--surface", "--bg"] as const).map(
      (bg): Pair => [`Field edge on ${bg}`, "--field-line", token(bg), GRAPHIC],
    ),
    ["Invalid field edge", "--danger", token("--field"), GRAPHIC],
    // Status and setup pills; an idle pill is muted text on raised.
    ["Live", "--live", token("--live-soft"), TEXT],
    ["Reconnecting, and Needs a new check", "--busy", token("--busy-soft"), TEXT],
    // A rail row's status mark sits on a disc of the rail's colour.
    ...(["--live", "--busy", "--danger"] as const).map(
      (mark): Pair => [`Status mark ${mark} on a rail row`, mark, token("--panel"), GRAPHIC],
    ),
    // Adding a camera: the sign-in switch, the steps and the checks
    ["Switch track, off", "--text-2", token("--surface"), GRAPHIC],
    ["Switch track, on, and current step", "--accent", token("--surface"), GRAPHIC],
    ["Switch thumb, on", "--surface", token("--accent"), GRAPHIC],
    ["Done step", "--on-accent", token("--accent"), GRAPHIC],
    ["Running check", "--busy", token("--surface"), GRAPHIC],
    ["Passed check", "--accent", token("--accent-soft"), GRAPHIC],
    ["Failed check", "--danger", token("--danger-soft"), GRAPHIC],
    ["Details, Where do I find these? and the current step", "--accent", token("--surface"), TEXT],
    // A callout's icon on its tone's fill, and a failed check's details on the
    // danger fill.
    ...([
      ["--raised", "--text-2"],
      ["--accent-soft", "--accent"],
      ["--busy-soft", "--busy"],
      ["--danger-soft", "--danger"],
    ] as const).map(([fill, mark]): Pair => [`Callout icon on ${fill}`, mark, token(fill), GRAPHIC]),
    ["Details on a failed check", "--accent", token("--danger-soft"), TEXT],
    ["Refresh icon on hover", "--busy", token("--raised"), GRAPHIC],
    // Buttons on the stage
    ["Primary button on the stage", "--stage", token("--on-stage"), TEXT],
    ["Primary button on hover on the stage", "--stage", token("--on-stage-strong"), TEXT],
    ["Disabled primary button on the stage", "--on-stage-2", token("--stage-hover"), TEXT],
    ["Secondary button on hover on the stage", "--on-stage", token("--stage-hover"), TEXT],
    ["Stage text", "--on-stage", token("--stage"), TEXT],
    ["Muted stage text", "--on-stage-2", token("--stage"), TEXT],
    ["Message icon", "--on-stage-2", token("--stage-raised"), GRAPHIC],
    ["Status pill and callout on the video", "--on-stage", on(WHITE_FRAME, "--glass"), TEXT],
    ["Countdown and callout icon on the video", "--on-stage-2", on(WHITE_FRAME, "--glass"), TEXT],
    ...(["--stage-live", "--stage-busy", "--stage-danger"] as const).map(
      (mark): Pair => [`Status mark ${mark} on the video`, mark, on(WHITE_FRAME, "--glass"), GRAPHIC],
    ),
    // A grid tile's frame may be any picture too.
    ["Frame age on a grid tile", "--on-stage-soft", on(WHITE_FRAME, "--glass"), TEXT],
    ["Cameras button", "--on-stage-strong", on(WHITE_FRAME, "--glass"), TEXT],
    // A message's scrim is weakest at its edge.
    ["Message title", "--on-stage", on(WHITE_FRAME, "--stage-scrim-edge"), TEXT],
    ["Message copy", "--on-stage-2", on(WHITE_FRAME, "--stage-scrim-edge"), TEXT],
    [
      "Secondary button on the stage",
      "--on-stage",
      on(WHITE_FRAME, "--stage-scrim-edge", "--glass-weak"),
      TEXT,
    ],
    // A prompt keeps the frame in view and puts its copy on a backing.
    [
      "Prompt copy",
      "--on-stage-2",
      on(WHITE_FRAME, "--stage-scrim-light-edge", "--stage-scrim"),
      TEXT,
    ],
    ["Hint and tooltip", "--on-stage-strong", on(WHITE_FRAME, "--stage-tip"), TEXT],
    [
      "Toolbar icons",
      "--on-stage-strong",
      on(WHITE_FRAME, "--stage-shade"),
      GRAPHIC,
    ],
    // The white ring between its dark halo.
    ["Focus ring on video", "--on-stage-strong", on(WHITE_FRAME, "--stage-tip"), GRAPHIC],
  ];
}

/** The backings that the pairs over a frame assume, as their rules declare them. */
const BACKINGS: [selector: string, property: string, value: string][] = [
  [
    ".video-stage.has-message::before",
    "background",
    "radial-gradient(ellipse at center, var(--stage-scrim), var(--stage-scrim-edge))",
  ],
  [
    ".video-stage.has-prompt::before",
    "background",
    "radial-gradient(ellipse at center, var(--stage-scrim-light), var(--stage-scrim-light-edge))",
  ],
  [".has-prompt .player-message", "background", "var(--stage-scrim)"],
  [".on-stage", "background", "var(--glass)"],
  [".thumb-age", "background", "var(--glass)"],
  [".overlay-cameras", "background", "var(--glass)"],
  [".callout.on-stage", "background", "var(--glass)"],
  [".stage-secondary", "background", "var(--glass-weak)"],
  [".stage-secondary:hover", "background", "var(--stage-hover)"],
  [".player-hint", "background", "var(--stage-tip)"],
  ["[data-tip]::after", "background", "var(--stage-tip)"],
  [
    ".player-toolbar",
    "background",
    "linear-gradient(to top, var(--stage-shade) 62%, transparent)",
  ],
  [".video-stage :focus-visible", "outline-color", "var(--on-stage-strong)"],
  [".video-stage :focus-visible", "box-shadow", "0 0 0 7px var(--stage-tip)"],
  // The skip link's ring lies on the link's own margin, also where it covers the
  // video in landscape.
  [".skip-link", "box-shadow", "0 0 0 6px var(--surface)"],
];
const BACKGROUND = /^background(?:-color|-image)?$/;
const OUTLINE = /^outline(?:-color)?$/;
/** Every rule that sets each backing, found by what its selector styles. */
const SETTERS: [styles: RegExp, property: RegExp, selectors: string[]][] = [
  [
    /\.(?:video-stage|has-message|has-prompt)(?![\w-]).*::before$/,
    BACKGROUND,
    [".video-stage.has-message::before", ".video-stage.has-prompt::before"],
  ],
  [/\.player-message(?![\w-])/, BACKGROUND, [".has-prompt .player-message"]],
  [/\.on-stage(?![\w-])/, BACKGROUND, [".on-stage", ".callout.on-stage"]],
  [/\.thumb-age(?![\w-])/, BACKGROUND, [".thumb-age"]],
  [/\.overlay-cameras(?![\w-])/, BACKGROUND, [".overlay-cameras"]],
  // A disabled stage button is opaque, so its pair needs no frame.
  [
    /\.stage-secondary(?![\w-])/,
    BACKGROUND,
    [".stage-secondary", ".stage-secondary:hover", ":is(.stage-primary, .stage-secondary):disabled"],
  ],
  [/\.player-hint(?![\w-])/, BACKGROUND, [".player-hint"]],
  [/\[data-tip\].*::after$/, BACKGROUND, ["[data-tip]::after"]],
  [/\.player-toolbar(?![\w-])/, BACKGROUND, [".player-toolbar"]],
  [
    /:focus/,
    OUTLINE,
    // A new screen focuses its heading, as the skip link focuses main.
    [":focus-visible", "main:focus, h1:focus, .player:focus", ".video-stage :focus-visible"],
  ],
  [/:focus/, /^box-shadow$/, [".video-stage :focus-visible"]],
  [/\.skip-link(?![\w-])/, /^box-shadow$/, [".skip-link"]],
];

/** [ids, classes, types] of one selector. `:is()` and `:not()` count as their
    most specific argument, which is all this stylesheet's selectors need. */
function specificity(selector: string): number[] {
  const count = [0, 0, 0];
  const rest = selector.replace(/:(?:is|not)\(([^()]*)\)/g, (_, inner: string) => {
    const best = splitTop(inner, /,/)
      .map(specificity)
      .reduce((a, b) => (outranks(a, b) ? a : b));
    best.forEach((n, i) => (count[i]! += n));
    return "";
  });
  count[0]! += (rest.match(/#[\w-]+/g) ?? []).length;
  count[1]! += (rest.match(/\.[\w-]+|\[[^\]]*\]|(?<!:):[\w-]+/g) ?? []).length;
  count[2]! += (rest.match(/(?:^|[\s>+~])[a-z][\w-]*|::[\w-]+/gi) ?? []).length;
  return count;
}
/** Whether `a` wins over `b` when `a` comes later in the source. */
const outranks = (a: number[], b: number[]) =>
  (a[0]! - b[0]! || a[1]! - b[1]! || a[2]! - b[2]!) >= 0;

/** The parts of a compound selector, such as `.a`, `[b]`, `:hover` and `:not(…)`. */
const PART = /:(?:is|not)\((?:[^()]|\([^()]*\))*\)|::?[\w-]+|\.[\w-]+|\[[^\]]*\]|\*|[a-z][\w-]*/gi;
type Part = string | { is: boolean; of: Part[][] };
const compounds = new Map<string, Part[]>();
/** A compound selector's parts, with the arguments of `:is()` and `:not()` read too. */
function read(compound: string): Part[] {
  let parts = compounds.get(compound);
  if (!parts) {
    const found = compound.match(PART) ?? [];
    if (found.join("") !== compound) throw new Error(`Cannot read ${compound}`);
    parts = found.map((part) => {
      const inner = /^:(is|not)\((.*)\)$/.exec(part);
      return inner ? { is: inner[1] === "is", of: splitTop(inner[2]!, /,/).map(read) } : part;
    });
    compounds.set(compound, parts);
  }
  return parts;
}
/** Whether a compound selector matches an element, given as the simple
    selectors it matches, such as `button`, `.btn` and `:hover`. */
const matches = (parts: Part[], element: ReadonlySet<string>): boolean =>
  parts.every((part) =>
    typeof part === "string"
      ? part === "*" || element.has(part)
      : part.of.some((one) => matches(one, element)) === part.is,
  );
type Setter = { rule: Rule; selector: string; subject: Part[]; weight: number[] };
/** Each selector of the rules that set `property`, in source order. */
const setters = (property: RegExp): Setter[] =>
  rules.flatMap((r) =>
    r.declarations.some(([name]) => property.test(name))
      ? splitTop(r.selector, /,/).map((selector) => ({
          rule: r,
          selector,
          subject: read(splitTop(selector, /[\s>+~]/).at(-1)!),
          weight: specificity(selector),
        }))
      : [],
  );
/** The setter that wins on an element, wherever it sits: any ancestor is taken
    to match. `at` picks the at-rules that apply. */
const cascade = (list: Setter[], element: ReadonlySet<string>, at: (at: string) => boolean) =>
  list.reduce<Setter | undefined>(
    (won, one) =>
      at(one.rule.at) && matches(one.subject, element) && (!won || outranks(one.weight, won.weight))
        ? one
        : won,
    undefined,
  );
/** Every combination of some of `states`, the empty one first. */
const combinations = <T,>(states: readonly T[]): T[][] =>
  states.reduce<T[][]>((all, state) => [...all, ...all.map((some) => [...some, state])], [[]]);

/** Properties whose values can paint a colour. */
const PAINTS =
  /color|background|border|outline|shadow|fill|stroke|caret|accent|column-rule|text-decoration|filter/;
/** The words those values may use besides tokens. None of them names a colour. */
const NOT_COLOURS = new Set([
  ...["none", "transparent", "currentcolor", "inherit", "initial", "unset"],
  ...["important", "solid", "dashed", "dotted", "double", "inset"],
  ...["linear-gradient", "radial-gradient", "ellipse", "circle", "at", "to"],
  ...["top", "right", "bottom", "left", "center"],
  // `color-scheme`
  ...["light", "dark"],
]);
/** A value's words, leaving out tokens, `url(#fragment)`, strings and numbers. */
const words = (value: string) =>
  value
    .replace(/var\(--[\w-]+\)|url\(#[^)]*\)|"[^"]*"|'[^']*'|[+-]?[\d.]+[a-z%]*/gi, " ")
    .toLowerCase()
    .match(/[a-z-]+/g) ?? [];
/** The styled declarations that fail `test`, as `selector { property: value }`. */
const offending = (test: (property: string, value: string) => boolean) =>
  styled.flatMap(({ selector, declarations }) =>
    declarations
      .filter(([property, value]) => test(property, value))
      .map(([property, value]) => `${selector} { ${property}: ${value} }`),
  );

// A control is a square as high as `--control-h`, with a 20 px icon at its
// centre (player.tsx).
const ICON = 20;
// On a phone in landscape the safe-area padding grows to the home indicator's
// inset, 21 px on an iPhone.
const INSET = 21;
/** A length in px: a number, `max(Npx, env(…))` at the inset, or a sum in `calc()`. */
const length = (value: string, tokens: Tokens) => {
  const plain = resolve(value, tokens);
  const max = /^max\(([\d.]+)px, env\([\w-]+\)\)$/.exec(plain);
  if (max) return Math.max(Number(max[1]), INSET);
  const sum = /^calc\((.*)\)$/.exec(plain);
  if (!sum) return parseFloat(plain);
  const [first, ...terms] = sum[1]!.split(" ");
  let total = parseFloat(first!);
  for (let i = 0; i < terms.length; i += 2)
    total += (terms[i] === "-" ? -1 : 1) * parseFloat(terms[i + 1]!);
  return total;
};
const SIDES = ["top", "right", "bottom", "left"];
/** The padding of `selector` at each at-rule that changes it, top first. */
function paddings(selector: string, tokens: Tokens = light) {
  const boxes = new Map<string, number[]>();
  for (const r of rules)
    if (subjects(r.selector).includes(selector))
      for (const [property, value] of r.declarations) {
        if (!property.startsWith("padding")) continue;
        const box = [...(boxes.get(r.at) ?? boxes.get("") ?? [])];
        if (property === "padding") {
          const [top, right = top, bottom = top, left = right] = splitTop(value, /\s/).map(
            (part) => length(part, tokens),
          );
          box.splice(0, 4, top!, right!, bottom!, left!);
        } else {
          const side = SIDES.indexOf(property.slice("padding-".length));
          if (side < 0) throw new Error(`${r.selector} sets ${property}`);
          box[side] = length(value, tokens);
        }
        boxes.set(r.at, box);
      }
  return boxes;
}

describe("viewer styles", () => {
  it("load every stylesheet in ui/ through index.css, which holds only imports", () => {
    expect([...imports].sort()).toEqual(
      Object.keys(sheets)
        .filter((file) => file !== "./ui/index.css")
        .sort(),
    );
    expect(
      index
        .replace(/\/\*[\s\S]*?\*\//g, "")
        .replace(/@import "[^"]+";/g, "")
        .trim(),
    ).toBe("");
  });

  it("take every colour, font and font size from a token", () => {
    const literal =
      /#[0-9a-f]{3,8}\b|\b(?:rgba?|hsla?|hwb|lab|lch|oklab|oklch|color|color-mix|light-dark)\(/i;
    expect(
      offending((_, value) => literal.test(value.replace(/url\(#[^)]*\)/g, ""))),
    ).toEqual([]);
    // Named colours, which a list of every name would miss as CSS grows.
    expect(
      offending(
        (property, value) =>
          PAINTS.test(property) && words(value).some((w) => !NOT_COLOURS.has(w)),
      ),
    ).toEqual([]);
    expect(
      offending(
        (property, value) =>
          /^font-(?:size|family)$/.test(property) &&
          !/^(?:var\(--[\w-]+\)|inherit)$/.test(value),
      ),
    ).toEqual([]);
    // The shorthand may add a weight and a line height, as plain numbers.
    expect(
      offending(
        (property, value) =>
          property === "font" &&
          !/^(?:inherit)?$/.test(
            value.replace(/var\(--[\w-]+\)|(?<![\w.-])[\d.]+(?![\w.%])|\//g, "").trim(),
          ),
      ),
    ).toEqual([]);
  });

  it("define every token the rules use, use every token, and hold only tokens in their rules", () => {
    expect(TOKEN_RULES).not.toContain(undefined);
    expect(
      TOKEN_RULES.flatMap((r) => r?.declarations ?? [])
        .map(([name]) => name)
        .filter((name) => !name.startsWith("--")),
    ).toEqual([]);
    // The dark theme and a coarse pointer only replace tokens, so each has every
    // one. They come after them, or they would lose, and no other rule
    // redefines a token.
    for (const replacing of [darkRule, coarseRule]) {
      expect(replacing?.declarations.filter(([name]) => !light.has(name))).toEqual([]);
      expect(rules.indexOf(replacing!)).toBeGreaterThan(rules.indexOf(tokenRule!));
    }
    expect(
      styled.flatMap((r) =>
        r.declarations
          .filter(([name]) => light.has(name))
          .map(([name]) => `${r.selector} { ${name} }`),
      ),
    ).toEqual([]);
    const used = new Set(
      [...source.matchAll(/var\((--[\w-]+)/g)].map(([, name]) => name!),
    );
    const defined = new Set(
      rules.flatMap((r) => r.declarations.map(([property]) => property)),
    );
    expect([...used].filter((name) => !defined.has(name))).toEqual([]);
    expect([...light.keys()].filter((name) => !used.has(name))).toEqual([]);
  });

  it("let the browser draw its own parts in the page's scheme, and the stage's dark", () => {
    // Without it, a dark page would keep light scrollbars.
    expect(
      rules
        .filter((r) => r.selector === ":root" && !r.at)
        .map((r) => get(r, "color-scheme"))
        .filter(Boolean),
    ).toEqual(["light dark"]);
    expect(get(rule(".video-stage"), "color-scheme")).toBe("dark");
  });

  it("put what sits on the video on the backings its contrast assumes", () => {
    for (const [selector, property, value] of BACKINGS)
      expect(get(rule(selector), property), `${selector} ${property}`).toBe(
        value,
      );
    // No other rule may change them, in any state or at-rule.
    for (const [styles, property, selectors] of SETTERS)
      expect(
        rules
          .filter(
            (r) =>
              subjects(r.selector).some((s) => styles.test(s)) &&
              r.declarations.some(([name]) => property.test(name)),
          )
          .map((r) => r.selector),
        `${styles} ${property}`,
      ).toEqual(selectors);
  });

  it("give components their space, radius, line height and shadow from tokens", () => {
    expect(components.length).toBeGreaterThan(0);
    const TOKENS: [property: RegExp, value: RegExp][] = [
      [/^(?:padding|margin|gap|row-gap|column-gap)(?:-[\w-]+)?$/, /^(?:var\(--space-\d\)|0|auto)$/],
      // A dot is round and a triangle square whatever their size.
      [/^border(?:-[\w-]+)?-radius$/, /^(?:var\(--radius-[\w-]+\)|0|50%)$/],
      [/^line-height$/, /^var\(--lh-[\w-]+\)$/],
      [/^box-shadow$/, /^(?:var\(--shadow\)|none)$/],
    ];
    expect(
      components.flatMap(({ selector, declarations }) =>
        declarations
          .filter(([property, value]) =>
            // The shorthand sets a line height too, so it names one.
            property === "font"
              ? !/\/ var\(--lh-[\w-]+\)/.test(value)
              : TOKENS.some(
                  ([name, ok]) =>
                    name.test(property) && !value.split(" ").every((part) => ok.test(part)),
                ),
          )
          .map(([property, value]) => `${selector} { ${property}: ${value} }`),
      ),
    ).toEqual([]);
  });

  it("tell a pill's tones apart by the shape of its mark, also on the video", () => {
    const mark = (tone: string) =>
      Object.fromEntries(
        rules
          .filter((r) => splitTop(r.selector, /,/).includes(`.tone-${tone}::before`))
          .flatMap((r) => r.declarations),
      );
    // A filled dot, a ring and a triangle; idle shows its words alone.
    expect(mark("live")).toMatchObject({
      content: '""',
      "border-radius": "50%",
      background: "currentColor",
    });
    expect(mark("busy")).toMatchObject({ border: "2px solid", background: "none" });
    expect(mark("danger")["clip-path"]).toMatch(/^polygon\(/);
    expect(mark("idle")).toEqual({});
    // On glass each mark keeps a signal colour, and the glass replaces the
    // tone's fill: no tone fill comes later or outranks it.
    for (const tone of ["live", "busy", "danger"])
      expect(get(rule(`.on-stage.tone-${tone}::before`), "color")).toBe(
        `var(--stage-${tone})`,
      );
    const glass = rules.indexOf(rule(".on-stage")!);
    const fills = rules.filter(
      (r) =>
        subjects(r.selector).some((s) => /\.tone-[\w-]+$/.test(s)) &&
        r.declarations.some(([name]) => BACKGROUND.test(name)),
    );
    expect(fills.map((r) => r.selector)).toEqual([".tone-live", ".tone-busy", ".tone-danger"]);
    for (const fill of fills) {
      expect(rules.indexOf(fill), fill.selector).toBeLessThan(glass);
      expect(outranks(specificity(".on-stage"), specificity(fill.selector))).toBe(true);
    }
  });

  it("give a callout its tone's fill and icon, and on the video glass and stage colours", () => {
    const value = (selector: string, property: string) => get(rule(selector), property);
    const glass = ".callout.on-stage";
    expect(value(glass, "background")).toBe("var(--glass)");
    // Tone, fill, icon on the page and icon on the video, which shows no success.
    const TONES = [
      ["info", "--raised", "--text-2", "--on-stage-2"],
      ["success", "--accent-soft", "--accent", ""],
      ["warning", "--busy-soft", "--busy", "--stage-busy"],
      ["danger", "--danger-soft", "--danger", "--stage-danger"],
    ] as const;
    for (const [tone, fill, mark, stage] of TONES) {
      const page = tone === "info" ? ".callout" : `.callout[data-tone="${tone}"]`;
      expect(value(page, "background"), tone).toBe(`var(${fill})`);
      expect(value(`${page} > svg`, "color"), tone).toBe(`var(${mark})`);
      // Glass replaces each fill, and a stage colour each icon: they come
      // later and weigh at least as much.
      const replaced: [string, string][] = [[glass, page]];
      if (stage) {
        const icon = tone === "info" ? `${glass} > svg` : `.on-stage[data-tone="${tone}"] > svg`;
        expect(value(icon, "color"), tone).toBe(`var(${stage})`);
        replaced.push([icon, `${page} > svg`]);
        if (tone !== "info") replaced.push([icon, `${glass} > svg`]);
      }
      for (const [later, earlier] of replaced) {
        expect(rules.indexOf(rule(later)!), `${later} after ${earlier}`).toBeGreaterThan(rules.indexOf(rule(earlier)!));
        expect(outranks(specificity(later), specificity(earlier)), `${later} over ${earlier}`).toBe(true);
      }
    }
  });

  // A button on the video takes its look from a class no page rule shares. In
  // each state, wherever it sits, the rule that wins each colour uses the
  // stage's tokens alone, and its text colour comes from one of them rather
  // than from the page around it.
  it("give buttons on the stage only the stage's colours, in every state", () => {
    const STAGE = /^--(?:stage|on-stage|glass)/;
    const COLOURS = ([
      ["background", BACKGROUND],
      ["color", /^color$/],
      ["border-color", /^border(?:-color)?$/],
    ] as const).map(([property, sets]) => [property, sets, setters(sets)] as const);
    // The attributes the stage's buttons carry (player.tsx, viewpoint-picker.tsx).
    const carried = ["[data-tip]", "[aria-expanded]", '[aria-expanded="true"]', "[aria-haspopup]"];
    const states = [":hover", ":focus", ":focus-visible", ":disabled", '[aria-disabled="true"]'];
    const wrong = new Set<string>();
    for (const kind of ["primary", "secondary", "ghost"])
      for (const tag of ["button", "a"])
        for (const square of [[], [".btn-icon"]])
          for (const state of combinations(states)) {
            const element = new Set([tag, ".btn", `.stage-${kind}`, ...square, ...carried, ...state]);
            for (const [property, sets, all] of COLOURS) {
              const styling = all.filter((one) => matches(one.subject, element));
              // Each at-rule that applies is checked on its own, over the rules outside any.
              for (const context of new Set(["", ...styling.map((one) => one.rule.at)])) {
                const winner = cascade(styling, element, (at) => !at || at === context);
                const value =
                  winner?.rule.declarations.filter(([name]) => sets.test(name)).at(-1)?.[1] ?? "";
                const tokens = [...value.matchAll(/var\((--[\w-]+)\)/g)].map(([, name]) => name!);
                if ((property === "color" && !tokens.length) || tokens.some((name) => !STAGE.test(name)))
                  wrong.add(
                    `${tag}.btn.stage-${kind}${square.join("")}${state.join("")} ${property}: ` +
                      `${winner?.selector ?? "inherited"} { ${value} }`,
                  );
              }
            }
          }
    expect([...wrong]).toEqual([]);
  });

  it("keep toolbar icons on the solid shade, and focus halos clear of edges and tooltips", () => {
    const solid =
      Number(
        /var\(--stage-shade\) ([\d.]+)%/.exec(
          get(rule(".player-toolbar"), "background") ?? "",
        )?.[1],
      ) / 100;
    const halo = Number(
      /^0 0 0 ([\d.]+)px /.exec(
        get(rule(".video-stage :focus-visible"), "box-shadow") ?? "",
      )?.[1],
    );
    // A coarse pointer raises the controls, and any toolbar padding may meet
    // either height.
    const heights = [light, coarse].map((tokens) => parseFloat(resolve("var(--control-h)", tokens)));
    expect(heights).toEqual([36, 44]);
    for (const [n, tokens] of [light, coarse].entries()) {
      const button = heights[n]!;
      const toolbars = paddings(".player-toolbar", tokens);
      expect(toolbars.size).toBeGreaterThanOrEqual(3);
      for (const [at, [top, right, bottom, left]] of toolbars) {
        const where = `${at || "the toolbar"} at ${button} px`;
        expect(bottom! + (button + ICON) / 2, where).toBeLessThanOrEqual(
          solid * (top! + button + bottom!),
        );
        expect(Math.min(right!, bottom!, left!), where).toBeGreaterThanOrEqual(halo);
      }
    }
    for (const [at, [top, right, , left]] of paddings(".stage-top"))
      expect(Math.min(top!, right!, left!), at || "the stage top").toBeGreaterThanOrEqual(
        halo,
      );
    const tooltipGap = Number(
      /^calc\(100% \+ ([\d.]+)px\)$/.exec(
        get(rule("[data-tip]::after"), "bottom") ?? "",
      )?.[1],
    );
    expect(tooltipGap).toBeGreaterThan(halo);
    // The skip link's margin reaches past its focus ring.
    const ring = rule(":focus-visible");
    const margin = Number(
      /^0 0 0 ([\d.]+)px /.exec(get(rule(".skip-link"), "box-shadow") ?? "")?.[1],
    );
    expect(margin).toBeGreaterThan(
      parseFloat(get(ring, "outline") ?? "") +
        parseFloat(get(ring, "outline-offset") ?? ""),
    );
  });

  it.each(THEMES)("keep AA contrast for text, icons and focus rings in the %s theme", (_, theme) => {
    const list = pairs(theme);
    expect(list.length).toBeGreaterThan(30);
    // The ratio assumes an opaque background.
    expect(list.filter(([, , [, , , a]]) => a !== 1).map(([what]) => what)).toEqual([]);
    const failing = list
      .map(([what, name, background, needs]) => ({
        what,
        ratio: Math.floor(contrast(colour(theme, name), background) * 100) / 100,
        needs,
      }))
      .filter(({ ratio, needs }) => ratio < needs);
    expect(failing).toEqual([]);
  });

  // Pointer target sizes: 36 px controls and 40 px text fields, and 44 px for a finger.
  it("size buttons, choices and fields from the control heights, which a coarse pointer raises", () => {
    expect(
      ["--control-h", "--field-h"].map((name) => [name, light.get(name), coarse.get(name)]),
    ).toEqual([
      ["--control-h", "36px", "44px"],
      ["--field-h", "40px", "44px"],
    ]);
    expect(get(rule(".btn"), "min-height")).toBe("var(--control-h)");
    expect(get(rule(".btn-icon"), "width")).toBe("var(--control-h)");
    expect(get(rule(".check, .switch"), "min-height")).toBe("var(--control-h)");
    // A segment fills the track inside its padding.
    expect(get(rule(".segmented"), "padding")).toBe("var(--space-1)");
    expect(get(rule(".segment"), "min-height")).toBe("calc(var(--control-h) - 2 * var(--space-1))");
    expect(get(rule("select"), "min-height")).toBe("var(--control-h)");
    expect(get(rule(".input"), "min-height")).toBe("var(--field-h)");
  });

  // iOS Safari zooms the page into a form control whose text is under 16 px.
  it("raise text fields and selects to 16 px where the pointer is coarse", () => {
    const size = (r: Rule) =>
      /var\(--fs-[\w-]+\)/.exec(
        r.declarations.filter(([name]) => /^font(?:-size)?$/.test(name)).at(-1)?.[1] ?? "",
      )?.[0] ?? "";
    const fonts = setters(/^font(?:-size)?$/);
    for (const element of [["select"], ["input", ".input"], ["input", ".input", ".mono"]]) {
      const where = element.join("");
      const fine = cascade(fonts, new Set(element), (at) => !at);
      const touch = cascade(fonts, new Set(element), (at) => !at || at === COARSE);
      expect(parseFloat(resolve(size(fine!.rule))), where).toBeLessThan(16);
      expect(parseFloat(resolve(size(touch!.rule))), where).toBeGreaterThanOrEqual(16);
    }
  });
});
