import {
  mkdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { findPackageJSON } from "node:module";
import { dirname, join } from "node:path";

// The upstream classic builds already expose browser globals. Keep them out of
// the app bundle, and carry the notices along even in a standalone download.
const output = "static/artifacts";
const read = (file: string) => readFileSync(file, "utf8");
function dependency(name: string, from = import.meta.url): string {
  const file = findPackageJSON(name, from);
  if (!file) throw new Error(`Missing ${name}`);
  return realpathSync(file);
}

function write(
  name: string,
  ext: string,
  text: string,
  notices: string[],
): void {
  const { version } = JSON.parse(read(dependency(name))) as { version: string };
  const license = [...new Set(notices)].join("\n");
  if (license.includes("*/")) throw new Error(`Invalid notice: ${name}`);
  writeFileSync(
    join(output, `${name.replace(".js", "")}-${version}.${ext}`),
    `/*! ${name} ${version}\n${license}\n*/\n${text}`,
  );
}

function license(manifest: string): string {
  return read(join(dirname(manifest), "LICENSE"));
}

rmSync(output, { recursive: true, force: true });
mkdirSync(output, { recursive: true });
const chart = dependency("chart.js");
write(
  "chart.js",
  "js",
  read(join(dirname(chart), "dist/chart.umd.min.js")).replace(
    /^\/\/# sourceMappingURL=.*$/m,
    "",
  ),
  [
    read(join(dirname(chart), "LICENSE.md")),
    license(dependency("@kurkle/color", chart)),
  ],
);

const d3 = dependency("d3");
const { dependencies } = JSON.parse(read(d3)) as {
  dependencies: Record<string, string>;
};
const delaunator = dependency("delaunator", dependency("d3-delaunay", d3));
write("d3", "js", read(join(dirname(d3), "dist/d3.min.js")), [
  license(d3),
  ...Object.keys(dependencies).map((name) => license(dependency(name, d3))),
  license(dependency("internmap", dependency("d3-array", d3))),
  license(delaunator),
  license(dependency("robust-predicates", delaunator)),
  // ColorBrewer (d3-scale-chromatic) refers to the Apache 2.0 terms.
  license(dependency("typescript")),
]);

const katex = join(dirname(dependency("katex")), "dist");
write("katex", "js", read(join(katex, "katex.min.js")), [
  license(dependency("katex")),
]);
// All supported browsers use WOFF2. Replace the whole fallback list, not
// just its first URL, so the stylesheet never refers to sibling files.
const css = read(join(katex, "katex.min.css")).replace(
  /src:url\(fonts\/(KaTeX_[\w-]+\.woff2)\)[^;}]+/g,
  (_, font: string) =>
    `src:url(data:font/woff2;base64,${readFileSync(join(katex, "fonts", font)).toString("base64")}) format("woff2")`,
);
if (/url\((?!data:)/i.test(css)) throw new Error("Unembedded KaTeX URL");
const fonts = read(join(import.meta.dirname, "../static/fonts/LICENSE"));
const ofl = fonts.indexOf("This Font Software");
if (ofl < 0) throw new Error("Missing Open Font License");
write("katex", "css", css, [
  license(dependency("katex")),
  "KaTeX fonts: Copyright (c) 2009-2010 Design Science, Inc.\nCopyright (c) 2014-2018 Khan Academy. Reserved font names as embedded.",
  fonts.slice(ofl),
]);
