import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { cp, mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { pathToFileURL } from "node:url";

export const project = "tenet_python_sample";
export const checkCommand = "python -m pytest --junitxml=.tenet/reports/test.xml";
export const pythonCheck = { setup: ['pip install -e ".[test]"'], run: checkCommand, report: "junit",
  report_from: "file", report_path: ".tenet/reports/test.xml", timeout_minutes: 1 } as const;
export const pyproject = `[build-system]
requires = ["setuptools"]
build-backend = "setuptools.build_meta"
[project]
name = "${project}"
version = "0.1.0"
dependencies = ["example-number==1"]
[project.optional-dependencies]
test = ["pytest"]
`;
export const baselineSource = "def answer():\n    return 2\n";
export const candidateSource = baselineSource.replace("return 2", "return 3");
export const testSource = `from pathlib import Path
import ${project}

if not Path(${project}.__file__).resolve().is_relative_to(Path.cwd().resolve()):
    raise RuntimeError("project import did not come from this checkout")

def test_tenet_AB_1_answer():
    from tenet_sample_dependency import increment
    assert ${project}.answer() == increment(2)
`;

export function python(executable: string, args: string[], cwd: string) {
  const env: NodeJS.ProcessEnv = { ...process.env, PYTHONDONTWRITEBYTECODE: "1" };
  for (const name of ["PYTHONHOME", "PYTHONPATH", "VIRTUAL_ENV", "PYTHONUSERBASE"]) delete env[name];
  const result = spawnSync(executable, args, { cwd, env, encoding: "utf8", windowsHide: true, timeout: 30_000 });
  assert.ifError(result.error);
  return result;
}

export async function pythonEnvironment(root: string, options: {
  pytest?: boolean; dependency?: boolean; editable?: "src" | "flat"; forwardSlashes?: boolean;
} = {}) {
  const venv = path.join(root, ".venv");
  const created = python(process.env.TENET_TEST_PYTHON ?? "python", ["-m", "venv", "--without-pip", venv], root);
  assert.equal(created.status, 0, created.stderr || created.stdout);
  const executable = path.join(venv, process.platform === "win32" ? "Scripts/python.exe" : "bin/python");
  const location = python(executable, ["-c", "import sysconfig; print(sysconfig.get_path('purelib'))"], root);
  assert.equal(location.status, 0, location.stderr);
  const site = location.stdout.trim();
  if (options.pytest !== false) await cp(new URL("./pytest.py", import.meta.url), path.join(site, "pytest.py"));
  if (options.dependency !== false) await writeFile(path.join(site, "tenet_sample_dependency.py"),
    "def increment(value):\n    return value + 1\n");
  let pth: string | undefined;
  if (options.editable) {
    const info = path.join(site, `${project}-0.1.0.dist-info`);
    await mkdir(info);
    const source = options.editable === "src" ? path.join(root, "src") : root;
    const location = options.forwardSlashes ? source.replaceAll("\\", "/") : source;
    pth = path.join(site, `__editable__.${project}-0.1.0.pth`);
    await writeFile(pth, location + "\n");
    await writeFile(path.join(info, "direct_url.json"), JSON.stringify({
      url: pathToFileURL(root).href, dir_info: { editable: true },
    }));
    await writeFile(path.join(info, "METADATA"), `Metadata-Version: 2.1\nName: ${project}\nVersion: 0.1.0\n`);
    await writeFile(path.join(info, "top_level.txt"), project + "\n");
    await writeFile(path.join(info, "RECORD"),
      [path.basename(pth), ...["direct_url.json", "METADATA", "top_level.txt", "RECORD"]
        .map((name) => `${path.basename(info)}/${name}`)].map((name) => `${name},,\n`).join(""));
  }
  return { executable, site, pth };
}

export async function checkEditable(executable: string, cwd: string) {
  const probe = python(executable, ["-c", `import ${project}; print(${project}.__file__)`], cwd);
  assert.equal(probe.status, 0, probe.stderr);
  return probe.stdout.trim();
}
