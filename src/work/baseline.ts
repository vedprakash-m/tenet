import { lstat, mkdir, mkdtemp, readdir, readFile, realpath, rm, rmdir, stat, symlink, unlink, writeFile } from "node:fs/promises";
import { spawnSync } from "node:child_process";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { confine } from "../core/fs.js";
import { git } from "../core/git.js";
import type { Policy } from "../policy/index.js";
import { declaredTags, itemResults } from "../reports/index.js";
import type { TestReport } from "../reports/index.js";
import { parseBundledReport, type TestReportKind } from "../verify/bundle.js";
import { executeCommand } from "../verify/run-checks.js";

export type BaselineRun = { failed: true; failure_id: string } | { failed: false; reason: string };

const testReports: Partial<Record<string, "xml" | "json">> =
  { junit: "xml", ctrf: "json", "go-test-json": "json", "jest-json": "json" };

/** Manifests of ecosystems whose installed packages this cannot yet judge. */
const otherManifests = /^(Pipfile|go\.mod|Cargo\.toml|Gemfile|composer\.json|pom\.xml|build\.gradle(\.kts)?|.*\.(csproj|sln))$/;
const pythonManifest = (name: string) => /^(pyproject\.toml|setup\.py|setup\.cfg|requirements(?:[-_.].*)?\.txt|Pipfile(?:\.lock)?|poetry\.lock|uv\.lock|environment\.ya?ml)$/i.test(path.posix.basename(name)) ||
  /(?:^|\/)requirements\/[^/]+\.txt$/i.test(name);
const pythonRoot = (name: string) => /^(pyproject\.toml|setup\.py|setup\.cfg|requirements(?:[-_.].*)?\.txt)$/i.test(name);
const unsupported = (name: string) => otherManifests.test(name) || name === "environment.yml" || name === "environment.yaml" ||
  name === "conda-lock.yml" || name === "poetry.lock" || name === ".pnp.cjs";
const ecosystem = (name: string) => name === "go.mod" ? "Go" : name === "Cargo.toml" ? "Rust" :
  name === "pom.xml" || /^build\.gradle/.test(name) ? "Java" : /^(environment\.ya?ml|conda-lock\.yml)$/.test(name) ? "conda" :
    name === "poetry.lock" ? "poetry" : name;

function inside(directory: string, target: string): boolean {
  const relative = path.relative(directory, target);
  return !relative.startsWith("..") && !path.isAbsolute(relative);
}

const lockfiles = /^(package-lock\.json|npm-shrinkwrap\.json|yarn\.lock|pnpm-lock\.yaml|pnpm-workspace\.yaml|bun\.lockb?)$/;
const dependencyFields = ["dependencies", "devDependencies", "optionalDependencies", "peerDependencies", "workspaces",
  "overrides", "resolutions", "pnpm", "imports", "bundledDependencies", "bundleDependencies"];

/** What a manifest or lockfile says about dependencies, or null when the file is absent. */
async function dependencyText(filename: string): Promise<string | null> {
  const text = await readFile(filename, "latin1").catch(() => null);
  if (text === null || path.basename(filename) !== "package.json") return text?.replaceAll("\r\n", "\n") ?? null;
  try {
    const parsed = JSON.parse(text) as Record<string, unknown>;
    const said = dependencyFields.map((key) => parsed[key] ?? null);
    return said.some((value) => value !== null) ? JSON.stringify(said) : null;
  } catch { return text; }
}

/**
 * The first manifest or lockfile whose dependencies differ between the checkout and the baseline. The installed
 * packages follow the checkout, so with one changed a failure could come from the change's packages.
 */
async function changedDependencies(cwd: string, checkout: string): Promise<string | null> {
  const listed = (await git(["ls-files", "-z"], { cwd: checkout })) +
    (await git(["ls-files", "-z", "--cached", "--others", "--exclude-standard"], { cwd }));
  const names = new Set(listed.split("\0").filter((name) =>
    path.posix.basename(name) === "package.json" || lockfiles.test(path.posix.basename(name))));
  for (const name of [...names].sort()) {
    if (await dependencyText(path.join(cwd, name)) !== await dependencyText(path.join(checkout, name))) return name;
  }
  return null;
}

async function pythonChanged(cwd: string, checkout: string): Promise<string | null> {
  const listed = (await git(["ls-files", "-z"], { cwd: checkout })) +
    (await git(["ls-files", "-z", "--cached", "--others", "--exclude-standard"], { cwd }));
  const names = [...new Set(listed.split("\0").filter((name) => pythonManifest(name)))].sort();
  for (const name of names) {
    const before = await readFile(path.join(checkout, name), "utf8").then((text) => text.replaceAll("\r\n", "\n"), () => null);
    const after = await readFile(path.join(cwd, name), "utf8").then((text) => text.replaceAll("\r\n", "\n"), () => null);
    if (before !== after) return name;
  }
  return null;
}

type PythonCommand = { executable: string; args: string[]; tail: string; uv?: true };
type PythonEnvironment = { command: PythonCommand; roots: string[]; sites: string[]; executable: string; args: string[] };

function pythonCommand(command: string): PythonCommand | null {
  // uv keeps the project's packages in its .venv, so the check is read as pytest there. uv itself is never started.
  const uv = /^uv\s+run\s+(?:--no-sync\s+)?(\S.*)$/.exec(command.trim());
  if (uv) {
    const inner = pythonCommand(uv[1]!);
    return inner && !/[\\/]/.test(inner.executable) ? { ...inner, uv: true } : null;
  }
  const match = /^(?:"([^"]+)"|([^\s]+))\s+(?:(-3)\s+)?-m\s+pytest(?:\s+(.*))?$/.exec(command.trim());
  if (match && /(?:^|[\\/])(?:python(?:3(?:\.\d+)?)?|py)(?:\.exe)?$/i.test(match[1] ?? match[2] ?? "")) {
    return { executable: match[1] ?? match[2]!, args: match[3] ? [match[3]] : [], tail: match[4] ?? "" };
  }
  const direct = /^(?:"([^"]+)"|([^\s]+))(?:\s+(.*))?$/.exec(command.trim());
  if (direct && /(?:^|[\\/])pytest(?:\.exe)?$/i.test(direct[1] ?? direct[2] ?? "")) {
    return { executable: "pytest", args: [], tail: direct[3] ?? "" };
  }
  return null;
}

function quoted(value: string): string {
  return `"${value.replaceAll('"', '\\"')}"`;
}

async function pythonInterpreter(worktree: string, command: PythonCommand): Promise<{ executable: string; args: string[]; venv?: string } | null> {
  const main = await mainCheckout(worktree);
  const token = command.executable;
  if (token.includes("/") || token.includes("\\")) {
    for (const root of [worktree, main]) {
      const candidate = path.isAbsolute(token) ? token : path.resolve(root, token);
      if (await lstat(candidate).then(() => true, () => false)) {
        const parent = path.dirname(path.dirname(candidate));
        return { executable: candidate, args: command.args,
          ...(await lstat(path.join(parent, "pyvenv.cfg")).then(() => true, () => false) ? { venv: parent } : {}) };
      }
    }
    // The command names one interpreter; another environment does not stand in for it.
    return { executable: path.resolve(worktree, token), args: command.args };
  }
  for (const root of [worktree, main]) {
    const local = executable(path.join(root, ".venv"));
    if (await lstat(local).then(() => true, () => false)) return { executable: local, args: [], venv: path.join(root, ".venv") };
  }
  if (command.uv) return null;
  if (process.env.VIRTUAL_ENV) {
    const local = executable(process.env.VIRTUAL_ENV);
    if (await lstat(local).then(() => true, () => false)) return { executable: local, args: [], venv: process.env.VIRTUAL_ENV };
  }
  return { executable: token === "pytest" ? (process.platform === "win32" ? "python" : "python3") : token, args: command.args };
}

function executable(root: string): string {
  return path.join(root, process.platform === "win32" ? "Scripts" : "bin", process.platform === "win32" ? "python.exe" : "python");
}

function probePython(executable: string, args: string[], venv?: string): { sites: string[]; pytest: boolean } | null {
  const script = "import json,os,site,sys,sysconfig,importlib.util; p=sys.prefix; b=sys.base_prefix; " +
    `v=${venv ? JSON.stringify(venv) : "None"}; c=os.path.join(v,'pyvenv.cfg') if v else None; ` +
    "s=[sysconfig.get_path('purelib'),sysconfig.get_path('platlib')]; system=False\n" +
    "try:\n with open(c,encoding='utf-8') as f: system=any(x.strip().lower().startswith('include-system-site-packages') and x.split('=',1)[1].strip().lower()=='true' for x in f)\n" +
    "except (OSError,TypeError): pass\n" +
    "if v: s=[os.path.join(v,'Lib','site-packages') if os.name=='nt' else os.path.join(v,'lib','python%d.%d'%sys.version_info[:2],'site-packages')]\n" +
    "if not v: s+=site.getsitepackages()\n" +
    "if v and system: s+=site.getsitepackages([b,sys.base_exec_prefix])\n" +
    "s=list(dict.fromkeys(x for x in s if x and os.path.basename(x) in ('site-packages','dist-packages')))\n" +
    "sys.path.extend(s)\n" +
    "print(json.dumps({'sites':s,'pytest':importlib.util.find_spec('pytest') is not None}))";
  const result = spawnSync(executable, [...args, "-I", "-S", "-c", script], { encoding: "utf8", windowsHide: true, timeout: 10_000,
    env: { ...process.env, PYTHONPATH: "", PYTHONNOUSERSITE: "1" } });
  if (result.status !== 0) return null;
  try {
    const parsed = JSON.parse(result.stdout.trim()) as { sites?: string[]; pytest?: boolean };
    return Array.isArray(parsed.sites) && typeof parsed.pytest === "boolean" ? { sites: parsed.sites, pytest: parsed.pytest } : null;
  } catch { return null; }
}

async function projectNames(checkout: string, worktree: string): Promise<Set<string>> {
  const names = new Set<string>();
  for (const root of [checkout, worktree]) {
    for (const base of [root, path.join(root, "src")]) {
      const entries = await readdir(base, { withFileTypes: true }).catch(() => []);
      for (const entry of entries) {
        if (entry.name.startsWith(".") || ["tests", "test", "node_modules"].includes(entry.name)) continue;
        if (entry.isDirectory() || entry.isSymbolicLink()) names.add(entry.name);
        else if (entry.name.endsWith(".py")) names.add(entry.name.slice(0, -3));
      }
    }
    const manifest = await readFile(path.join(root, "pyproject.toml"), "utf8").catch(() => "");
    const project = /^\s*name\s*=\s*["']([^"']+)["']/m.exec(manifest)?.[1];
    if (project) names.add(project.replaceAll("-", "_"));
  }
  return names;
}

async function pythonSites(sites: string[], checkout: string, worktree: string): Promise<{ sites: string[]; paths: string[]; reason?: string }> {
  const roots = [...new Set([await realpath(worktree), await realpath(await mainCheckout(worktree))])];
  const names = await projectNames(checkout, worktree);
  const safe: string[] = [], paths: string[] = [];
  for (const site of sites) {
    const real = await realpath(site).catch(() => null);
    if (!real) continue;
    if (safe.includes(real)) continue;
    safe.push(real);
    const queue = [{ at: real, depth: 0, top: "" }];
    for (let index = 0; index < queue.length; index += 1) {
      const { at, depth, top } = queue[index]!;
      const entries = await readdir(at, { withFileTypes: true }).catch(() => null);
      if (!entries) return { sites: safe, paths, reason: `Python environment ${at} cannot be read` };
      for (const entry of entries) {
        const filename = path.join(at, entry.name);
        if (entry.isSymbolicLink()) {
          const target = await realpath(filename).catch(() => null);
          if (!target || roots.some((root) => inside(root, target))) {
            if (names.has(top || entry.name.replace(/\.py$/, ""))) continue;
            return { sites: safe, paths, reason: `Python dependency ${top || entry.name} links back to the checkout or cannot be resolved` };
          }
          if (depth < 3 && await stat(target).then((item) => item.isDirectory(), () => false)) {
            queue.push({ at: target, depth: depth + 1, top: top || entry.name });
          }
        } else if (depth < 3 && entry.isDirectory() && !entry.name.startsWith(".") && !entry.name.endsWith(".dist-info") &&
          entry.name !== "__pycache__") {
          queue.push({ at: filename, depth: depth + 1, top: top || entry.name });
        } else if (depth === 0 && entry.name.endsWith(".pth")) {
          const text = await readFile(filename, "utf8").catch(() => null);
          if (text === null) return { sites: safe, paths, reason: `Python environment file ${entry.name} cannot be read` };
          for (const line of text.split(/\r?\n/).map((item) => item.trim()).filter(Boolean)) {
            if (line.startsWith("#") || /^import\s/.test(line)) continue;
            const target = await realpath(path.resolve(real, line)).catch(() => null);
            if (!target) continue;
            const root = roots.find((candidate) => inside(candidate, target));
            if (root) {
              // The baseline's own root and src/ stand in for these two; nothing stands in for another folder.
              if (["", "src"].includes(path.relative(root, target))) continue;
              return { sites: safe, paths, reason: `Python environment file ${entry.name} points back into the checkout at ${path.relative(root, target)}, so it cannot stand for the code without the change` };
            }
            if (!paths.includes(target)) paths.push(target);
          }
        }
      }
    }
  }
  return { sites: safe, paths };
}

async function pythonEnvironment(worktree: string, checkout: string, command: PythonCommand): Promise<PythonEnvironment | { reason: string }> {
  const selected = await pythonInterpreter(worktree, command);
  if (!selected) return { reason: "uv's project environment .venv is missing; run `uv sync` in the main checkout before pinning" };
  let probe = probePython(selected.executable, selected.args, selected.venv);
  if (!probe && !selected.venv && !selected.executable.includes("/") && !selected.executable.includes("\\")) {
    const fallback = selected.executable === "python" && process.platform !== "win32" ? "python3" :
      selected.executable === "python3" && process.platform === "win32" ? "python" : undefined;
    if (fallback) { selected.executable = fallback; probe = probePython(fallback, []); }
  }
  if (!probe) return { reason: "the project's Python interpreter is unavailable; install or select it in the project environment" };
  if (!probe.pytest) return { reason: "pytest is not installed in the project's Python environment; install it there before pinning" };
  const safe = await pythonSites(probe.sites, checkout, worktree);
  if (safe.reason) return { reason: safe.reason };
  return { command, executable: selected.executable, args: selected.args, roots: [await realpath(worktree), await realpath(await mainCheckout(worktree))],
    sites: [...safe.sites, ...safe.paths] };
}

/** The project's Python files, without installed packages, as paths with forward slashes. */
async function pythonFiles(root: string): Promise<string[]> {
  const listed = await git(["ls-files", "-z", "--cached", "--others", "--exclude-standard"], { cwd: root });
  return listed.split("\0").filter((name) => name.endsWith(".py") && !/(?:^|\/)(?:site-packages|\.venv|node_modules)\//.test(name));
}

/** Whether the root or `src/` holds this dotted module as Python source. */
function provides(files: readonly string[], module: string): boolean {
  const target = module.replaceAll(".", "/");
  return files.some((file) => ["", "src/"].some((base) => file === `${base}${target}.py` || file.startsWith(`${base}${target}/`)));
}

const normalized = (name: string) => name.toLowerCase().replace(/[-_.]+/g, "-");

/** The names of the distributions this checkout builds, from every manifest it holds. */
async function distributionNames(root: string): Promise<Set<string>> {
  const listed = await git(["ls-files", "-z", "--cached", "--others", "--exclude-standard"], { cwd: root });
  const names = new Set<string>();
  for (const file of listed.split("\0").filter((name) => /(?:^|\/)(?:pyproject\.toml|setup\.cfg|setup\.py)$/.test(name))) {
    const text = await readFile(path.join(root, file), "utf8").catch(() => "");
    for (const match of text.matchAll(/(?:^|[\s(,])name\s*=\s*["']?([A-Za-z0-9][A-Za-z0-9._-]*)/g)) names.add(normalized(match[1]!));
  }
  return names;
}

/**
 * Top-level modules in `sites` that may be a copy of this project, so of the change. `replaced` ones have source at
 * the root or in `src/`, where the baseline's own copy, or its absence, is the answer. For `unplaced` ones the
 * baseline's copy is not where Tenet looks, so importing them proves nothing.
 */
async function projectCopies(sites: readonly string[], checkout: string, worktree: string): Promise<{ replaced: string[]; unplaced: string[] }> {
  const files = [...new Set([...await pythonFiles(checkout), ...await pythonFiles(worktree)])];
  const roots = [await realpath(worktree), await realpath(await mainCheckout(worktree))];
  const own = new Set([...await distributionNames(checkout), ...await distributionNames(worktree)]);
  const replaced = new Set<string>(), unplaced = new Set<string>();
  const add = (name: string) => (provides(files, name) ? replaced : unplaced).add(name);
  for (const site of sites) {
    const entries = await readdir(site).catch(() => []);
    const modules = new Set(entries.filter((name) => !/\.(?:dist-info|egg-info|pth)$/.test(name)).map((name) => name.split(".")[0]!));
    for (const file of files) {
      const parts = file.split("/");
      for (let index = 0; index < parts.length; index += 1) {
        const name = parts[index]!.replace(/\.py$/, "");
        if (!modules.has(name)) continue;
        if (index === 0 || index === 1 && parts[0] === "src") add(name);
        else if (await lstat(path.join(site, ...parts.slice(index))).then(() => true, () => false)) add(name);
      }
    }
    for (const info of entries.filter((name) => name.endsWith(".dist-info"))) {
      const text = (name: string) => readFile(path.join(site, info, name), "utf8").catch(() => "");
      const name = /^Name:\s*(\S+)/mi.exec(await text("METADATA"))?.[1] ?? "";
      let from = "";
      try { from = fileURLToPath(String((JSON.parse(await text("direct_url.json")) as { url?: unknown }).url)); } catch { /* Not installed from a folder. */ }
      const source = from && await realpath(from).catch(() => "");
      if (!own.has(normalized(name)) && !(source && roots.some((root) => inside(root, source)))) continue;
      const listed = (await text("RECORD")).split(/\r?\n/).map((line) => line.split(/[,/\\]/)[0]!.replace(/^"/, ""));
      for (const entry of [...listed, ...(await text("top_level.txt")).split(/\r?\n/)]) {
        const module = entry.split(".")[0]!;
        if (module && !/\.(?:dist-info|data|pth)$/.test(entry) && modules.has(module)) add(module);
      }
    }
  }
  return { replaced: [...replaced], unplaced: [...unplaced] };
}

async function pythonBootstrap(temporary: string, checkout: string, worktree: string, refused: string, environment: PythonEnvironment): Promise<string> {
  const copies = await projectCopies(environment.sites, checkout, worktree);
  const script = path.join(temporary, "python-baseline.py");
  const source = `import importlib.machinery, os, runpy, shutil, sys\n` +
    `roots = ${JSON.stringify(environment.roots)}\n` +
    `sites = ${JSON.stringify(environment.sites)}\n` +
    `checkout = ${JSON.stringify(checkout)}\n` +
    `def inside(root, item):\n try: return os.path.commonpath([os.path.realpath(root), os.path.realpath(item)]) == os.path.realpath(root)\n except ValueError: return False\n` +
    `sys.path[:] = [item for item in sys.path if not any(inside(root, item) for root in roots)]\n` +
    `sys.path.extend(sites)\n` +
    `sys.path.insert(0, checkout)\n` +
    `if os.path.isdir(os.path.join(checkout, 'src')): sys.path.insert(0, os.path.join(checkout, 'src'))\n` +
    `sys.dont_write_bytecode = True\n` +
    `if hasattr(sys, 'pycache_prefix'): sys.pycache_prefix = ${JSON.stringify(path.join(temporary, "pycache"))}\n` +
    `else:\n for root, dirs, files in os.walk(checkout):\n  if '__pycache__' in dirs: shutil.rmtree(os.path.join(root, '__pycache__'), ignore_errors=True)\n` +
    `replaced = set(${JSON.stringify(copies.replaced)})\n` +
    `unplaced = set(${JSON.stringify(copies.unplaced)})\n` +
    `def refuse(fullname, why):\n` +
    ` with open(${JSON.stringify(refused)}, 'a', encoding='utf-8') as note: note.write(fullname + '\\n')\n` +
    ` raise ModuleNotFoundError("No module named '%s' (%s)" % (fullname, why), name=fullname)\n` +
    `def installed(item): return any(inside(site, item) for site in sites)\n` +
    `class Guard:\n def find_spec(self, fullname, path=None, target=None):\n` +
    `  top = fullname.split('.')[0]\n` +
    `  spec = importlib.machinery.PathFinder.find_spec(fullname, path)\n` +
    // An installed copy of the project may be the change's own code: only the baseline's files count for these names.
    `  if spec and (top in replaced or top in unplaced):\n` +
    `   found = ([spec.origin] if spec.origin else []) + list(spec.submodule_search_locations or [])\n` +
    `   if any(installed(item) for item in found):\n` +
    `    spec = importlib.machinery.PathFinder.find_spec(fullname, [item for item in (sys.path if path is None else path) if not installed(item)])\n` +
    `    if not spec:\n` +
    `     if top in replaced: raise ModuleNotFoundError("No module named '%s'" % fullname, name=fullname)\n` +
    `     refuse(fullname, 'only an installed copy of this project has it')\n` +
    `  if spec:\n` +
    `   locations = ([spec.origin] if spec.origin else []) + list(spec.submodule_search_locations or [])\n` +
    // The project's own .venv usually lies inside the checkout; its packages are allowed, links out of it are not.
    `   if any(any(inside(root, item) for root in roots) and not any(inside(site, item) for site in sites) for item in locations):\n` +
    `    refuse(fullname, 'links back to checkout')\n` +
    `  return spec\n` +
    `sys.meta_path.insert(0, Guard())\n` +
    `sys.argv = ['pytest'] + sys.argv[1:]\n` +
    `runpy.run_module('pytest', run_name='__main__', alter_sys=True)\n`;
  await writeFile(script, source);
  return `${quoted(environment.executable)}${environment.args.length ? " " + environment.args.map(quoted).join(" ") : ""} -S ${quoted(script)}${environment.command.tail ? " " + environment.command.tail : ""}`;
}

async function pythonFailure(report: Buffer, checkout: string, worktree: string): Promise<string | null> {
  const files = [...await pythonFiles(checkout), ...await pythonFiles(worktree)];
  const text = report.toString("utf8");
  const missing = /(?:ModuleNotFoundError|ImportError):\s*(?:No module named\s+['"]([^'"]+)['"]|cannot import name\s+['"][^'"]+['"]\s+from\s+['"]([^'"]+)['"])([^<\n]*)/g;
  for (const match of text.matchAll(missing)) {
    const module = match[1] ?? match[2] ?? "";
    // Only source the project itself holds can be missing because of the change.
    if (module && !provides(files, module)) return `Python dependency ${module} could not be imported; install it in the project's environment before pinning`;
  }
  return null;
}

/** A path still to look at: the package it belongs to, and whether it holds packages. */
type Look = { at: string; name: string; modules: boolean; scope?: string };

/**
 * The first installed package that can reach the user's `root` other than through `dependencies`, following
 * every link, also out of the checkout and back. A path that cannot be resolved or read counts as reaching it.
 */
async function leadsBack(dependencies: string, root: string): Promise<string | null> {
  const queue: Look[] = [{ at: dependencies, name: "node_modules", modules: true }];
  const seen = new Set<string>();
  for (let index = 0; index < queue.length; index += 1) {
    const { at, name, modules, scope } = queue[index]!;
    try {
      const real = await realpath(at);
      if (inside(real, root) || inside(root, real) && !inside(dependencies, real)) return name;
      if (seen.has(real) || !(await stat(real)).isDirectory()) continue;
      seen.add(real);
      // A package outside the project also finds packages in the folders above it.
      if (!inside(dependencies, real)) {
        for (let above = path.dirname(real); above !== path.dirname(above); above = path.dirname(above)) {
          const beside = path.join(above, "node_modules");
          if (await lstat(beside).catch(() => null)) queue.push({ at: beside, name: "node_modules", modules: true });
        }
      }
      // Packages first, so that the one named is a package and not an entry of `.bin`.
      const entries = (await readdir(real, { withFileTypes: true }))
        .sort((left, right) => Number(left.name.startsWith(".")) - Number(right.name.startsWith(".")));
      for (const entry of entries) {
        if (!entry.isDirectory() && !entry.isSymbolicLink()) continue;
        const child = path.join(real, entry.name);
        if (modules && !scope && entry.name.startsWith("@")) {
          queue.push({ at: child, name: entry.name, modules: true, scope: entry.name });
        } else {
          queue.push({ at: child, name: modules ? (scope ? `${scope}/` : "") + entry.name : name,
            modules: entry.name === "node_modules" });
        }
      }
    } catch {
      return name;
    }
  }
  return null;
}

/** The repository's main checkout, or `cwd` itself when it has none. */
async function mainCheckout(cwd: string): Promise<string> {
  const [first, ...attributes] = (await git(["worktree", "list", "--porcelain", "-z"], { cwd })).split("\0\0")[0]!.split("\0");
  return first?.startsWith("worktree ") && !attributes.includes("bare") ? path.resolve(first.slice("worktree ".length)) : cwd;
}

/**
 * Lets the clone use the project's installed Node packages, through one link and installing nothing. Returns the
 * link to remove, or why the baseline cannot be trusted with these dependencies. Other ecosystems are not guessed.
 */
async function linkDependencies(worktree: string, checkout: string, pythonChecks = false): Promise<{ link?: string; reason?: string }> {
  const checkoutNames = await readdir(checkout);
  const names = [...new Set([...checkoutNames, ...(await readdir(worktree))])];
  const other = names.find(unsupported);
  if (other) return { reason: `${ecosystem(other)} (${other}) is present, and this ecosystem is not supported for a baseline` };
  const python = names.find(pythonRoot);
  if (python && !pythonChecks && !names.includes("package.json")) {
    return { reason: `${python} is present, and only Node's node_modules are supported for a baseline` };
  }
  const pyprojects = await Promise.all([checkout, worktree].map((root) =>
    readFile(path.join(root, "pyproject.toml"), "utf8").catch(() => "")));
  if (pyprojects.some((pyproject) => /^\s*\[tool\.poetry\]/m.test(pyproject) && !/^\s*\[project\]/m.test(pyproject))) {
    return { reason: "poetry is present, and poetry-only projects are not supported for a baseline" };
  }
  if (pythonChecks && !names.includes("package.json")) return {};
  if (checkoutNames.includes("node_modules")) return {};
  // A linked worktree, such as the runner's, usually has no packages of its own; the main checkout has them.
  const cwd = await lstat(path.join(worktree, "node_modules")).then(() => worktree, () => mainCheckout(worktree));
  // A main checkout that is, or keeps its packages, inside another worktree would hand the change its own baseline.
  const own = await realpath(worktree);
  if (path.relative(own, await realpath(cwd)) !== "") {
    for (const at of [cwd, path.join(cwd, "node_modules")]) {
      const real = await realpath(at).catch(() => null);
      if (real !== null && inside(own, real)) {
        return { reason: `${at === cwd ? "the main checkout" : "the main checkout's node_modules"} leads back into ` +
          "this worktree, so it could carry the change into the baseline" };
      }
    }
  }
  const changed = await changedDependencies(cwd, checkout);
  if (changed) {
    return { reason: `${changed} asks for other dependencies than the code without the change, ` +
      "so the installed packages are not that code's" };
  }
  const modules = path.join(cwd, "node_modules");
  if (!await lstat(modules).catch(() => null)) {
    const manifest = await readFile(path.join(checkout, "package.json"), "utf8").catch(() => "{}");
    let declared = false;
    try {
      const parsed = JSON.parse(manifest) as Record<string, object | undefined>;
      declared = ["dependencies", "devDependencies", "optionalDependencies"]
        .some((key) => Object.keys(parsed[key] ?? {}).length > 0);
    } catch { return { reason: "package.json is not readable" }; }
    return declared ? { reason: "the project's dependencies are not installed" } : {};
  }
  const root = await realpath(cwd);
  const real = await realpath(modules).catch(() => null);
  if (real === null || inside(root, real) && real !== path.join(root, "node_modules")) {
    return { reason: "dependency folder node_modules cannot be shown to be separate from the checkout" };
  }
  const back = await leadsBack(real, root) ?? (cwd === worktree ? null : await leadsBack(real, await realpath(worktree)));
  if (back) {
    return { reason: `dependency ${back} resolves back into the checkout, so it could carry the change into the baseline` };
  }
  const link = path.join(checkout, "node_modules");
  await symlink(real, link, "junction");
  return { link };
}

/**
 * Runs the policy's test checks on a temporary clone of `commit` with only the pinned test files added, and
 * says whether every mapped case was reported failed there. Setup commands are not run, so nothing is
 * installed. The user's checkout, index and branches are not touched, and the clone is always removed.
 * The installed dependencies are shared, not copied: they are meant to be read, but a check could write there.
 */
export async function runBaseline(input: {
  cwd: string; commit: string; policy: Policy; tests: readonly string[]; cases: readonly string[];
}): Promise<BaselineRun> {
  const checks = Object.entries(input.policy.checks ?? {}).filter(([, check]) => testReports[check.report]);
  const pythonChecks = checks.map(([, check]) => pythonCommand(check.run)).filter((item): item is PythonCommand => item !== null);
  if (!input.cases.length) return { failed: false, reason: "no acceptance case is proven by a test" };
  if (!checks.length) return { failed: false, reason: "the policy has no check with a test report" };
  const temporary = await mkdtemp(path.join(tmpdir(), "tenet-baseline-"));
  let link: string | undefined;
  try {
    const checkout = path.join(temporary, "checkout");
    // A clone of its own: nothing is written into the user's repository, not even a worktree entry.
    const quiet = ["-c", `core.hooksPath=${path.join(temporary, "no-hooks")}`, "-c", "filter.lfs.smudge=",
      "-c", "filter.lfs.process=", "-c", "filter.lfs.required=false",
      "-c", "core.autocrlf=false", "-c", "core.safecrlf=false"];
    await git([...quiet, "clone", "--quiet", "--shared", "--no-checkout", path.resolve(input.cwd), checkout],
      { cwd: temporary });
    await git([...quiet, "checkout", "--quiet", "--detach", input.commit], { cwd: checkout });
    for (const name of input.tests) {
      const target = await confine(name, checkout);
      await mkdir(path.dirname(target), { recursive: true });
      await writeFile(target, await readFile(await confine(name, input.cwd)));
    }
    // Committed in the clone only, so that tags are attributed the way the recorder attributes them.
    await git([...quiet, "add", "--force", "--", ...input.tests], { cwd: checkout });
    await git([...quiet, "-c", "user.name=Tenet", "-c", "user.email=tenet@localhost", "-c", "commit.gpgsign=false",
      "commit", "--quiet", "--no-verify", "--allow-empty", "-m", "pinned tests"], { cwd: checkout });
    const unread = checks.find(([, check]) => !pythonCommand(check.run) &&
      /^(?:python(?:3)?|py|pytest|uv)(?:\s|$)/i.test(check.run.trim()));
    if (unread) return { failed: false, reason: `check ${unread[0]} is not a supported Python pytest command for a baseline` };
    const dependencies = await linkDependencies(input.cwd, checkout, pythonChecks.length > 0);
    if (dependencies.reason) return { failed: false, reason: dependencies.reason };
    link = dependencies.link;
    if (pythonChecks.length) {
      const changed = await pythonChanged(input.cwd, checkout);
      if (changed) return { failed: false, reason: `${changed} asks for other dependencies than the code without the change, so the installed packages are not that code's` };
    }
    const reports: TestReport[] = [];
    for (const [name, check] of checks) {
      const pythonCheck = pythonCommand(check.run);
      // Each check has its own interpreter, so one check's environment never stands in for another's.
      const python = pythonCheck ? await pythonEnvironment(input.cwd, checkout, pythonCheck) : undefined;
      if (python && "reason" in python) return { failed: false, reason: `check ${name}: ${python.reason}` };
      const reportPath = await confine(check.report_path ?? `.tenet/reports/${name}.${testReports[check.report]}`, checkout);
      await mkdir(path.dirname(reportPath), { recursive: true });
      await rm(reportPath, { force: true });
      const refused = path.join(temporary, "python-refused.txt");
      await rm(refused, { force: true });
      const command = python ? await pythonBootstrap(temporary, checkout, input.cwd, refused, python) : check.run;
      const result = await executeCommand(command,
        { cwd: checkout, timeoutMs: (check.timeout_minutes ?? 30) * 60_000, ci: false });
      if (result.timedOut) return { failed: false, reason: `check ${name} timed out` };
      const installed = (await readFile(refused, "utf8").catch(() => "")).split(/\r?\n/)[0];
      if (installed) {
        return { failed: false, reason: `check ${name} could import ${installed} only from an installed copy of the project or a link back to the checkout, not from the code without the change; name the project's source folder in pytest's pythonpath setting` };
      }
      if (check.report_from === "stdout") await writeFile(reportPath, result.stdout);
      try {
        const raw = await readFile(reportPath);
        if (pythonCheck) {
          const missing = await pythonFailure(raw, checkout, input.cwd);
          if (missing) return { failed: false, reason: missing };
        }
        const report = await parseBundledReport(check.report as TestReportKind, raw,
          input.policy.specs.id_prefix);
        if (report.inconclusive || report.teardown_failed) {
          return { failed: false, reason: `check ${name} did not finish its run` };
        }
        reports.push(report);
      } catch {
        return { failed: false, reason: `check ${name} left no readable report; its dependencies may be missing` };
      }
    }
    const declared = await declaredTags(input.commit, "HEAD", input.policy.specs.id_prefix, { cwd: checkout });
    return unprovenCase(input.cases, reports, declared) ?? { failed: true, failure_id: input.cases.join(",") };
  } finally {
    // The link goes first and by itself, so that removing the clone can never reach what it points at.
    const unlinked = link === undefined ||
      await unlink(link).catch(() => rmdir(link!)).then(() => true, () => false);
    if (unlinked) await rm(temporary, { recursive: true, force: true, maxRetries: 5 });
  }
}

/**
 * The first case not reported failed, and how to fix its test. A file that cannot load reports no case, so it
 * proves nothing: this is the one place to change if a missing symbol is to count (PRD R-172).
 */
function unprovenCase(
  cases: readonly string[], reports: TestReport[], declared: Awaited<ReturnType<typeof declaredTags>>,
): BaselineRun | null {
  // A name can be reported more than once, in one report (kept as attempts) or in several. One result that is
  // not a failure is enough to prove nothing.
  const notFailed = new Set(reports.flatMap((report) => report.cases)
    .filter((entry) => [entry.status, ...entry.attempts].some((status) => status !== "fail"))
    .map((entry) => entry.full_name));
  for (const item of itemResults(cases.map((id) => ({ id })), reports, declared)) {
    const allFailed = item.result === "failed" && item.coverage === "confirmed" &&
      !item.names.some((name) => notFailed.has(name));
    if (allFailed) continue;
    const found = item.result === "passed" ? "passed" : item.result === "skipped" ? "was skipped" :
      item.result === "no-test" ? "has no tagged test" : "was not reported failed";
    return { failed: false, reason: `${item.id} ${found} on the code without the change. Each case needs a tagged ` +
      "test that runs and fails there; load code that does not exist yet inside the test, not at the top of the file" };
  }
  return null;
}
