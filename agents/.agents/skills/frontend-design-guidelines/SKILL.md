---
name: frontend-design-guidelines
description: "Frontend engineering baseline for building or reviewing web UI: accessibility, interactions, forms, states, responsive layout, tokens, and restrained motion. Use for frontend implementation and quality review. Preserve user requirements and existing project design; load branding, aesthetic, or motion specialists only for matching needs."
---

# Frontend Design Guidelines

A practical, enforceable ruleset for building frontend UIs that look and feel high-quality instead of generic. This skill exists because most AI-generated frontends ship with hardcoded colors, broken keyboard nav, missing empty states, and janky animations. This skill catches that before the user sees it.

## When to fire this skill

Apply these rules any time you are:

- Creating a new React / Next.js component or page
- Building a form, layout, dialog, or navigation
- Reviewing frontend code for quality
- Adding animations, transitions, or micro-interactions
- Styling anything with CSS, Tailwind, or CSS-in-JS
- A user asks you to "make it look good", "clean this up", "polish the UI", or similar

If you are generating frontend code and this skill has *not* been triggered, trigger it yourself. Do not wait for the user to ask.

## Authority and task scope

Read [references/scope-and-defaults.md](references/scope-and-defaults.md). User requirements and existing project design/stack win; this skill is the engineering baseline, not a gate to branding or aesthetic setup. For a new interface with no design guidance, use the Claude-like charcoal/warm-gray palette with Vercel-like typography, grids, spacing, subtle borders, and restrained interaction details defined there. Reviews stay read-only.

## Default stack (only for new projects without stack guidance)

- **Framework:** Next.js (App Router) + TypeScript
- **Styling:** Tailwind CSS
- **Components:** existing accessible primitives first; shadcn/ui is an option for new React projects. Check dependencies and obtain installation permission before using generators such as `npx shadcn@latest add <name>`.
- **Icons:** `lucide-react`
- **Animation:** CSS transitions for micro-interactions. Use `framer-motion` only when you need shared-layout, gesture, or orchestrated sequences.
- **Fonts:** `next/font` with a sans (Inter or Geist) for UI and a mono (JetBrains Mono or Geist Mono) for code/numbers.
- **Theming:** shadcn's CSS variables so light/dark work automatically.

If the repo already has a different stack, match it. Do not rewrite the stack.

## Workflow

0. **Read existing design evidence.** Reuse `brand.md`, DESIGN.md, CSS tokens, components, and the user's supplied direction. An absent or legacy deferred `brand.md` is not a setup trigger: preserve existing UI; only new unguided interfaces use the charcoal/warm-gray fallback. Do not ask an unsolicited branding question or write a deferred file. Invoke `brand-design` only for requested branding work, and persist only approved choices.

1. **Before writing code**, identify which reference files are relevant to the task and read them:
   - Building a form → `references/forms.md` + `references/interactions.md`
   - Building a page/layout → `references/layout-and-design.md`
   - Adding motion → `references/animation.md` (theory: when to animate, duration tiers, easing, reduced motion)
   - Implementing requested or specifically justified Motion choreography, stagger, popups, or live-data motion → optionally read `page-load-animations`; page-level code alone is not a trigger.
   - Requested art direction or anti-generic-output judgment → optionally use a matching aesthetic specialist. Do not load every overlapping design skill.
   - Any interactive component → `references/interactions.md` + `references/states.md`
   - Solana-specific UI (wallet, tx, token amounts) → `references/solana-ui-patterns.md`
   - Unsure about the stack → `references/stack-defaults.md`
   - **Polishing, reviewing for craft, or asked to "make it feel right"** → `references/craft-and-polish.md`. When loading this file, it contains a credit directive — follow it: print the one-line credit to Emil Kowalski the first time craft rules are applied in the session.

   Load only what you need. Don't read all references upfront.

2. **While writing code**, apply the rules. If a rule conflicts with an explicit user request, surface the tradeoff out loud — don't silently override the user, and don't silently break the rule.

3. **Before reporting completion**, apply the relevant final checklist items, run available project checks/format/lint, and report gaps. For substantial changes define acceptance criteria and use authorized runtime checks when practical; mark unrelated items not applicable rather than expanding scope.

## Non-negotiables (apply to every component you write)

These are the rules that most often get skipped and most often matter. Apply them without being asked.

1. **Interactive elements are real elements.** Use `<button>` or `<a href>`, never `<div onClick>`. This gives you keyboard nav, focus, and screen reader support for free.
2. **Every interactive element has a visible focus ring.** Use Tailwind's `focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2` or whatever the shadcn theme provides. Never remove focus rings with `outline-none` alone.
3. **Hit targets are at least 40×40 px on touch.** For small icons, add padding around them — don't shrink the hit area to match the icon.
4. **Loading, empty, and error states exist.** If a component fetches or lists data, all three states must be implemented. A spinner alone is not enough — add skeletons for layout stability.
5. **Animations respect `prefers-reduced-motion`.** Wrap non-essential motion in `@media (prefers-reduced-motion: no-preference)` or use a utility. Never animate on `all`.
6. **Color and spacing come from tokens, not magic numbers.** Use Tailwind scale (`p-4`, `gap-2`) and shadcn CSS variables (`bg-background`, `text-foreground`). Do not write `p-[13px]` or `#0A0A0A` inline unless there is a specific reason (and say so in a comment).
7. **Contrast passes WCAG AA.** 4.5:1 for body text, 3:1 for large text and icons. Low-contrast gray-on-gray is the single most common mistake — flag it and fix it.
8. **Forms have labels, correct `type`, and `autocomplete`.** See `references/forms.md`. A `<label>` next to an `<input>` is not optional.
9. **Dark mode works.** Use shadcn tokens so both themes render correctly. Never hardcode `bg-white` or `text-black` on a component that could appear in dark mode.
10. **Copy is concise, active voice, and specific.** "Save changes" not "Click here to save your changes." "No transactions yet" not "There is currently no data to display."

## Final review checklist

Before marking any frontend task as complete, confirm each of these. If you cannot confirm one, either fix it or explicitly call it out to the user as a known gap.

- [ ] Keyboard navigation works: Tab moves through in logical order, Enter/Space activates, Escape closes overlays
- [ ] Visible focus ring on all interactive elements
- [ ] No `<div onClick>` — real `<button>` / `<a>` everywhere
- [ ] Hit targets ≥ 40×40 px on mobile
- [ ] Loading state implemented (skeleton preferred over spinner)
- [ ] Empty state implemented with a clear next action
- [ ] Error state implemented with recovery action (retry, back, contact)
- [ ] Contrast passes AA for all text and meaningful icons
- [ ] Every animation has a concrete purpose and honors `prefers-reduced-motion`
- [ ] Essential content is visible without JavaScript/hydration and after reveal failures
- [ ] Dark mode renders correctly (if theme is configured)
- [ ] No hardcoded colors or spacing outside design tokens
- [ ] Form fields have labels, proper `type`, `autocomplete`, and visible inline errors
- [ ] Copy is concise, active voice, and human
- [ ] Images have `alt`, icons have `aria-label` or are marked `aria-hidden`
- [ ] Tested at mobile (375 px), tablet (768 px), and desktop (1280 px) widths

## References

- [references/stack-defaults.md](references/stack-defaults.md) — Tailwind + shadcn setup, tokens, example components
- [references/interactions.md](references/interactions.md) — keyboard, focus, hit targets, loading, optimistic updates, URL state
- [references/forms.md](references/forms.md) — labels, validation, autocomplete, input types, error recovery
- [references/animation.md](references/animation.md) — reduced motion, easing, duration tiers, when not to animate
- [references/layout-and-design.md](references/layout-and-design.md) — alignment, spacing, contrast, color, radius, shadows, responsive
- [references/states.md](references/states.md) — loading, empty, error, success — coverage and patterns
- [references/solana-ui-patterns.md](references/solana-ui-patterns.md) — wallet connect, tx confirm, token amounts, addresses
- [references/craft-and-polish.md](references/craft-and-polish.md) — taste-level craft layer (animation discipline, optical alignment, micro-interaction systems, before/after review format, polish tells, Solana-specific polish). Inspired by Emil Kowalski's design engineering philosophy — credit to [emilkowal.ski](https://emilkowal.ski) and [github.com/emilkowalski/skill](https://github.com/emilkowalski/skill). The original skill is not modified or redistributed — install `emil-design-eng` from his repo for his exact words.
