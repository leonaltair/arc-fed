#!/usr/bin/env python3
"""Offline structural checks for .github/workflows — no third-party deps.

actionlint (see .github/workflows/lint.yml) is the real linter, but it needs
network access to install. This script works offline and only understands the
YAML subset used in this repo, so it is a fast pre-push sanity check:

  * duplicate keys in any mapping
  * `uses: ./.github/workflows/x.yml` pointing at a missing file
  * `with:` keys that don't match the callee's `workflow_call` inputs
  * required `workflow_call` inputs that are not passed
  * `needs:` referencing an undefined job
  * `needs.<job>` referenced by a job that doesn't list it in `needs`
  * `workflow_call` outputs wired to a job/output that doesn't exist
  * `${{ inputs.x }}` referencing an undeclared input

Exit code 1 when anything is wrong.
"""

from __future__ import annotations

import glob
import os
import re
import sys

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
WF_DIR = os.path.join(ROOT, ".github", "workflows")

KEY_RE = re.compile(r"^([A-Za-z0-9_.\-/]+):(?:\s+(.*))?$")
INPUTS_RE = re.compile(r"(?<!event\.)\binputs\.([A-Za-z0-9_]+)")
NEEDS_RE = re.compile(r"\bneeds\.([A-Za-z0-9_-]+)")
LOCAL_WF_RE = re.compile(r"^\./\.github/workflows/([A-Za-z0-9_.\-/]+)$")
LOCAL_ACT_RE = re.compile(r"^\./\.github/actions/([A-Za-z0-9_.\-/]+)$")


class YamlError(Exception):
    pass


def _indent_of(line: str) -> int:
    return len(line) - len(line.lstrip(" "))


def _is_block_scalar(value: str) -> bool:
    return bool(re.match(r"^[|>][+-]?$", value.strip()))


def _scalar(value: str):
    """Turn a plain or flow value into a str, or a list for `[a, b]`."""
    text = value.strip()
    if text.startswith("[") and text.endswith("]"):
        inner = text[1:-1].strip()
        if not inner:
            return []
        return [item.strip().strip("'\"") for item in inner.split(",")]
    return value


def parse_yaml(path: str):
    """Parse the small YAML subset this repo uses into dict/list/str."""
    with open(path, encoding="utf-8") as fh:
        lines = fh.read().split("\n")

    def parse_block(start: int, indent: int):
        """Parse lines from `start` whose indentation is exactly `indent`."""
        node = None
        i = start
        while i < len(lines):
            raw = lines[i]
            if not raw.strip() or raw.strip().startswith("#"):
                i += 1
                continue
            cur = _indent_of(raw)
            if cur < indent:
                break
            if cur > indent:
                raise YamlError(
                    f"{path}:{i + 1}: unexpected indentation ({cur} > {indent})"
                )
            body = raw.strip()

            if body.startswith("-"):
                if node is None:
                    node = []
                if not isinstance(node, list):
                    raise YamlError(f"{path}:{i + 1}: sequence item inside a mapping")
                rest = body[1:].strip()
                item_indent = cur + 2
                m = KEY_RE.match(rest)
                if m:
                    item = {}
                    node.append(item)
                    i = _parse_key(item, m, i, item_indent, indent)
                    # keys that belong to the same sequence item follow at item_indent
                    j = i
                    while j < len(lines) and (
                        not lines[j].strip() or lines[j].strip().startswith("#")
                    ):
                        j += 1
                    if j < len(lines) and _indent_of(lines[j]) == item_indent:
                        sibling, i = parse_block(j, item_indent)
                        for key, val in (sibling or {}).items():
                            if key in item:
                                raise YamlError(
                                    f"{path}:{j + 1}: duplicate key {key!r}"
                                )
                            item[key] = val
                else:
                    node.append(rest)
                    i += 1
                continue

            m = KEY_RE.match(body)
            if not m:
                raise YamlError(f"{path}:{i + 1}: cannot parse line: {body!r}")
            if node is None:
                node = {}
            if not isinstance(node, dict):
                raise YamlError(f"{path}:{i + 1}: mapping key inside a sequence")
            i = _parse_key(node, m, i, cur, indent)
        return node, i

    def _parse_key(container, m, i, key_indent, block_indent):
        key, value = m.group(1), (m.group(2) or "")
        if value and _is_block_scalar(value):
            # consume the raw block, dedented
            j = i + 1
            body_lines = []
            while j < len(lines):
                if not lines[j].strip():
                    body_lines.append("")
                    j += 1
                    continue
                if _indent_of(lines[j]) <= key_indent:
                    break
                body_lines.append(lines[j])
                j += 1
            non_empty = [ln for ln in body_lines if ln.strip()]
            cut = min((_indent_of(ln) for ln in non_empty), default=0)
            text = "\n".join(ln[cut:] if ln.strip() else "" for ln in body_lines)
            container[key] = text
            return j
        if value:
            if key in container:
                raise YamlError(f"{_cur_path}:{i + 1}: duplicate key {key!r}")
            container[key] = _scalar(value)
            return i + 1
        # nested container: look ahead for a sequence or mapping
        j = i + 1
        while j < len(lines) and (not lines[j].strip() or lines[j].strip().startswith("#")):
            j += 1
        if j >= len(lines) or _indent_of(lines[j]) <= key_indent:
            container[key] = ""
            return i + 1
        child_indent = _indent_of(lines[j])
        child, j2 = parse_block(j, child_indent)
        if key in container:
            raise YamlError(f"{_cur_path}:{i + 1}: duplicate key {key!r}")
        container[key] = child
        return j2

    global _cur_path
    _cur_path = path
    tree, _ = parse_block(0, 0)
    return tree or {}


def walk_strings(node, skip_keys=()):
    """Yield every scalar value, skipping the given mapping keys (e.g. names)."""
    if isinstance(node, dict):
        for k, v in node.items():
            if k in skip_keys:
                continue
            yield from walk_strings(v, skip_keys)
    elif isinstance(node, list):
        for v in node:
            yield from walk_strings(v, skip_keys)
    elif isinstance(node, str):
        yield node


def workflow_files():
    out = []
    for pattern in ("*.yml", "*.yaml"):
        out.extend(glob.glob(os.path.join(WF_DIR, pattern)))
    return sorted(out)


def as_dict(node):
    return node if isinstance(node, dict) else {}


def declared_inputs(wf):
    on = as_dict(wf.get("on"))
    names = set()
    for trigger in ("workflow_dispatch", "workflow_call", "workflow_run"):
        block = as_dict(on.get(trigger))
        for name in as_dict(block.get("inputs")):
            names.add(name)
    return names


def call_inputs(wf):
    on = as_dict(wf.get("on"))
    return as_dict(as_dict(on.get("workflow_call")).get("inputs"))


def call_outputs(wf):
    on = as_dict(wf.get("on"))
    return as_dict(as_dict(on.get("workflow_call")).get("outputs"))


def main() -> int:
    problems: list[str] = []
    parsed = {}

    for path in workflow_files():
        rel = os.path.relpath(path, ROOT)
        try:
            parsed[path] = parse_yaml(path)
        except YamlError as exc:
            problems.append(str(exc))
        except Exception as exc:  # noqa: BLE001
            problems.append(f"{rel}: parse failure: {exc}")

    for path, wf in parsed.items():
        rel = os.path.relpath(path, ROOT)
        jobs = as_dict(wf.get("jobs"))
        if not jobs:
            problems.append(f"{rel}: no jobs")
            continue

        own_inputs = declared_inputs(wf)
        for text in walk_strings(wf):
            for name in INPUTS_RE.findall(text):
                if name not in own_inputs:
                    problems.append(
                        f"{rel}: references inputs.{name} but declares no such input"
                    )

        for job_name, job in jobs.items():
            job = as_dict(job)
            where = f"{rel}:{job_name}"
            needs = job.get("needs")
            if isinstance(needs, str):
                needs = [needs]
            needs = needs or []
            if not isinstance(needs, list):
                problems.append(f"{where}: 'needs' is not a list")
                needs = []
            for dep in needs:
                if dep not in jobs:
                    problems.append(f"{where}: needs unknown job {dep!r}")

            for text in walk_strings(job, skip_keys=("name", "description")):
                for ref in NEEDS_RE.findall(text):
                    if ref not in needs:
                        problems.append(
                            f"{where}: references needs.{ref} without listing it in needs"
                        )

            uses = job.get("uses")
            if uses:
                if set(job) & {"steps", "runs-on"}:
                    problems.append(f"{where}: a reusable-workflow job cannot have steps/runs-on")
                m = LOCAL_WF_RE.match(uses)
                if m:
                    callee_path = os.path.join(ROOT, ".github", "workflows", m.group(1))
                    if not os.path.exists(callee_path):
                        problems.append(f"{where}: uses missing workflow {m.group(1)!r}")
                        continue
                    callee = parsed.get(callee_path) or parse_yaml(callee_path)
                    allowed = call_inputs(callee)
                    passed = as_dict(job.get("with"))
                    for key, spec in passed.items():
                        if key not in allowed:
                            problems.append(
                                f"{where}: passes with.{key} but callee declares "
                                f"{sorted(allowed)}"
                            )
                    for key, spec in allowed.items():
                        spec = as_dict(spec)
                        if spec.get("required") == "true" and key not in passed:
                            problems.append(
                                f"{where}: missing required with.{key} for {m.group(1)}"
                            )
            else:
                if "runs-on" not in job:
                    problems.append(f"{where}: missing runs-on")
                for step in job.get("steps") or []:
                    step = as_dict(step)
                    step_uses = step.get("uses") or ""
                    ma = LOCAL_ACT_RE.match(step_uses)
                    if ma:
                        act = os.path.join(ROOT, ".github", "actions", ma.group(1), "action.yml")
                        if not os.path.exists(act):
                            problems.append(
                                f"{where}: uses missing local action {step_uses!r}"
                            )

        # workflow_call outputs must point at a real job output
        for name, spec in call_outputs(wf).items():
            value = as_dict(spec).get("value", "")
            m = re.search(r"\bjobs\.([A-Za-z0-9_-]+)\.outputs\.([A-Za-z0-9_-]+)", value)
            if not m:
                problems.append(f"{rel}: workflow_call output {name!r} has no jobs.<id>.outputs ref")
                continue
            job_id, out_id = m.group(1), m.group(2)
            job = as_dict(jobs.get(job_id))
            if not job:
                problems.append(f"{rel}: output {name!r} references unknown job {job_id!r}")
            elif out_id not in as_dict(job.get("outputs")):
                problems.append(
                    f"{rel}: output {name!r} references {job_id}.outputs.{out_id} which is not declared"
                )

    if problems:
        print(f"FAIL: {len(problems)} problem(s)\n")
        for p in problems:
            print(f"  - {p}")
        return 1

    print(f"OK: {len(parsed)} workflow file(s) passed structural checks")
    return 0


_cur_path = ""


if __name__ == "__main__":
    sys.exit(main())
