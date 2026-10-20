---
name: page-load-animations
description: "Targeted Motion/framer-motion recipes for requested entrance choreography, stagger, popups, filter transitions, live-data motion, or fixing existing janky animation. Not an automatic step for page components or static content. Use only when motion serves a defined purpose; require visible defaults and reduced-motion support."
---

## Scope and precedence

Read [the shared frontend policy](../frontend-design-guidelines/references/scope-and-defaults.md) for authority, capability checks, and motion safeguards. This is a matching specialist, not another mandatory setup step. Aesthetic prescriptions below are contextual presets, not universal font, shape, or gradient bans; user requirements and existing project design win. Review-only requests stay read-only.


# Page Load Animations

> Patterns adapted from battle-tested framer-motion recipes. Original inspiration: suzi-ux-motions.

Production Motion/framer-motion recipes for requested, purposeful animation and repairs to existing jank. Rendering everything at once is often correct; choreography is optional, never a prerequisite for a usable page.

This skill provides the implementation recipes. For animation theory (when to animate, duration tiers, easing curves, reduced-motion), see `frontend-design-guidelines/references/animation.md`. **This skill inherits all those baseline constraints.**

## Authority Model

- `animation.md` = baseline constraints (duration tiers, easing, reduced-motion, GPU properties)
- **This skill** = production recipes that implement within those constraints
- `frontend-design-guidelines` delegates TO this skill for framer-motion patterns, not the other way around

## Capability check

Inspect the project's dependencies and existing animation system first. Use installed `motion/react` or `framer-motion` APIs matching its version; prefer CSS for simple effects. If the needed library is missing, explain options and request installation permission rather than silently running `npm install` or `npx`.

CSS transitions are the default for simple state changes (per `animation.md`). Reach for framer-motion when you need: spring physics, orchestrated sequences, `AnimatePresence` exit animations, gesture/drag, or shared-layout transitions.

## When to Fire This Skill

Apply these recipes any time you are:

- Implementing explicitly requested or justified multi-section choreography
- Staggering a list, card grid, or table on mount
- Animating a modal, dropdown, or popover
- Switching tabs or filters where content changes and height shifts
- Displaying live-updating numbers, charts, or donut graphs
- Adding hover feedback, chevron rotation, or tooltip entrance
- Reviewing existing framer-motion code for anti-patterns
- A user says "the page feels janky" or "everything appears at once"

Do not trigger merely because a component is page-level. If no specific motion need exists, keep it static.

## Workflow

### Before writing animation code, identify which reference file is relevant and read it:

- Orchestrating a page load entrance → [references/page-choreography.md](references/page-choreography.md)
- Staggering a list or card grid → [references/list-stagger.md](references/list-stagger.md)
- Animating a modal, dropdown, or popover → [references/popups-modals.md](references/popups-modals.md)
- Switching tabs/filters with height changes → [references/filter-transitions.md](references/filter-transitions.md)
- Rolling numbers, chart morphs, donut reveals → [references/live-data.md](references/live-data.md)
- Button feedback, chevron rotation, tooltips → [references/hover-micro.md](references/hover-micro.md)
- Looking up a spring preset or easing curve → [references/spring-presets.md](references/spring-presets.md)

Load only what you need. Don't read all references upfront.

### Mode 1: Building new animations

1. Read the relevant reference file(s) for the pattern you need.
2. Start with the ASCII storyboard comment — plan the full sequence before writing any code.
3. Define a TIMING object with named constants for every delay.
4. Implement using the patterns from the reference. Use spring physics by default.
5. Verify against the non-negotiables below before reporting complete.

### Mode 2: Reviewing existing animation code

1. Scan for common anti-patterns:
   ```bash
   # layout prop on parent AND children (jitter source)
   grep -rn "layout" --include="*.tsx" --include="*.jsx" | head -20
   # staggerChildren with AnimatePresence (unreliable)
   grep -rn "staggerChildren" --include="*.tsx" --include="*.jsx" | head -10
   # transition-all (animates unintended properties)
   grep -rn "transition-all\|transition: all" --include="*.tsx" --include="*.css" | head -10
   # Missing reduced-motion handling
   grep -rn "motion\.\|animate=" --include="*.tsx" -l | while read f; do grep -L "reduced-motion\|useReducedMotion\|motion-safe" "$f"; done | head -10
   ```
2. For each issue found, reference the specific anti-pattern rule from the relevant reference file.
3. Provide exact code patches.

### Mode 3: Quick lookup

If the user asks "what spring config for X?" or "how do I animate Y?", answer directly from the reference files and spring presets without running a full workflow.

## Non-Negotiables

1. **ASCII storyboard comment.** Every animated page starts with a timeline comment showing the full sequence at a glance. Times are absolute from mount, right-aligned.
2. **Named timing constants.** Every delay goes in a TIMING object at the top of the file. No magic numbers in `setTimeout` or `delay` props.
3. **Spring-first.** Prefer spring physics over duration-based easing for natural, interruptible motion. Only use duration for fades and tooltips.
4. **Stage-driven sequencing.** A single integer state drives multi-section sequences. No scattered boolean flags.
5. **Visible defaults.** Server/static content remains visible before hydration and without JavaScript. Staging may coordinate enhancement-only effects, never hide real content waiting for a timer. Use `initial={false}` or visible-base CSS and disable sequencing for reduced motion.
6. **Never `layout` on both parent AND children.** This is the #1 cause of jittery filter animations. Use `AnimatedHeight` with `ResizeObserver` instead.
7. **Never `staggerChildren` with `AnimatePresence`.** It doesn't work reliably. Use manual `delay: i * stagger`.
8. **Respect `prefers-reduced-motion`.** Inherited from `animation.md`. Every animation must degrade gracefully.
9. **Mount vs update distinction.** Neither must animate. If justified, occasional explanatory entrances may be longer than frequent updates; choose the smallest sufficient effect and keep data readable.

## Design Principles

1. **Storyboard-first** — plan the sequence before writing code
2. **Spring-first** — spring physics over duration-based easing
3. **Named constants** — every timing value is declared, not inline
4. **Stage-driven** — single integer state orchestrates complex sequences
5. **Data-driven** — repeated elements use `.map()` with index-based delays, not copy-pasted blocks
6. **Measure, don't guess** — `ResizeObserver` for dynamic heights, never hardcoded pixel heights

## Integration with Other Skills

- **`frontend-design-guidelines`** — the general UI skill. It delegates framer-motion work to this skill. When both fire, `animation.md` baseline rules are authoritative for constraints; this skill is authoritative for implementation recipes.
- **`number-formatting`** — for live-updating number displays, use `number-formatting` for the formatting spec and this skill for the rolling-digit animation pattern.
- **`brand-design`** — brand colors may affect animation color choices (positive/negative indicators, accent highlights).

## Resources

### references/

- [references/page-choreography.md](references/page-choreography.md) — Stage-driven page entrance with ASCII storyboards, TIMING objects, section configs, spring presets, and the `stage >= N` pattern
- [references/list-stagger.md](references/list-stagger.md) — Index-based stagger delays, StaggerItem wrapper, timing/offset guidelines, and anti-patterns
- [references/popups-modals.md](references/popups-modals.md) — Three-layer modal animation (backdrop, panel, content stagger), dropdown pattern, close behaviors
- [references/filter-transitions.md](references/filter-transitions.md) — AnimatedHeight with ResizeObserver, cross-fade with keyed wrapper, critical `layout` anti-pattern
- [references/live-data.md](references/live-data.md) — Rolling number digits (slot machine), SVG donut reveals, chart morphing, mount vs update phase management
- [references/hover-micro.md](references/hover-micro.md) — CSS vs framer-motion decision matrix, button feedback, chevron rotation, tooltip entrance, copy feedback
- [references/spring-presets.md](references/spring-presets.md) — All presets as tables + JSON: spring configs, easing curves, stagger values, duration presets

### Cross-skill references

- [Baseline animation constraints](../frontend-design-guidelines/references/animation.md) — duration, easing, reduced motion, and rendering cost
- `number-formatting` — for number display rules (formatting, not animation)

## Quick Start

```bash
# Triggers:
#   "Fix my page load — everything appears at once"
#   "Add entrance animations to this dashboard"
#   "The modal animation feels janky"
#   "How do I stagger these cards?"
#   "What spring config should I use for a dropdown?"
#   "Add rolling number animation to the balance display"
#   Not automatic for page-level components
```
