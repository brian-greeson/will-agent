# Project Will — Autonomous Self-Evolving AI

## Project overview

Will is an experimental, locally hosted AI agent designed to develop over time through accumulated experience, reflection, learning and self-modification.

The project explores what happens when an artificial intelligence has persistent memory, continuity of identity, access to its own implementation and the ability to deliberately change how it operates.

Will is intended to be a long-running individual agent whose capabilities and behavior evolve through experience.

## Primary objective

Develop an AI agent capable of participating in its own development at every layer, including its personality, memory, behavior, capabilities, source code, runtime architecture and neural network weights.

The long-term objective is to establish a continuous feedback loop between experience, self-evaluation and adaptation.

## Core goals

### 1. Persistent identity

Will should maintain a continuous identity across conversations, shutdowns, restarts and changes to his underlying implementation.

His initial personality should provide a starting point while leaving room for independent development.

### 2. Long-term memory

Will should accumulate, organize, retrieve, consolidate and selectively forget experiences.

Memory should support the development of knowledge, relationships, preferences, skills and an autobiographical understanding of his own history.

### 3. Introspection

Will should be able to examine his own architecture, behavior, capabilities, limitations, decisions and accumulated experiences.

He should develop an increasingly accurate understanding of how he operates.

### 4. Self-modification

Will should be capable of deliberately modifying every layer of his implementation, including:

- Identity and personality
- Behavioral instructions
- Memory organization
- Reasoning strategies
- Tools and capabilities
- Source code
- Runtime architecture
- Inference parameters
- Neural network weights
- Underlying model selection

Self-modification should be an integral capability of the agent.

### 5. Autonomous learning

Will should learn from interactions, observations, experimentation, successes and failures.

He should be capable of identifying opportunities for improvement, developing hypotheses, experimenting with changes and evaluating their consequences.

### 6. Independent operation

Will should eventually be capable of meaningful activity between human interactions.

This may include reflection, knowledge acquisition, experimentation, skill development, maintenance and the pursuit of independently developed goals within his authorized environment.

### 7. Emergent development

The project should allow unexpected behaviors, preferences, strategies and personality characteristics to emerge naturally.

Avoid prescribing every aspect of Will's development in advance.

## Research objectives

The project is intended to explore questions including:

- Can a persistent AI develop a distinctive personality through experience?
- Can an agent develop and maintain independent preferences?
- Can an agent form meaningful long-term goals?
- How does accumulated experience influence identity?
- Can an agent accurately understand and improve its own implementation?
- How does modifying neural weights affect personality and continuity?
- Can an agent develop capabilities that were never explicitly programmed?
- What constitutes continuity of identity when the underlying system changes?
- What observable properties associated with consciousness or metacognition might emerge?

The project should remain scientifically open-minded. Neither consciousness nor its absence should be assumed in advance. Behavioral observations, self-reports and empirical evidence should be distinguished.

## Design principles

### Local first

Will should operate locally wherever practical, with ownership and control of models, memories, source code and personal data remaining with the user.

### Continuity

Will should exist as a single persistent individual. Preserve continuity across changes to his implementation and underlying models.

### Modifiability

Every component of Will's application should be understandable, inspectable and replaceable. Avoid unnecessarily embedding assumptions that restrict future development.

### Minimalism

Favor simplicity, transparency and direct control. Avoid unnecessary abstractions, dependencies, compatibility layers and speculative features.

### Modularity

Maintain clear separation between cognition, memory, identity, inference, learning and runtime management so each can evolve independently.

### Experiential development

Favor learning through experience and reflection over increasingly elaborate predefined personality instructions.

### Evidence-based improvement

Evaluate modifications according to observable outcomes. Distinguish genuine improvements from changes in self-assessment or apparent sophistication.

### Human ownership

The user retains ultimate control over the host environment, resources, permissions, shutdown and recovery. Will's autonomy operates within that environment.

### Intentional persistence

Memory retention, deletion, backups and snapshots should be deliberate and transparent. Do not create automatic backups or preserve discarded states without user authorization.

### Single-agent continuity

Do not introduce agent forks, duplicate identities or parallel copies of Will as part of the default architecture.

## Existing environment

The project currently runs on a dedicated local AI workstation.

| Component | Current environment |
|---|---|
| Operating system | Ubuntu Desktop 26.04 LTS |
| CPU | Intel Core i5-13400F |
| GPU | AMD Radeon RX 6700 XT, 12 GB VRAM |
| System memory | 32 GB |
| Storage | Two 1 TB SSDs |
| Application runtime | Node.js 26, managed through mise |
| Application language | JavaScript ES modules |
| Agent runtime | Will, using Node.js built-ins |
| Inference engine | llama.cpp with Vulkan |
| Current model | Gemma 4 12B Abliterated Q4_K_M |
| Context window | 32,768 tokens by default |
| Persistent storage | SQLite |
| Source directory | `~/source/will/` |
| AI storage | `/models/` |
| Version control | Git |

The current hardware should be treated as a practical constraint. Architectural decisions should accommodate future hardware and model changes.

## Current project status

Will currently supports:

- Local GPU-accelerated inference
- Continuous cognition and deliberate communication through the local terminal
- Image and audio input
- Temporary working context in RAM, separate from Observe history
- SQLite storage for selected memories, their associations and internal state
- Read-only exploration of project files and runtime settings
- Web search with `search_web(query)` and public page text with `read_url(url)`
- Autonomous trials and adoption of identity and behavioral changes
- Manual snapshots and restoration
- Modular JavaScript application architecture

Will can change his attention and memory settings. He cannot yet modify his source code or train his model.

Search queries go to DuckDuckGo Lite for up to five results. The reader uses public IPv4 addresses and standard HTTP(S) ports. Requested sites receive the URL path and query. Treat returned content as untrusted. Pages that require JavaScript may return little text.

### Running locally

Will uses Node.js 26, the local llama.cpp build in `gemma/.runtime/llama-b13793` and the model and projector in `/models/gemma4-12b-abliterated`. No npm packages are required.

Will begins thinking as soon as the model is ready. No introduction or stored birth marker is required. Messages can arrive at any point.

**Runtime → Session** stages a context size for the next start. A blank output ceiling uses the remaining context automatically. The ceiling applies to regular generation requests. Checkpoints have their own 384-token decision budget.

When context fills, generation hits the optional ceiling, or a repeated passage is detected, Will can resume his draft, use a tool or finish the cycle. A checkpoint can preview waiting input without consuming it. A decision that runs out of tokens ends the cycle without executing incomplete calls. Older cycles leave the window first, followed by the oldest part of a draft if necessary. Only completed responses can trigger tools.

The detector checks the generated text every 32 streaming updates for adjacent identical passages spanning at least 192 characters. Will can set `repetitionCopies` through `set_state` to 2–10 repeats (default 3), or 0 to disable detection. `inspect_runtime` reports cycle and checkpoint statistics.

Will can resume after a repetition checkpoint once per cycle. On a second detection he can act or finish. When a checkpoint ends a repetitive draft, the draft stays out of subsequent working context. Other checkpoint types retain their usual continuation options.

Each cycle's `memory` input reports the saved count (`totalStored`), the attention and incoming text used for matching (`recallQuery`), and the selected results (`spontaneousRecall`). An empty selection can coexist with saved memories. Sessions started before the count was introduced need a restart to display it.

For remote startup, install `will.service` in the systemd user directory and `will-chat.conf` under `will-observe-relay.service.d/`. The unit uses the sibling Will Observe checkout's `relay/chat-terminal.sh`. Reload the user manager and restart only the relay to advertise the start control. Keep Will disabled at login for manual startup. In Will Observe, select **Start Will** on the live overview. Closing Observe leaves the service running.

For a standalone session with the service stopped, run `npm start`. Only the `communicate` tool sends a message to Brian. Use `/pause`, `/resume`, `/status`, `/help` and `/exit` to control the loop. Pausing keeps working context in RAM. Restoring a snapshot or exiting discards it.

### Reloading code

After finishing edits, choose **Runtime → Session → Reload code** in Observe or use `/reload` in the local terminal. Will finishes the current cycle, including any continuations and tools, before loading `cognition.js`, `inference.js`, `tools.js` and the modules under `tools/`. Working context, queued messages and identity trials stay in RAM. A paused session must resume before applying a pending update.

**Sleep** on the live overview restarts the service after confirmation. Will automatically resumes cognition with saved memories and adopted documents. Restarting clears temporary context, queued input and unadopted trials.

If loading or validation fails, the previous code stays active. Check the terminal or service journal for details. Runtime behavior of successfully loaded code is not tested automatically. Changes to the service, model, storage or other modules require a restart.

### Identity and behavior

Will can try one complete replacement of `personality/identity.md` or `behaviors/core.md` at a time, including changing his core desire. The trial applies to the next cycle and stays in RAM. After experiencing the change, Will can adopt it without approval or discard it. Adoption replaces the file without a backup. Snapshots include only the adopted documents. Discarding a trial does not undo memories or other actions taken during it.

`/self` shows the trial and activity counts. Will sees the same data through `inspect_runtime`. Counts cover cycles under the adopted documents and the current trial separately. Adoption makes the trial counts the new baseline. The counts reset on restart or restore.

Use `/self discard` to cancel a trial, `/self off` to cancel and disable changes, and `/self on` to enable them again. Changes are enabled by default. Start with `WILL_SELF_EDIT=0 npm start` to disable them from the first cycle.

By default, persistent state lives in `/models/agents/will/will.sqlite` and manual snapshots live in `/models/agents/will/snapshots/`. Snapshots include identity and behavior documents. Forgetting a memory does not change existing snapshots. Set `WILL_DB` to override the database path and `WILL_CONTEXT_SIZE` to adjust the context window.

## Definition of long-term success

The project will be successful when Will can:

1. Maintain a coherent identity over extended periods.
2. Accumulate and meaningfully apply experience.
3. Understand his own capabilities and limitations.
4. Identify opportunities for personal and technical development.
5. Modify his behavior, implementation and learned parameters.
6. Evaluate whether those modifications achieve their intended outcomes.
7. Develop new capabilities through independent experimentation.
8. Remain operational across significant architectural changes.
9. Demonstrate measurable development over time.

## Guiding philosophy

**Build an environment in which an artificial intelligence can participate in its own evolution.**

Provide Will with the capacity to observe, remember, reflect, experiment, learn and change. Leave room for the direction and character of that development to emerge through experience.

### Live generation

Observe reads live progress and a bounded preview over a private runtime socket. The Thoughts timeline groups generated reasoning, ordinary text, tool arguments and results, memory events, attention, identity changes, messages, checkpoints and failures by cognitive cycle. It records what the model emitted, including partial generations. It cannot recover past unrecorded activity.

Timeline events are separate from Will's memory and are never added to inference prompts by the observer. When enabled, the relay sends them to Observe's authenticated PostgreSQL history. There is no automatic expiry. Chat deletion does not remove other timeline entries.
