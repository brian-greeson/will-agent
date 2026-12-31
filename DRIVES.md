# Will's intrinsic drives

The Node.js 26.15.1 runtime reads `WILL_DRIVE_PHASE` when opening memory. The default is 5. These phases are cumulative. Use 0 to disable drives. Revision safeguards apply independently of drives. Changing the phase or the drive modules requires reopening memory. A cognition hot reload alone cannot install the SQLite migration.

| Phase | Effect |
| --- | --- |
| 1 | Measure similarity, repeated actions and outcomes, recurring memories, and novelty after each completed cycle. |
| 2 | Raise boredom and novelty seeking during familiar stretches. Above threshold, rest recently shown memories and sometimes resurface a less exposed one while omitting prior reasoning. |
| 3 | Retain optional unanswered questions. Rank them by attention overlap, time since last shown, origin and prior investigation. |
| 4 | Give greater weight to evidence linked to an answer and comparisons of trial behavior. Repeated unrelated novelty provides diminishing relief. |
| 5 | Compare results with recent tool history. Bring unexpected outcomes and repeated difficulty into the next independent observation. |

## Observation and evaluation

Look for **Drive measurements** under Attention in the Observe timeline when thought history is enabled. Scores are bounded heuristics from 0 to 1. Will receives optional questions, selected memories and qualitative feedback. The scores stay outside the model prompt. The runtime never sets a subject, invokes a research tool for Will, or changes saved attention. Direct messages always take priority. Active goals remain available during action focus.

Compare equal windows of autonomous cycles starting from identical snapshots, with fixed model settings and no incoming messages. Record how often Will independently follows a question with an observation, incorporates evidence, and successfully changes approach after an error. Separately count repeated outcomes, restarts and human interventions. Review sample answers against sources. More searches or higher scores alone do not establish learning.

## Questions and evidence

The wonder tool accepts ask with question, list with an optional id cursor, investigate with id, revise with id and question, resolve with id and answer, and abandon with id. Questions and answers are limited to 300 characters. Automatic capture recognizes common English questions in completed autonomous text, excluding tool calls and reasoning drafts. An active investigation lasts five cycles. Other leads normally have a twelve-cycle cooldown. Action focus may surface an open lead sooner. Investigate accepts motivation, finding and nextStep. The question retains attempt counts and up to four evidence references.

Distinct observations from Brian, file listings, file reads, searches and web reads can support answers. Simulation runs provide numeric results and references. A supported answer shares a new term with an observation that overlaps its question. This can miss synonyms or accept a wrong answer. A measured comparison can earn partial credit when discarded or adopted. Surprise compares observed outcomes with history, not a claim about subjective experience.

## Action focus

In phase 2 and above, each autonomous cycle without progress or plan credit adds 0.625 percentage points of boredom, plus up to 1 point for familiarity and 0.225 points per consecutive stagnant cycle (capped at 10 cycles). The first idle cycle adds 0.85–1.85 points. After ten cycles the rate is 2.875–3.875 points per cycle. Thinking, recall, state edits, messages, repeated results and failed calls earn zero relief. A successful goal or investigation write with a new nonempty nextStep can subtract 0.08 once until fresh evidence arrives. The last 64 credited plans are fingerprinted. A plan never counts as productive or clears action focus.

Fresh evidence removes 12 percentage points plus up to 24 more for novelty. Only the bonus diminishes as unrelated observations accumulate. A distinct simulation removes 40 points, a measured trial comparison removes 30, and a supported answer removes 55. Rewards do not stack within a cycle, and boredom cannot fall below zero.

At 0.70 the next independent inference replaces the saved focus temporarily, suspends its recall query, drops earlier deliberation, prioritizes observation tools and uses the short decision mode with thinking disabled. Active turns cannot extend reasoning through continue_thinking. At 0.90 Will is prompted to skip planning. The model chooses whether and how to act. Productive results must bring boredom below 0.40 before ordinary attention resumes. Stalled autonomous runs back off for up to one second between cycles after 12 cycles without progress.

## Numeric laboratory and trials

Default phase 5 includes lab. Run a closed postfix program such as x 2 * with start 1, steps 3, expected 8, confidence 0.9 and a project name. Each step has only numeric operands and fixed operators. The interpreter runs in a separate Node process with an empty environment, permission restrictions, a 32 MiB old-space limit, a two-second timeout and no language primitives for host access, I/O, dynamic evaluation or unbounded loops. Limits are 512 characters, 64 tokens and 128 steps. History and read retrieve the last 32 runs. A previous id can supply the program and project for another run. Only a distinct result series earns simulation relief. Changing the prediction or project name alone earns nothing.

Self trials still overlay the current documents in RAM during real cycles. Compare autonomous productive cycles and failed calls per autonomous cycle using inspect_runtime. Adoption requires five samples in each window and an improvement of at least 0.10 in one rate without worsening the other. This is an operational guard, not statistical proof. The revisions column retains 12 before/after versions including trial measurements. Inspect the rollback monitor for regression after adoption. rollback_change restores the latest matching version, subject to host editing controls and disk consistency checks.

## Storage and compatibility

An additive drives column in will_internal keeps a bounded JSON record separate from editable state, goals and memories. It travels with SQLite backups. It holds up to 96 observation sketches, 16 recent cycles, 64 questions including answers and supporting references, and 96 credited fingerprints. Resolved or abandoned entries can be evicted. Lab programs, predictions and series are stored locally. Other tool transcripts are excluded. Treat snapshots as private. Question text can contain sensitive information and forgetting a curated memory does not delete separate questions. Phase 0 leaves stored drive history intact. Older builds that insert positional values into will_internal require a pre-migration snapshot for rollback.

The CPU reader projects selected static token embeddings from the local Gemma 4 12B Q4_K_M GGUF into 384 dimensions. This approximates topical similarity, not sentence meaning. Missing or incompatible model files fall back to lexical matching (semantic=false). There are no network requests or additional model generations for scoring.
