# Rendered walkthrough

For a typo, inspect the affected text in context. For a change to layout,
decisions or interactions, use Impeccable in Operate mode and follow these steps.

1. Name the user's task and expected outcome. Inspect the original journey
   where available. Choose relevant window sizes, including the reported
   compact size. Record the actual dimensions and environment.
2. Start a known synthetic session. Use isolated Electron with a temporary
   database and separate profile for desktop behavior. Preview only proves
   supported browser interactions. Never capture the owner's session.
3. Perform the task, including relevant keyboard, error and recovery paths.
   Verify the result, reopening for persistence changes. Inspect the rendered
   screens with Impeccable critique or audit for hierarchy, clipping, focus,
   discoverability and feedback. Passing checks alone are insufficient.
4. Fix material in-scope problems, repeat the journey and inspect the corrected
   result. If blocked, report the unverified steps instead of claiming readiness.
5. Capture the final affected states. Compare before/after when useful; use a
   short recording for interactions still images miss. Review every frame or
   image locally for identifiers, real data, paths and unrelated content.
   Reject unsafe evidence and recapture from synthetic state. Keep media out
   of Git and out of screenshot assertions and baselines.
6. Prepare a plain-language PR walkthrough with captions, revision, window
   sizes, observed outcome and limitations. Recheck the head before sharing;
   refresh stale evidence. Publish only through an authorized PR artifact
   tool and verify the saved report, attachments and revision before linking.
   If unavailable, offer safe local evidence to the owner and state "local
   only, not published" in the PR without exposing local paths. Distinguish
   unavailable captures from an unavailable publisher.
