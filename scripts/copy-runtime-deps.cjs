/**
 * Copies the named packages and everything they depend on (as installed, so the versions
 * come from package-lock.json) into <target>/node_modules, keeping npm's layout.
 *
 * The Docker image runs a few things outside the Next.js standalone bundle: the Prisma CLI
 * for migrations at start, the Prisma client with its SQLite driver for prisma/migrate.cjs
 * and the first-start seed, and bcryptjs. Since Prisma 7 the CLI has dependencies of its
 * own, so this gathers them instead of copying folders one by one.
 *
 *   node scripts/copy-runtime-deps.cjs <target> <package>...
 *
 * The Prisma CLI loads Studio and `prisma dev` modules when it starts, so its whole
 * dependency tree is needed even though the image only runs migrations.
 */
const fs = require("fs");
const path = require("path");

const [target, ...roots] = process.argv.slice(2);
if (!target || roots.length === 0) {
  console.error("usage: copy-runtime-deps.cjs <target> <package>...");
  process.exit(2);
}
const ROOT = process.cwd();
const seen = new Set();

// Node's lookup: <dir>/node_modules/<name>, then each parent's, up to the project root.
function resolve(name, fromDir) {
  for (let dir = fromDir; ; dir = path.dirname(dir)) {
    const candidate = path.join(dir, "node_modules", name);
    if (fs.existsSync(path.join(candidate, "package.json"))) return candidate;
    if (dir === ROOT || dir === path.dirname(dir)) return null;
  }
}

function visit(pkgDir) {
  if (seen.has(pkgDir)) return;
  seen.add(pkgDir);
  const pkg = JSON.parse(fs.readFileSync(path.join(pkgDir, "package.json"), "utf8"));
  const deps = { ...pkg.optionalDependencies, ...pkg.dependencies };
  for (const name of Object.keys(deps)) {
    const dir = resolve(name, pkgDir);
    if (dir) visit(dir);
    else if (!(pkg.optionalDependencies && name in pkg.optionalDependencies)) {
      throw new Error(`${pkg.name} needs ${name}, which isn't installed`);
    }
  }
}

for (const name of roots) {
  const dir = resolve(name, ROOT);
  if (!dir) throw new Error(`${name} isn't installed`);
  visit(dir);
}

for (const dir of seen) {
  const dest = path.join(target, path.relative(ROOT, dir));
  // Nested node_modules are copied with their parent package; skip the ones already inside it
  fs.cpSync(dir, dest, { recursive: true, dereference: true, filter: (src) => src === dir || !src.startsWith(path.join(dir, "node_modules") + path.sep) });
}
console.log(`Copied ${seen.size} packages for ${roots.join(", ")}`);
