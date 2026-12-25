import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { readFile, readdir } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { message } from "../core/messages.js";
import { fail } from "../core/output.js";
const publicRegistry = "https://registry.npmjs.org/";
const integrityPattern = /^sha512-[A-Za-z0-9+/]{86}==$/;
function invalid(detail) {
    const words = message("TN-LOCK-INVALID", { detail });
    const finding = { ...fail("TN-LOCK-INVALID", words.message, words.fix), file: "tenet.lock" };
    throw Object.assign(new Error(words.message), {
        code: "TN-LOCK-INVALID",
        finding,
    });
}
function registryUnavailable(packageName, version, detail, command) {
    const cause = /ERR_SSL|TLS|SSL/i.test(detail)
        ? "the TLS or proxy handshake failed"
        : /ETIMEDOUT|timeout/i.test(detail)
            ? "the npm request timed out"
            : /ECONNREFUSED|ENETUNREACH|EAI_AGAIN/i.test(detail)
                ? "the registry could not be reached"
                : /E404|404|not found/i.test(detail)
                    ? "the package is not available on this registry"
                    : "the npm registry request failed";
    const words = message("TN-ENV-REGISTRY", {
        package: packageName,
        version,
        cause,
        command,
    });
    const finding = { ...fail("TN-ENV-REGISTRY", words.message, words.fix), detail };
    throw Object.assign(new Error(words.message), {
        code: "TN-ENV-REGISTRY",
        finding,
    });
}
function validateIntegrity(value, source) {
    if (typeof value !== "string" || !integrityPattern.test(value)) {
        invalid(`${source} did not supply a valid sha512 integrity value.`);
    }
    return value;
}
async function installedPackage() {
    const root = path.resolve(fileURLToPath(new URL("../../", import.meta.url)));
    const source = path.join(root, "package.json");
    let value;
    try {
        value = JSON.parse(await readFile(source, "utf8"));
    }
    catch (error) {
        invalid(`The installed package metadata at ${source} could not be read: ${error.message}`);
    }
    if (typeof value.name !== "string" || !value.name || typeof value.version !== "string" || !value.version) {
        invalid(`The installed package metadata at ${source} is missing a package name or version.`);
    }
    return { package: value.name, version: value.version, root };
}
export async function installedPackageVersion() {
    return (await installedPackage()).version;
}
async function listFiles(root, relative = "") {
    const directory = path.join(root, ...relative.split("/").filter(Boolean));
    const entries = await readdir(directory, { withFileTypes: true }).catch((error) => {
        if (error.code === "ENOENT")
            return [];
        throw error;
    });
    const files = [];
    for (const entry of entries.sort((left, right) => left.name < right.name ? -1 : left.name > right.name ? 1 : 0)) {
        const item = relative ? `${relative}/${entry.name}` : entry.name;
        if (entry.isDirectory())
            files.push(...await listFiles(root, item));
        else if (entry.isFile())
            files.push(item);
    }
    return files;
}
async function localIntegrity(root) {
    const files = new Set(["package.json", "LICENSE", "README.md"]);
    for (const directory of ["dist", "kit", "pkg/migrations", "pkg/conformance", "pkg/hosts"]) {
        for (const item of await listFiles(root, directory))
            files.add(item);
    }
    const hash = createHash("sha512");
    for (const relative of [...files].sort()) {
        let bytes;
        try {
            bytes = await readFile(path.join(root, ...relative.split("/")));
        }
        catch (error) {
            if (error.code === "ENOENT")
                continue;
            throw error;
        }
        hash.update(relative);
        hash.update("\0");
        hash.update(bytes);
    }
    return `sha512-${hash.digest("base64")}`;
}
export async function installedLocalIntegrity() {
    const installed = await installedPackage();
    return localIntegrity(installed.root);
}
export async function runNpmView(args, options) {
    let executable = "npm";
    let prefix = [];
    if (process.platform === "win32") {
        executable = process.execPath;
        const npmExecPath = process.env.npm_execpath;
        if (typeof npmExecPath === "string" && /(?:^|[\\/])npm-cli\.js$/i.test(npmExecPath)) {
            prefix = [npmExecPath];
        }
        else {
            prefix = [path.join(path.dirname(process.execPath), "node_modules", "npm", "bin", "npm-cli.js")];
        }
    }
    const child = spawn(executable, [...prefix, ...args], {
        cwd: options.cwd,
        stdio: ["ignore", "pipe", "pipe"],
        windowsHide: true,
        shell: false,
    });
    let stdout = "";
    let stderr = "";
    child.stdout.setEncoding("utf8").on("data", (chunk) => { stdout += chunk; });
    child.stderr.setEncoding("utf8").on("data", (chunk) => { stderr += chunk; });
    const status = await new Promise((resolve, reject) => {
        child.on("error", reject);
        child.on("close", resolve);
    });
    return { status, stdout, stderr };
}
async function registryIntegrity(packageName, version, cwd, run = runNpmView, command = "init") {
    const args = [
        "view",
        `${packageName}@${version}`,
        "dist.integrity",
        "--json",
        "--registry=" + publicRegistry,
    ];
    const { status, stdout, stderr } = await run(args, { cwd });
    if (status !== 0) {
        if (/E404|404 Not Found|is not in this registry|No match found/i.test(`${stdout}\n${stderr}`))
            return null;
        registryUnavailable(packageName, version, [stderr.trimEnd(), stdout.trimEnd()].filter(Boolean).join("\n") || `npm exited ${String(status)}`, command);
    }
    let value;
    try {
        value = JSON.parse(stdout);
    }
    catch {
        invalid(`The registry response for ${packageName}@${version} was not valid JSON.`);
    }
    return validateIntegrity(value, `The registry response for ${packageName}@${version}`);
}
export function localIntegrityWarning(packageName, version, registry = false) {
    if (registry) {
        const reason = registry === "unchecked" ? "Registry not checked" : "Registry not checked (offline)";
        return `${reason}, so Tenet used local package integrity for ${packageName}@${version}. ` +
            "CI workflows cannot verify it until `tenet upgrade` is run while online.";
    }
    return `${packageName}@${version} is not on the registry, so Tenet used local package integrity. ` +
        "CI workflows cannot verify it until the package is published and re-pinned with `tenet upgrade`.";
}
export async function usesCustomRegistry(cwd, run = runNpmView) {
    const injected = process.env.TENET_TEST_REGISTRY_INTEGRITY !== undefined ||
        process.env.TENET_TEST_REGISTRY_ERROR !== undefined;
    const config = process.env.npm_config_registry ?? process.env.NPM_CONFIG_REGISTRY;
    const configured = config ?? (injected && run === runNpmView ? undefined : await run(["config", "get", "registry"], { cwd }).then(({ status, stdout }) => status === 0 ? stdout.trim() : undefined).catch(() => undefined));
    return Boolean(configured && configured.replace(/\/+$/, "") !== publicRegistry.slice(0, -1));
}
export async function releaseIntegrity(options, dependencies = {}, command = "init") {
    const installed = await installedPackage();
    const environment = options.environment ?? {};
    const packageName = environment.registry?.package ?? installed.package;
    const version = environment.installedVersion ?? installed.version;
    const configured = environment.registry?.releases?.[version]?.integrity;
    const override = process.env.TENET_INSTALL_INTEGRITY;
    if (configured !== undefined) {
        return {
            package: packageName,
            version,
            integrity: validateIntegrity(configured, `Configured registry metadata for ${packageName}@${version}`),
        };
    }
    if (override !== undefined) {
        return {
            package: packageName,
            version,
            integrity: validateIntegrity(override, `TENET_INSTALL_INTEGRITY for ${packageName}@${version}`),
        };
    }
    const local = options.offline === true || version === "0.0.0";
    let registry = null;
    if (!local) {
        const injected = process.env.TENET_TEST_REGISTRY_INTEGRITY;
        const injectedError = process.env.TENET_TEST_REGISTRY_ERROR;
        let supplied;
        try {
            if (injectedError !== undefined)
                throw new Error(injectedError);
            supplied = injected === "not-found"
                ? null
                : injected !== undefined
                    ? injected
                    : dependencies.registry
                        ? await dependencies.registry(packageName, version)
                        : await registryIntegrity(packageName, version, installed.root, dependencies.npmView, command);
        }
        catch (error) {
            if (["TN-LOCK-INVALID", "TN-ENV-REGISTRY"].includes(error.code ?? "")) {
                throw error;
            }
            registryUnavailable(packageName, version, error.message, command);
        }
        registry = supplied === null
            ? null
            : validateIntegrity(supplied, "Injected registry metadata");
    }
    if (registry)
        return { package: packageName, version, integrity: registry };
    return {
        package: packageName,
        version,
        integrity: await localIntegrity(installed.root),
        warning: localIntegrityWarning(packageName, version, options.offline === true),
    };
}
