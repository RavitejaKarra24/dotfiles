---
name: baseline-ui
description: "Targeted UI cleanup for spacing, hierarchy, typography, and small layout issues. Use for a quick cleanup or polish pass, not as a second universal engineering baseline."
---

## Scope and precedence

Read [the shared frontend policy](../frontend-design-guidelines/references/scope-and-defaults.md) for authority, capability checks, and motion safeguards. This is a matching specialist, not another mandatory setup step. Aesthetic prescriptions below are contextual presets, not universal font, shape, or gradient bans; user requirements and existing project design win. Review-only requests stay read-only.


# Baseline UI

Enforces an opinionated UI baseline to prevent AI-generated interface slop.

## How to use

- `/baseline-ui`
  Apply these constraints to any UI work in this conversation.

- `/baseline-ui <file>`
  Review the file against all constraints below and output:
  - violations (quote the exact line/snippet)
  - why it matters (1 short sentence)
  - a concrete fix (code-level suggestion)

## Stack

- Match the project's styling and class-composition conventions; Tailwind defaults are an option for a new Tailwind project
- Reuse installed animation libraries when needed; `motion/react` is an option, not a required migration
- Use `tw-animate-css` or `cn` only when already available or approved; do not silently install dependencies

## Components

- MUST use accessible component primitives for anything with keyboard or focus behavior (`Base UI`, `React Aria`, `Radix`)
- MUST use the project’s existing component primitives first
- NEVER mix primitive systems within the same interaction surface
- SHOULD prefer [`Base UI`](https://base-ui.com/react/components) for new primitives if compatible with the stack
- MUST add an `aria-label` to icon-only buttons
- NEVER rebuild keyboard or focus behavior by hand unless explicitly requested

## Interaction

- MUST use an `AlertDialog` for destructive or irreversible actions
- SHOULD use structural skeletons for loading states
- NEVER use `h-screen`, use `h-dvh`
- MUST respect `safe-area-inset` for fixed elements
- MUST show errors next to where the action happens
- NEVER block paste in `input` or `textarea` elements

## Animation

- Add animation only when requested or when it serves a concrete interaction purpose; still content is the default
- MUST keep essential content visible without JavaScript or reveal effects
- MUST animate only compositor props (`transform`, `opacity`)
- NEVER animate layout properties (`width`, `height`, `top`, `left`, `margin`, `padding`)
- SHOULD avoid animating paint properties (`background`, `color`) except for small, local UI (text, icons)
- SHOULD use `ease-out` on entrance
- NEVER exceed `200ms` for interaction feedback
- MUST pause looping animations when off-screen
- MUST honor `prefers-reduced-motion` for every animation; static/instant feedback is valid
- NEVER introduce custom easing curves unless explicitly requested
- SHOULD avoid animating large images or full-screen surfaces

## Typography

- MUST use `text-balance` for headings and `text-pretty` for body/paragraphs
- MUST use `tabular-nums` for data
- SHOULD use `truncate` or `line-clamp` for dense UI
- Preserve established tracking; adjust only for a verified typography issue or matching design direction

## Layout

- MUST use a fixed `z-index` scale (no arbitrary `z-*`)
- SHOULD use `size-*` for square elements instead of `w-*` + `h-*`

## Performance

- NEVER animate large `blur()` or `backdrop-filter` surfaces
- NEVER apply `will-change` outside an active animation
- NEVER use `useEffect` for anything that can be expressed as render logic

## Design

- Prefer restrained surfaces for this cleanup preset; gradients, purple, or multicolor treatments remain valid when supported by the brief or existing brand
- NEVER use glow effects as primary affordances
- SHOULD use Tailwind CSS default shadow scale unless explicitly requested
- MUST give empty states one clear next action
- SHOULD limit accent color usage to one per view
- SHOULD use existing theme or Tailwind CSS color tokens before introducing new ones
