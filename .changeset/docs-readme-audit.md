---
"loreli": patch
---

docs: split consumer and development docs and audit package API references

This update separates consumer-facing documentation from contributor/internal
documentation and refreshes package readmes to match current exported APIs and
runtime behavior.

- Keep root README focused on installing, configuring, and operating Loreli
- Add `packages/README.md` as the canonical development and internals guide
- Add missing `packages/context/README.md` API docs
- Include package READMEs in the published npm tarball
- Fix stale README details across workflow packages (reactor handlers, provider
  values, API signatures, and examples)
