"""A tiny offline pytest stand-in that actually imports and runs the named cases."""
import importlib.util
import sys
import traceback
import xml.etree.ElementTree as xml
from pathlib import Path


def run():
    arguments = sys.argv[1:]
    report = next(value.split("=", 1)[1] for value in arguments if value.startswith("--junitxml="))
    arguments = [value for value in arguments if not value.startswith("-")]
    paths = [Path(value) for value in arguments if value.endswith(".py")]
    if not paths:
        paths = sorted(Path("tests").glob("test_*.py"))
    suite = xml.Element("testsuite", name="pytest")
    counts = {"tests": 0, "failures": 0, "errors": 0}
    for source in paths:
        spec = importlib.util.spec_from_file_location(source.stem, source)
        module = importlib.util.module_from_spec(spec)
        try:
            spec.loader.exec_module(module)
        except Exception:
            case = xml.SubElement(suite, "testcase", classname=source.stem, name="collection")
            xml.SubElement(case, "error").text = traceback.format_exc()
            counts["tests"] += 1
            counts["errors"] += 1
            continue
        for name, case_function in vars(module).items():
            if not name.startswith("test_") or not callable(case_function):
                continue
            case = xml.SubElement(suite, "testcase", classname=source.stem, name=name)
            counts["tests"] += 1
            try:
                case_function()
            except Exception as error:
                # Pytest's call phase reports exceptions as failed cases, including missing imports.
                message = type(error).__name__ + ": " + str(error)
                xml.SubElement(case, "failure", message=message).text = traceback.format_exc()
                counts["failures"] += 1
    suite.attrib.update({name: str(count) for name, count in counts.items()})
    # Pytest leaves its cache in the project, with a .gitignore of its own.
    cache = Path(".pytest_cache")
    (cache / "v" / "cache").mkdir(parents=True, exist_ok=True)
    (cache / ".gitignore").write_text("# Created by pytest automatically.\n*\n", encoding="utf-8")
    (cache / "v" / "cache" / "nodeids").write_text("[]", encoding="utf-8")
    Path(report).parent.mkdir(parents=True, exist_ok=True)
    xml.ElementTree(suite).write(report, encoding="utf-8")
    return int(bool(counts["failures"] or counts["errors"]))


if __name__ == "__main__":
    sys.exit(run())
