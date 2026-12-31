# Gold Standard Mode

Gold Standard Mode makes sure what you asked for is what you get out. It adds
T3-driven independent verification so an agent cannot grade its own work or drop
ideas silently.

## How to start and stop

- **Web & Desktop:** Open the permissions menu in the composer and toggle
  **Gold Standard**, choose **Toggle Gold Standard mode** in the Command
  Palette, or type `/gold` (or `/gold <request>`).
- **Mobile & Mobile-Nitro:** Toggle **Gold Standard** in thread settings or the
  model picker, or send `/gold` (or `/gold <request>`).
- **Turn off:** Toggle the switch off or send `/gold` again. T3 immediately
  switches the thread back to default mode on the next turn.

## What T3 does automatically

1. **Pins your words (`init`):** Captures the thread's user messages (and any
   linked recording slices) as ground truth and writes a server-stamped receipt.
2. **Fast understanding (`understand`):** Spawns lightweight models from
   `orchestrator_capabilities` in parallel to surface only the sharpest
   clarifying questions by consensus. Second readings diff against earlier ones.
3. **Invisible commit & milestone checks (`evaluate_node`):** As commits made
   through T3 land and turn checkpoints are captured on an active Gold Standard
   run, T3 quietly checks whether each step matches its intent, stays aligned
   with the pinned plan, and avoids real failure modes — rolling child verdicts
   upward from commit to milestone to plan. Commits created directly in a shell
   are covered at the next turn checkpoint or on demand via `evaluate_node`.
   Passing checks stay completely invisible; minor issues are handed back to
   the agent to fix silently, and transient offline conditions degrade without
   blocking commits.
4. **3-route blind verification (`evaluate` / `recompose`):** Seals the
   candidate digest, then spawns 3 cross-family judge routes. Pass 1 answers
   composite `P` blind; Pass 2 answers constituents `A` and `B` separately;
   every route must pass a planted calibration defect check and satisfy
   `P == (A and B)` unanimously.
5. **Recursive decomposition (`decompose`):** Any failed cell must split into
   smaller cells preserving all parent ideas until every leaf agrees, then
   recompose bottom-up through the same gate.
6. **Audit of auditing (`audit`):** Inspects actual child-thread file/tool
   activity for Side-1 vs Side-2 isolation, verifies server-clock receipts and
   handled ideas, and runs an independent blind meta-auditor before marking the
   run `verified`.

By default, Gold Standard runs in invisible mode: passing and active background
checks show no banner noise. A plain-English status banner surfaces above the
composer only when a check blocks a change, an open clarifying question awaits
your reply, or a turn finishes **Unproved**. Passing `visibility: "standard"` on
`init` keeps the full live phase and cell progress banner visible.
