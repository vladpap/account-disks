# Agent instructions

## Agent skills

### Issue tracker

Issues live as GitHub issues in `vladpap/account-disks` (via the `gh` CLI). See `docs/agents/issue-tracker.md`.

### Triage labels

The five canonical triage roles map 1:1 to their own label strings. See `docs/agents/triage-labels.md`.

### Domain docs

Single-context: one `GLOSSARY.md` and `docs/adr/` at the repo root. See `docs/agents/domain.md`.

## Prototype

- The throwaway Telegram mini-app prototype (variants A/B/C, `?variant=A|B|C`) lives on the `prototype/telegram-mini-app` branch under `prototypes/mini-app/`. See `prototypes/mini-app/README.md` on that branch before changing UI.
- It is a prototype only: the real product must be built with Astryx (`astryx-web-ui`), starting from a template and using its components and tokens — do not promote the prototype to production as is.
