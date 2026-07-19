# Enabling the release workflow

`build/release-workflow.yml` is the GitHub Actions workflow that, on every `v*` tag,
runs the browser test suites, builds the bundle and the plugin, packages the zip,
computes its checksum and updates `manifest.json`.

It is not at `.github/workflows/` in this commit because the token used to push lacked
the `workflow` OAuth scope — GitHub rejects such a push outright. To enable it:

```bash
gh auth refresh -s workflow          # one-time, opens a browser
mkdir -p .github/workflows
git mv build/release-workflow.yml .github/workflows/release.yml
git commit -m "ci: enable release workflow"
git push
```

Then cut a release with:

```bash
git tag v0.1.8 && git push origin v0.1.8
```
