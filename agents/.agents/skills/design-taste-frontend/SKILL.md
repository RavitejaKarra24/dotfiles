---
name: design-taste-frontend
description: Anti-slop frontend skill for landing pages, portfolios, and redesigns. The agent reads the brief, infers the right design direction, and ships interfaces that do not look templated. Real design systems when applicable, audit-first on redesigns, strict pre-flight check.
---

# Design Taste Frontend

Optional art-direction specialist for landing pages, portfolios, editorial pages, and requested redesigns. Not a product-dashboard baseline.

## Authority and core workflow

Read [the shared frontend policy](../frontend-design-guidelines/references/scope-and-defaults.md). Explicit user requirements and existing brand/tokens/stack win. `frontend-design-guidelines` supplies engineering quality; do not load overlapping specialists automatically or start a brand interview because `brand.md` is absent. A new interface with no guidance defaults to restrained Claude-like charcoal/warm gray, readable warm text, and sparse accents. A requested visual preset is guidance, not a universal rule.

1. Infer page kind, audience, direction, existing assets, and preserve/overhaul mode from the brief. State a compact design read; ask one question only if a real ambiguity blocks progress.
2. For existing UI, audit first and preserve identity, IA, URLs, content, accessibility, and functionality unless change is approved. Reviews stay read-only.
3. Load only the matching references below. Dials are descriptive tools, not reasons to add motion or novelty. Default unguided motion is static; use purposeful feedback only where justified.
4. Check actual tools/dependencies/assets before using them. Bundled paths are relative to this skill directory. Never invent tools, assets, installed libraries, or test success, and never silently install/download.
5. Essential content is visible in server/static HTML without JavaScript, hydration, observers, or timers. Every animation must honor reduced motion; instant/static feedback is valid.
6. Use the task-relevant preflight items and available project checks. Distinguish static review from runtime verification; disclose pending checks rather than expanding a small task into an exhaustive workflow.

## Targeted reference and section map

Original section numbers and dial names (`DESIGN_VARIANCE`, `MOTION_INTENSITY`, `VISUAL_DENSITY`) are retained so “Section N” references still identify the same material. Resolve them through this map, not through an imaginary monolith. Read whole selected files; none requires a 50KB read.

| Read when | Original sections | Reference |
|---|---|---|
| Interpreting the brief or selecting a foundation | 0–3 | [Brief and foundations](references/brief-and-foundations.md) |
| Choosing typography, color, layout, assets, or copy | 4.1–4.11 | [Visual and content guidance](references/visual-and-content.md) |
| A specific requested/justified animation needs implementation | 5.A–5.D | [Motion patterns](references/motion-patterns.md) |
| Checking accessibility, rendering, themes, or dial meanings | 6–8 | [Engineering and themes](references/engineering-and-themes.md) |
| A requested anti-generic-output review | 9.A–9.G | [Contextual anti-patterns](references/anti-patterns.md) |
| Naming a composition or interaction | 10 | [Pattern vocabulary](references/pattern-vocabulary.md) |
| Any redesign or preservation work | 11.A–11.F | [Redesign protocol](references/redesign.md) |
| Extending the proposed block library or checking scope | 12–13 | [Block contract and scope](references/block-contract-and-scope.md) |
| Final task-relevant acceptance review | 14 | [Preflight](references/preflight.md) |
| Official-system examples, source links, glass approximation | Appendices A–C | [Design-system appendices](references/design-system-appendices.md) |

Aesthetic warnings are contextual review prompts: no blanket font, shape, palette, or gradient bans. Accessibility/visibility requirements remain mandatory. The block-library tree is a proposed contract, not installed assets. Canonical URLs are references, not instructions to perform network setup.
