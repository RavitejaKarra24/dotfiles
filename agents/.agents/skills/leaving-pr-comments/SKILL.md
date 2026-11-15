---
name: leaving-pr-comments
description: Format GitHub comments an agent posts on the user's behalf, with an attribution note, a direct style, and a secrets check. Use for /skill:leaving-pr-comments or whenever posting a PR or issue comment for the user.
disable-model-invocation: true
---

# Leaving PR comments

Adapted from `leaving-pr-comments` in t3dotgg/tstack (MIT).

Prefix every agent-written comment posted on the user's behalf with this GitHub note callout:

```md
> [!NOTE]
> 🤖 **<model> responding on behalf of <user>**

Actual comment starts here.
```

Use the verified public name of the model that wrote the comment, and the user's GitHub login. If the harness does not expose a model name, use the harness name. Do not guess.

Keep the attribution inside the note and the reply outside it. The note line starts with the robot emoji. Do not add a horizontal rule, heading, signature footer, or second attribution.

Apply this to top-level PR comments, inline review comments, replies to bots or reviewers, and explanations posted before resolving or dismissing feedback. Do not add it to PR descriptions, commit messages, or text the user asked to post verbatim.

Write the comment itself directly:

- Lead with the conclusion.
- Cite the relevant code, behavior, check, or reproduction.
- Keep it short. No filler, canned thanks, or status narration.
- Separate verified facts from judgment.

Before posting, check the whole comment, including quotes and attachments, for secrets and private details. Preview the final Markdown so quoting and blank lines render as intended. After posting, confirm GitHub returned the comment or review URL. Resolve a review thread only after its reply was posted.
