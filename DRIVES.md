# Will's intrinsic drives

The Node.js 26.15.1 runtime reads `WILL_DRIVE_PHASE` when opening memory. The default is 5. These phases are cumulative. Use 0 for the original behavior. Changing the phase or the drive modules requires reopening memory. A cognition hot reload alone cannot install the SQLite migration.

| Phase | Effect |
| --- | --- |
| 1 | Measure similarity, repeated actions and outcomes, recurring memories, and novelty after each completed cycle. |
| 2 | Raise boredom and novelty seeking during familiar stretches. Above threshold, rest recently shown memories and sometimes resurface a less exposed one while omitting prior reasoning. |
| 3 | Retain optional unanswered questions. Rank them by attention overlap, time since last shown, origin and prior investigation. |
| 4 | Give greater weight to evidence linked to an answer and comparisons of trial behavior. Repeated unrelated novelty provides diminishing relief. |
| 5 | Compare results with recent tool history. Bring unexpected outcomes and repeated difficulty into the next independent observation. |

## Observation and evaluation

Look for **Drive measurements** under Attention in the Observe timeline when thought history is enabled. Scores are bounded heuristics from 0 to 1. Will receives optional questions, selected memories and qualitative feedback. The scores stay outside the model prompt. The runtime never sets a subject, invokes a research tool for Will, or changes saved attention. Direct messages, active goals and existing repetition recovery take priority over alternative topics.

Compare equal windows of autonomous cycles starting from identical snapshots, with fixed model settings and no incoming messages. Record how often Will independently follows a question with an observation, incorporates evidence, and successfully changes approach after an error. Separately count repeated outcomes, restarts and human interventions. Review sample answers against sources. More searches or higher scores alone do not establish learning.

## Questions and evidence

The wonder tool accepts ask with question, list with an optional id cursor, investigate with id, revise with id and question, resolve with id and answer, and abandon with id. Questions and answers are limited to 300 characters. Automatic capture recognizes common English questions in completed autonomous text, excluding tool calls and reasoning drafts. An active investigation lasts five cycles. Other leads have a twelve-cycle cooldown.

Only distinct observations from Brian, file listings, file reads, searches and web reads can supply new evidence. A supported answer shares a new term with an observation that overlaps its question. This can miss synonyms or accept a wrong answer. A measured trial comparison can earn partial credit after inspection and adoption or discard if both windows cover at least three cycles and failures or attention changes differ by at least 0.1 per cycle. That indicates a difference, not necessarily an improvement. Surprise compares observed outcomes with history, not a claim about subjective experience.

## Storage and compatibility

An additive drives column in will_internal keeps a bounded JSON record separate from editable state, goals and memories. It travels with SQLite backups. It holds up to 96 observation sketches, 16 recent cycles, 64 questions including answers and supporting references, and 96 credited fingerprints. Resolved or abandoned entries can be evicted. No full input or result transcripts are copied into this record. Treat snapshots as private. Question text can contain sensitive information and forgetting a curated memory does not delete separate questions. Phase 0 leaves stored drive history intact. Older builds that insert positional values into will_internal require a pre-migration snapshot for rollback.

The CPU reader projects selected static token embeddings from the local Gemma 4 12B Q4_K_M GGUF into 384 dimensions. This approximates topical similarity, not sentence meaning. Missing or incompatible model files fall back to lexical matching (semantic=false). There are no network requests or additional model generations for scoring.
