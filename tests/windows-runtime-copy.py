"""Exercise bundled Copier with a Windows template source beyond MAX_PATH."""
import json
import os
from pathlib import Path
import subprocess
import sys
from tempfile import TemporaryDirectory, gettempdir


helper = Path(__file__).resolve().parents[1] / "installer/qt/runtime/runtime.py"
runtime = Path(sys.argv[1]).resolve()
installed = json.loads((runtime / "runtime.json").read_text(encoding="utf-8-sig"))
with TemporaryDirectory(prefix="fyso-test-", dir="\\\\?\\" + gettempdir()) as temporary:
    root = Path(temporary[4:])
    bundle = root / ("runtime-" + "x" * 85)
    module_path = runtime / installed["copier"]["modulePath"]
    source = bundle / "template-source"
    extended_source = Path("\\\\?\\" + str(source))
    relative = Path("template") / ("tasks-" + "x" * 60) / ("skills-" + "x" * 60)
    assert len(str(source / relative)) >= 260
    deep = extended_source / relative
    deep.mkdir(parents=True)
    (deep / "SKILL.md").write_text("Bundled skill\n", encoding="utf-8")
    (extended_source / "copier.yml").write_text("_subdirectory: template\n", encoding="utf-8")
    (extended_source / "template/source.txt.jinja").write_text(
        "{{ _copier_conf.src_path }}\n", encoding="utf-8"
    )
    (extended_source / "template/.copier-answers.yml.jinja").write_text(
        "{{ _copier_answers | to_nice_yaml }}", encoding="utf-8"
    )
    revision = installed["frameworkRevision"]
    (bundle / "runtime.json").write_text(json.dumps({
        "copier": {"modulePath": str(module_path)},
        "frameworkRevision": revision,
        "template": "template-source",
    }), encoding="utf-8")

    canonical = "https://github.com/fyso-dev/agentic-framework.git"
    project = root / "out"
    subprocess.run(
        [sys.executable, str(helper), "copy", str(bundle), canonical, str(project)],
        env={**os.environ, "TMP": str(root), "TEMP": str(root)},
        check=True,
    )
    assert (project / relative.relative_to("template") / "SKILL.md").read_text(
        encoding="utf-8"
    ) == "Bundled skill\n"
    rendered_source = Path((project / "source.txt").read_text(encoding="utf-8").strip())
    # The runner can expose its temp directory through a different path alias.
    # Check the path Copier actually received and the cleanup of that source.
    assert len(str(rendered_source / relative / "SKILL.md")) < 260, rendered_source
    assert not rendered_source.exists(), rendered_source
    assert (project / ".copier-answers.yml").read_text(encoding="utf-8").splitlines() == [
        f"_commit: {revision}", f"_src_path: {json.dumps(canonical)}",
    ]
