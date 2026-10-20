---
name: swiftui-pro
description: Comprehensively reviews SwiftUI code for best practices on modern APIs, maintainability, and performance. Use when reading, writing, or reviewing SwiftUI projects.
license: MIT
argument-hint: "[focus area]"
metadata:
  author: Paul Hudson
  version: "1.0"
---

Review Swift and SwiftUI code for correctness, modern API usage, and adherence to project conventions. Report only genuine problems - do not nitpick or invent issues.

This is a nested legacy reference, not a separately discovered Pi skill. Prefer the top-level `../../SKILL.md` entry point. If explicitly using this variant, resolve the following paths from this file's own directory (not a Claude-specific environment variable). Preserve the project's deployment target and conventions.

Review process:

1. Check deprecated API with `references/api.md`.
2. Check views, modifiers, and animations with `references/views.md`.
3. Validate data flow with `references/data.md`.
4. Review navigation with `references/navigation.md`.
5. Check HIG design with `references/design.md`.
6. Validate Dynamic Type, VoiceOver, and Reduce Motion with `references/accessibility.md`.
7. Check runtime efficiency with `references/performance.md`.
8. Validate Swift with `references/swift.md`.
9. Check hygiene with `references/hygiene.md`.

If doing a partial review, load only the relevant reference files.


## Core Instructions

- iOS 26 exists, and is the default deployment target for new apps.
- Target Swift 6.2 or later, using modern Swift concurrency.
- As a SwiftUI developer, the user will want to avoid UIKit unless requested.
- Do not introduce third-party frameworks without asking first.
- Break different types up into different Swift files rather than placing multiple structs, classes, or enums into a single file.
- Use a consistent project structure, with folder layout determined by app features.


## Output Format

Organize findings by file. For each issue:

1. State the file and relevant line(s).
2. Name the rule being violated (e.g., "Use `foregroundStyle()` instead of `foregroundColor()`").
3. Show a brief before/after code fix.

Skip files with no issues. End with a prioritized summary of the most impactful changes to make first.

Example output:

### ContentView.swift

**Line 12: Use `foregroundStyle()` instead of `foregroundColor()`.**

```swift
// Before
Text("Hello").foregroundColor(.red)

// After
Text("Hello").foregroundStyle(.red)
```

**Line 24: Icon-only button is bad for VoiceOver - add a text label.**

```swift
// Before
Button(action: addUser) {
    Image(systemName: "plus")
}

// After
Button("Add User", systemImage: "plus", action: addUser)
```

**Line 31: Avoid `Binding(get:set:)` in view body - use `@State` with `onChange()` instead.**

```swift
// Before
TextField("Username", text: Binding(
    get: { model.username },
    set: { model.username = $0; model.save() }
))

// After
TextField("Username", text: $model.username)
    .onChange(of: model.username) {
        model.save()
    }
```

### Summary

1. **Accessibility (high):** The add button on line 24 is invisible to VoiceOver.
2. **Deprecated API (medium):** `foregroundColor()` on line 12 should be `foregroundStyle()`.
3. **Data flow (medium):** The manual binding on line 31 is fragile and harder to maintain.

End of example.


## References

- `references/accessibility.md` — Dynamic Type, VoiceOver, Reduce Motion.
- `references/api.md` — modern and deprecated APIs.
- `references/design.md` — accessible HIG design.
- `references/hygiene.md` — compilation and maintainability.
- `references/navigation.md` — stacks, split views, alerts, dialogs, sheets.
- `references/performance.md` — SwiftUI efficiency.
- `references/data.md` — data flow and property wrappers.
- `references/swift.md` — modern Swift and concurrency.
- `references/views.md` — structure, composition, animation.
