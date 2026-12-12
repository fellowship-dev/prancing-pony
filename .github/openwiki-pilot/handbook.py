"""Exercise an all-documentation cutover in the disposable public checkout."""
import hashlib
import json
import posixpath
import re
import subprocess
from pathlib import Path
from urllib.parse import unquote, urlsplit

LINK = re.compile(r"(?P<start>\]\()(?![<\s])(?P<target>[^)\s]+)(?P<end>[\s)])")
FENCE = re.compile(r"^\s*(`{3,}|~{3,})")

def rewrite_links(text, old, new, routes, root, unresolved):
    fence = None

    def rewrite(match):
        raw = match["target"]
        url = urlsplit(raw)
        if url.scheme or url.netloc or not url.path or url.path.startswith("/"):
            return match[0]
        target = posixpath.normpath(posixpath.join(posixpath.dirname(old), unquote(url.path)))
        if target not in routes and not (root / target).exists():
            unresolved.add((old, raw))
        moved = routes.get(target, target)
        relative = posixpath.relpath(moved, posixpath.dirname(new))
        if url.path.endswith("/"):
            relative += "/"
        relative = relative.replace(" ", "%20")
        suffix = raw[len(url.path):]
        return match["start"] + relative + suffix + match["end"]

    lines = []
    for line in text.splitlines(keepends=True):
        match = FENCE.match(line)
        if match:
            marker = match[1][0]
            fence = None if fence == marker else (fence or marker)
            lines.append(line)
        else:
            lines.append(line if fence else LINK.sub(rewrite, line))
    return "".join(lines)


def git_docs(root):
    paths = subprocess.check_output(["git", "ls-files", "-z"], cwd=root).decode().split("\0")
    return [p for p in paths if Path(p).suffix.lower() == ".md" and not p.endswith("/SKILL.md")]


def digest_files(directory):
    return {p.relative_to(directory).as_posix(): hashlib.sha256(p.read_bytes()).hexdigest()
            for p in directory.rglob("*") if p.is_file() and p.suffix != ".md"}


def run(root, *args):
    subprocess.run(args, cwd=root, check=True)


def exercise_cutover(root, output, tool):
    handbook = "openwiki/handbook"
    originals = git_docs(root)
    routes = {}
    for old in originals:
        relative = old.removeprefix("docs/")
        if relative.endswith("README.md"):
            relative = relative.removesuffix("README.md") + "overview.md"
        if old in {"CONTRIBUTING.md", "SECURITY.md"}:
            relative = relative.lower()
        routes[old] = f"{handbook}/{relative}"
    assert len(routes.values()) == len(set(routes.values())), routes

    run(root, "npm", "install", "--no-audit", "--no-fund")
    run(root, "npm", "run", "build:page")
    baseline_site = digest_files(root / "site")
    assert "index.html" in baseline_site and "app/main.js" in baseline_site

    unresolved = set()
    bodies = {old: (root / old).read_text() for old in originals}
    expected_bodies = {}
    for old, new in routes.items():
        body = bodies[old]
        title = next(line[2:] for line in body.splitlines() if line.startswith("# "))
        metadata = "\n".join((
            "---",
            "type: handbook",
            f"title: {json.dumps(title, ensure_ascii=False)}",
            f"description: {json.dumps('Pony handbook. ' + title, ensure_ascii=False)}",
            "tags: [pony, handbook]",
            "---",
            "",
        ))
        target = root / new
        target.parent.mkdir(parents=True, exist_ok=True)
        expected_bodies[new] = rewrite_links(body, old, new, routes, root, unresolved)
        target.write_text(metadata + expected_bodies[new])

    for old, new in routes.items():
        pointer = posixpath.relpath(new, posixpath.dirname(old) or ".")
        if old == "README.md":
            body = "# The Prancing Pony\n\n[Read the documentation](openwiki/index.md).\n"
        elif old == "SECURITY.md":
            body = ("# Security\n\n[Report a vulnerability privately on GitHub]"
                    "(https://github.com/fellowship-dev/prancing-pony/security/advisories/new).\n")
        else:
            body = ""
        (root / old).write_text(body + f"\n[Read this page in the Pony wiki]({pointer}).\n")

    # Those tests enforce documentation against behavior. Move their input paths
    # rather than dropping assertions as part of the doc migration.
    test_paths = {
        "test/readme.test.mjs": ["README.md", "docs/reference.md"],
        "test/settings.test.mjs": ["docs/settings.md"],
        "test/docker.test.mjs": ["docs/settings.md"],
        "test/claude-plugin.test.mjs": [
            "README.md", "docs/install.md", "docs/claude-code.md", "docs/setup.md", "docs/agents.md",
        ],
        "test/slack-import-handoff.test.mjs": ["docs/slack.md"],
    }
    for filename, old_paths in test_paths.items():
        path = root / filename
        source = path.read_text()
        for old in old_paths:
            for prefix in ("", "../"):
                before = f'"{prefix}{old}"'
                if before in source:
                    source = source.replace(before, f'"{prefix}{routes[old]}"')
                    break
            else:
                raise AssertionError((filename, old))
        if filename == "test/settings.test.mjs":
            source = source.replace('section.startsWith("# Settings\\n")', 'section.includes("\\n# Settings\\n")')
        if filename == "test/claude-plugin.test.mjs":
            source = source.replace('includes("(docs/claude-code.md)")', 'includes("(claude-code.md)")')
        path.write_text(source)

    begin = tool("begin", root=str(root), mode="update")
    assert begin["claimIssueCount"] == 0, begin
    active = {"runId": begin["runId"]}
    assert tool("submit_plan", **active, pages=[])["status"] == "accepted"
    assert tool("next_page", **active)["status"] == "complete"
    assert tool("finish", **active)["status"] == "complete"
    assert "[handbook](handbook/)" in (root / "openwiki/index.md").read_text()

    for new, expected in expected_bodies.items():
        payload = (root / new).read_text()
        assert payload.split("---\n", 2)[2] == expected, new

    probes = {
        "docs/install.md": "Installing pony as one executable",
        "docs/settings.md": "Settings INN_KEY",
        "docs/self-hosting.md": "Hosting an inn on your own machine",
        "docs/reference.md": "Sign-in at the MCP door",
        "CONTRIBUTING.md": "Contributing",
        "SECURITY.md": "Reporting a fault",
    }
    search_results = {}
    for old, query in probes.items():
        page = routes[old]
        result = tool("search", root=str(root), query=query, limit=10)
        matching = next((ref for hit in result["results"] for ref in hit["ref"]
                         if ref.split("#")[0] == page and "#" in ref), None)
        assert matching, (old, result)
        search_results[old] = {"query": query, "matched": matching}
        section = matching.split("#", 1)[1]
        data = tool("read", root=str(root), page=page, sections=[section])
        assert data["sections"][0]["content"], data

    run(root, "npm", "test")
    run(root, "npm", "run", "build:page")
    final_site = digest_files(root / "site")
    assert final_site == baseline_site, (final_site.keys() ^ baseline_site.keys())

    report = {"migrated": routes, "existing_unresolved_relative_links": sorted(unresolved),
              "search": search_results, "bit_identical_site_files": len(final_site),
              "generated_claim_issues_after_migration": begin["claimIssueCount"]}
    (output / "full-cutover.json").write_text(json.dumps(report, indent=2) + "\n")
    run(root, "git", "add", "--", *originals, *test_paths, "openwiki")
    with (output / "prototype.patch").open("wb") as patch:
        subprocess.run(["git", "diff", "--cached", "--binary", "--full-index"], cwd=root, stdout=patch, check=True)
    print(json.dumps({"migrated": len(routes), "site_files": len(final_site),
                      "search_hits": sum(p["matched"] is not None for p in search_results.values()),
                      "search_probes": len(probes)}, indent=2), flush=True)
